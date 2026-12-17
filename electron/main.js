// Electron 主进程：窗口管理 + IPC 桥（业务逻辑全部在 core.js）
import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from './core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isSmoke = process.argv.includes('--smoke');
const isMac = process.platform === 'darwin';
// 隐藏系统标题栏：Windows/Linux 保留原生窗口按钮（主题色覆盖层），macOS 使用 hiddenInset 保留红绿灯
const TITLEBAR_HEIGHT = 46;
function titleBarOverlay(theme) {
  const dark = theme === 'dark';
  return {
    color: dark ? '#0F151B' : '#ECEEE5',
    symbolColor: dark ? '#ECE8DD' : '#17202A',
    height: TITLEBAR_HEIGHT,
  };
}
function titleBarOptions() {
  return isMac
    ? { titleBarStyle: 'hiddenInset' }
    : { titleBarStyle: 'hidden', titleBarOverlay: titleBarOverlay('light') };
}

// Chromium 系统代理探测结果 → undici 可用的代理 URL
// 例："PROXY 127.0.0.1:7890; DIRECT" → http://127.0.0.1:7890（SOCKS 暂不支持，留给环境变量/直连兜底）
function parseSystemProxy(resolved) {
  for (const part of String(resolved || '').split(';')) {
    const m = part.trim().match(/^(PROXY|HTTPS|SOCKS5?|SOCKS4)\s+(\S+)$/i);
    if (!m) continue;
    const kind = m[1].toUpperCase();
    if (kind.startsWith('SOCKS')) return '';
    const hostPort = m[2].replace(/^https?:\/\//i, '');
    return `${kind === 'HTTPS' ? 'https' : 'http'}://${hostPort}`;
  }
  return '';
}
let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 880,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#0b0d12',
    show: !isSmoke,
    autoHideMenuBar: true,
    title: 'PaperTok · arXiv 论文速览',
    ...titleBarOptions(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  const wc = win.webContents;
  // F5 / Ctrl+R（macOS 为 Cmd+R）= 刷新界面：隐藏标题栏后不再依赖默认菜单的 Reload 加速键
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = String(input.key || '').toLowerCase();
    const reload = key === 'f5' || ((input.control || input.meta) && key === 'r');
    if (!reload) return;
    event.preventDefault();
    if (input.isAutoRepeat) return;
    wc.reload();
  });
  win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  win.on('closed', () => { win = null; });
}

app.whenReady().then(async () => {
  // 数据目录与预览版统一：项目下 arxiv_desktop/data（store.json + 默认 pdfs/），可用 PAPERTOK_DATA 覆盖
  // 数据目录：优先 PAPERTOK_DATA；否则用 Electron 用户数据目录（Windows 为 %APPDATA%/PaperTok/data），
  // 避免安装到 Program Files 等只读位置导致收藏/笔记/下载无法写入
  const appDataRoot = process.env.PAPERTOK_DATA || app.getPath('userData');
  await core.init(path.join(appDataRoot, 'data'));
  ipcMain.handle('core', (_event, method, args) => core.dispatch(method, args));
  // 主题切换时同步窗口按钮覆盖层配色（浅色纸底 / 深色墨蓝底）
  ipcMain.handle('set-titlebar-theme', (_event, theme) => {
    try {
      if (win && !win.isDestroyed() && typeof win.setTitleBarOverlay === 'function' && !isMac) {
        win.setTitleBarOverlay(titleBarOverlay(theme === 'dark' ? 'dark' : 'light'));
      }
    } catch { /* 忽略不支持该接口的平台 */ }
    return { ok: true };
  });
  // 探测系统代理（Windows 系统代理 / PAC / --proxy-server）：主进程 Node 请求默认不读系统代理，
  // 不注入的话在代理环境（Clash/v2ray 等）下会直连 arXiv 而连接超时
  try {
    const resolved = await session.defaultSession.resolveProxy('https://export.arxiv.org');
    const proxyUrl = parseSystemProxy(resolved);
    if (proxyUrl) {
      core.setNetworkProxy(proxyUrl);
      console.log('[net] using system proxy:', proxyUrl);
    }
  } catch { /* 探测失败则回退环境变量/直连 */ }

  // 系统文件夹选择框：给「更改下载目录」用，返回绝对路径或 null（取消）
  ipcMain.handle('pick-directory', async () => {
    let defaultPath;
    try { defaultPath = core.getDownloads().dir; } catch { /* ignore */ }
    const res = await dialog.showOpenDialog(win || undefined, {
      title: '选择 PDF 下载目录',
      defaultPath,
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: '选择此文件夹',
    });
    return res.canceled || !res.filePaths.length ? null : res.filePaths[0];
  });

  if (isSmoke) {
    const errors = [];
    win = new BrowserWindow({
      show: false,
      width: 1280, height: 880,
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false },
    });
    win.webContents.on('console-message', (_e, level, message) => { if (level >= 2) errors.push(message); });
    win.webContents.on('did-fail-load', (_e, code, desc) => { errors.push(`load_fail ${code} ${desc}`); });
    await win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
    await new Promise((r) => setTimeout(r, 1500));
    const info = await win.webContents.executeJavaScript('({ title: document.title, text: document.body.innerText.slice(0, 120) })');
    console.log('SMOKE', JSON.stringify(info), errors.length ? 'ERRORS: ' + errors.join(' | ') : 'no-console-errors');
    app.exit(errors.length ? 1 : 0);
    return;
  }

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// 退出前把缓存同步落盘（缓存写入有 400ms 去抖，避免立刻退出丢最近一次写入）
app.on('before-quit', () => {
  try {
    core.flushCacheNow();
  } catch {
    /* ignore */
  }
});
