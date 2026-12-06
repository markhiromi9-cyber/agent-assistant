'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lyricsStage', {
  getState: () => ipcRenderer.invoke('lyrics-stage-state'),
  onState: cb => {
    const fn = (_e, value) => cb(value);
    ipcRenderer.on('lyrics-stage-state', fn);
    return () => ipcRenderer.removeListener('lyrics-stage-state', fn);
  },
  onAnchor: cb => {
    const fn = (_e, value) => cb(value);
    ipcRenderer.on('lyrics-stage-anchor', fn);
    return () => ipcRenderer.removeListener('lyrics-stage-anchor', fn);
  },
  onBeat: cb => {
    const fn = (_e, value) => cb(value);
    ipcRenderer.on('beat', fn);
    return () => ipcRenderer.removeListener('beat', fn);
  },
  funAction: payload => ipcRenderer.invoke('fun-action', payload),
  dismiss: () => ipcRenderer.invoke('lyrics-stage-dismiss'),
  toggleSize: () => ipcRenderer.invoke('lyrics-stage-size'),
  resetPosition: () => ipcRenderer.invoke('lyrics-stage-reset-pos'),
  drag: phase => ipcRenderer.send('lyrics-stage-drag', phase),
  pointerRegion: inside => ipcRenderer.send('lyrics-stage-pointer', Boolean(inside)),
});
