'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  ipcMain,
  nativeImage,
  shell,
} = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const DEFAULT_SERVER_URL = 'http://192.168.1.250:3000';
const startHidden = process.argv.includes('--hidden');

let mainWindow = null;
let tray = null;
let isQuitting = false;
let agentController = null;
let latestAgentState = {
  status: 'connecting',
  detail: `Connecting to ${DEFAULT_SERVER_URL}...`,
  printers: [],
  lastConnectedAt: null,
  lastError: null,
  jobsCompleted: 0,
};

function getConfigPath() {
  return path.join(app.getPath('userData'), 'agent-config.json');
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
  try {
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      return {
        serverUrl: parsed.serverUrl || DEFAULT_SERVER_URL,
        pairingToken: typeof parsed.pairingToken === 'string' ? parsed.pairingToken : '',
        deviceName:
          typeof parsed.deviceName === 'string' && parsed.deviceName.trim()
            ? parsed.deviceName.trim()
            : os.hostname(),
        autoStartAtLogin:
          typeof parsed.autoStartAtLogin === 'boolean' ? parsed.autoStartAtLogin : true,
        paused: Boolean(parsed.paused),
        firstRunCompleted: Boolean(parsed.firstRunCompleted),
      };
    }
  } catch {
    // fallback to defaults
  }

  const initial = {
    serverUrl: DEFAULT_SERVER_URL,
    pairingToken: '',
    deviceName: os.hostname(),
    autoStartAtLogin: true,
    paused: false,
    firstRunCompleted: false,
  };
  saveConfig(initial);
  return initial;
}

function saveConfig(cfg) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(getConfigPath(), JSON.stringify(cfg, null, 2), 'utf8');
  } catch {
    // ignore disk errors
  }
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
        isQuitting = true;
        agentController?.stop();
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
    height: 640,
    minWidth: 520,
    minHeight: 520,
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

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (Array.isArray(argv) && argv.includes('--hidden')) return;
    showMainWindow();
  });

  app.whenReady().then(async () => {
    applyAutoStart(agentConfig.autoStartAtLogin);
    createTray();

    const coreUrl = pathToFileURL(path.join(__dirname, 'agent-core.mjs')).href;
    const { createPrintAgentController } = await import(coreUrl);

    agentController = createPrintAgentController(
      {
        serverUrl: agentConfig.serverUrl,
        pairingToken: agentConfig.pairingToken,
        deviceName: agentConfig.deviceName,
        paused: agentConfig.paused,
      },
      (nextState) => {
        latestAgentState = nextState;
        updateTrayDisplay();
        pushStateToWindow();
      }
    );
    agentController.start();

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
  isQuitting = true;
  agentController?.stop();
});
