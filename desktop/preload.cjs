'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('localbridgeDesktop', {
  isDesktopApp: true,
  startNativeFileDragSync: (payload) =>
    ipcRenderer.sendSync('localbridge:start-native-drag-sync', payload),
});
