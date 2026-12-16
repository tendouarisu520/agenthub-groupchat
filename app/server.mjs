// AgentHub 的本机服务。只监听 127.0.0.1；浏览器里的界面通过它调度各家 agent。
// 没有第三方依赖，只用 Node 自带的模块。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Store, DATA } from './lib/store.mjs';
import { Hub } from './lib/hub.mjs';
import { MIME as MEDIA_MIME, inside } from './lib/files.mjs';

const APP = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(APP, 'web');
const ARGS = new Set(process.argv.slice(2));
const WANT_PORT = parseInt(process.env.AGENTHUB_PORT || '8787', 10) || 8787;
const STATIC = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.css': ['app.css', 'text/css; charset=utf-8'], '/base.js': ['base.js', 'text/javascript; charset=utf-8'], '/ui.js': ['ui.js', 'text/javascript; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'] };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);

// ── 口令：只有从启动脚本打开的浏览器才拿得到。防止本机别的网页或程序借这个端口指挥 agent ──
fs.mkdirSync(DATA, { recursive: true });
const TOKEN_FILE = path.join(DATA, 'token.txt');
let TOKEN = '';
try { TOKEN = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch { /* 第一次启动 */ }
if (!/^[0-9a-f]{48}$/.test(TOKEN)) { TOKEN = crypto.randomBytes(24).toString('hex'); fs.writeFileSync(TOKEN_FILE, TOKEN); }
const sameToken = t => { const a = Buffer.from(String(t || '')), b = Buffer.from(TOKEN); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const cookieOf = req => { const m = /(?:^|;\s*)ahk=([0-9a-f]+)/.exec(req.headers.cookie || ''); return m ? m[1] : ''; };

// ── 已经有一个 Hub 在跑的话，直接打开它，不再起第二个（两个进程同时写一份数据会乱） ──
const LOCK = path.join(DATA, 'server.json');
function ping(port) {
  return new Promise(res => {
    const rq = http.get({ host: '127.0.0.1', port, path: '/api/ping', timeout: 1500 }, r => { let b = ''; r.on('data', c => { b += c; }); r.on('end', () => { try { res(JSON.parse(b).app === 'agenthub'); } catch { res(false); } }); });
    rq.on('error', () => res(false)); rq.on('timeout', () => { rq.destroy(); res(false); });
  });
}
function openBrowser(url) {
  if (ARGS.has('--no-open')) return;
  try { spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch (e) { log('没能自动打开浏览器：', e.message); }
}
try {
  const old = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
  if (old && old.port && await ping(old.port)) {
    log('AgentHub 已经在运行（端口 ' + old.port + '），直接打开它。');
    openBrowser('http://127.0.0.1:' + old.port + '/?k=' + TOKEN);
    process.exit(0);
  }
} catch { /* 没有在跑 */ }

const store = new Store();
const hub = new Hub(store);
if (process.env.AGENTHUB_TESTQUIT) hub.a_quit = () => { setTimeout(() => shutdown('自查脚本要求退出'), 30); };   // 只给自查脚本用：Windows 上没法给子进程发 Ctrl+C
let PORT = WANT_PORT;
const BOOT = crypto.randomBytes(6).toString('hex');

function send(res, code, body, type, extra) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(code, { 'Content-Type': type || 'text/plain; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...(extra || {}) });
  res.end(buf);
}
const json = (res, code, obj) => send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8');
const page = (title, text) => '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>AgentHub</title><body style="font-family:Segoe UI,Microsoft YaHei UI,sans-serif;background:#f1f4f9;color:#1a2233"><div style="max-width:560px;margin:16vh auto;padding:22px 26px;background:#fff;border:1px solid #e1e6ef;border-radius:12px;line-height:1.8"><b style="font-size:16px">' + title + '</b><br>' + text + '</div></body></html>';
function readBody(req, max = 2 * 1024 * 1024) {
  return new Promise((res, rej) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > max) { rej(new Error('内容太大')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => res(Buffer.concat(chunks).toString('utf8'))); req.on('error', rej);
  });
}
const MAXUP = 200 * 1024 * 1024;   // 拖进来 / 粘贴的单个文件上限；更大的请用「从本机选」，那样只记路径不复制
function safeName(n) {
  n = String(n || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^[.\s]+/, '').trim();
  if (n.length > 100) n = n.slice(0, 100 - path.extname(n).length) + path.extname(n).slice(0, 12);
  if (!n || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = 'file' + path.extname(n).slice(0, 12);
  return n;
}
// 把请求体直接写进文件（不整个读进内存），超过上限就中止并删掉
function saveBody(req, file, max) {
  return new Promise((res, rej) => {
    const ws = fs.createWriteStream(file, { flags: 'wx' }); let n = 0, done = false;
    const fail = e => { if (done) return; done = true; ws.destroy(); try { fs.rmSync(file, { force: true }); } catch { /* 留着也无妨 */ } rej(e); };
    req.on('data', c => { n += c.length; if (n > max) { req.unpipe(ws); fail(Object.assign(new Error('文件太大'), { tooBig: true })); req.resume(); } });
    req.on('error', fail); req.on('aborted', () => fail(new Error('上传中断了'))); ws.on('error', fail);
    ws.on('finish', () => { if (!done) { done = true; res(n); } });
    req.pipe(ws);
  });
}
function serveFile(req, res, file, type, saveAs) {
  let stat; try { stat = fs.statSync(file); } catch { return send(res, 404, '文件不在了'); }
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" };
  if (saveAs) head['Content-Disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(saveAs);
  if (range && (range[1] || range[2])) {
    let a = range[1] ? parseInt(range[1], 10) : Math.max(0, stat.size - parseInt(range[2], 10)), b = range[1] && range[2] ? parseInt(range[2], 10) : stat.size - 1;
    b = Math.min(b, stat.size - 1);
    if (!(a <= b)) { res.writeHead(416, { 'Content-Range': 'bytes */' + stat.size }); return res.end(); }
    res.writeHead(206, { ...head, 'Content-Range': 'bytes ' + a + '-' + b + '/' + stat.size, 'Content-Length': b - a + 1 });
    return fs.createReadStream(file, { start: a, end: b }).on('error', () => res.destroy()).pipe(res);
  }
  res.writeHead(200, { ...head, 'Content-Length': stat.size });
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    // 只认发给本机地址的请求（防止别的域名被解析到 127.0.0.1 后冒充）
    const host = String(req.headers.host || '');
    if (host !== '127.0.0.1:' + PORT && host !== 'localhost:' + PORT) return send(res, 403, 'forbidden');
    const u = new URL(req.url, 'http://' + host), p = u.pathname;
    if (p === '/api/ping') return json(res, 200, { app: 'agenthub' });
    // agent 调协作工具走这里：不认浏览器的凭证，只认 Hub 发给那个 agent 的口令
    if (p === '/api/tool') {
      const key = (/^Bearer ([0-9a-f]{48})$/.exec(req.headers.authorization || '') || [])[1];
      if (req.method !== 'POST' || !key || !hub.toolList(key)) return json(res, 403, { ok: false, error: '口令不对' });
      let body; try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { ok: false, error: '请求内容不对' }); }
      if (body && body.op === 'list') return json(res, 200, { ok: true, tools: hub.toolList(key) });
      if (body && body.op === 'call') { const r = await hub.toolCall(key, String(body.name || ''), body.args); return json(res, 200, { ok: true, text: r.text, isError: !!r.isError }); }
      return json(res, 400, { ok: false, error: '请求内容不对' });
    }
    const authed = sameToken(cookieOf(req));

    if (req.method === 'GET' && p === '/' && u.searchParams.has('k')) {
      if (!sameToken(u.searchParams.get('k'))) return send(res, 403, page('这个链接已经失效', '请重新双击 <code>启动 AgentHub.cmd</code>，它会打开正确的页面。'), 'text/html; charset=utf-8');
      u.searchParams.delete('k'); const rest = u.searchParams.toString();   // 口令不留在地址栏里；别的参数（比如 ?theme=）原样带过去
      res.writeHead(302, { Location: '/' + (rest ? '?' + rest : ''), 'Set-Cookie': 'ahk=' + TOKEN + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      return res.end();
    }
    if (req.method === 'GET' && STATIC[p]) {
      if (p === '/' && !authed) return send(res, 403, page('请从启动脚本打开', '为了安全，这个页面只接受从启动脚本打开的浏览器。<br>请双击 <code>启动 AgentHub.cmd</code>（Hub 已经在运行时，它只会帮你打开页面）。'), 'text/html; charset=utf-8');
      const [name, type] = STATIC[p];
      return send(res, 200, fs.readFileSync(path.join(WEB, name)), type, p === '/' ? { 'Content-Security-Policy': CSP, 'X-Frame-Options': 'DENY' } : {});
    }
    if (!p.startsWith('/api/')) return send(res, 404, 'not found');
    if (!authed) return json(res, 403, { ok: false, error: '没有权限。请从启动脚本打开页面。' });

    if (req.method === 'GET' && p === '/api/state') return json(res, 200, { ...hub.snapshotState(), seq: store.seq, boot: BOOT });
    if (req.method === 'GET' && p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 1500\n\ndata: ' + JSON.stringify({ o: 'hello', boot: BOOT }) + '\n\n');
      store.addClient(res);
      const hb = setInterval(() => { try { res.write(': hb\n\n'); } catch { /* 已断开 */ } }, 20000);
      res.on('close', () => clearInterval(hb));
      return;
    }
    if (req.method === 'GET' && p === '/api/media') {
      const room = store.state.rooms[u.searchParams.get('r')], o = room && room.outs.find(x => x.id === u.searchParams.get('o'));
      if (!o) return send(res, 404, '找不到这个产出');
      const ver = parseInt(u.searchParams.get('v'), 10) || o.ver, ext = path.extname(o.path).toLowerCase();
      const h = ver === o.ver ? o : o.hist.find(x => x.ver === ver);
      let file = h && h.file ? path.join(DATA, 'outs', room.id, path.basename(h.file)) : null;
      if ((!file || !fs.existsSync(file)) && ver === o.ver) file = hub.outSrc(room, o); // 没留副本的，直接读工作目录里的原文件
      if (!file || !MEDIA_MIME[ext]) return send(res, 404, '这个版本的文件没有留存');
      return serveFile(req, res, file, MEDIA_MIME[ext]);
    }
    // 附件：拖进来 / 粘贴的文件存到 Hub 的数据目录；读取时只认登记过的那几个文件
    if (p === '/api/upload') {
      const room = store.state.rooms[u.searchParams.get('r')];
      if (!room) return json(res, 404, { ok: false, error: '找不到这个房间' });
      if (req.method === 'GET') {
        const up = (room.ups || []).find(x => x.id === u.searchParams.get('u'));
        if (!up || !fs.existsSync(up.path)) return send(res, 404, '附件不在了');
        const mime = MEDIA_MIME[path.extname(up.path).toLowerCase()];
        return serveFile(req, res, up.path, mime || 'application/octet-stream', mime ? null : up.name);
      }
      if (req.method !== 'POST') return json(res, 405, { ok: false, error: '不支持这种请求' });
      const origin = req.headers.origin;
      if (origin && origin !== 'http://127.0.0.1:' + PORT && origin !== 'http://localhost:' + PORT) return json(res, 403, { ok: false, error: '来源不对' });
      if (!/^application\/octet-stream\b/i.test(req.headers['content-type'] || '')) return json(res, 415, { ok: false, error: '只接受文件内容' });
      const big = { ok: false, error: '文件太大（上限 ' + Math.round(MAXUP / 1048576) + ' MB）。大文件请点回形针从本机选，那样只把路径交给 agent，不复制' };
      // 太大的：不收内容，答复完就断开这条连接（页面那边发之前也会先量一下大小，正常走不到这里）
      if (parseInt(req.headers['content-length'], 10) > MAXUP) { res.setHeader('Connection', 'close'); res.on('finish', () => req.destroy()); return json(res, 413, big); }
      const name = safeName(u.searchParams.get('name')), dir = hub.upDir(room);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, Date.now().toString(36) + crypto.randomBytes(3).toString('hex') + '-' + name);
      try { const n = await saveBody(req, file, MAXUP); if (!n) { fs.rmSync(file, { force: true }); return json(res, 400, { ok: false, error: '这个文件是空的' }); } }
      catch (e) { res.setHeader('Connection', 'close'); res.on('finish', () => req.destroy()); return json(res, e.tooBig ? 413 : 400, e.tooBig ? big : { ok: false, error: String(e.message || e) }); }
      if (!store.state.rooms[room.id]) { fs.rmSync(file, { force: true }); return json(res, 404, { ok: false, error: '房间已经不在了' }); }
      return json(res, 200, { ok: true, up: hub.addUp(room, { name, file, own: true }) });
    }
    if (req.method === 'POST' && p === '/api/act') {
      // 只接受本页面自己发来的 JSON 请求
      const origin = req.headers.origin;
      if (origin && origin !== 'http://127.0.0.1:' + PORT && origin !== 'http://localhost:' + PORT) return json(res, 403, { ok: false, error: '来源不对' });
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return json(res, 415, { ok: false, error: '只接受 JSON' });
      let body; try { body = JSON.parse(await readBody(req)); } catch (e) { return json(res, 400, { ok: false, error: '请求内容不对' }); }
      if (!body || typeof body.a !== 'string' || !/^[a-zA-Z]+$/.test(body.a)) return json(res, 400, { ok: false, error: '请求内容不对' });
      try { return json(res, 200, { ok: true, ...(await hub.act(body.a, body.p || {})) }); }
      catch (e) { return json(res, 200, { ok: false, error: String(e && e.message || e) }); }
    }
    return json(res, 404, { ok: false, error: 'not found' });
  } catch (e) {
    console.error('[server]', e);
    try { json(res, 500, { ok: false, error: '服务出错：' + String(e && e.message || e) }); } catch { /* 响应已经发出 */ }
  }
});

function listen(port, tries) {
  return new Promise((res, rej) => {
    const onErr = e => { server.off('listening', onOk); if (e.code === 'EADDRINUSE' && tries > 0) res(listen(port + 1, tries - 1)); else rej(e); };
    const onOk = () => { server.off('error', onErr); res(port); };
    server.once('error', onErr); server.once('listening', onOk);
    server.listen(port, '127.0.0.1');
  });
}

let closing = false;
function shutdown(why) {
  if (closing) return; closing = true;
  log('正在退出' + (why ? '（' + why + '）' : '') + '，先让各个 agent 停下…');
  try { hub.shutdown(); } catch (e) { console.error(e); }
  try { fs.unlinkSync(LOCK); } catch { /* 没有也没关系 */ }
  setTimeout(() => process.exit(0), 600);
}
process.on('SIGINT', () => shutdown('收到停止信号'));
process.on('SIGTERM', () => shutdown('收到停止信号'));
process.on('SIGHUP', () => shutdown('窗口被关闭'));
process.on('uncaughtException', e => { console.error('[未处理的错误]', e); });
process.on('unhandledRejection', e => { console.error('[未处理的错误]', e); });

PORT = await listen(WANT_PORT, 20);
fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, port: PORT, boot: BOOT }));
hub.url = 'http://127.0.0.1:' + PORT;
await hub.init();
const url = 'http://127.0.0.1:' + PORT + '/';
log('AgentHub 已启动：' + url);
log('数据保存在 ' + DATA);
log('这个窗口开着，Hub 就在运行；关掉它（或按 Ctrl+C）就停止，正在干活的 agent 会一起停下。');
openBrowser(url + '?k=' + TOKEN);
