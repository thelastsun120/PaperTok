// 网络分层诊断：判断 arXiv 更新失败发生在 DNS / TCP / TLS / 代理隧道 / 响应生成 / 正文传输 哪一层
// 用法：npm run diag:net            （快速：每条线路测 1 篇，约 10–40 秒）
//       npm run diag:net -- --full  （追加 100 篇热门池请求，验证服务端慢响应，可能 60 秒以上）
//       npm run diag:net -- --stress（直连连续 5 次建连稳定性测试）
import { execFileSync } from 'node:child_process';
import dns from 'node:dns/promises';
import net from 'node:net';
import http from 'node:http';
import tls from 'node:tls';
import { performance } from 'node:perf_hooks';

const HOST = 'export.arxiv.org';
const API = `https://${HOST}/api/query`;
const SMALL = `${API}?search_query=${encodeURIComponent('cat:cs.AI')}&start=0&max_results=1`;
const BIG = `${API}?search_query=${encodeURIComponent('cat:cs.AI OR cat:cs.CL OR cat:cs.CV OR cat:cs.LG OR cat:cs.RO')}&start=0&max_results=100&sortBy=submittedDate&sortOrder=descending`;
const args = new Set(process.argv.slice(2));
const FULL = args.has('--full');
const STRESS = args.has('--stress');
const now = () => performance.now();
const ms = (t) => Math.round(now() - t);
const mask = (s) => String(s || '').replace(/\/\/[^@/]+@/, '//***@');

function readWindowsSystemProxy() {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], { encoding: 'utf8', timeout: 4000 });
    const enable = /ProxyEnable\s+REG_DWORD\s+0x1/i.test(out);
    const server = (out.match(/ProxyServer\s+REG_SZ\s+(.+)/i) || [])[1]?.trim() || '';
    const pac = (out.match(/AutoConfigURL\s+REG_SZ\s+(.+)/i) || [])[1]?.trim() || '';
    if (!enable && !pac) return { enable: false, server: '', pac: '' };
    // ProxyServer 可能是 "http=127.0.0.1:7890;https=127.0.0.1:7890" 或 "127.0.0.1:7890"
    let url = '';
    if (enable && server) {
      const m = server.match(/(?:https?=)?([^;]+)/i);
      const hostPort = (server.match(/https?=([^;]+)/i) || [])[1] || m?.[1] || server;
      url = `http://${hostPort.replace(/^https?:\/\//, '').replace(/\/$/, '')}`;
    }
    return { enable, server, pac, url };
  } catch (e) {
    return { error: e.code === 'EPERM' || /blocked|blacklist/i.test(String(e.message)) ? 'reg.exe 被安全策略拦截，忽略' : String(e.message || e) };
  }
}

const env = {
  httpsProxy: process.env.HTTPS_PROXY || process.env.https_proxy || '',
  httpProxy: process.env.HTTP_PROXY || process.env.http_proxy || '',
  noProxy: process.env.NO_PROXY || process.env.no_proxy || '',
};
const sys = readWindowsSystemProxy();

console.log('================ PaperTok 网络诊断 ================');
console.log(`平台: ${process.platform} | 目标: ${HOST}:443`);
console.log(`环境变量代理: HTTPS_PROXY=${env.httpsProxy ? mask(env.httpsProxy) : '(未设置)'} HTTP_PROXY=${env.httpProxy ? mask(env.httpProxy) : '(未设置)'} NO_PROXY=${env.noProxy || '(未设置)'}`);
if (sys) {
  if (sys.error) console.log(`Windows 系统代理: 读取失败（${sys.error}）`);
  else console.log(`Windows 系统代理: ${sys.enable ? `已启用 ${sys.server || '(空)'}` : '未启用'}${sys.pac ? ` | PAC=${sys.pac}` : ''}`);
}

// 1) DNS
let t = now();
let dnsOk = false;
try {
  const a = await dns.resolve4(HOST);
  let aaaa = [];
  try { aaaa = await dns.resolve6(HOST); } catch { /* 无 AAAA */ }
  dnsOk = a.length > 0;
  console.log(`\n[1] DNS 解析: ${dnsOk ? 'OK' : 'FAIL'}  ${a.join(', ')}${aaaa.length ? ` | AAAA ${aaaa.join(', ')}` : ' | 无 AAAA'}  (${ms(t)}ms)`);
} catch (e) {
  console.log(`\n[1] DNS 解析: FAIL ${e.code || ''} ${e.message} (${ms(t)}ms)`);
}

// 2) 候选线路（系统代理 → 环境代理 → 直连）
const candidates = [];
const pushRoute = (label, proxy) => {
  if (proxy && candidates.some((c) => c.proxy === proxy)) return;
  candidates.push({ label, proxy });
};
if (sys?.url) pushRoute('Windows 系统代理', sys.url);
if (env.httpsProxy) pushRoute('环境变量代理', env.httpsProxy);
else if (env.httpProxy) pushRoute('环境变量代理', env.httpProxy);
candidates.push({ label: '直连', proxy: '' });

function tcpTest(host, port, timeout = 8000) {
  return new Promise((resolve) => {
    const t0 = now();
    const s = net.connect({ host, port });
    const done = (ok, err) => { try { s.destroy(); } catch { /* ignore */ } resolve({ ok, ms: ms(t0), err }); };
    s.setTimeout(timeout, () => done(false, `TCP 建连超时 ${timeout}ms`));
    s.on('connect', () => done(true));
    s.on('error', (e) => done(false, `${e.code || ''} ${e.message}`.trim()));
  });
}

// 3) 逐线路测试
const undici = await import('undici');
let okCount = 0;
console.log('\n[2] 线路测试（小请求 max_results=1）：');
for (const c of candidates) {
  let u = null;
  if (c.proxy) { try { u = new URL(c.proxy); } catch { u = null; } }
  const targetHost = u ? u.hostname : HOST;
  const targetPort = u ? Number(u.port) || (u.protocol === 'https:' ? 443 : 80) : 443;
  const tcp = await tcpTest(targetHost, targetPort);
  const layer = c.proxy ? '代理端口' : '出口';
  console.log(`\n  ● ${c.label}${c.proxy ? ` (${mask(c.proxy)})` : ''}`);
  console.log(`    TCP ${layer} ${targetHost}:${targetPort} → ${tcp.ok ? `OK ${tcp.ms}ms` : `FAIL ${ms(tcp.ms)}ms（${tcp.err}）`}`);
  if (!tcp.ok) {
    console.log('    结论：TCP 建连层失败（DNS/防火墙/代理未启动/线路被阻断）');
    continue;
  }
  if (!dnsOk && !c.proxy) continue;
  const t0 = now();
  try {
    const agent = c.proxy
      ? new undici.ProxyAgent({ uri: c.proxy, connect: { timeout: 15000 } })
      : new undici.Agent({ connect: { timeout: 15000 } });
    const res = await undici.fetch(SMALL, { dispatcher: agent, headers: { 'User-Agent': 'PaperTok/0.1 net-diag', Accept: '*/*' }, signal: AbortSignal.timeout(45000) });
    const tHead = ms(t0);
    const text = await res.text();
    const tBody = ms(t0);
    if (res.status === 200) okCount += 1;
    console.log(`    HTTPS → HTTP ${res.status} | 响应头 ${tHead}ms | 正文 ${tBody}ms | ${text.length} bytes`);
    console.log(`    结论：${res.status === 200 ? (tBody > 20000 ? '可用但响应很慢（arXiv 服务端生成慢）' : '可用') : `HTTP ${res.status}（服务端/代理返回错误）`}`);
    await agent.close().catch(() => {});
  } catch (e) {
    const code = e.code || e.cause?.code || '';
    console.log(`    HTTPS → FAIL ${ms(t0)}ms  code=${code || '-'}  ${e.cause?.message || e.message}`);
    let why = '网络层异常';
    if (/CONNECT_TIMEOUT|ETIMEDOUT/.test(code) || /Connect Timeout/i.test(String(e.cause?.message || ''))) why = 'TLS/代理隧道握手或 TCP 建连超时（undici 建连超时 15s）';
    else if (/ECONNREFUSED/.test(code)) why = '代理端口拒绝连接（代理软件未启动/端口不对）';
    else if (/ECONNRESET|SOCKET/.test(code)) why = '连接被重置（线路被中断）';
    else if (/HEADERS_TIMEOUT|BODY_TIMEOUT/.test(code) || /aborted|timeout/i.test(e.message)) why = '已建连但等待响应超时（arXiv 服务端过慢）';
    else if (/ENOTFOUND/.test(code)) why = '域名解析失败';
    console.log(`    结论：${why}`);
  }
}

// 4) 可选：直连建连稳定性
if (STRESS) {
  console.log('\n[3] 直连建连稳定性（连续 5 次 fetch，max_results=1）：');
  const agent = new undici.Agent({ connect: { timeout: 15000 } });
  let ok = 0;
  for (let i = 1; i <= 5; i++) {
    const t0 = now();
    try {
      const res = await undici.fetch(SMALL, { dispatcher: agent, headers: { 'User-Agent': 'PaperTok/0.1 net-diag' }, signal: AbortSignal.timeout(30000) });
      await res.text();
      if (res.status === 200) ok += 1;
      console.log(`  #${i} OK ${ms(t0)}ms status=${res.status}`);
    } catch (e) {
      console.log(`  #${i} FAIL ${ms(t0)}ms code=${e.code || e.cause?.code || ''} ${e.cause?.message || e.message}`);
    }
  }
  console.log(`  直连成功率: ${ok}/5`);
  await agent.close().catch(() => {});
}

// 5) 可选：100 篇热门池（更新实际使用的请求）
if (FULL) {
  console.log('\n[4] 100 篇热门池请求（各可用线路，超时 150s）：');
  for (const c of candidates) {
    const t0 = now();
    let agent = null;
    try {
      agent = c.proxy ? new undici.ProxyAgent({ uri: c.proxy, connect: { timeout: 15000 } }) : new undici.Agent({ connect: { timeout: 15000 } });
      const res = await undici.fetch(BIG, { dispatcher: agent, headers: { 'User-Agent': 'PaperTok/0.1 net-diag' }, signal: AbortSignal.timeout(150000) });
      const tHead = ms(t0);
      const text = await res.text();
      const entries = (text.match(/<entry>/g) || []).length;
      console.log(`  ${c.label}: HTTP ${res.status} | 响应头 ${tHead}ms | 正文 ${ms(t0)}ms | entries=${entries} | ${text.length} bytes`);
    } catch (e) {
      console.log(`  ${c.label}: FAIL ${ms(t0)}ms code=${e.code || e.cause?.code || ''} ${e.cause?.message || e.message}`);
    } finally {
      if (agent) await agent.close().catch(() => {});
    }
  }
}

// 6) 总结
console.log('\n================ 诊断结论 ================');
if (!dnsOk) console.log('❌ 问题在 DNS：无法解析 export.arxiv.org，请检查 DNS/代理规则（可尝试 223.5.5.5 / 8.8.8.8）');
else if (okCount === 0) console.log('❌ 所有线路都无法访问 arXiv：问题在 TCP/TLS 建连或代理（请确认代理软件已启动、系统代理端口正确；Electron 已自动读取系统代理，重启应用生效）');
else console.log(`✅ 有 ${okCount} 条线路可用。若应用仍失败，多为该线路偶发建连超时或 100 条响应超过超时；应用会按 系统代理→环境代理→直连 自动切换并重试 4 次。`);
console.log('提示：Electron 桌面版已自动探测系统代理；命令行预览版（node server.js）只读取 HTTPS_PROXY / HTTP_PROXY 环境变量。');
process.exit(0);
