'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  powerMonitor,
  shell,
} = require('electron');
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const USER_DATA_DIR = app.getPath('userData');
const MAIN_LOG_FILE = path.join(USER_DATA_DIR, 'desktop-main.log');
const RUNTIME_LOCK_FILE = path.join(USER_DATA_DIR, '.session-running.json');
const SERVER_PID_FILE = path.join(USER_DATA_DIR, '.server-pid.json');
const CRASH_HISTORY_FILE = path.join(USER_DATA_DIR, '.crash-history.json');

function appendMainLog(level, message) {
  try {
    fs.mkdirSync(USER_DATA_DIR, { recursive: true });
    try {
      if (fs.existsSync(MAIN_LOG_FILE) && fs.statSync(MAIN_LOG_FILE).size > 512 * 1024) {
        const bak = `${MAIN_LOG_FILE}.1`;
        if (fs.existsSync(bak)) fs.unlinkSync(bak);
        fs.renameSync(MAIN_LOG_FILE, bak);
      }
    } catch {
      // ignore log rotation errors
    }
    fs.appendFileSync(
      MAIN_LOG_FILE,
      `[${new Date().toISOString()}] [${level}] ${message}\n`,
      'utf8'
    );
  } catch {
    // ignore disk logging errors
  }
}

function tryReadJsonFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeAtomicJsonWithBackup(filePath, data) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const serialized = JSON.stringify(data, null, 2);
    const bakPath = `${filePath}.bak`;
    if (tryReadJsonFile(filePath)) {
      const bakTmp = `${bakPath}.${process.pid}.tmp`;
      try {
        fs.copyFileSync(filePath, bakTmp);
        fs.renameSync(bakTmp, bakPath);
      } catch {
        try {
          if (fs.existsSync(bakTmp)) fs.unlinkSync(bakTmp);
        } catch {
          // ignore
        }
      }
    }
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    const fd = fs.openSync(tmpPath, 'w');
    try {
      fs.writeFileSync(fd, serialized, 'utf8');
      try {
        fs.fsyncSync(fd);
      } catch {
        // ignore if unsupported
      }
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, filePath);
  } catch {
    // ignore disk preference write errors
  }
}

function repairStateFromBackupIfCorrupt() {
  try {
    const stateFile = path.join(USER_DATA_DIR, 'state.json');
    const stateBakFile = `${stateFile}.bak`;
    if (!tryReadJsonFile(stateFile) && tryReadJsonFile(stateBakFile)) {
      const tmp = `${stateFile}.${process.pid}.repair.tmp`;
      fs.copyFileSync(stateBakFile, tmp);
      fs.renameSync(tmp, stateFile);
      appendMainLog('WARN', 'Auto-repaired corrupted state.json from state.json.bak');
      return true;
    }
  } catch (err) {
    appendMainLog('ERROR', `State backup repair failed: ${err?.message || err}`);
  }
  return false;
}

function repairVolatileCaches(includeGpuCache = true) {
  try {
    if (!fs.existsSync(USER_DATA_DIR)) return;
    // Remove orphaned temp files from unclean writes
    for (const entry of fs.readdirSync(USER_DATA_DIR)) {
      if (entry.endsWith('.tmp')) {
        try {
          fs.unlinkSync(path.join(USER_DATA_DIR, entry));
        } catch {
          // ignore
        }
      }
    }
    // Clear volatile Chromium shader/code caches without touching state.json, vault, or prefs
    const volatileDirs = ['Cache', 'Code Cache'];
    if (includeGpuCache) {
      volatileDirs.push('GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'ShaderCache');
    }
    for (const dirName of volatileDirs) {
      const fullPath = path.join(USER_DATA_DIR, dirName);
      if (fs.existsSync(fullPath)) {
        try {
          fs.rmSync(fullPath, { recursive: true, force: true });
        } catch {
          // ignore locked cache files
        }
      }
    }
  } catch {
    // ignore cache repair errors
  }
}

function repairBrokenWebOverlay() {
  try {
    const updatesDir = path.join(USER_DATA_DIR, 'updates');
    const stagingDir = path.join(updatesDir, 'live-overlay.staging');
    if (fs.existsSync(stagingDir)) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
    const overlayDir = path.join(updatesDir, 'live-overlay');
    if (!fs.existsSync(overlayDir)) return false;

    const indexPath = path.join(overlayDir, 'dist', 'index.html');
    const assetsDir = path.join(overlayDir, 'dist', 'assets');
    let valid = false;
    if (fs.existsSync(indexPath) && fs.statSync(indexPath).isFile()) {
      const html = fs.readFileSync(indexPath, 'utf8');
      const hasHtmlMarker = /<(html|!doctype|div)/i.test(html);
      const hasAssets =
        fs.existsSync(assetsDir) &&
        fs.statSync(assetsDir).isDirectory() &&
        fs.readdirSync(assetsDir).length > 0;
      valid = hasHtmlMarker && hasAssets;
    }
    if (!valid) {
      fs.rmSync(overlayDir, { recursive: true, force: true });
      appendMainLog('WARN', 'Removed incomplete live-overlay web bundle so bundled dist/ is used.');
      return true;
    }
  } catch (err) {
    appendMainLog('WARN', `Overlay repair check failed: ${err?.message || err}`);
  }
  return false;
}

function readRecentCrashes(windowMs = 10 * 60 * 1000) {
  const cutoff = Date.now() - windowMs;
  const parsed = tryReadJsonFile(CRASH_HISTORY_FILE);
  const rawList = Array.isArray(parsed?.timestamps) ? parsed.timestamps : [];
  return rawList.filter((ts) => typeof ts === 'number' && ts >= cutoff);
}

function recordCrashEvent() {
  const recent = readRecentCrashes(10 * 60 * 1000);
  recent.push(Date.now());
  const trimmed = recent.slice(-10);
  writeAtomicJsonWithBackup(CRASH_HISTORY_FILE, { timestamps: trimmed });
  return trimmed.length;
}

function clearCrashHistory() {
  try {
    if (fs.existsSync(CRASH_HISTORY_FILE)) fs.unlinkSync(CRASH_HISTORY_FILE);
  } catch {
    // ignore
  }
}

function checkAndPrepareDirtyShutdownRecovery() {
  const hadUncleanShutdown = fs.existsSync(RUNTIME_LOCK_FILE);
  const recentCrashCount = readRecentCrashes(10 * 60 * 1000).length;

  if (recentCrashCount >= 2 || process.argv.includes('--safe-gpu')) {
    try {
      app.disableHardwareAcceleration();
      app.commandLine.appendSwitch('disable-gpu');
      appendMainLog('WARN', `Enabled software rendering fallback (recent crashes: ${recentCrashCount}).`);
    } catch {
      // ignore
    }
  }

  repairBrokenWebOverlay();

  if (hadUncleanShutdown) {
    appendMainLog('WARN', 'Detected unclean PC shutdown or crash on previous session; running silent auto-repair.');
    repairVolatileCaches(true);
    repairStateFromBackupIfCorrupt();
  }
}

function writeSessionMarker() {
  writeAtomicJsonWithBackup(RUNTIME_LOCK_FILE, {
    pid: process.pid,
    startedAt: new Date().toISOString(),
  });
}

function clearSessionMarker() {
  try {
    if (fs.existsSync(RUNTIME_LOCK_FILE)) fs.unlinkSync(RUNTIME_LOCK_FILE);
  } catch {
    // ignore
  }
}

function writeServerPidMarker(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  writeAtomicJsonWithBackup(SERVER_PID_FILE, {
    pid,
    port: PORT,
    startedAt: new Date().toISOString(),
  });
}

function readServerPidMarker() {
  const parsed = tryReadJsonFile(SERVER_PID_FILE);
  if (!parsed) return null;
  const pid = Number(parsed.pid);
  const port = Number(parsed.port);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return { pid, port: Number.isInteger(port) ? port : null };
}

function clearServerPidMarker() {
  try {
    if (fs.existsSync(SERVER_PID_FILE)) fs.unlinkSync(SERVER_PID_FILE);
  } catch {
    // ignore
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function findPidsListeningOnPort(targetPort) {
  const pids = new Set();
  const portNum = Number(targetPort);
  if (!Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) return [];

  if (process.platform === 'win32') {
    try {
      const out = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `@(Get-NetTCPConnection -LocalPort ${portNum} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique) -join ','`,
        ],
        { timeout: 4000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
      );
      for (const token of out.split(',')) {
        const pid = Number(token.trim());
        if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
          pids.add(pid);
        }
      }
    } catch {
      // ignore lookup failures
    }
    return Array.from(pids);
  }

  // macOS & Linux: try lsof first, then ss (Linux)
  try {
    const out = execFileSync('lsof', ['-nP', `-iTCP:${portNum}`, '-sTCP:LISTEN', '-t'], {
      timeout: 3000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const line of out.split(/\r?\n/)) {
      const pid = Number(line.trim());
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
        pids.add(pid);
      }
    }
  } catch {
    // lsof may not be installed on minimal Linux systems
  }

  if (pids.size === 0 && process.platform === 'linux') {
    try {
      const out = execFileSync('ss', ['-ltnp', `sport = :${portNum}`], {
        timeout: 3000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      for (const match of out.matchAll(/pid=(\d+)/g)) {
        const pid = Number(match[1]);
        if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
          pids.add(pid);
        }
      }
    } catch {
      // ignore lookup failures
    }
  }

  return Array.from(pids);
}

function terminatePidSafely(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 'SIGTERM');
    return true;
  } catch (err) {
    if (err && err.code === 'ESRCH') return true;
    return false;
  }
}

function forceKillPidSafely(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 'SIGKILL');
    return true;
  } catch (err) {
    if (err && err.code === 'ESRCH') return true;
    return false;
  }
}

const FATAL_STARTUP_ERROR_RE =
  /(ERR_MODULE_NOT_FOUND|ERR_PACKAGE_PATH_NOT_EXPORTED|ERR_UNKNOWN_FILE_EXTENSION|Cannot find module|Cannot find package|SyntaxError:|Bundled server entry missing)/i;

function getServerLogPath() {
  return path.join(USER_DATA_DIR, 'server.log');
}

function readCurrentRunServerLog(offset = lastServerLogOffset) {
  try {
    const logPath = getServerLogPath();
    if (!fs.existsSync(logPath)) return '';
    const stat = fs.statSync(logPath);
    if (stat.size <= 0) return '';
    const safeStart = offset >= 0 && offset < stat.size ? offset : Math.max(0, stat.size - 8192);
    const length = Math.min(16384, stat.size - safeStart);
    if (length <= 0) return '';
    const fd = fs.openSync(logPath, 'r');
    try {
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, safeStart);
      return buf.toString('utf8').trim();
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

function analyzeServerStartupFailure(explicitError) {
  const explicitMsg =
    explicitError instanceof Error
      ? explicitError.message
      : typeof explicitError === 'string'
        ? explicitError
        : '';
  const runOutput = readCurrentRunServerLog(lastServerLogOffset);
  const combined = [explicitMsg, runOutput].filter(Boolean).join('\n').trim();
  const isFatal = FATAL_STARTUP_ERROR_RE.test(combined);

  let summary = '';
  if (explicitMsg) {
    summary = explicitMsg;
  } else if (runOutput) {
    const lines = runOutput
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);
    const errorIdx = lines.findIndex((l) =>
      /(ERR_MODULE_NOT_FOUND|ERR_PACKAGE_PATH_NOT_EXPORTED|ERR_UNKNOWN_FILE_EXTENSION|Cannot find module|Cannot find package|SyntaxError:|TypeError:|ReferenceError:|Error:|EADDRINUSE)/i.test(
        l
      )
    );
    if (errorIdx >= 0) {
      summary = lines.slice(errorIdx, errorIdx + 8).join('\n');
    } else {
      summary = lines.slice(-10).join('\n');
    }
  }

  return { isFatal, summary, runOutput };
}

checkAndPrepareDirtyShutdownRecovery();

function resolveInitialPort() {
  const envPort = Number(process.env.PORT);
  if (Number.isInteger(envPort) && envPort >= 1024 && envPort <= 65535) {
    return envPort;
  }
  const stateFile = path.join(USER_DATA_DIR, 'state.json');
  const parsed = tryReadJsonFile(stateFile) || tryReadJsonFile(`${stateFile}.bak`);
  const savedPort = Number(parsed?.security?.fixedPort);
  if (Number.isInteger(savedPort) && savedPort >= 1024 && savedPort <= 65535) {
    return savedPort;
  }
  return 3000;
}

const PORT = resolveInitialPort();
const APP_URL = `http://127.0.0.1:${PORT}`;
const startHidden = process.argv.includes('--hidden');
const DESKTOP_IPC_SECRET = crypto.randomBytes(24).toString('hex');

let mainWindow = null;
let tray = null;
let serverProcess = null;
let serverExitCode = null;
let lastServerLogOffset = 0;
let backendReadyInCurrentRun = false;
let isQuitting = false;
let spawnOwnedServer = false;
let backendRestartInProgress = false;
let consecutiveHealthFailures = 0;
let healthWatchdogTimer = null;
let updatePollTimer = null;
let desktopPrefs = { autoStartAtLogin: true };
let trayUpdateInfo = {
  updateAvailable: false,
  latestVersion: null,
  releaseTag: null,
};

function getPrefsPath() {
  return path.join(USER_DATA_DIR, 'desktop-prefs.json');
}

function loadDesktopPrefs() {
  const prefsPath = getPrefsPath();
  const parsed = tryReadJsonFile(prefsPath) || tryReadJsonFile(`${prefsPath}.bak`);
  if (parsed) {
    return {
      autoStartAtLogin:
        typeof parsed.autoStartAtLogin === 'boolean' ? parsed.autoStartAtLogin : true,
    };
  }
  const initial = { autoStartAtLogin: true };
  saveDesktopPrefs(initial);
  return initial;
}

function saveDesktopPrefs(prefs) {
  writeAtomicJsonWithBackup(getPrefsPath(), prefs);
}

function applyAutoStart(enabled) {
  try {
    if (process.platform === 'win32' || process.platform === 'darwin') {
      app.setLoginItemSettings({
        openAtLogin: Boolean(enabled),
        openAsHidden: true,
        path: process.execPath,
        args: ['--hidden'],
      });
      return;
    }

    if (process.platform === 'linux') {
      const autostartDir = path.join(os.homedir(), '.config', 'autostart');
      const desktopFile = path.join(autostartDir, 'dragongroup-localbridge-lan.desktop');
      if (enabled) {
        fs.mkdirSync(autostartDir, { recursive: true });
        const execTarget = process.env.APPIMAGE || process.execPath;
        const entry = [
          '[Desktop Entry]',
          'Type=Application',
          'Version=1.0',
          'Name=DragonGroup LocalBridge LAN',
          'Comment=Background LAN File Sharing & Printer Host',
          `Exec="${execTarget}" --hidden`,
          'Terminal=false',
          'X-GNOME-Autostart-enabled=true',
          '',
        ].join('\n');
        fs.writeFileSync(desktopFile, entry, 'utf8');
      } else if (fs.existsSync(desktopFile)) {
        fs.unlinkSync(desktopFile);
      }
    }
  } catch {
    // Non-fatal if OS restricts autostart registration
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    if (Array.isArray(commandLine) && commandLine.includes('--hidden')) {
      return;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      createMainWindow();
    }
  });
}

function getResourcesRoot() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'app-bundle');
  }
  return path.join(__dirname, 'app-bundle');
}

function inspectLocalBridgeHealth() {
  return new Promise((resolve) => {
    const req = http.get(`${APP_URL}/api/health`, { timeout: 1500 }, (res) => {
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        if (total < 4096) {
          chunks.push(chunk);
          total += chunk.length;
        }
      });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          resolve({ ok: false, isLocalBridge: false });
          return;
        }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const isLocalBridge = Boolean(
            parsed &&
              parsed.ok === true &&
              typeof parsed.version === 'string' &&
              typeof parsed.hostname === 'string'
          );
          resolve({
            ok: true,
            isLocalBridge,
            version: isLocalBridge ? parsed.version : undefined,
            hostname: isLocalBridge ? parsed.hostname : undefined,
          });
        } catch {
          resolve({ ok: true, isLocalBridge: false });
        }
      });
    });
    req.on('error', () => resolve({ ok: false, isLocalBridge: false }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, isLocalBridge: false });
    });
  });
}

async function checkHealth() {
  const result = await inspectLocalBridgeHealth();
  return result.ok;
}

async function waitForPortRelease(timeoutMs = 5000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const health = await inspectLocalBridgeHealth();
    if (!health.ok) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function stopStaleLocalBridgeBackend(healthInfo) {
  const candidatePids = new Set();
  const marker = readServerPidMarker();
  if (marker && (marker.port === null || marker.port === PORT) && marker.pid !== process.pid) {
    candidatePids.add(marker.pid);
  }
  if (healthInfo?.isLocalBridge) {
    for (const pid of findPidsListeningOnPort(PORT)) {
      candidatePids.add(pid);
    }
  }

  if (candidatePids.size === 0) {
    appendMainLog(
      'WARN',
      `No removable PID found for stale LocalBridge listener on port ${PORT}.`
    );
    return false;
  }

  appendMainLog(
    'WARN',
    `Stopping stale LocalBridge backend on port ${PORT} (PIDs: ${Array.from(candidatePids).join(', ')}, version: ${healthInfo?.version || 'unknown'}) because GET / failed.`
  );

  for (const pid of candidatePids) {
    terminatePidSafely(pid);
  }

  if (await waitForPortRelease(3000)) {
    clearServerPidMarker();
    return true;
  }

  // Force kill only remaining verified PIDs if SIGTERM did not free the port
  for (const pid of candidatePids) {
    if (isPidAlive(pid)) {
      forceKillPidSafely(pid);
    }
  }

  const freed = await waitForPortRelease(2500);
  if (freed) {
    clearServerPidMarker();
  }
  return freed;
}

function checkWebUiHealth() {
  return new Promise((resolve) => {
    const req = http.get(`${APP_URL}/`, { timeout: 2000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        resolve(false);
        return;
      }
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        if (total < 8192) {
          chunks.push(chunk);
          total += chunk.length;
        }
      });
      res.on('end', () => {
        const snippet = Buffer.concat(chunks).toString('utf8');
        resolve(/<(html|!doctype|div)/i.test(snippet));
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function fetchUpdateSummary() {
  return new Promise((resolve) => {
    const req = http.get(`${APP_URL}/api/updates/summary`, { timeout: 2000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) {
          resolve(null);
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

async function refreshTrayUpdateStatus() {
  if (isQuitting) return;
  const summary = await fetchUpdateSummary();
  if (!summary) return;
  const nextAvail = Boolean(summary.updateAvailable);
  const nextVer = summary.latestVersion || null;
  const nextTag = summary.releaseTag || null;
  if (
    trayUpdateInfo.updateAvailable !== nextAvail ||
    trayUpdateInfo.latestVersion !== nextVer ||
    trayUpdateInfo.releaseTag !== nextTag
  ) {
    trayUpdateInfo = {
      updateAvailable: nextAvail,
      latestVersion: nextVer,
      releaseTag: nextTag,
    };
    updateTrayMenu();
  }
}

async function waitForBackend(timeoutMs = 25000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const [apiOk, webOk] = await Promise.all([checkHealth(), checkWebUiHealth()]);
    if (apiOk && webOk) {
      return true;
    }
    if (spawnOwnedServer && serverExitCode !== null && !serverProcess) {
      return false;
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  return false;
}

function resolveHostShareFilePathFromState(shareId, relativePath) {
  try {
    if (!shareId || !relativePath || relativePath.includes('\0')) return null;
    const stateFile = path.join(USER_DATA_DIR, 'state.json');
    const parsed = tryReadJsonFile(stateFile) || tryReadJsonFile(`${stateFile}.bak`);
    if (!parsed) return null;
    const shares = Array.isArray(parsed?.hostShares) ? parsed.hostShares : [];
    const share = shares.find(
      (s) => s && s.id === shareId && s.sourceKind !== 'remote-agent' && typeof s.rootPath === 'string'
    );
    if (!share) return null;

    const cleanRel = String(relativePath).replace(/\\/g, '/').trim();
    if (!cleanRel || path.isAbsolute(cleanRel) || /^[a-zA-Z]:/.test(cleanRel)) return null;
    const segments = cleanRel.split('/').filter((seg) => seg.length > 0 && seg !== '.');
    if (segments.length === 0 || segments.some((seg) => seg === '..')) return null;

    const rootReal = fs.realpathSync(share.rootPath);
    const candidate = path.resolve(rootReal, ...segments);
    const prefix = rootReal.endsWith(path.sep) ? rootReal : `${rootReal}${path.sep}`;
    if (!candidate.startsWith(prefix)) return null;

    const targetReal = fs.realpathSync(candidate);
    if (!targetReal.startsWith(prefix)) return null;
    const st = fs.statSync(targetReal);
    if (!st.isFile()) return null;
    return targetReal;
  } catch {
    return null;
  }
}

let cachedDragIcon = null;
function getSyncDragIcon() {
  if (cachedDragIcon && !cachedDragIcon.isEmpty()) return cachedDragIcon;
  const fallbackPath = getWindowIconPath();
  if (fallbackPath) {
    const icon = nativeImage.createFromPath(fallbackPath);
    if (!icon.isEmpty()) {
      cachedDragIcon = icon.resize({ width: 48, height: 48 });
      return cachedDragIcon;
    }
  }
  return nativeImage.createEmpty();
}

async function restartBackendWithSelfRepair(reason) {
  if (isQuitting || backendRestartInProgress) return false;
  backendRestartInProgress = true;
  appendMainLog('WARN', `Triggering automatic backend self-repair (${reason}).`);
  try {
    const crashCount = recordCrashEvent();
    if (serverProcess) {
      try {
        serverProcess.kill('SIGTERM');
      } catch {
        // ignore
      }
      serverProcess = null;
    }
    repairStateFromBackupIfCorrupt();
    repairVolatileCaches(false);

    if (crashCount >= 4) {
      appendMainLog('WARN', 'Multiple crashes detected; performing clean desktop relaunch with GPU fallback.');
      repairVolatileCaches(true);
      isQuitting = true;
      clearSessionMarker();
      const baseArgs = process.argv.slice(1).filter((a) => a !== '--safe-gpu');
      app.relaunch({ args: [...baseArgs, '--safe-gpu'] });
      app.quit();
      return false;
    }

    const delayMs = Math.min(8000, 1500 * crashCount);
    await new Promise((r) => setTimeout(r, delayMs));
    if (isQuitting) return false;

    const ok = await startBackendIfNeeded();
    if (ok) {
      consecutiveHealthFailures = 0;
      appendMainLog('INFO', 'Backend server recovered and healthy.');
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadURL(APP_URL).catch(() => {});
      }
      return true;
    }
    return false;
  } finally {
    backendRestartInProgress = false;
  }
}

async function startBackendIfNeeded() {
  const existingHealth = await inspectLocalBridgeHealth();
  if (existingHealth.ok) {
    let webOk = await checkWebUiHealth();
    if (!webOk) {
      // Brief grace retry so we never terminate a backend that is still initializing
      await new Promise((r) => setTimeout(r, 1200));
      webOk = await checkWebUiHealth();
    }

    if (webOk) {
      spawnOwnedServer = false;
      consecutiveHealthFailures = 0;
      return true;
    }

    appendMainLog(
      'WARN',
      `Existing listener on port ${PORT} responded on /api/health (isLocalBridge=${existingHealth.isLocalBridge}) but failed web-root GET / check.`
    );

    if (!existingHealth.isLocalBridge) {
      throw new Error(
        `Port ${PORT} is currently occupied by another application that does not serve the LocalBridge LAN web UI. Stop that service or change the host port, then relaunch.`
      );
    }

    const stopped = await stopStaleLocalBridgeBackend(existingHealth);
    if (!stopped) {
      throw new Error(
        `A stale LocalBridge LAN backend (v${existingHealth.version || 'unknown'}) is still holding port ${PORT} and could not be stopped automatically. Quit any older LocalBridge process on port ${PORT} and relaunch.`
      );
    }
    appendMainLog('INFO', `Stale backend on port ${PORT} cleared; spawning fresh bundled server.`);
  }

  repairStateFromBackupIfCorrupt();
  repairBrokenWebOverlay();

  const resourcesRoot = getResourcesRoot();
  const serverEntry = path.join(resourcesRoot, 'server.mjs');
  if (!fs.existsSync(serverEntry)) {
    throw new Error(`Bundled server entry missing: ${serverEntry}`);
  }

  fs.mkdirSync(USER_DATA_DIR, { recursive: true });
  const logFile = getServerLogPath();
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1024 * 1024) {
      const bak = `${logFile}.1`;
      if (fs.existsSync(bak)) fs.unlinkSync(bak);
      fs.renameSync(logFile, bak);
    }
  } catch {
    // ignore log rotation errors
  }
  try {
    lastServerLogOffset = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0;
  } catch {
    lastServerLogOffset = 0;
  }
  const logFd = fs.openSync(logFile, 'a');

  const basePath = process.env.PATH || '';
  const macExtraPath =
    process.platform === 'darwin'
      ? '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
      : '';

  const childEnv = {
    ...process.env,
    PATH: macExtraPath && !basePath.includes('/opt/homebrew/bin')
      ? `${macExtraPath}:${basePath}`
      : basePath,
    ELECTRON_RUN_AS_NODE: '1',
    NODE_ENV: 'production',
    PORT: String(PORT),
    LOCALBRIDGE_PACKAGED: '1',
    LOCALBRIDGE_APP_VERSION: app.getVersion(),
    LOCALBRIDGE_DATA_DIR: USER_DATA_DIR,
    LOCALBRIDGE_RESOURCES_DIR: resourcesRoot,
    LOCALBRIDGE_WEB_ROOT: path.join(resourcesRoot, 'dist'),
    LOCALBRIDGE_DESKTOP_IPC_SECRET: DESKTOP_IPC_SECRET,
  };

  spawnOwnedServer = true;
  serverExitCode = null;
  backendReadyInCurrentRun = false;
  const spawnedChild = spawn(process.execPath, [serverEntry], {
    cwd: resourcesRoot,
    env: childEnv,
    stdio: ['ignore', logFd, logFd],
  });
  serverProcess = spawnedChild;
  if (spawnedChild.pid) {
    writeServerPidMarker(spawnedChild.pid);
  }

  spawnedChild.on('exit', (code, signal) => {
    try {
      fs.closeSync(logFd);
    } catch {
      // ignore
    }
    if (serverProcess === spawnedChild) {
      serverProcess = null;
      clearServerPidMarker();
    }
    serverExitCode = typeof code === 'number' ? code : -1;

    // Code 0 while app isn't manually quitting indicates an intentional self-update handoff
    if (!isQuitting && code === 0 && !signal) {
      isQuitting = true;
      clearSessionMarker();
      app.quit();
      return;
    }

    // Do not trigger futile background cache repair while initial startup is inspecting the error
    if (!backendReadyInCurrentRun) {
      appendMainLog(
        'WARN',
        `Backend exited during startup (code=${code}, signal=${signal || 'none'}).`
      );
      return;
    }

    // Unexpected crash or termination after running healthy -> self-heal & restart silently
    if (!isQuitting && !backendRestartInProgress) {
      const analysis = analyzeServerStartupFailure();
      if (analysis.isFatal) {
        appendMainLog('ERROR', `Fatal backend error detected; skipping auto-repair:\n${analysis.summary}`);
        return;
      }
      appendMainLog('WARN', `Backend exited unexpectedly (code=${code}, signal=${signal || 'none'}).`);
      void restartBackendWithSelfRepair(`unexpected-exit-${code}`);
    }
  });

  const healthy = await waitForBackend();
  if (healthy) {
    backendReadyInCurrentRun = true;
    consecutiveHealthFailures = 0;
  }
  return healthy;
}

function startWatchdogs() {
  if (healthWatchdogTimer) clearInterval(healthWatchdogTimer);
  healthWatchdogTimer = setInterval(async () => {
    if (isQuitting || backendRestartInProgress || !spawnOwnedServer) return;
    const [apiOk, webOk] = await Promise.all([checkHealth(), checkWebUiHealth()]);
    if (apiOk && webOk) {
      consecutiveHealthFailures = 0;
      return;
    }
    consecutiveHealthFailures += 1;
    if (consecutiveHealthFailures >= 2) {
      const reason = !apiOk ? 'health-watchdog' : 'web-root-watchdog';
      appendMainLog(
        'WARN',
        `Backend failed consecutive watchdog probes (apiOk=${apiOk}, webOk=${webOk}); initiating silent restart.`
      );
      void restartBackendWithSelfRepair(reason);
    }
  }, 20_000);

  if (updatePollTimer) clearInterval(updatePollTimer);
  setTimeout(() => void refreshTrayUpdateStatus(), 8_000);
  updatePollTimer = setInterval(() => {
    void refreshTrayUpdateStatus();
  }, 5 * 60_000);
}

function getWindowIconPath() {
  const resourcesRoot = getResourcesRoot();
  const candidates = [
    path.join(resourcesRoot, 'public', 'pwa-512x512.png'),
    path.join(resourcesRoot, 'public', 'pwa-192x192.png'),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

function openWorkspaceWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  } else {
    createMainWindow();
  }
}

function updateTrayMenu() {
  if (!tray) return;
  const updateLabel = trayUpdateInfo.updateAvailable
    ? `Update Available: ${trayUpdateInfo.releaseTag || `v${trayUpdateInfo.latestVersion || ''}`}`
    : `Version v${app.getVersion()} (Up to Date)`;

  tray.setToolTip(
    trayUpdateInfo.updateAvailable
      ? `DragonGroup LocalBridge LAN — Update Ready (${trayUpdateInfo.releaseTag || trayUpdateInfo.latestVersion})`
      : 'DragonGroup LocalBridge LAN'
  );

  const menu = Menu.buildFromTemplate([
    {
      label: 'Open Workspace',
      click: () => openWorkspaceWindow(),
    },
    {
      label: 'Open in Default Browser',
      click: () => {
        void shell.openExternal(APP_URL);
      },
    },
    {
      label: updateLabel,
      click: () => openWorkspaceWindow(),
    },
    { type: 'separator' },
    {
      label: 'Launch at Login (Background Host)',
      type: 'checkbox',
      checked: desktopPrefs.autoStartAtLogin,
      click: (menuItem) => {
        desktopPrefs.autoStartAtLogin = Boolean(menuItem.checked);
        saveDesktopPrefs(desktopPrefs);
        applyAutoStart(desktopPrefs.autoStartAtLogin);
      },
    },
    { type: 'separator' },
    {
      label: 'Quit DragonGroup LocalBridge LAN',
      click: () => {
        performGracefulShutdown();
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

function createTray() {
  const resourcesRoot = getResourcesRoot();
  const trayIconPath = path.join(resourcesRoot, 'public', 'pwa-192x192.png');
  if (!fs.existsSync(trayIconPath)) return;

  const icon = nativeImage.createFromPath(trayIconPath);
  if (icon.isEmpty()) return;

  tray = new Tray(process.platform === 'darwin' ? icon.resize({ width: 18, height: 18 }) : icon);
  updateTrayMenu();
  tray.on('click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createMainWindow();
      return;
    }
    if (mainWindow.isVisible()) {
      mainWindow.focus();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function createMainWindow() {
  const iconPath = getWindowIconPath();
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 620,
    title: 'DragonGroup LocalBridge LAN',
    backgroundColor: '#060B18',
    autoHideMenuBar: true,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (isQuitting) return;
    appendMainLog('WARN', `Renderer process gone (${details?.reason || 'unknown'}); auto-reloading.`);
    repairVolatileCaches(true);
    setTimeout(() => {
      if (isQuitting) return;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadURL(APP_URL).catch(() => {});
      } else {
        createMainWindow();
      }
    }, 800);
  });

  mainWindow.webContents.on('did-fail-load', () => {
    if (isQuitting) return;
    setTimeout(() => {
      if (!isQuitting && mainWindow && !mainWindow.isDestroyed()) {
        void checkHealth().then((ok) => {
          if (ok && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.loadURL(APP_URL).catch(() => {});
          }
        });
      }
    }, 2000);
  });

  void mainWindow.loadURL(APP_URL);

  mainWindow.on('close', (event) => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function performGracefulShutdown() {
  if (isQuitting) return;
  isQuitting = true;
  if (healthWatchdogTimer) {
    clearInterval(healthWatchdogTimer);
    healthWatchdogTimer = null;
  }
  if (updatePollTimer) {
    clearInterval(updatePollTimer);
    updatePollTimer = null;
  }
  clearSessionMarker();
  clearServerPidMarker();
  if (spawnOwnedServer && serverProcess) {
    try {
      serverProcess.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
}

app.on('child-process-gone', (_event, details) => {
  if (isQuitting) return;
  if (details?.type === 'GPU') {
    appendMainLog('WARN', 'Chromium GPU child process crashed; clearing GPU cache.');
    repairVolatileCaches(true);
  }
});

app.on('session-end', () => {
  appendMainLog('INFO', 'OS session-end received; flushing state and stopping cleanly.');
  performGracefulShutdown();
});

process.on('uncaughtException', (err) => {
  appendMainLog('ERROR', `Main uncaughtException: ${err?.stack || err}`);
});

process.on('unhandledRejection', (reason) => {
  appendMainLog('ERROR', `Main unhandledRejection: ${reason}`);
});

app.whenReady().then(async () => {
  try {
    writeSessionMarker();

    powerMonitor.on('shutdown', () => {
      appendMainLog('INFO', 'OS shutdown event received; flushing cleanly.');
      performGracefulShutdown();
    });

    ipcMain.on('localbridge:start-native-drag-sync', (event, payload) => {
      try {
        const shareId = typeof payload?.shareId === 'string' ? payload.shareId : '';
        const relativePath =
          typeof payload?.relativePath === 'string' ? payload.relativePath : '';
        const filePath = resolveHostShareFilePathFromState(shareId, relativePath);
        if (!filePath) {
          event.returnValue = false;
          return;
        }
        event.sender.startDrag({ file: filePath, icon: getSyncDragIcon() });
        event.returnValue = true;
      } catch {
        event.returnValue = false;
      }
    });

    desktopPrefs = loadDesktopPrefs();
    applyAutoStart(desktopPrefs.autoStartAtLogin);

    let ready = await startBackendIfNeeded();
    if (!ready) {
      const initialFailure = analyzeServerStartupFailure();
      if (initialFailure.isFatal) {
        appendMainLog(
          'ERROR',
          `Fatal server startup error detected; skipping cache/backup repair and GPU relaunch:\n${initialFailure.summary}`
        );
        dialog.showErrorBox(
          'DragonGroup LocalBridge LAN — Fatal Server Error',
          `The bundled local server failed to start due to an unrecoverable error (cache repair was skipped).\n\n${initialFailure.summary || 'See server.log for details.'}\n\nLogs:\n${USER_DATA_DIR}`
        );
        performGracefulShutdown();
        app.quit();
        return;
      }

      appendMainLog(
        'WARN',
        'Initial backend startup check timed out; running silent cache & backup repair retry.'
      );
      repairVolatileCaches(true);
      repairStateFromBackupIfCorrupt();
      await new Promise((r) => setTimeout(r, 2000));
      ready = await startBackendIfNeeded();
    }

    if (!ready) {
      const failure = analyzeServerStartupFailure();
      if (!failure.isFatal) {
        const crashes = recordCrashEvent();
        if (crashes <= 1) {
          clearSessionMarker();
          const baseArgs = process.argv.slice(1).filter((a) => a !== '--safe-gpu');
          app.relaunch({ args: [...baseArgs, '--safe-gpu'] });
          isQuitting = true;
          app.quit();
          return;
        }
      }
      dialog.showErrorBox(
        failure.isFatal
          ? 'DragonGroup LocalBridge LAN — Fatal Server Error'
          : 'DragonGroup LocalBridge LAN',
        failure.isFatal
          ? `The bundled local server failed to start (cache repair was skipped).\n\n${failure.summary || 'See server.log for details.'}\n\nLogs:\n${USER_DATA_DIR}`
          : `The local server did not respond on port ${PORT} after automatic repair. Check logs inside:\n${USER_DATA_DIR}${failure.summary ? `\n\nError details:\n${failure.summary}` : ''}`
      );
      performGracefulShutdown();
      app.quit();
      return;
    }

    clearCrashHistory();
    createTray();
    startWatchdogs();

    if (!startHidden || !tray) {
      createMainWindow();
    }

    app.on('activate', () => {
      openWorkspaceWindow();
    });
  } catch (err) {
    appendMainLog('ERROR', `Startup error: ${err?.stack || err}`);
    dialog.showErrorBox(
      'DragonGroup LocalBridge LAN — Startup Error',
      err instanceof Error ? err.message : String(err)
    );
    performGracefulShutdown();
    app.quit();
  }
});

app.on('before-quit', () => {
  performGracefulShutdown();
});

app.on('window-all-closed', () => {
  // Keep running in tray until user clicks Quit
  if (!tray && process.platform !== 'darwin') {
    performGracefulShutdown();
    app.quit();
  }
});
