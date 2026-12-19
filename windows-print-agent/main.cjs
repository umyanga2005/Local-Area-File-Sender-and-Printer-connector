'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  ipcMain,
  nativeImage,
  powerMonitor,
  shell,
} = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const DEFAULT_SERVER_URL = 'http://192.168.1.250:3000';
const startHidden = process.argv.includes('--hidden');
const USER_DATA_DIR = app.getPath('userData');
const AGENT_LOG_FILE = path.join(USER_DATA_DIR, 'agent-main.log');
const RUNTIME_LOCK_FILE = path.join(USER_DATA_DIR, '.session-running.json');
const CRASH_HISTORY_FILE = path.join(USER_DATA_DIR, '.crash-history.json');

function appendAgentLog(level, message) {
  try {
    fs.mkdirSync(USER_DATA_DIR, { recursive: true });
    try {
      if (fs.existsSync(AGENT_LOG_FILE) && fs.statSync(AGENT_LOG_FILE).size > 512 * 1024) {
        const bak = `${AGENT_LOG_FILE}.1`;
        if (fs.existsSync(bak)) fs.unlinkSync(bak);
        fs.renameSync(AGENT_LOG_FILE, bak);
      }
    } catch {
      // ignore log rotation
    }
    fs.appendFileSync(
      AGENT_LOG_FILE,
      `[${new Date().toISOString()}] [${level}] ${message}\n`,
      'utf8'
    );
  } catch {
    // ignore disk log write failure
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
        // ignore
      }
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, filePath);
  } catch {
    // ignore disk errors
  }
}

function repairVolatileCaches(includeGpuCache = true) {
  try {
    if (!fs.existsSync(USER_DATA_DIR)) return;
    for (const entry of fs.readdirSync(USER_DATA_DIR)) {
      if (entry.endsWith('.tmp')) {
        try {
          fs.unlinkSync(path.join(USER_DATA_DIR, entry));
        } catch {
          // ignore
        }
      }
    }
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
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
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

if (readRecentCrashes(10 * 60 * 1000).length >= 2 || process.argv.includes('--safe-gpu')) {
  try {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-gpu');
  } catch {
    // ignore
  }
}

if (fs.existsSync(RUNTIME_LOCK_FILE)) {
  appendAgentLog('WARN', 'Detected unclean PC shutdown; running silent cache & config recovery.');
  repairVolatileCaches(true);
}

let mainWindow = null;
let tray = null;
let isQuitting = false;
let agentController = null;
let updateCheckTimer = null;
let updateInFlight = false;
let hasTriggeredInitialConnectedUpdateCheck = false;

let latestAgentState = {
  status: 'connecting',
  detail: `Connecting to ${DEFAULT_SERVER_URL}...`,
  printers: [],
  lastConnectedAt: null,
  lastError: null,
  jobsCompleted: 0,
};

let latestUpdateState = {
  state: 'idle',
  latestVersion: null,
  detail: `Version v${app.getVersion()}`,
};

function getConfigPath() {
  return path.join(USER_DATA_DIR, 'agent-config.json');
}

function normalizeServerUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return DEFAULT_SERVER_URL;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  const parsed = new URL(withScheme);
  return `${parsed.protocol}//${parsed.host}`;
}

function loadConfig() {
  const cfgPath = getConfigPath();
  const parsed = tryReadJsonFile(cfgPath) || tryReadJsonFile(`${cfgPath}.bak`);
  if (parsed) {
    const recovered = {
      serverUrl: parsed.serverUrl || DEFAULT_SERVER_URL,
      fallbackUrls: Array.isArray(parsed.fallbackUrls)
        ? parsed.fallbackUrls.filter((u) => typeof u === 'string')
        : [],
      pairingToken: typeof parsed.pairingToken === 'string' ? parsed.pairingToken : '',
      deviceName:
        typeof parsed.deviceName === 'string' && parsed.deviceName.trim()
          ? parsed.deviceName.trim()
          : os.hostname(),
      autoStartAtLogin:
        typeof parsed.autoStartAtLogin === 'boolean' ? parsed.autoStartAtLogin : true,
      paused: Boolean(parsed.paused),
      firstRunCompleted: Boolean(parsed.firstRunCompleted),
      lastAttemptedUpgradeVersion:
        typeof parsed.lastAttemptedUpgradeVersion === 'string'
          ? parsed.lastAttemptedUpgradeVersion
          : '',
      lastUpgradeAttemptAt:
        typeof parsed.lastUpgradeAttemptAt === 'number' ? parsed.lastUpgradeAttemptAt : 0,
    };
    if (!tryReadJsonFile(cfgPath)) {
      saveConfig(recovered);
    }
    return recovered;
  }

  const initial = {
    serverUrl: DEFAULT_SERVER_URL,
    fallbackUrls: [],
    pairingToken: '',
    deviceName: os.hostname(),
    autoStartAtLogin: true,
    paused: false,
    firstRunCompleted: false,
    lastAttemptedUpgradeVersion: '',
    lastUpgradeAttemptAt: 0,
  };
  saveConfig(initial);
  return initial;
}

function saveConfig(cfg) {
  writeAtomicJsonWithBackup(getConfigPath(), cfg);
}

let agentConfig = loadConfig();

function applyAutoStart(enabled) {
  try {
    if (process.platform === 'win32' || process.platform === 'darwin') {
      app.setLoginItemSettings({
        openAtLogin: Boolean(enabled),
        openAsHidden: true,
        path: process.execPath,
        args: ['--hidden'],
      });
    }
  } catch {
    // ignore login item restriction
  }
}

function compareSemver(currentRaw, remoteRaw) {
  const parse = (v) =>
    String(v || '')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(currentRaw);
  const b = parse(remoteRaw);
  const len = Math.max(a.length, b.length, 3);
  for (let i = 0; i < len; i += 1) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x < y) return 1;
    if (x > y) return -1;
  }
  return 0;
}

function requestJsonFromHost(targetUrl, pairingToken) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const client = parsed.protocol === 'https:' ? https : http;
    const headers = { Accept: 'application/json' };
    if (pairingToken) {
      headers['x-pairing-token'] = pairingToken;
      headers.Authorization = `Bearer ${pairingToken}`;
    }
    const req = client.get(
      targetUrl,
      {
        headers,
        timeout: 8000,
        rejectUnauthorized: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(JSON.parse(text));
            } catch (err) {
              reject(err);
            }
            return;
          }
          reject(new Error(`HTTP ${res.statusCode || 500}`));
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });
  });
}

function downloadExeFromHost(targetUrl, pairingToken, destPath, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const client = parsed.protocol === 'https:' ? https : http;
    const headers = {};
    if (pairingToken) {
      headers['x-pairing-token'] = pairingToken;
      headers.Authorization = `Bearer ${pairingToken}`;
    }
    const req = client.get(
      targetUrl,
      {
        headers,
        timeout: 120_000,
        rejectUnauthorized: false,
      },
      (res) => {
        if (
          res.statusCode &&
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location &&
          redirectsLeft > 0
        ) {
          res.resume();
          const nextUrl = new URL(res.headers.location, targetUrl).toString();
          downloadExeFromHost(nextUrl, pairingToken, destPath, redirectsLeft - 1)
            .then(resolve)
            .catch(reject);
          return;
        }
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          reject(new Error(`Installer download failed (HTTP ${res.statusCode || 500})`));
          return;
        }
        const out = fs.createWriteStream(destPath);
        res.pipe(out);
        out.on('finish', () => {
          out.close(() => resolve(destPath));
        });
        out.on('error', (err) => {
          try {
            fs.unlinkSync(destPath);
          } catch {
            // ignore
          }
          reject(err);
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Installer download timed out'));
    });
  });
}

async function checkHostForAgentUpdates(manualTrigger = false) {
  if (isQuitting || updateInFlight) return latestUpdateState;
  updateInFlight = true;

  try {
    const currentVer = app.getVersion();
    latestUpdateState = {
      state: 'checking',
      latestVersion: latestUpdateState.latestVersion,
      detail: 'Checking Host for Print Agent updates...',
    };
    pushStateToWindow();

    const activeOrigin = latestAgentState?.activeServerUrl || agentConfig.serverUrl;
    const statusUrl = new URL('/api/agent/windows-exe-status', activeOrigin).toString();
    const info = await requestJsonFromHost(statusUrl, agentConfig.pairingToken);
    const candidateVer = String(info?.latestVersion || info?.hostVersion || '').trim();

    if (!candidateVer || compareSemver(currentVer, candidateVer) !== 1) {
      latestUpdateState = {
        state: 'up-to-date',
        latestVersion: candidateVer || currentVer,
        detail: `Up to date (v${currentVer})`,
      };
      updateTrayDisplay();
      pushStateToWindow();
      return latestUpdateState;
    }

    if (!info?.exeAvailable) {
      latestUpdateState = {
        state: 'available',
        latestVersion: candidateVer,
        detail: `Host updated to v${candidateVer}; waiting for .exe installer asset.`,
      };
      updateTrayDisplay();
      pushStateToWindow();
      return latestUpdateState;
    }

    if (!app.isPackaged || process.platform !== 'win32') {
      latestUpdateState = {
        state: 'available',
        latestVersion: candidateVer,
        detail: `New Print Agent v${candidateVer} available on Host.`,
      };
      updateTrayDisplay();
      pushStateToWindow();
      return latestUpdateState;
    }

    const cooldownActive =
      !manualTrigger &&
      agentConfig.lastAttemptedUpgradeVersion === candidateVer &&
      Date.now() - (agentConfig.lastUpgradeAttemptAt || 0) < 6 * 60 * 60 * 1000;

    if (cooldownActive) {
      latestUpdateState = {
        state: 'available',
        latestVersion: candidateVer,
        detail: `Update v${candidateVer} ready (click Check Update to retry).`,
      };
      updateTrayDisplay();
      pushStateToWindow();
      return latestUpdateState;
    }

    latestUpdateState = {
      state: 'downloading',
      latestVersion: candidateVer,
      detail: `Downloading Print Agent v${candidateVer} from Host...`,
    };
    updateTrayDisplay();
    pushStateToWindow();

    const safeVer = candidateVer.replace(/[^a-zA-Z0-9._-]/g, '_');
    const installerPath = path.join(os.tmpdir(), `DragonGroup-PrintAgent-Update-${safeVer}.exe`);
    const exeUrl = new URL('/api/agent/windows-exe', activeOrigin).toString();
    await downloadExeFromHost(exeUrl, agentConfig.pairingToken, installerPath);

    const stat = fs.statSync(installerPath);
    const headerBuf = Buffer.alloc(2);
    const fd = fs.openSync(installerPath, 'r');
    try {
      fs.readSync(fd, headerBuf, 0, 2, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (stat.size < 500_000 || headerBuf[0] !== 0x4d || headerBuf[1] !== 0x5a) {
      throw new Error('Downloaded installer failed PE verification.');
    }

    agentConfig.lastAttemptedUpgradeVersion = candidateVer;
    agentConfig.lastUpgradeAttemptAt = Date.now();
    saveConfig(agentConfig);

    latestUpdateState = {
      state: 'installing',
      latestVersion: candidateVer,
      detail: `Installing Print Agent v${candidateVer} and relaunching silently...`,
    };
    updateTrayDisplay();
    pushStateToWindow();
    appendAgentLog('INFO', `Launching silent upgrade to v${candidateVer} from ${installerPath}`);

    const scriptPath = path.join(os.tmpdir(), `localbridge-agent-upgrade-${process.pid}.cmd`);
    const cmdContent = [
      '@echo off',
      'timeout /t 2 /nobreak >nul',
      `"${installerPath}" /S`,
      `start "" "${process.execPath}" --hidden`,
      `del /f /q "${installerPath}" >nul 2>&1`,
      `del /f /q "${scriptPath}" >nul 2>&1`,
      '',
    ].join('\r\n');
    fs.writeFileSync(scriptPath, cmdContent, 'utf8');

    const child = spawn(process.env.COMSPEC || 'cmd.exe', ['/c', scriptPath], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
    child.unref();

    performGracefulShutdown();
    setTimeout(() => app.quit(), 300);
    return latestUpdateState;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Update check failed.';
    appendAgentLog('WARN', `Host update check/install notice: ${errMsg}`);
    latestUpdateState = {
      state: 'error',
      latestVersion: latestUpdateState.latestVersion,
      detail: `Update check skipped: ${errMsg}`,
    };
    updateTrayDisplay();
    pushStateToWindow();
    return latestUpdateState;
  } finally {
    updateInFlight = false;
  }
}

function buildPayloadForRenderer() {
  return {
    config: {
      serverUrl: agentConfig.serverUrl,
      pairingToken: agentConfig.pairingToken,
      deviceName: agentConfig.deviceName,
      autoStartAtLogin: agentConfig.autoStartAtLogin,
      paused: agentConfig.paused,
    },
    agent: latestAgentState,
    update: latestUpdateState,
    appVersion: app.getVersion(),
  };
}

function pushStateToWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('agent:state-changed', buildPayloadForRenderer());
  }
}

function updateTrayDisplay() {
  if (!tray) return;

  const statusText =
    latestAgentState.status === 'connected'
      ? `Connected (${latestAgentState.printers.length} printer${latestAgentState.printers.length === 1 ? '' : 's'})`
      : latestAgentState.status === 'paused'
        ? 'Paused'
        : latestAgentState.status === 'auth-error'
          ? 'Pairing Token Needed'
          : `Waiting for Host (${agentConfig.serverUrl})`;

  tray.setToolTip(`DragonGroup Print Agent — ${statusText}`);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: `Status: ${statusText}`,
      enabled: false,
    },
    {
      label: `Host: ${agentConfig.serverUrl}`,
      enabled: false,
    },
    {
      label: latestUpdateState.detail || `Version v${app.getVersion()}`,
      enabled: false,
    },
    { type: 'separator' },
    {
      label: 'Open Settings & Printers',
      click: () => showMainWindow(),
    },
    {
      label: 'Reconnect & Rescan Printers',
      click: () => {
        if (agentController) agentController.reconnectNow();
      },
    },
    {
      label: 'Check for Host Print Agent Update',
      click: () => {
        void checkHostForAgentUpdates(true);
      },
    },
    {
      label: 'Open Host Dashboard in Browser',
      click: () => {
        void shell.openExternal(agentConfig.serverUrl).catch(() => {});
      },
    },
    { type: 'separator' },
    {
      label: 'Auto-Start at Windows Login',
      type: 'checkbox',
      checked: agentConfig.autoStartAtLogin,
      click: (item) => {
        agentConfig.autoStartAtLogin = Boolean(item.checked);
        saveConfig(agentConfig);
        applyAutoStart(agentConfig.autoStartAtLogin);
        pushStateToWindow();
      },
    },
    {
      label: agentConfig.paused ? 'Resume Printer Sharing' : 'Pause Printer Sharing',
      click: () => {
        agentConfig.paused = !agentConfig.paused;
        saveConfig(agentConfig);
        if (agentController) agentController.setPaused(agentConfig.paused);
        updateTrayDisplay();
        pushStateToWindow();
      },
    },
    { type: 'separator' },
    {
      label: 'Quit Print Agent',
      click: () => {
        performGracefulShutdown();
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
}

function createTray() {
  if (tray) return;
  const iconCandidates = [
    path.join(__dirname, 'assets', 'tray-icon.png'),
    path.join(__dirname, 'build-resources', 'icon.png'),
  ];
  const iconPath = iconCandidates.find((p) => fs.existsSync(p));
  const icon = iconPath
    ? nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
    : nativeImage.createEmpty();

  tray = new Tray(icon);
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
  updateTrayDisplay();
}

function showMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    pushStateToWindow();
    return;
  }

  mainWindow = new BrowserWindow({
    width: 680,
    height: 670,
    minWidth: 520,
    minHeight: 540,
    show: false,
    title: 'DragonGroup LocalBridge Print Agent',
    backgroundColor: '#060B18',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.on('render-process-gone', () => {
    if (isQuitting) return;
    recordCrashEvent();
    repairVolatileCaches(true);
    setTimeout(() => {
      if (!isQuitting && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadFile(path.join(__dirname, 'index.html')).catch(() => {});
      }
    }, 800);
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    pushStateToWindow();
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function performGracefulShutdown() {
  if (isQuitting) return;
  isQuitting = true;
  if (updateCheckTimer) {
    clearInterval(updateCheckTimer);
    updateCheckTimer = null;
  }
  clearSessionMarker();
  saveConfig(agentConfig);
  agentController?.stop();
}

app.on('child-process-gone', (_event, details) => {
  if (isQuitting) return;
  if (details?.type === 'GPU') {
    recordCrashEvent();
    repairVolatileCaches(true);
  }
});

app.on('session-end', () => {
  appendAgentLog('INFO', 'OS session-end received; stopping Print Agent cleanly.');
  performGracefulShutdown();
});

process.on('uncaughtException', (err) => {
  appendAgentLog('ERROR', `Agent uncaughtException: ${err?.stack || err}`);
});

process.on('unhandledRejection', (reason) => {
  appendAgentLog('ERROR', `Agent unhandledRejection: ${reason}`);
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (Array.isArray(argv) && argv.includes('--hidden')) return;
    showMainWindow();
  });

  app.whenReady().then(async () => {
    writeSessionMarker();
    powerMonitor.on('shutdown', () => {
      appendAgentLog('INFO', 'OS shutdown event received; flushing Print Agent state.');
      performGracefulShutdown();
    });

    applyAutoStart(agentConfig.autoStartAtLogin);
    createTray();

    const coreUrl = pathToFileURL(path.join(__dirname, 'agent-core.mjs')).href;
    const { createPrintAgentController } = await import(coreUrl);

    agentController = createPrintAgentController(
      {
        serverUrl: agentConfig.serverUrl,
        fallbackUrls: agentConfig.fallbackUrls,
        pairingToken: agentConfig.pairingToken,
        deviceName: agentConfig.deviceName,
        paused: agentConfig.paused,
      },
      (nextState) => {
        latestAgentState = nextState;
        if (
          Array.isArray(nextState?.discoveredFallbackUrls) &&
          JSON.stringify(nextState.discoveredFallbackUrls) !==
            JSON.stringify(agentConfig.fallbackUrls || [])
        ) {
          agentConfig.fallbackUrls = nextState.discoveredFallbackUrls;
          saveConfig(agentConfig);
        }
        updateTrayDisplay();
        pushStateToWindow();

        if (
          nextState?.status === 'connected' &&
          !hasTriggeredInitialConnectedUpdateCheck &&
          !isQuitting
        ) {
          hasTriggeredInitialConnectedUpdateCheck = true;
          setTimeout(() => {
            if (!isQuitting) void checkHostForAgentUpdates(false);
          }, 4_000);
        }
      }
    );
    agentController.start();

    updateCheckTimer = setInterval(() => {
      if (!isQuitting && latestAgentState.status === 'connected') {
        void checkHostForAgentUpdates(false);
      }
    }, 15 * 60_000);

    ipcMain.handle('agent:get-state', () => buildPayloadForRenderer());

    ipcMain.handle('agent:save-config', (_event, payload) => {
      const cleanUrl = normalizeServerUrl(payload?.serverUrl);
      const cleanToken = typeof payload?.pairingToken === 'string' ? payload.pairingToken.trim() : '';
      const cleanName =
        typeof payload?.deviceName === 'string' && payload.deviceName.trim()
          ? payload.deviceName.trim()
          : os.hostname();
      const autoStart =
        typeof payload?.autoStartAtLogin === 'boolean'
          ? payload.autoStartAtLogin
          : agentConfig.autoStartAtLogin;

      agentConfig = {
        ...agentConfig,
        serverUrl: cleanUrl,
        pairingToken: cleanToken,
        deviceName: cleanName,
        autoStartAtLogin: autoStart,
        paused: false,
        firstRunCompleted: true,
      };
      hasTriggeredInitialConnectedUpdateCheck = false;
      saveConfig(agentConfig);
      applyAutoStart(agentConfig.autoStartAtLogin);
      agentController?.updateConfig({
        serverUrl: agentConfig.serverUrl,
        pairingToken: agentConfig.pairingToken,
        deviceName: agentConfig.deviceName,
        paused: false,
      });
      updateTrayDisplay();
      return buildPayloadForRenderer();
    });

    ipcMain.handle('agent:reconnect-now', () => {
      agentController?.reconnectNow();
      return buildPayloadForRenderer();
    });

    ipcMain.handle('agent:rescan-printers', async () => {
      await agentController?.rescanNow();
      return buildPayloadForRenderer();
    });

    ipcMain.handle('agent:set-paused', (_event, paused) => {
      agentConfig.paused = Boolean(paused);
      saveConfig(agentConfig);
      agentController?.setPaused(agentConfig.paused);
      updateTrayDisplay();
      return buildPayloadForRenderer();
    });

    ipcMain.handle('agent:check-updates', async () => {
      await checkHostForAgentUpdates(true);
      return buildPayloadForRenderer();
    });

    ipcMain.handle('agent:open-host', () => {
      void shell.openExternal(agentConfig.serverUrl).catch(() => {});
    });

    // Show settings window on first install launch or manual launch; stay silent on --hidden startup
    if (!startHidden || !agentConfig.firstRunCompleted) {
      if (!agentConfig.firstRunCompleted) {
        agentConfig.firstRunCompleted = true;
        saveConfig(agentConfig);
      }
      showMainWindow();
    }
  });
}

app.on('window-all-closed', () => {
  // Keep running in the Windows system tray even when window is hidden/closed
});

app.on('before-quit', () => {
  performGracefulShutdown();
});
