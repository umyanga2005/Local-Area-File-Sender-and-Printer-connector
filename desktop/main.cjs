'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  shell,
} = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

function resolveInitialPort() {
  const envPort = Number(process.env.PORT);
  if (Number.isInteger(envPort) && envPort >= 1024 && envPort <= 65535) {
    return envPort;
  }
  try {
    const stateFile = path.join(app.getPath('userData'), 'state.json');
    if (fs.existsSync(stateFile)) {
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      const savedPort = Number(parsed?.security?.fixedPort);
      if (Number.isInteger(savedPort) && savedPort >= 1024 && savedPort <= 65535) {
        return savedPort;
      }
    }
  } catch {
    // fallback to default 3000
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
let isQuitting = false;
let spawnOwnedServer = false;
let desktopPrefs = { autoStartAtLogin: true };

function getPrefsPath() {
  return path.join(app.getPath('userData'), 'desktop-prefs.json');
}

function loadDesktopPrefs() {
  const prefsPath = getPrefsPath();
  try {
    if (fs.existsSync(prefsPath)) {
      const parsed = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
      return {
        autoStartAtLogin:
          typeof parsed.autoStartAtLogin === 'boolean' ? parsed.autoStartAtLogin : true,
      };
    }
  } catch {
    // fall back to default
  }
  const initial = { autoStartAtLogin: true };
  saveDesktopPrefs(initial);
  return initial;
}

function saveDesktopPrefs(prefs) {
  try {
    const userDataDir = app.getPath('userData');
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(getPrefsPath(), JSON.stringify(prefs, null, 2), 'utf8');
  } catch {
    // ignore disk preference write errors
  }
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
    if (mainWindow) {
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

function checkHealth() {
  return new Promise((resolve) => {
    const req = http.get(`${APP_URL}/api/health`, { timeout: 1200 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForBackend(timeoutMs = 25000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await checkHealth()) {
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
    const stateFile = path.join(app.getPath('userData'), 'state.json');
    if (!fs.existsSync(stateFile)) return null;
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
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

async function startBackendIfNeeded() {
  const alreadyRunning = await checkHealth();
  if (alreadyRunning) {
    spawnOwnedServer = false;
    return true;
  }

  const resourcesRoot = getResourcesRoot();
  const serverEntry = path.join(resourcesRoot, 'server.mjs');
  if (!fs.existsSync(serverEntry)) {
    throw new Error(`Bundled server entry missing: ${serverEntry}`);
  }

  const userDataDir = app.getPath('userData');
  fs.mkdirSync(userDataDir, { recursive: true });
  const logFile = path.join(userDataDir, 'server.log');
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
    LOCALBRIDGE_DATA_DIR: userDataDir,
    LOCALBRIDGE_RESOURCES_DIR: resourcesRoot,
    LOCALBRIDGE_WEB_ROOT: path.join(resourcesRoot, 'dist'),
    LOCALBRIDGE_DESKTOP_IPC_SECRET: DESKTOP_IPC_SECRET,
  };

  spawnOwnedServer = true;
  serverExitCode = null;
  serverProcess = spawn(process.execPath, [serverEntry], {
    cwd: resourcesRoot,
    env: childEnv,
    stdio: ['ignore', logFd, logFd],
  });

  serverProcess.on('exit', (code) => {
    try {
      fs.closeSync(logFd);
    } catch {
      // ignore
    }
    serverExitCode = typeof code === 'number' ? code : -1;
    serverProcess = null;
    // Code 0 while app isn't manually quitting indicates an intentional self-update handoff
    if (!isQuitting && code === 0) {
      isQuitting = true;
      app.quit();
    }
  });

  return await waitForBackend();
}

function getWindowIconPath() {
  const resourcesRoot = getResourcesRoot();
  const candidates = [
    path.join(resourcesRoot, 'public', 'pwa-512x512.png'),
    path.join(resourcesRoot, 'public', 'pwa-192x192.png'),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

function createTray() {
  const resourcesRoot = getResourcesRoot();
  const trayIconPath = path.join(resourcesRoot, 'public', 'pwa-192x192.png');
  if (!fs.existsSync(trayIconPath)) return;

  const icon = nativeImage.createFromPath(trayIconPath);
  if (icon.isEmpty()) return;

  tray = new Tray(process.platform === 'darwin' ? icon.resize({ width: 18, height: 18 }) : icon);
  tray.setToolTip('DragonGroup LocalBridge LAN');

  const menu = Menu.buildFromTemplate([
    {
      label: 'Open Workspace',
      click: () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        } else {
          createMainWindow();
        }
      },
    },
    {
      label: 'Open in Default Browser',
      click: () => {
        void shell.openExternal(APP_URL);
      },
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
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
  tray.on('click', () => {
    if (!mainWindow) {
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

app.whenReady().then(async () => {
  try {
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

    const ready = await startBackendIfNeeded();
    if (!ready) {
      let logTail = '';
      try {
        const logPath = path.join(app.getPath('userData'), 'server.log');
        if (fs.existsSync(logPath)) {
          const text = fs.readFileSync(logPath, 'utf8').trim();
          logTail = text.split(/\r?\n/).slice(-8).join('\n');
        }
      } catch {
        // ignore log read failure
      }
      dialog.showErrorBox(
        'DragonGroup LocalBridge LAN',
        `The local server did not respond on port ${PORT}. Check logs inside:\n${app.getPath('userData')}${logTail ? `\n\nRecent log:\n${logTail}` : ''}`
      );
      isQuitting = true;
      app.quit();
      return;
    }

    createTray();
    if (!startHidden || !tray) {
      createMainWindow();
    }

    app.on('activate', () => {
      if (mainWindow) {
        mainWindow.show();
        mainWindow.focus();
      } else {
        createMainWindow();
      }
    });
  } catch (err) {
    dialog.showErrorBox(
      'DragonGroup LocalBridge LAN — Startup Error',
      err instanceof Error ? err.message : String(err)
    );
    isQuitting = true;
    app.quit();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  if (spawnOwnedServer && serverProcess) {
    try {
      serverProcess.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
});

app.on('window-all-closed', () => {
  // Keep running in tray until user clicks Quit
  if (!tray && process.platform !== 'darwin') {
    isQuitting = true;
    app.quit();
  }
});
