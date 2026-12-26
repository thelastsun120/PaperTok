// 预加载脚本：仅暴露受控通道（contextIsolation 开启，渲染进程拿不到 Node）
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('papertok', {
  platform: process.platform,
  invoke: (method, args) => ipcRenderer.invoke('core', method, args),
  pickDirectory: () => ipcRenderer.invoke('pick-directory'),
  setTitleBarTheme: (theme) => ipcRenderer.invoke('set-titlebar-theme', theme),
  saveResearchApiKey: (key) => ipcRenderer.invoke('save-research-api-key', key),
  saveResearchConfig: (config) => ipcRenderer.invoke('save-research-config', config),
  pickDataDirectory: () => ipcRenderer.invoke('pick-data-directory'),
  setDataDirectory: (dir) => ipcRenderer.invoke('set-data-directory', dir),
  saveModelProfile: (payload) => ipcRenderer.invoke('save-research-model', payload),
  removeModelProfile: (id) => ipcRenderer.invoke('remove-research-model', id),
  pickResearchFiles: () => ipcRenderer.invoke('pick-research-files'),
  exportResearchOutput: (payload) => ipcRenderer.invoke('export-research-output', payload),
});
