'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  const listener = (_evt, data) => cb(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('rustHud', {
  init: () => ipcRenderer.invoke('hud:init'),
  getBinds: () => ipcRenderer.invoke('hud:get-binds'),
  getRawLines: () => ipcRenderer.invoke('hud:get-raw-lines'),
  detectLog: () => ipcRenderer.invoke('hud:detect-log'),
  browseLog: () => ipcRenderer.invoke('hud:browse-log'),
  updateConfig: (patch) => ipcRenderer.invoke('hud:update-config', patch),
  clearTimeline: () => ipcRenderer.invoke('hud:clear'),
  reloadLog: () => ipcRenderer.invoke('hud:reload-log'),
  startSimulator: (mode) => ipcRenderer.invoke('hud:start-sim', mode),
  stopSimulator: () => ipcRenderer.invoke('hud:stop-sim'),
  openExternal: (url) => ipcRenderer.invoke('hud:open-external', url),

  minimize: () => ipcRenderer.invoke('win:minimize'),
  maximize: () => ipcRenderer.invoke('win:maximize'),
  close: () => ipcRenderer.invoke('win:close'),

  onUpdate: (cb) => subscribe('hud:update', cb),
  onStatus: (cb) => subscribe('hud:status', cb),
  onSimStep: (cb) => subscribe('hud:sim-step', cb),
});
