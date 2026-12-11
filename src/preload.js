const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('zg', {
  getData: () => ipcRenderer.invoke('data:get'),
  updateNow: () => ipcRenderer.invoke('update:run'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  saveExport: (content, defaultName) => ipcRenderer.invoke('export:save', { content, defaultName }),
  saveFull: () => ipcRenderer.invoke('export:full'),
  taskStatus: () => ipcRenderer.invoke('task:status'),
  taskRegister: () => ipcRenderer.invoke('task:register'),
  taskRemove: () => ipcRenderer.invoke('task:remove'),
  openDataDir: () => ipcRenderer.invoke('open:dataDir'),
  openExternal: (url) => ipcRenderer.invoke('open:external', url),
  onDataUpdated: (cb) => ipcRenderer.on('data:updated', (_e, m) => cb(m)),
  onUpdateStatus: (cb) => ipcRenderer.on('update:status', (_e, s) => cb(s))
});
