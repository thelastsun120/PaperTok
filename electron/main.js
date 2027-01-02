// Electron 主进程：窗口管理 + IPC 桥（业务逻辑全部在 core.js）
import { app, BrowserWindow, dialog, ipcMain, safeStorage, session, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from './core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_NAME = 'Ariadne';
// 统一开发与打包后的应用名（决定 userData 目录），避免数据目录因启动方式不同而漂移
app.setName(APP_NAME);
const isSmoke = process.argv.includes('--smoke');
const isMac = process.platform === 'darwin';
// 隐藏系统标题栏：Windows/Linux 保留原生窗口按钮（主题色覆盖层），macOS 使用 hiddenInset 保留红绿灯
const TITLEBAR_HEIGHT = 56;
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
let desktopPreferences = {};
let preferencesFile = '';

function readDesktopPreferences() {
  try {
    const value = JSON.parse(fs.readFileSync(preferencesFile, 'utf8'));
    return value && typeof value === 'object' ? value : {};
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('[settings] unable to read desktop preferences', error.message);
    return {};
  }
}

function saveDesktopPreferences(next) {
  fs.mkdirSync(path.dirname(preferencesFile), { recursive: true });
  const temp = `${preferencesFile}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(temp, preferencesFile);
    desktopPreferences = next;
  } finally {
    if (fs.existsSync(temp)) fs.rmSync(temp, { force: true });
  }
}

async function keyEncryptionUnavailable() {
  try {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return true;
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') return true;
  } catch {
    return true;
  }
  return false;
}

async function ensureKeyEncryption(apiKey) {
  if (!apiKey || !String(apiKey).trim()) return;
  if (await keyEncryptionUnavailable()) throw new Error('系统凭据加密不可用，当前无法安全保存 API Key');
}

// 批量应用本轮密钥写入/删除：非空密钥使用 safeStorage 异步加密后写入桌面配置；
// 旧版单一密钥（encryptedApiKey）迁移到按配置存储的 encryptedApiKeys.default，避免清除后复活。
async function applyKeyWrites(writes = []) {
  if (!writes.length) return;
  if (writes.some((item) => !!item.key) && await keyEncryptionUnavailable()) {
    throw new Error('系统凭据加密不可用，当前无法安全保存 API Key');
  }
  const next = { ...desktopPreferences };
  const keys = next.encryptedApiKeys && typeof next.encryptedApiKeys === 'object' ? { ...next.encryptedApiKeys } : {};
  if (next.encryptedApiKey) {
    if (!keys.default) keys.default = next.encryptedApiKey;
    delete next.encryptedApiKey;
  }
  for (const { key, profileId } of writes) {
    const id = String(profileId || 'default');
    if (!key) {
      delete keys[id];
      continue;
    }
    const encrypted = await safeStorage.encryptStringAsync(key);
    keys[id] = Buffer.from(encrypted).toString('base64');
  }
  next.encryptedApiKeys = keys;
  saveDesktopPreferences(next);
}

// 同步的 core 业务调用通过 capture 回调收集密钥变更，调用结束后统一异步加密落盘
async function runWithKeyWrites(operation, apiKeyHint) {
  await ensureKeyEncryption(apiKeyHint);
  const writes = [];
  const result = operation((key, profileId) => writes.push({ key: key || '', profileId }));
  await applyKeyWrites(writes);
  return result;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 880,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#ECEEE5',
    show: !isSmoke,
    autoHideMenuBar: true,
    title: 'Ariadne · arXiv 论文速览',
    ...titleBarOptions(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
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
  preferencesFile = path.join(app.getPath('userData'), 'ariadne-desktop.json');
  // 更名兼容：首次以 Ariadne 启动时继承旧版 PaperTok 的桌面配置（数据目录覆盖、加密 API Key 等）
  if (!fs.existsSync(preferencesFile)) {
    const legacyPrefs = [
      path.join(app.getPath('appData'), 'arxiv-desktop', 'papertok-desktop.json'),
      path.join(app.getPath('appData'), 'PaperTok · arXiv 论文速览', 'papertok-desktop.json'),
      path.join(app.getPath('appData'), 'ariadne', 'papertok-desktop.json'),
    ].find((file) => file !== preferencesFile && fs.existsSync(file));
    if (legacyPrefs) {
      try {
        fs.mkdirSync(path.dirname(preferencesFile), { recursive: true });
        fs.copyFileSync(legacyPrefs, preferencesFile);
      } catch (error) { console.error('[settings] unable to migrate legacy preferences', error.message); }
    }
  }
  desktopPreferences = readDesktopPreferences();
  const dataDir = process.env.ARIADNE_DATA || process.env.PAPERTOK_DATA || desktopPreferences.dataDir || path.join(process.cwd(), 'data');
  await core.init(dataDir);
  if (await safeStorage.isAsyncEncryptionAvailable()) {
    const decryptedKeys = {};
    const reencrypt = [];
    let legacyKey = '';
    if (desktopPreferences.encryptedApiKeys && typeof desktopPreferences.encryptedApiKeys === 'object') {
      for (const [profileId, encrypted] of Object.entries(desktopPreferences.encryptedApiKeys)) {
        try {
          const decrypted = await safeStorage.decryptStringAsync(Buffer.from(String(encrypted || ''), 'base64'));
          decryptedKeys[profileId] = decrypted.result;
          if (decrypted.shouldReEncrypt) reencrypt.push({ key: decrypted.result, profileId });
        } catch (error) { console.error('[settings] unable to decrypt research API key', error.message); }
      }
    }
    if (desktopPreferences.encryptedApiKey) {
      try {
        const decrypted = await safeStorage.decryptStringAsync(Buffer.from(String(desktopPreferences.encryptedApiKey), 'base64'));
        legacyKey = decrypted.result;
        if (decrypted.shouldReEncrypt) reencrypt.push({ key: legacyKey, profileId: 'default' });
      } catch (error) { console.error('[settings] unable to decrypt legacy research API key', error.message); }
    }
    if (Object.keys(decryptedKeys).length || legacyKey) core.setResearchApiKeys(decryptedKeys, legacyKey);
    if (reencrypt.length) {
      try { await applyKeyWrites(reencrypt); }
      catch (error) { console.error('[settings] unable to re-encrypt research API keys', error.message); }
    }
  }
  ipcMain.handle('core', (_event, method, args) => core.dispatch(method, args));
  ipcMain.handle('save-research-api-key', (_event, value) => runWithKeyWrites((capture) => core.setResearchApiKey(value, capture), value));
  ipcMain.handle('save-research-config', (_event, value) => runWithKeyWrites((capture) => core.setResearchSettings(value || {}, capture), value?.apiKey));
  ipcMain.handle('save-research-model', (_event, value) => runWithKeyWrites((capture) => core.saveResearchModel(value || {}, capture), value?.apiKey));
  ipcMain.handle('remove-research-model', (_event, id) => runWithKeyWrites((capture) => core.removeResearchModel(id, capture)));
  ipcMain.handle('pick-research-files', async () => {
    const res = await dialog.showOpenDialog(win || undefined, {
      title: '选择要引用的文件',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '文档、文本与代码', extensions: ['txt', 'md', 'markdown', 'pdf', 'tex', 'bib', 'csv', 'tsv', 'json', 'yaml', 'yml', 'html', 'xml', 'py', 'js', 'ts', 'c', 'cpp', 'java', 'go', 'rs', 'sh', 'sql', 'log'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    return res.canceled ? [] : res.filePaths.slice(0, 5);
  });
  ipcMain.handle('export-research-output', async (_event, payload = {}) => {
    const content = String(payload?.content || '');
    if (!content || content.length > 2_000_000) throw new Error('导出内容无效');
    const base = String(payload?.filename || 'research-output.md').replace(/[\\/:*?"<>|\r\n]+/g, '-').replace(/^\.+/, '').trim() || 'research-output.md';
    const defaultName = /\.md$/i.test(base) ? base : `${base}.md`;
    const res = await dialog.showSaveDialog(win || undefined, {
      title: '导出研究产出',
      defaultPath: path.join(app.getPath('downloads'), defaultName),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (res.canceled || !res.filePath) return null;
    const target = /\.md$/i.test(res.filePath) ? res.filePath : `${res.filePath}.md`;
    fs.writeFileSync(target, content, 'utf8');
    return { path: target };
  });
  ipcMain.handle('set-data-directory', (_event, directory) =>
    core.changeDataDirectory(directory, (dataDir) => saveDesktopPreferences({ ...desktopPreferences, dataDir })));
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
  ipcMain.handle('pick-data-directory', async () => {
    const current = core.getDataDirectory();
    const res = await dialog.showOpenDialog(win || undefined, {
      title: '选择 Ariadne 数据目录', defaultPath: current,
      properties: ['openDirectory', 'createDirectory'], buttonLabel: '选择此文件夹',
    });
    return res.canceled || !res.filePaths.length ? null : res.filePaths[0];
  });

  if (isSmoke) {
    const errors = [];
    win = new BrowserWindow({
      show: false,
      width: 1280, height: 880,
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.webContents.on('console-message', ({ level, message }) => { if (level === 'error') errors.push(message); });
    win.webContents.on('did-fail-load', (_e, code, desc) => { errors.push(`load_fail ${code} ${desc}`); });
    await win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
    await new Promise((r) => setTimeout(r, 1500));
    const info = await win.webContents.executeJavaScript('({ title: document.title, text: document.body.innerText.slice(0, 120) })');
    const navigation = await win.webContents.executeJavaScript(`(async () => {
      const openTab = async (label) => {
        [...document.querySelectorAll('.nav button')].find((button) => button.textContent.trim() === label).click();
        await new Promise(requestAnimationFrame);
      };
      await openTab('研究助手');
      const research = !!document.querySelector('.research-composer textarea')?.getClientRects().length
        && !!document.querySelector('.research-chat-list')?.getClientRects().length;
      await openTab('知识 Agent');
      const agent = !!document.querySelector('.agent-composer textarea')?.getClientRects().length
        && !!document.querySelector('.agent-sidebar')?.getClientRects().length;
      await openTab('设置');
      const model = !!document.querySelector('.settings-form input[type=password]')?.getClientRects().length;
      [...document.querySelectorAll('.settings-menu button')].find((button) => button.textContent === '数据存储').click();
      await new Promise(requestAnimationFrame);
      const storage = document.body.innerText.includes('PDF 下载目录');
      return { research, agent, model, storage };
    })()`);
    if (!Object.values(navigation).every(Boolean)) errors.push(`settings/research navigation: ${JSON.stringify(navigation)}`);
    info.navigation = navigation;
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
