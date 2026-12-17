// 预加载脚本：仅暴露受控通道（contextIsolation 开启，渲染进程拿不到 Node）
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('papertok', {
  invoke: (method, args) => ipcRenderer.invoke('core', method, args),
  pickDirectory: () => ipcRenderer.invoke('pick-directory'),
  setTitleBarTheme: (theme) => ipcRenderer.invoke('set-titlebar-theme', theme),
});
