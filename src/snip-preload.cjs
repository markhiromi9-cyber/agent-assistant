'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('snip', {
  onInit: callback => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('snip-init', listener);
    return () => ipcRenderer.removeListener('snip-init', listener);
  },
  submit: payload => ipcRenderer.send('snip-submit', payload),
  cancel: () => ipcRenderer.send('snip-cancel'),
});
