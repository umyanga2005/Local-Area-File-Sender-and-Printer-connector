'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  nativeImage,
  shell,
} = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const PORT = Number(process.env.PORT) || 3000;
const APP_URL = `http://127.0.0.1:${PORT}`;

let mainWindow = null;
let tray = null;
let serverProcess = null;
let isQuitting = false;
let spawnOwnedServer = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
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
    await new Promise((r) => setTimeout(r, 350));
  }
  return false;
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

  const childEnv = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    NODE_ENV: 'production',
    PORT: String(PORT),
    LOCALBRIDGE_PACKAGED: '1',
    LOCALBRIDGE_APP_VERSION: app.getVersion(),
    LOCALBRIDGE_DATA_DIR: userDataDir,
    LOCALBRIDGE_RESOURCES_DIR: resourcesRoot,
    LOCALBRIDGE_WEB_ROOT: path.join(resourcesRoot, 'dist'),
  };

  spawnOwnedServer = true;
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
    const ready = await startBackendIfNeeded();
    if (!ready) {
      dialog.showErrorBox(
        'DragonGroup LocalBridge LAN',
        `The local server did not respond on port ${PORT}. Check logs inside:\n${app.getPath('userData')}`
      );
      isQuitting = true;
      app.quit();
      return;
    }

    createTray();
    createMainWindow();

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
