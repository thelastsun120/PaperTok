// 本地预览服务器（无 Electron 时运行同一套前端与 core.js；Electron 打包前也用它调试）
// 用法：node server.js   → http://127.0.0.1:8790
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from './electron/core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(__dirname, 'dist');
const DATA = process.env.ARIADNE_DATA || process.env.PAPERTOK_DATA || path.join(process.cwd(), 'data');
const PORT = Number(process.env.PORT) || 8790;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

await core.init(DATA);
process.on('exit', () => core.flushCacheNow());

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST' && url.pathname === '/api/core') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { /* ignore */ }
      try {
        const args = body.args || [];
        const result = body.method === 'researchKeySet'
          ? core.setResearchApiKey(Array.isArray(args) ? args[0] : args)
          : await core.dispatch(body.method, args);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ result }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: String(err?.message || err) }));
      }
      return;
    }
    // 静态文件
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(DIST, rel));
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end(String(err?.message || err));
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`Ariadne preview: http://127.0.0.1:${PORT}  (data: ${DATA})`));
