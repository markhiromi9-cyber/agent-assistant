'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('colorPicker', {
  onInit: cb => {
    const fn = (_e, data) => cb(data);
    ipcRenderer.on('color-picker-init', fn);
    return () => ipcRenderer.removeListener('color-picker-init', fn);
  },
  commit: payload => ipcRenderer.send('color-picker-commit', payload),
  cancel: () => ipcRenderer.send('color-picker-cancel'),
});
