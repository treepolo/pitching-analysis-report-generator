'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('player', {
  // With "beside", the video is shown next to the one that is open.
  choose: (beside) => ipcRenderer.invoke('choose', Boolean(beside)),
  drop: (files) => ipcRenderer.invoke('drop', [...files].map((file) => webUtils.getPathForFile(file)).filter(Boolean)),
  minimize: () => ipcRenderer.invoke('minimize'),
  close: () => ipcRenderer.invoke('close'),
  copy: (text) => ipcRenderer.invoke('copy', String(text)),
  alone: () => ipcRenderer.invoke('alone'),
});
