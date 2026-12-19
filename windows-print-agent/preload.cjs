'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('printAgentApi', {
  getState: () => ipcRenderer.invoke('agent:get-state'),
  saveConfig: (payload) => ipcRenderer.invoke('agent:save-config', payload),
  reconnectNow: () => ipcRenderer.invoke('agent:reconnect-now'),
  rescanPrinters: () => ipcRenderer.invoke('agent:rescan-printers'),
  setPaused: (paused) => ipcRenderer.invoke('agent:set-paused', Boolean(paused)),
  checkForUpdates: () => ipcRenderer.invoke('agent:check-updates'),
  openHostInBrowser: () => ipcRenderer.invoke('agent:open-host'),
  onStateChange: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('agent:state-changed', listener);
    return () => ipcRenderer.removeListener('agent:state-changed', listener);
  },
});
