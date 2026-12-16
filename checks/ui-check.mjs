// 界面自查：起一个带假 agent 的 Hub（不花钱），用无界面的 Edge 打开页面，把主要操作真的点一遍，只看文字和数字。
// Edge 用独立的临时配置目录启动，和你平时用的 Edge 互不相干；跑完只关掉这里启动的那一个，并删掉临时目录。
// 用法：node ui-check.mjs [-v] [--shots]     --shots 会在临时目录旁边留 3 张截图供人工看一眼
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = process.env.AGENTHUB_APP || path.join(HERE, '..', 'app');
const ROOT = process.env.AGENTHUB_TMP || os.tmpdir();
const TMP = fs.mkdtempSync(path.join(ROOT, 'agenthub-ui-'));
const DATA = path.join(TMP, 'data'), WORK = path.join(TMP, 'work');
fs.mkdirSync(WORK, { recursive: true });
const EDGE = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find(p => fs.existsSync(p));
const PORT = 8932, DBG = 9339, BASE = 'http://127.0.0.1:' + PORT, V = process.argv.includes('-v'), SHOTS = process.argv.includes('--shots');
const checks = []; let fatal = null;
const ok = (name, cond, info) => { checks.push({ name, ok: !!cond, info }); if (V || !cond) console.log((cond ? '  通过 ' : '  失败 ') + name + (cond || info === undefined ? '' : '  → ' + JSON.stringify(info))); return !!cond; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(f, ms = 15000, what = '') { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await f(); if (v) return v; } catch { /* 再试 */ } await sleep(80); } throw new Error('等不到：' + what + '（' + ms + ' ms）'); }
const get = (port, p, headers = {}) => new Promise((res, rej) => { const rq = http.get({ host: '127.0.0.1', port, path: p, headers }, r => { let b = ''; r.setEncoding('utf8'); r.on('data', c => { b += c; }); r.on('end', () => res({ status: r.statusCode, headers: r.headers, body: b })); }); rq.on('error', rej); });

let srv = null, srvOut = '';
function startServer() {
  srv = spawn(process.execPath, ['server.mjs', '--no-open'], { cwd: APP, env: { ...process.env, AGENTHUB_DATA: DATA, AGENTHUB_PORT: String(PORT), AGENTHUB_FAKE: path.join(HERE, 'fake-driver.mjs'), AGENTHUB_FAKE_ONLY: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  srv.stdout.on('data', d => { srvOut += d; }); srv.stderr.on('data', d => { srvOut += d; });
}
async function stopServer() { if (!srv) return; const p = srv; srv = null; p.kill(); await new Promise(r => { p.on('exit', r); setTimeout(r, 3000); }); }
const serverUp = () => until(async () => (await get(PORT, '/api/ping')).status === 200, 20000, '服务启动');

// ── 用调试协议遥控这一个无界面浏览器 ──
let edge = null, ws = null, mid = 0; const waiting = new Map(), pageErrs = [];
const cdp = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; waiting.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
async function ev(expr) {
  const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error('页面里出错：' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
  return r.result.value;
}
const page = (fn, ...args) => ev('(' + fn.toString() + ')(' + args.map(a => JSON.stringify(a)).join(',') + ')');
async function shot(name) { if (!SHOTS) return; const r = await cdp('Page.captureScreenshot', { format: 'png' }); const dir = path.join(ROOT, 'shots'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(r.data, 'base64')); }

// 装进页面里的小工具（每次打开或刷新页面后装一次）
function helpers() {
  if (window.__t) return true;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const q = s => document.querySelector(s), qa = s => Array.from(document.querySelectorAll(s));
  const el = s => { const e = typeof s === 'string' ? q(s) : s; if (!e) throw new Error('页面上找不到：' + s); return e; };
  const until = async (f, ms) => { const t0 = Date.now(); for (;;) { let v = false; try { v = f(); } catch (e) { v = false; } if (v) return v; if (Date.now() - t0 > (ms || 10000)) return false; await wait(40); } };
  window.__t = {
    wait, q, qa, el, until,
    click: s => { el(s).click(); },
    fill: (s, v) => { const e = el(s); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); },
    pick: (s, v) => { const e = el(s); if (e.type === 'checkbox') e.checked = v; else e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); },
    key: (s, key) => { el(s).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); },
    send: t => { const e = el('#inp'); e.value = t; e.dispatchEvent(new Event('input', { bubbles: true })); el('[data-act=send]').click(); },
    txt: s => { const e = typeof s === 'string' ? q(s) : s; return e ? e.innerText.replace(/\s+/g, ' ').trim() : ''; },
    idle: async () => { const v = await until(() => cur() && Object.keys(cur().busy).length === 0 && !q('#stream .cur'), 20000); await wait(150); return v; },   // 多等一下：界面是攒一小会儿再重画的
    toasts: () => qa('#toasts .toast').map(e => e.textContent),
    rows: n => qa('#stream > *').slice(-n).map(e => e.className.split(' ')[0] + (e.querySelector('.toolc') ? '[工具]' : '') + (e.querySelector('.bd') && e.querySelector('.bd').innerText.trim() ? '[文字]' : '') + (e.querySelector('.card.apv') ? '[卡片]' : '') + (e.querySelector('.card.cmp') ? '[对比]' : '')),
    last: sel => { const a = qa('#stream ' + sel); return a[a.length - 1] || null; }
  };
  return true;
}
async function openPage(url) {
  await cdp('Page.navigate', { url });
  await until(async () => await ev('document.readyState === "complete" && typeof st !== "undefined" && st.loaded === true && !st.env.detecting'), 30000, '页面加载完成');
  await sleep(200);   // 界面是攒一小会儿再重画的
  await page(helpers);
}

try {
  if (!EDGE) throw new Error('没找到 Edge');
  startServer(); await serverUp();
  const TOKEN = fs.readFileSync(path.join(DATA, 'token.txt'), 'utf8').trim();
  edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--user-data-dir=' + path.join(TMP, 'edge'), '--remote-debugging-port=' + DBG, '--window-size=1440,900', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const target = await until(async () => JSON.parse((await get(DBG, '/json/list')).body).find(t => t.type === 'page'), 20000, '浏览器启动');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('连不上浏览器的调试口'))); });
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.id) { const p = waiting.get(m.id); if (p) { waiting.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); } return; }
    if (m.method === 'Runtime.exceptionThrown') pageErrs.push('异常 ' + ((m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description) || m.params.exceptionDetails.text));
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') pageErrs.push('console.error ' + m.params.args.map(a => a.value || a.description || '').join(' '));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') pageErrs.push('日志 ' + m.params.entry.text + ' ' + (m.params.entry.url || ''));
  });
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Log.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  console.log('一、打开页面');
  const noKey = await get(PORT, '/', {});
  ok('不带口令直接访问被拦下', noKey.status === 403 && /请从启动脚本打开/.test(noKey.body));
  await openPage(BASE + '/?k=' + TOKEN);
  let v = await page(() => ({ search: location.search, title: document.title, room: __t.txt('#rhead h1'), rooms: __t.qa('#left .room').length, roster: __t.txt('#left .lscroll'), dis: __t.qa('#modes .mode.dis').map(e => e.dataset.mode), modes: __t.qa('#modes .mode').map(e => e.dataset.mode), on: __t.qa('#modes .mode.on').map(e => e.dataset.mode),
    ph: __t.q('#inp').placeholder, conn: __t.q('#conn').hidden, rp: !document.body.classList.contains('rp-closed'), pane: __t.txt('#right .pane'), accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(), boot: !!__t.q('.boot'), cookie: document.cookie }));
  ok('地址栏里不留口令，脚本也读不到通行凭证', v.search === '' && v.cookie === '', v);
  ok('首屏：试用房间、名册、输入区都画出来了', v.room === '试用房间' && v.rooms === 1 && /agent 名册 · 可用 3/.test(v.roster) && /假 agent 甲/.test(v.roster) && !v.boot && v.conn === true, v);
  ok('五种协作方式都能选，默认是「对话」', v.dis.length === 0 && v.modes.join() === 'chat,all,review,disc,lead' && v.on.join() === 'chat', v.modes);
  ok('右侧面板默认打开，空房间有提示', v.rp && /房间里还没有 agent/.test(v.pane), v.pane.slice(0, 80));
  ok('默认主题生效', v.accent === '#3667f6', v.accent);
  v = await page(async () => {
    __t.click('[data-act=toggleOff]'); await __t.wait(50); const t = __t.txt('#left .lscroll'), toast = [];
    for (const md of ['review', 'disc', 'lead']) { __t.click('.mode[data-mode=' + md + ']'); await __t.wait(30); __t.send('空房间里试一下'); await __t.wait(60); toast.push(__t.toasts().slice(-1)[0]); }
    const open = !!__t.q('#layer .modal'), kept = __t.q('#inp').value; __t.fill('#inp', ''); __t.click('.mode[data-mode=chat]'); await __t.wait(30);
    return { t, toast, open, kept };
  });
  ok('没接入的 agent 可以展开看到', /Claude Code/.test(v.t) && /未安装/.test(v.t), v.t.slice(-200));
  ok('房间里不够两个 agent 时，三种协作都给出提示，写的话不丢', v.toast.length === 3 && v.toast.every(t => /至少要两个可用的 agent/.test(t)) && !v.open && v.kept === '空房间里试一下', v);

  console.log('二、新建房间');
  v = await page(async (WORK) => {
    const o = {}; __t.click('[data-act=newRoom]'); await __t.wait(60);
    o.title = __t.txt('#layer .mh'); o.boxes = __t.qa('[data-chg=nrMem]').map(e => e.dataset.id + ':' + e.checked);
    __t.pick('[data-chg=nrMem][data-id=fake3]', false);
    __t.click('[data-act=nrCreate]'); await __t.wait(60); o.t1 = __t.toasts().slice(-1)[0];
    __t.fill('[data-inp=dlg][data-k=name]', '界面自查'); __t.click('[data-act=nrCreate]'); await __t.wait(60); o.t2 = __t.toasts().slice(-1)[0];
    __t.fill('[data-inp=dlg][data-k=dir]', WORK + '\\nope'); __t.click('[data-act=nrCreate]'); await __t.until(() => __t.toasts().some(t => /不存在/.test(t)), 4000); o.t3 = __t.toasts().slice(-1)[0]; o.stillOpen = !!__t.q('#layer .modal'); o.name = __t.q('[data-inp=dlg][data-k=name]').value;
    await __t.until(() => !__t.q('[data-act=nrCreate]').disabled, 3000);
    __t.fill('[data-inp=dlg][data-k=dir]', WORK); __t.click('[data-act=nrCreate]');
    o.made = await __t.until(() => !__t.q('#layer .modal') && __t.txt('#rhead h1') === '界面自查', 6000);
    o.rooms = __t.qa('#left .room').length; o.on = __t.txt('#left .room.on .nm'); o.sys = __t.txt('#stream'); o.members = cur().members.join(); o.stack = __t.qa('#rhead .stack .av').length;
    return o;
  }, WORK);
  ok('新建房间弹窗：默认勾上可用的 agent', v.title.startsWith('新建房间') && v.boxes.join() === 'fake1:true,fake2:true,fake3:true', v.boxes);
  ok('缺名字、缺目录、目录不存在都有提示，填过的内容不丢', /起个名字/.test(v.t1) && /工作目录/.test(v.t2) && /不存在/.test(v.t3) && v.stillOpen && v.name === '界面自查', [v.t1, v.t2, v.t3]);
  ok('建好后自动进入新房间', v.made && v.rooms === 2 && v.on === '界面自查' && /房间建好了/.test(v.sys) && v.members === 'fake1,fake2' && v.stack === 2, v);

  console.log('三、点名、流式、排版');
  v = await page(async () => {
    const o = {}; __t.send('@alpha 你好，**介绍**一下'); o.cleared = __t.q('#inp').value === '';
    await __t.until(() => __t.last('.m:not(.me) .bd'), 5000); await __t.idle();
    const me = __t.last('.m.me'), a = __t.last('.m:not(.me)');
    o.me = { at: !!me.querySelector('.bd .at'), b: !!me.querySelector('.bd b'), txt: __t.txt(me.querySelector('.bd')) };
    o.a = { who: __t.txt(a.querySelector('.who')), b: !!a.querySelector('.bd b'), li: a.querySelectorAll('.bd ul li').length, code: !!a.querySelector('.bd code'), cur: !!a.querySelector('.bd.cur'), time: /^\d\d:\d\d$/.test(__t.txt(a.querySelector('.tm'))), style: a.getAttribute('style') };
    o.snip = __t.txt('#left .room.on .sn'); o.typing = __t.txt('#typing');
    return o;
  });
  ok('发出去后输入框清空，我的消息里 @ 和加粗都排好了', v.cleared && v.me.at && v.me.b && /@假 agent 甲/.test(v.me.txt), v.me);
  ok('agent 的回复：名字、时间、加粗、列表、行内代码', v.a.who === '假 agent 甲' && v.a.b && v.a.li === 2 && v.a.code && !v.a.cur && v.a.time && /--ac:#d2703c/.test(v.a.style), v.a);
  ok('左栏的房间摘要更新，干完活后状态栏清空', /假 agent 甲：/.test(v.snip) && v.typing === '', v);
  v = await page(async () => {
    const o = {}; __t.fill('#inp', '请 @'); await __t.wait(40);
    o.open = !__t.q('#atpop').hidden; o.items = __t.qa('#atpop .it').map(e => __t.txt(e));
    __t.key('#inp', 'ArrowDown'); await __t.wait(30); o.sel = __t.qa('#atpop .it').findIndex(e => e.classList.contains('on'));
    __t.key('#inp', 'Enter'); await __t.wait(30); o.val = __t.q('#inp').value; o.closed = __t.q('#atpop').hidden; o.msgs = cur().msgs.length;
    __t.fill('#inp', '@ga'); await __t.wait(30); o.none = __t.q('#atpop').hidden;
    __t.fill('#inp', ''); return o;
  });
  ok('输入 @ 弹出成员列表，上下键选、回车填入，不会误发', v.open && v.items.length === 3 && /所有人/.test(v.items[2]) && v.sel === 1 && v.val === '请 @beta ' && v.closed && v.none, v);

  console.log('四、审批卡片');
  v = await page(async () => {
    const o = {}; __t.send('@alpha #跑命令');
    o.card = await __t.until(() => __t.q('.card.apv [data-act=apv]'), 6000) ? 1 : 0; await __t.wait(120);
    o.btns = __t.qa('.card.apv [data-act=apv]').map(e => e.dataset.d); o.cmd = __t.txt('.card.apv .cmd'); o.why = __t.txt('.card.apv .ch small');
    o.title = document.title; o.badge = __t.txt('#left .room.on .badge'); o.typing = __t.txt('#typing'); o.status = __t.txt('#left .ag[data-id=fake1] .sn'); o.stop = !!__t.q('#typing [data-act=stop]');
    __t.click('.card.apv [data-act=apv][data-d=ok]'); await __t.idle(); await __t.wait(150);
    o.rows = __t.rows(3); o.chip = __t.txt(__t.last('.card.apv .cf')); o.tool = __t.txt(__t.qa('#stream .toolc .tl').slice(-1)[0]); o.title2 = document.title;
    const th = __t.qa('#stream .toolc .th').slice(-1)[0]; th.click(); await __t.wait(40); o.open = __t.qa('#stream .toolc').slice(-1)[0].classList.contains('open');
    o.lastTxt = __t.txt(__t.last('.m:not(.me) .bd'));
    return o;
  });
  ok('要跑命令时出现审批卡片，三个按钮', v.card && v.btns.join() === 'ok,always,no' && /echo hi/.test(v.cmd) && /跑命令先问/.test(v.why), v);
  ok('有事等你时：标签页标题、房间角标、状态栏、名册都有提示', /^\(1 件事等你\)/.test(v.title) && v.badge === '1' && /等你批准/.test(v.typing) && v.status === '等你处理' && v.stop, v);
  ok('允许后：卡片变成「已允许」，聊天流从上到下是 说话和工具 → 卡片 → 结果', /已允许这一次/.test(v.chip) && v.rows.join(' ') === 'm[工具][文字] m[卡片] m[文字]' && /✓/.test(v.tool) && v.lastTxt === '命令跑完了。' && v.title2 === 'AgentHub', v);
  ok('工具小结可以点开', v.open);
  v = await page(async () => {
    const o = {}; __t.send('@beta #跑命令'); await __t.until(() => __t.q('.card.apv [data-act=apv]'), 6000);
    __t.click('.card.apv [data-act=apv][data-d=no]'); await __t.idle(); await __t.wait(100);
    o.chip = __t.txt(__t.last('.card.apv .cf')); o.cls = __t.last('.card.apv').className; o.last = __t.txt(__t.last('.m:not(.me) .bd')); o.pend = __t.qa('[data-act=apv]').length;
    return o;
  });
  ok('拒绝后：卡片变成「已拒绝」，agent 说明没有执行', /已拒绝/.test(v.chip) && /no/.test(v.cls) && /拒绝了这条命令/.test(v.last) && v.pend === 0, v);

  console.log('五、提问卡片');
  v = await page(async () => {
    const o = {}; __t.send('@alpha #提问'); await __t.until(() => __t.q('[data-act=askPick]'), 6000); await __t.wait(80);
    o.opts = __t.qa('[data-act=askPick]').map(e => __t.txt(e)); o.descs = __t.qa('.askdesc').map(e => __t.txt(e)); o.free = !!__t.q('input[data-askfree]'); o.q = __t.txt(__t.last('.card.apv .cb'));
    __t.click('[data-act=askPick][data-k="0"]'); await __t.idle(); await __t.wait(100);
    o.chip = __t.txt(__t.last('.card.apv .cf')); o.last = __t.txt(__t.last('.m:not(.me) .bd')); o.rows = __t.rows(2);
    __t.send('@alpha 再 #提问'); await __t.until(() => __t.q('input[data-askfree]'), 6000); await __t.wait(80);
    __t.click('[data-act=askFree]'); await __t.wait(40); o.emptyToast = __t.toasts().slice(-1)[0];
    __t.fill('input[data-askfree]', '两种都留着'); __t.key('input[data-askfree]', 'Enter'); await __t.idle(); await __t.wait(100);
    o.chip2 = __t.txt(__t.last('.card.apv .cf')); o.last2 = __t.txt(__t.last('.m:not(.me) .bd'));
    return o;
  });
  ok('问题卡片：选项、每个选项的说明、自己写回答的输入框', v.opts.join() === 'JSON,二进制' && v.descs.length === 2 && /好读好改/.test(v.descs[0]) && v.free && /用哪种存档格式/.test(v.q), v);
  ok('点选项后 agent 接着干，卡片在前、回答在后', /你的回答：JSON/.test(v.chip) && /按你选的「JSON」来/.test(v.last) && v.rows.join(' ') === 'm[卡片] m[文字]', v);
  ok('自己写回答：空着有提示，回车发送', /先写下你的回答/.test(v.emptyToast) && /你的回答：两种都留着/.test(v.chip2) && /两种都留着/.test(v.last2), v);

  console.log('六、停止');
  v = await page(async () => {
    const o = {}; __t.send('@alpha #慢');
    o.streaming = !!(await __t.until(() => __t.q('#stream .bd.cur') && __t.txt('#stream .bd.cur').length > 20, 6000));
    o.typing = __t.txt('#typing'); const len1 = __t.txt('#stream .bd.cur').length; await __t.wait(300); o.grows = __t.txt('#stream .bd.cur').length > len1;
    __t.click('#typing [data-act=stop]'); await __t.idle(); await __t.wait(100);
    const a = __t.last('.m:not(.me)'); o.tag = __t.txt(a.querySelector('.hd')); o.typing2 = __t.txt('#typing'); o.len = __t.txt(a.querySelector('.bd')).length;
    return o;
  });
  ok('回答是一段一段流出来的，状态栏有「停止」', v.streaming && v.grows && /正在回答/.test(v.typing) && /停止/.test(v.typing), v);
  ok('点停止：这一轮停下并标上「已停止」', /已停止/.test(v.tag) && v.typing2 === '' && v.len < 1500, v);

  console.log('七、群发对比');
  v = await page(async () => {
    const o = {}; __t.click('.mode[data-mode=all]'); await __t.wait(40); o.mode = __t.qa('#modes .mode.on').map(e => e.dataset.mode).join(); o.hint = __t.txt('#hint'); o.ph = __t.q('#inp').placeholder;
    __t.send('存档用什么格式好？');
    o.card = !!(await __t.until(() => __t.q('.card.cmp'), 6000));
    o.done = !!(await __t.until(() => __t.qa('.card.cmp [data-act=cmpPick]').length === 2, 10000)); await __t.wait(100);
    o.cols = __t.qa('.card.cmp .col').map(e => ({ who: __t.txt(e.querySelector('.colh')), txt: __t.txt(e.querySelector('.ct')).slice(0, 30), li: e.querySelectorAll('.ct li').length }));
    o.modeAfter = __t.qa('#modes .mode.on').map(e => e.dataset.mode).join(); o.tag = __t.txt(__t.last('.m.me .hd'));
    __t.click('[data-act=cmpCross]'); o.cmt = !!(await __t.until(() => __t.qa('.card.cmp .cmt').length === 2, 10000)); await __t.idle();
    o.cmts = __t.qa('.card.cmp .cmt').map(e => __t.txt(e).slice(0, 24)); o.crossBtn = !!__t.q('[data-act=cmpCross]');
    st.tab = 'members'; renderRight(); __t.click('.card.cmp [data-act=cmpPick]'); await __t.until(() => __t.q('.card.cmp .col.pick'), 4000); await __t.wait(200);
    o.pick = __t.txt('.card.cmp .cf'); o.sys = __t.txt(__t.last('.sys')); o.dot = !!__t.q('.tab[data-tab=mail] .nd'); o.pickBtns = __t.qa('[data-act=cmpPick]').length;
    return o;
  });
  ok('切到群发对比：提示语跟着变', v.mode === 'all' && /并排对比/.test(v.hint) && v.ph === '要群发的问题', v);
  ok('两家各占一栏，流式写完；发完自动回到普通对话', v.card && v.done && v.cols.length === 2 && v.cols[0].who.startsWith('甲 假 agent 甲') && v.cols.every(c => /收到/.test(c.txt) && c.li === 2) && v.modeAfter === 'chat' && /群发给所有人/.test(v.tag), v);
  ok('互相点评：每栏下面出现另一家的点评，按钮用过就收起', v.cmt && /假 agent 乙 评/.test(v.cmts[0]) && /假 agent 甲 评/.test(v.cmts[1]) && !v.crossBtn, v.cmts);
  ok('采纳：卡片标出采纳了谁，留言板记一笔，信箱页签亮点', /已采纳 假 agent 甲 的方案/.test(v.pick) && /已采纳/.test(v.sys) && v.dot && v.pickBtns === 0, v);
  await shot('1-light');

  console.log('八、右侧面板');
  v = await page(async () => {
    const o = {};
    __t.click('.tab[data-tab=tasks]'); await __t.wait(40); o.empty = /还没有任务/.test(__t.txt('#right .pane'));
    __t.fill('#newTask', '整理一下目录'); __t.key('#newTask', 'Enter'); await __t.until(() => __t.q('#right .tk'), 4000);
    o.noStart = !__t.q('[data-act=taskStart]'); __t.pick('#right .tk select[data-chg=taskAssign]', 'fake2'); await __t.until(() => __t.q('[data-act=taskStart]'), 4000);
    __t.click('[data-act=taskStart]'); o.done = !!(await __t.until(() => cur().tasks[0] && cur().tasks[0].state === 'done' && /完成 · 1/.test(__t.txt('#right .pane')), 10000));
    __t.click('[data-act=kanban]'); await __t.wait(60); o.kb = __t.qa('#layer .kcol').map(e => __t.txt(e.querySelector('h4'))); __t.key('body', 'Escape'); await __t.wait(40); o.kbClosed = !__t.q('#layer .modal');
    __t.click('.tab[data-tab=outs]'); await __t.wait(60); o.files = __t.qa('#right .fr[data-act=diff]').map(e => __t.txt(e));
    __t.click('#right .fr[data-act=diff]'); await __t.until(() => __t.q('#layer .modal'), 4000); o.diffTitle = __t.txt('#layer .mh'); o.diffLines = __t.qa('#layer .diff > div').length; o.diffBody = __t.txt('#layer .mb').slice(0, 160);
    __t.click('[data-act=askRevert]'); await __t.wait(40); o.revert = __t.q('#inp').value; o.closed = !__t.q('#layer .modal'); __t.fill('#inp', '');
    __t.click('.tab[data-tab=mail]'); await __t.wait(40); const n0 = __t.qa('#right .ml').length; __t.fill('#newNote', '约定：提交前先跑测试'); __t.key('#newNote', 'Enter'); await __t.until(() => __t.qa('#right .ml').length === n0 + 1, 4000); o.notes = __t.qa('#right .ml').map(e => __t.txt(e)); o.later = /agent 之间的消息 · 0/.test(__t.txt('#right .pane')) && /文件认领 · 0/.test(__t.txt('#right .pane'));
    __t.click('.tab[data-tab=cost]'); await __t.wait(40); o.cost = __t.qa('#right .cr').map(e => __t.txt(e.querySelector('.rh'))); o.costd = __t.txt('#right .cr .costd'); o.budget = __t.q('#budget').value;
    __t.pick('#budget', '5000'); await __t.until(() => cur().budget === 5000, 4000); o.budget2 = cur().budget;
    __t.click('.tab[data-tab=members]'); await __t.wait(40); o.tree = __t.qa('#right .tr').length; o.kv = __t.txt(__t.qa('#right .note').pop());
    __t.click('#right [data-act=memMenu][data-id=fake1]'); await __t.wait(40); o.menu = __t.qa('#menuLayer .mi').map(e => __t.txt(e));
    __t.click('#menuLayer [data-act=leadToggle]'); await __t.until(() => cur().lead === 'fake1' && /总指挥/.test(__t.txt('#rhead')), 4000); o.lead = __t.txt('#rhead .meta'); o.menuClosed = !__t.q('#menuLayer .menu'); o.chip = /总指挥/.test(__t.txt('#right .tr'));
    return o;
  });
  ok('任务：回车添加、分配、开始、做完，看板能开能关', v.empty && v.noStart && v.done && v.kb.join('|') === '待办 0|进行中 0|等你 0|完成 1' && v.kbClosed, v);
  ok('产出：改过的文件列出来，点开能看逐行内容', v.files.some(f => /by_cmd_fake1\.txt/.test(f)) && /by_cmd_fake1\.txt/.test(v.diffTitle) && v.diffLines >= 2, { files: v.files, t: v.diffTitle, n: v.diffLines, b: v.diffBody });
  ok('「让它撤回」只是在输入框里替你写好一句话', /^@alpha 请撤回你对 `by_cmd_fake1\.txt` 的改动/.test(v.revert) && v.closed, v.revert);
  ok('信箱：留言板能加；下面有「agent 之间的消息」和「文件认领」两栏', v.notes.some(n => /提交前先跑测试/.test(n)) && v.notes.some(n => /采纳/.test(n)) && v.later, v.notes);
  ok('花费：每家一行，写明新输入、输出、缓存和轮数；上限可改', v.cost.length === 2 && /新输入 .* · 输出 .* · 另有缓存读取 .* · \d+ 轮/.test(v.costd) && v.budget === '3000' && v.budget2 === 5000, v);
  ok('成员：列表、房间设置摘要、菜单设总指挥', v.tree === 2 && /改文件自动放行/.test(v.kv) && v.menu.some(m => /设为总指挥/.test(m)) && v.menu.some(m => /假 agent 乙/.test(m)) && /总指挥：假 agent 甲/.test(v.lead) && v.menuClosed && v.chip, v);

  console.log('九、agent 形象与模型');
  v = await page(async () => {
    const o = {}; __t.click('#left .ag[data-id=fake1]'); await __t.until(() => __t.q('#layer .drawer'), 4000);
    o.head = __t.txt('#layer .agcard'); o.loaded = !!(await __t.until(() => __t.qa('[data-chg=agModel] option').length === 3, 6000)); o.models = __t.qa('[data-chg=agModel] option').map(e => e.textContent);
    __t.fill('[data-inp=agGlyph]', '阿'); await __t.wait(60); o.big = __t.txt('#agbig'); o.left = __t.txt('#left .ag[data-id=fake1] .av'); o.inStream = __t.txt(__t.qa('#stream .m:not(.me)').filter(e => /甲/.test(e.querySelector('.who').textContent)).slice(-1)[0].querySelector('.av'));
    __t.click('[data-act=agSet][data-k=shape][data-v=round]'); await __t.wait(60); o.round = __t.q('#agbig .av').classList.contains('round'); o.focusKept = !!__t.q('#layer .drawer');
    __t.click('[data-act=agSet][data-k=bubble][data-v=solid]'); await __t.wait(60); o.bubble = __t.q('#agprev .m').className;
    __t.pick('[data-chg=agModel]', 'fake-small'); await __t.until(() => A.fake1.model === 'fake-small', 4000); o.model = A.fake1.model; o.toast = __t.toasts().slice(-1)[0];
    await __t.wait(600); const s = await (await fetch('/api/state')).json(); o.saved = { glyph: s.agents.fake1.glyph, shape: s.agents.fake1.shape, bubble: s.agents.fake1.bubble, model: s.agents.fake1.model };
    __t.key('body', 'Escape'); await __t.wait(40); o.closed = !__t.q('#layer .drawer');
    __t.click('#left .ag[data-id=claude]'); await __t.until(() => __t.q('#layer .drawer'), 4000); o.off = __t.txt('#layer .mb'); o.offFoot = __t.txt('#layer .mf'); __t.click('[data-act=closeLayer]');
    return o;
  });
  ok('形象抽屉：能拿到可选模型', /假 agent 甲/.test(v.head) && /可以调起/.test(v.head) && v.loaded && v.models.join('|') === '跟随它自己的默认设置|假模型 · 小|假模型 · 大', v);
  ok('改头像字、形状、消息样式：预览、名册、聊天流一起变', v.big === '阿' && v.left === '阿' && v.inStream === '阿' && v.round && /b-solid/.test(v.bubble) && v.focusKept, v);
  ok('形象和模型存到了 Hub', v.saved.glyph === '阿' && v.saved.shape === 'round' && v.saved.bubble === 'solid' && v.saved.model === 'fake-small' && /已换模型/.test(v.toast), v.saved);
  ok('没装的 agent 点开能看到原因，没有「邀请」按钮', v.closed && /未安装/.test(v.off) && !/邀请进房间/.test(v.offFoot), v.off.slice(0, 120));

  v = await page(async () => {
    const o = {}; __t.click('#left .ag[data-id=fake1]'); await __t.until(() => __t.q('#layer .drawer'), 4000);
    const before = { glyph: A.fake1.glyph, color: A.fake1.color }; o.btn = __t.txt('[data-act=agSelf]');
    __t.click('[data-act=agSelf]'); await __t.wait(40); o.busy = __t.txt('[data-act=agSelf]'); o.off = __t.q('[data-act=agSelf]').disabled;
    await __t.until(() => A.fake1.glyph === '新' && st.dlg && !st.dlg.busy, 12000); await __t.wait(200);
    o.after = { glyph: A.fake1.glyph, color: A.fake1.color, shape: A.fake1.shape, tone: A.fake1.tone }; o.left = __t.txt('#left .ag[data-id=fake1] .av'); o.toast = __t.toasts().slice(-1)[0];
    o.msg = __t.txt(__t.last('.m:not(.me)')); o.undo = !!__t.q('[data-act=agUndo]');
    __t.click('[data-act=agUndo]'); await __t.until(() => A.fake1.glyph === before.glyph, 6000); await __t.wait(150); o.back = A.fake1.glyph === before.glyph && A.fake1.color === before.color; o.left2 = __t.txt('#left .ag[data-id=fake1] .av');
    __t.click('[data-act=closeLayer]'); await __t.wait(40); return o;
  });
  ok('让 agent 自己设计形象：设计时按钮显示它正在设计；换好后头像、颜色一起变，它在群里说一句为什么这么选', /让它自己设计/.test(v.btn) && /它正在设计/.test(v.busy) && v.off && v.after.glyph === '新' && v.after.color === '#0e8f6f' && v.after.shape === 'round' && v.left === '新' && /换好了/.test(v.toast || '') && /换了形象/.test(v.msg) && /我负责把关/.test(v.msg), v);
  ok('不喜欢可以撤销，回到原来的样子', v.undo && v.back && v.left2 === '阿', v);

  console.log('十、改风格');
  v = await page(async () => {
    const o = {}; const css = k => getComputedStyle(document.documentElement).getPropertyValue(k).trim();
    __t.click('[data-act=theme]'); await __t.until(() => __t.q('#layer .drawer'), 4000); o.list = __t.qa('[data-act=thPick]').length; o.agentUI = __t.q('[data-act=thGo]') && __t.q('#thText') ? __t.qa('[data-act=dlgSet][data-k=agent]').length : 0;
    __t.click('[data-act=thGo]'); await __t.wait(40); o.noText = __t.toasts().slice(-1)[0];
    __t.click('[data-act=dlgSet][data-k=agent][data-v=fake1]'); await __t.wait(40); __t.fill('#thText', '改成粉色，圆角大一点，消息用气泡'); __t.click('[data-act=thGo]'); await __t.wait(40); o.busyBtn = __t.txt('[data-act=thGo]');
    await __t.until(() => st.dlg && !st.dlg.busy && theme().accent === '#f0638a', 12000); await __t.wait(150);
    o.ag = { accent: css('--accent'), msg: document.body.dataset.msg, radius: css('--radius'), n: st.themes.length, name: theme().name, mb: __t.txt('#layer .mb'), text: __t.q('#thText').value };
    __t.click('[data-act=thUndo]'); await __t.wait(100); o.agUndo = { n: st.themes.length, accent: css('--accent'), msg: document.body.dataset.msg };
    __t.click('[data-act=thSet][data-k=accent][data-v="#17a673"]'); await __t.wait(60); o.accent = css('--accent'); o.n = st.themes.length; o.name = theme().name; o.locked0 = st.themes[0].accent;
    o.diff = __t.txt('#layer .note .chg'); __t.click('[data-act=thSet][data-k=msg][data-v=bubble]'); await __t.wait(60); o.msg = document.body.dataset.msg;
    __t.click('[data-act=thUndo]'); await __t.wait(60); o.msgBack = document.body.dataset.msg; __t.click('[data-act=thUndo]'); await __t.wait(60); o.n2 = st.themes.length; o.accent2 = css('--accent');
    __t.click('[data-act=thSet][data-k=radius][data-v="22"]'); await __t.wait(60); __t.fill('#thName', '我的圆角'); __t.click('[data-act=thSave]'); await __t.wait(60); o.savedName = theme().name; o.tmp = !!theme().tmp; o.radius = css('--radius');
    __t.click('[data-act=closeLayer]'); await __t.wait(40);
    __t.key('body', 'ArrowRight'); await __t.wait(40); o.afterRight = st.ti; __t.key('body', 'ArrowRight'); await __t.wait(40); o.bg = css('--bg'); o.ti = st.ti; o.dark = theme().name;
    __t.fill('#inp', '打字时按方向键'); __t.key('#inp', 'ArrowRight'); await __t.wait(40); o.tiTyping = st.ti; __t.fill('#inp', '');
    __t.key('body', 'ArrowRight'); await __t.wait(40); o.bubbleTheme = theme().name; o.bodyMsg = document.body.dataset.msg;
    await __t.wait(900); const s = await (await fetch('/api/state')).json(); o.srv = { n: s.themes.length, ti: s.ti, names: s.themes.map(t => t.name).join('|') };
    return o;
  });
  ok('改风格抽屉：现成主题 3 套，可以选一个 agent 让它改；没写要求时提醒先写一句', v.list === 3 && v.agentUI >= 3 && /先写一句你想要的样子/.test(v.noText || ''), v);
  ok('一句话让 agent 改外观：改的时候按钮显示它正在改；改完整个界面立刻变，并列出改了什么、用了多少', /正在改/.test(v.busyBtn) && v.ag.accent === '#f0638a' && v.ag.msg === 'bubble' && v.ag.radius === '22px' && v.ag.n === 4 && /晴空 · 改/.test(v.ag.name) && /假 agent 甲 刚才改了这些/.test(v.ag.mb) && /tokens/.test(v.ag.mb) && v.ag.text === '', v.ag);
  ok('agent 改的也能一步撤销，回到原来的主题', v.agUndo.n === 3 && v.agUndo.accent === '#3667f6' && v.agUndo.msg === 'flow', v.agUndo);
  ok('动手微调：立刻生效，改的是预设的副本，预设本身不变', v.accent === '#17a673' && v.n === 4 && /晴空 · 改/.test(v.name) && v.locked0 === '#3667f6' && /主色/.test(v.diff) && v.msg === 'bubble', v);
  ok('撤销：一步一步退回去，退完副本也消失', v.msgBack === 'flow' && v.n2 === 3 && v.accent2 === '#3667f6', v);
  ok('保存成自己的主题', v.savedName === '我的圆角' && !v.tmp && v.radius === '22px', v);
  ok('键盘左右键切主题；在输入框里打字时不会误切', v.afterRight === 0 && v.ti === 1 && v.bg === '#0e1117' && v.dark === '夜航' && v.tiTyping === 1 && v.bubbleTheme === '奶油气泡' && v.bodyMsg === 'bubble', v);
  ok('主题存到了 Hub', v.srv.n === 4 && v.srv.ti === 2 && /我的圆角/.test(v.srv.names), v.srv);
  await shot('2-bubble');

  console.log('十一、房间设置');
  v = await page(async () => {
    const o = {}; __t.click('#rhead [data-act=roomSet]'); await __t.until(() => __t.q('#layer .modal'), 4000);
    o.title = __t.txt('#layer .mh'); o.dir = __t.q('[data-inp=dlg][data-k=dir]').value === cur().dir; o.copyOn = !!__t.q('#layer [data-act=dlgSet][data-k=iso][data-v=copy]') && !/下一期开放/.test(__t.txt('#layer .mb'));
    __t.click('.opt[data-k=perm][data-v=ask]'); await __t.wait(40); __t.fill('[data-inp=dlg][data-k=name]', '界面自查·改'); o.nameKept = __t.q('[data-inp=dlg][data-k=name]').value;
    __t.click('.opt[data-k=fallback][data-v=lead]'); await __t.wait(40); o.nameKept2 = __t.q('[data-inp=dlg][data-k=name]').value;
    __t.click('[data-act=roomSave]'); await __t.until(() => !__t.q('#layer .modal') && cur().perm === 'ask', 4000);
    o.perm = cur().perm; o.name = __t.txt('#rhead h1'); o.left = __t.txt('#left .room.on .nm'); o.sys = __t.txt(__t.last('.sys')); o.hint = __t.txt('#hint'); o.fallback = cur().fallback;
    __t.click('#rhead [data-act=roomSet]'); await __t.until(() => __t.q('#layer .modal'), 4000); __t.click('[data-act=roomDel]'); await __t.wait(40); o.confirm = __t.txt('[data-act=roomDel]'); o.still = !!R[st.roomId]; __t.click('[data-act=closeLayer]');
    __t.click('#rhead [data-act=roomSet]'); await __t.until(() => __t.q('#layer .modal'), 4000); __t.click('.opt[data-k=perm][data-v=edit]'); __t.click('[data-act=roomSave]'); await __t.until(() => cur().perm === 'edit', 4000);
    return o;
  });
  ok('房间设置：改策略、改名、设兜底，一次保存；改选项时已填的内容不丢', /房间设置/.test(v.title) && v.dir && v.copyOn && v.nameKept2 === '界面自查·改' && v.perm === 'ask' && v.name === '界面自查·改' && v.left === '界面自查·改' && /放行策略改为「每一步都先问你」/.test(v.sys) && v.fallback === 'lead' && /由总指挥 假 agent 甲 来接/.test(v.hint), v);
  ok('删除房间要点两次确认', /再点一次确认/.test(v.confirm) && v.still, v.confirm);

  console.log('十二、恶意内容不会被当成网页执行');
  v = await page(async () => {
    const o = {}; const evil = '@alpha <img src=x onerror="window.__x=1"> [点我](javascript:window.__y=1) <script>window.__z=1</scr' + 'ipt> **粗** `<b>代码</b>` [好链接](https://example.com/a?b=1)';
    __t.send(evil); await __t.until(() => __t.last('.m:not(.me) .bd'), 5000); await __t.idle(); await __t.wait(200);
    const me = __t.last('.m.me .bd');
    __t.send('@alpha 再看这个 <img src=x onerror=window.__x=1>'); await __t.until(() => /再看这个/.test(__t.txt(__t.last('.m:not(.me) .bd'))), 5000); await __t.idle();
    const a = __t.last('.m:not(.me) .bd');
    o.img = document.querySelectorAll('#stream .bd img, #stream .bd script, #stream .bd iframe').length; o.js = document.querySelectorAll('#stream a[href^="javascript"]').length;
    o.flags = [window.__x, window.__y, window.__z].map(x => x === undefined).join(); o.raw = /<img src=x onerror="window.__x=1">/.test(me.innerText) && /<img src=x onerror=window.__x=1>/.test(a.innerText); o.atxt = a.innerText.slice(-80);
    const link = me.querySelector('a'); o.link = link ? link.getAttribute('href') + '|' + link.getAttribute('target') + '|' + link.getAttribute('rel') : null; o.code = me.querySelector('code') ? me.querySelector('code').textContent : null;
    return o;
  });
  ok('尖括号原样显示成文字，脚本和危险链接都不生效；正常链接新标签页打开', v.img === 0 && v.js === 0 && v.flags === 'true,true,true' && v.raw && v.link === 'https://example.com/a?b=1|_blank|noopener noreferrer' && v.code === '<b>代码</b>', v);

  console.log('十三、协作：互审、讨论、总指挥');
  await page(() => { window.__card = t => __t.qa('#stream .card').filter(e => e.querySelector('.ch') && e.querySelector('.ch').innerText.includes(t)).pop(); });
  v = await page(async () => {
    const o = {};
    __t.click('.mode[data-mode=review]'); await __t.wait(30); o.hint = __t.txt('#hint'); __t.send('给函数加注释 #一次过'); await __t.until(() => __t.q('#layer .modal'), 3000);
    o.title = __t.txt('#layer .mh'); o.task = __t.q('#layer textarea[data-k=task]').value; o.pre = st.dlg.author + '>' + st.dlg.reviewer + ':' + st.dlg.max;
    __t.click('#layer [data-k=author][data-v=fake2]'); await __t.wait(40); o.warn = /写和审选了同一个 agent/.test(__t.txt('#layer .mb'));
    __t.click('[data-act=rvStart]'); await __t.wait(40); o.t1 = __t.toasts().slice(-1)[0]; o.open1 = !!__t.q('#layer .modal');
    __t.click('#layer [data-k=reviewer][data-v=fake1]'); await __t.wait(40); __t.click('#layer [data-k=max][data-v="1"]'); await __t.wait(40); o.taskKept = __t.q('#layer textarea[data-k=task]').value;
    __t.click('[data-act=rvStart]'); o.closed = !!(await __t.until(() => !__t.q('#layer .modal'), 4000)); o.inp = __t.q('#inp').value; o.mode = st.mode;
    o.pass = !!(await __t.until(() => __card('接力互审') && /审稿通过/.test(__t.txt(__card('接力互审'))), 20000));
    const c = __card('接力互审'); o.card = __t.txt(c); o.steps = Array.from(c.querySelectorAll('.step')).map(e => e.innerText.trim() + ':' + e.className.replace('step', '').trim());
    o.tags = __t.qa('#stream .m').slice(-6).map(e => __t.txt(e.querySelector('.hd'))); await __t.idle();
    return o;
  });
  ok('互审弹窗：带上写好的任务，默认选两个不同的 agent', /接力互审/.test(v.title) && v.task === '给函数加注释 #一次过' && v.pre === 'fake1>fake2:2' && /发送后选谁写、谁审/.test(v.hint), v);
  ok('写和审选成同一个：有警告，点开始被拦下，弹窗和内容都还在', v.warn && /不能是同一个/.test(v.t1) && v.open1 && v.taskKept === '给函数加注释 #一次过', v);
  ok('开始后弹窗关掉、输入框清空、回到「对话」', v.closed && v.inp === '' && v.mode === 'chat', v);
  ok('互审卡片：步骤条和结论', v.pass && v.steps.join('|') === '实现:done|第 1 轮审稿:done|结论:done' && /第 1 \/ 1 轮/.test(v.card) && /一次通过 · 共 1 轮/.test(v.card), { steps: v.steps, card: v.card });
  ok('发起的话、审稿的发言都带标记', v.tags.some(t => /接力互审/.test(t) && /假 agent 乙 写 · 假 agent 甲 审/.test(t)) && v.tags.some(t => /审稿 · 只看不改/.test(t)), v.tags);
  v = await page(async () => {
    const o = {};
    __t.click('.mode[data-mode=disc]'); await __t.wait(30); __t.send('先做哪个 #慢讨论'); await __t.until(() => __t.q('#layer .modal'), 3000);
    o.title = __t.txt('#layer .mh'); o.rows = __t.qa('#layer .prow').length; o.topic = __t.q('#layer textarea[data-k=topic]').value;
    __t.pick('[data-chg=dStance][data-i="0"]', 'pro'); await __t.wait(40); __t.pick('[data-chg=dStance][data-i="1"]', 'custom'); await __t.wait(40);
    o.customBox = !!__t.q('#dCustom1'); __t.fill('#dCustom1', '站在玩家一边'); __t.click('[data-act=dMove][data-i="1"][data-d="-1"]'); await __t.wait(40);
    o.order = st.dlg.parts.map(p => p.a + ':' + p.stance).join(); o.customKept = __t.q('#dCustom0') && __t.q('#dCustom0').value;
    __t.click('#layer [data-k=rounds][data-v="1"]'); await __t.wait(40);
    __t.click('[data-act=dStart]'); o.closed = !!(await __t.until(() => !__t.q('#layer .modal') && __card('讨论'), 4000));
    await __t.until(() => cur().disc && cur().disc.speaking, 4000); await __t.wait(120);
    const c = () => __card('讨论');
    o.btns = Array.from(c().querySelectorAll('.cf .btn')).map(e => e.innerText.trim()); o.chip = __t.txt(c().querySelector('.cf .chip')); o.first = cur().disc.speaking; o.now = __t.txt(c().querySelector('.pp.now'));
    o.hint = __t.txt('#hint'); o.hintWarn = __t.q('#hint').classList.contains('warn'); o.ph = __t.q('#inp').placeholder;
    __t.send('别忘了预算'); await __t.until(() => /别忘了预算/.test(__t.txt(__t.last('.m.me'))), 3000); o.ij = __t.txt(__t.last('.m.me .hd'));
    c().querySelector('[data-act=discMore]').click(); await __t.until(() => c().querySelectorAll('.rounds i').length === 2, 3000); o.dots = c().querySelectorAll('.rounds i').length;
    c().querySelector('[data-act=discPause]').click(); await __t.until(() => /已暂停/.test(__t.txt(c())), 3000); o.paused = __t.txt(c().querySelector('[data-act=discPause]'));
    __t.click('.tab[data-tab=members]'); await __t.wait(80); o.tree = __t.txt('#right .pane').slice(0, 200);
    c().querySelector('[data-act=discPause]').click(); await __t.until(() => /进行中/.test(__t.txt(c().querySelector('.cf .chip'))), 3000);
    o.done = !!(await __t.until(() => /讨论结束/.test(__t.txt(c())), 30000)); await __t.idle();
    o.hint2 = __t.txt('#hint'); o.said = __t.qa('#stream .m:not(.me)').slice(-4).map(e => __t.txt(e.querySelector('.hd')));
    o.reply = __t.qa('#stream .m:not(.me)').map(e => __t.txt(e)).filter(t => /先回应你的插话/.test(t)).length;
    c().querySelector('[data-act=discMinutes]').click(); await __t.wait(60); o.menu = __t.qa('#menuLayer [data-act=discMinDo]').map(e => __t.txt(e));
    __t.click('#menuLayer [data-act=discMinDo][data-id=fake2]'); o.doc = !!(await __t.until(() => __t.q('#stream .filechip'), 10000)); await __t.idle();
    o.noBtn = !c().querySelector('[data-act=discMinutes]'); o.chipTxt = __t.txt(__t.last('.filechip'));
    __t.last('.filechip').click(); await __t.until(() => __t.q('#layer .modal'), 3000); o.docTitle = __t.txt('#layer .mh'); o.docBody = __t.txt('#layer .mb').slice(0, 60); __t.key('body', 'Escape'); await __t.wait(40);
    __t.click('.tab[data-tab=outs]'); await __t.wait(60); o.outs = /讨论纪要/.test(__t.txt('#right .pane'));
    __t.click('.tab[data-tab=tasks]'); await __t.wait(60); o.tasks = __t.qa('#right .tk').map(e => __t.txt(e)).filter(t => /讨论纪要/.test(t)).length;
    return o;
  });
  ok('讨论弹窗：参与者、立场、自定义立场、调整顺序', /发起讨论/.test(v.title) && v.rows === 2 && v.topic === '先做哪个 #慢讨论' && v.customBox && v.order === 'fake2:custom,fake1:pro' && v.customKept === '站在玩家一边', v);
  ok('讨论卡片：进行中，有暂停、加一轮、结束三个按钮，标出正在说的人', v.closed && v.chip === '进行中' && v.btns.join('|') === '暂停|加一轮|结束讨论' && v.first === 'fake2' && /假 agent 乙/.test(v.now), v);
  ok('讨论进行中：输入区提示「现在发的话算插话」', /你现在发的话算插话/.test(v.hint) && v.hintWarn && v.ph === '插一句…' && /插话/.test(v.ij), { hint: v.hint, ij: v.ij });
  ok('加一轮、暂停、继续都能点', v.dots === 2 && v.paused === '继续', v);
  ok('成员面板里标出各人的立场', /站在玩家一边/.test(v.tree) && /正方/.test(v.tree), v.tree);
  ok('讨论走完：发言带立场和轮次，有人回应了插话，输入区恢复', v.done && v.said.some(t => /站在玩家一边/.test(t) && /第 2 轮/.test(t)) && v.said.some(t => /正方/.test(t)) && v.reply === 1 && !/插话/.test(v.hint2), { said: v.said, reply: v.reply, hint2: v.hint2 });
  ok('让谁出纪要：菜单里选人，出来一个文档入口，按钮消失', v.menu.length === 2 && v.doc && v.noBtn && /讨论纪要/.test(v.chipTxt), v);
  ok('纪要能点开看，也收进「产出」，待办进了「任务」', /讨论纪要/.test(v.docTitle) && /结论/.test(v.docBody) && v.outs && v.tasks === 2, v);
  v = await page(async () => {
    const o = {};
    __t.click('.mode[data-mode=lead]'); await __t.wait(30); __t.send('做一个设置界面'); await __t.until(() => __t.q('#layer .modal'), 3000);
    o.title = __t.txt('#layer .mh'); o.lead = st.dlg.lead; o.review = st.dlg.review; o.boxes = __t.qa('[data-chg=ldW]').map(e => e.dataset.id + ':' + e.checked).join();
    __t.pick('[data-chg=ldW][data-id=fake2]', false); __t.click('[data-act=ldStart]'); await __t.wait(40); o.t1 = __t.toasts().slice(-1)[0]; __t.pick('[data-chg=ldW][data-id=fake2]', true);
    __t.click('[data-act=ldStart]'); o.closed = !!(await __t.until(() => !__t.q('#layer .modal'), 4000));
    const c = () => __card('总指挥的拆解');
    o.plan = !!(await __t.until(() => c() && c().querySelector('[data-act=planOk]'), 10000)); o.rows = Array.from(c().querySelectorAll('.row')).map(e => __t.txt(e));
    o.text = __t.txt(c().closest('.m').querySelector('.bd')); o.btns = Array.from(c().querySelectorAll('.cf .btn')).map(e => e.innerText.trim());
    c().querySelector('[data-act=planRedo]').click(); o.redo = !!(await __t.until(() => c() && c().querySelector('[data-act=planOk]') && c().querySelectorAll('.row').length === 2, 10000)); o.rows2 = Array.from(c().querySelectorAll('.row')).map(e => __t.txt(e)); o.plans = __t.qa('#stream .card.plan').length;
    c().querySelector('[data-act=planOk]').click(); o.done = !!(await __t.until(() => /全部完成/.test(__t.txt(c())), 20000));
    await __t.until(() => /汇总：/.test(__t.txt(__t.last('.m:not(.me) .bd'))), 8000); await __t.idle();
    o.rows3 = Array.from(c().querySelectorAll('.row')).map(e => __t.txt(e)); o.sum = __t.txt(__t.last('.m:not(.me)'));
    __t.click('.tab[data-tab=tasks]'); await __t.wait(60); o.tasks = __t.qa('#right .tk').map(e => __t.txt(e)).filter(t => /总指挥/.test(t));
    return o;
  });
  ok('总指挥弹窗：默认用房间的总指挥，默认「拆完先给我过目」，一个干活的都不勾会被拦下', /交给总指挥/.test(v.title) && v.lead === 'fake1' && v.review === true && v.boxes === 'fake2:true' && /至少勾一个/.test(v.t1) && v.closed, v);
  ok('计划卡片：列出每一项和负责人，等你点「同意」或「重新拆」', v.plan && v.rows.length === 3 && /写数据层/.test(v.rows[0]) && /待办/.test(v.rows[0]) && v.btns.join('|') === '同意，开工|让它重新拆' && /思路：/.test(v.text) && !/plan|@beta/.test(v.text), v);
  ok('让它重新拆：卡片换成新的一版，不会留两张', v.redo && /重拆：先做原型/.test(v.rows2[0]) && v.plans === 1, v);
  ok('同意后开工：每一项变成「完成」，总指挥最后汇总，任务面板同步', v.done && v.rows3.every(t => /完成/.test(t)) && /汇总/.test(v.sum) && /2 项完成/.test(v.sum) && v.tasks.length === 2 && v.tasks.every(t => /完成|总指挥/.test(t)), v);

  console.log('十四、协作：子代理、发消息、认领、提问');
  v = await page(async () => {
    const o = {};
    __t.click('.tab[data-tab=members]'); await __t.wait(60); o.head = __t.txt('#right .ph'); o.drag = __t.qa('#right .tr[draggable=true]').length; o.zone = !!__t.q('#right .dropzone');
    __t.click('#right [data-act=memMenu][data-id=fake2]'); await __t.wait(40); o.menu = __t.txt('#menuLayer .menu');
    __t.click('#menuLayer [data-act=setParent][data-p=fake1]'); await __t.until(() => cur().hier.fake2 === 'fake1' && __t.q('#right .kids .tr'), 4000);
    o.kid = __t.txt('#right .kids .tr'); o.sys = __t.txt(__t.last('.sys'));
    __t.click('#right [data-act=memMenu][data-id=fake1]'); await __t.wait(40); o.dis = __t.qa('#menuLayer .mi.dis').map(e => __t.txt(e)); __t.key('body', 'Escape'); await __t.wait(40);
    const dnd = (from, to) => { const a = __t.el(from), b = __t.el(to); a.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true })); b.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true })); b.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true })); a.dispatchEvent(new DragEvent('dragend', { bubbles: true })); };
    dnd('#right .tr[data-drag=fake2]', '#right .dropzone'); o.top = !!(await __t.until(() => !cur().hier.fake2 && !__t.q('#right .kids'), 4000));
    dnd('#right .tr[data-drag=fake2]', '#right .tr[data-drop=fake1]'); o.under = !!(await __t.until(() => cur().hier.fake2 === 'fake1' && __t.q('#right .kids .tr'), 4000));
    dnd('#right .tr[data-drag=fake1]', '#right .tr[data-drop=fake2]'); await __t.until(() => __t.toasts().some(t => /成环/.test(t)), 3000); o.loop = __t.toasts().slice(-1)[0]; o.still = cur().hier.fake2 === 'fake1' && !cur().hier.fake1;
    __t.send('@alpha #派活(beta: 写个小函数)'); o.deleg = !!(await __t.until(() => __t.q('#stream .deleg') && /结果已交回/.test(__t.txt(__t.last('.deleg'))), 10000)); await __t.idle();
    o.card = __t.txt(__t.last('.deleg')); o.sub = __t.qa('#stream .m.sub').length; o.back = __t.txt(__t.last('.m:not(.me) .bd'));
    __t.send('@alpha #发消息(beta: 看一下接口)'); await __t.until(() => /看到 假 agent 乙 的回复了/.test(__t.txt(__t.last('.m:not(.me) .bd'))), 10000); await __t.idle();
    o.mailMsg = __t.qa('#stream .m').map(e => __t.txt(e.querySelector('.hd'))).filter(t => /发消息/.test(t)).pop();
    __t.send('@alpha #认领(a.txt)'); await __t.until(() => cur().claims.length === 1, 6000); await __t.idle();
    __t.click('.tab[data-tab=mail]'); await __t.wait(80); o.mail = __t.txt('#right .pane'); o.mails = __t.qa('#right .ml').length;
    __t.click('#right [data-act=claimDel]'); await __t.until(() => cur().claims.length === 0, 4000); await __t.wait(80); o.mail2 = /文件认领 · 0/.test(__t.txt('#right .pane')); o.sys2 = __t.txt(__t.last('.sys'));
    __t.send('@alpha #问用户(用哪个端口？|8080|9090)'); await __t.until(() => __t.q('#stream .card.apv [data-act=askPick]'), 8000); await __t.idle();
    const q = __t.last('.card.apv'); o.q = __t.txt(q); o.wait = __t.txt('#left .ag[data-id=fake1]');
    q.querySelectorAll('[data-act=askPick]')[1].click(); await __t.until(() => /明白，按「9090」办/.test(__t.txt(__t.last('.m:not(.me) .bd'))), 8000); await __t.idle();
    o.ans = __t.txt(__t.last('.card.apv')); o.said = __t.txt(__t.last('.m:not(.me) .bd'));
    return o;
  });
  ok('成员面板变成「编组」：可拖动，有「放回顶层」的落点', /编组（拖动来指定上下级）/.test(v.head) && v.drag === 2 && v.zone, v);
  ok('菜单里指定上级：树形缩进，标上「子代理」', /设为谁的子代理/.test(v.menu) && /子代理/.test(v.kid) && /假 agent 乙 现在是 假 agent 甲 的子代理/.test(v.sys), v);
  ok('会成环的选项是灰的', v.dis.some(t => /是它的下级/.test(t)), v.dis);
  ok('拖动：拖到顶部放回顶层，拖到别人身上成为下级，成环会被拒绝', v.top && v.under && /成环/.test(v.loop) && v.still, v);
  ok('派给子代理：一张「交给子代理」卡片，子代理的发言缩进，结果交回', v.deleg && /交给子代理/.test(v.card) && /假 agent 乙/.test(v.card) && /写个小函数/.test(v.card) && v.sub >= 1 && /收到 假 agent 乙 交回的结果/.test(v.back), v);
  ok('agent 之间的消息显示在群里，标了发给谁', /^假 agent 甲 @假 agent 乙 发消息/.test(v.mailMsg), v.mailMsg);
  ok('信箱面板：消息留档、认领列表，你可以手动释放', /agent 之间的消息 · \d+/.test(v.mail) && v.mails >= 4 && /文件认领 · 1/.test(v.mail) && /a\.txt/.test(v.mail) && v.mail2 && /你释放了 假 agent 甲 对 a\.txt 的认领/.test(v.sys2), { mail: v.mail.slice(-200), sys2: v.sys2 });
  ok('agent 向你提问：卡片带选项，名册上标「等你」；回答后它接着做', /需要你拿主意/.test(v.q) && /用哪个端口/.test(v.q) && /9090/.test(v.q) && /你的回答：9090/.test(v.ans) && /明白，按「9090」办/.test(v.said), { q: v.q, wait: v.wait, ans: v.ans });

  v = await page(async () => { const o = {}; __t.fill('#inp', '@alpha 把结论转告 @beta'); await __t.wait(40); o.h1 = __t.txt('#hint'); __t.fill('#inp', '@alpha @beta 都说说'); await __t.wait(40); o.h2 = __t.txt('#hint'); __t.fill('#inp', ''); await __t.wait(40); o.h3 = __t.txt('#hint'); return o; });
  ok('一边写一边提示这句话会交给谁（开头 @ 的才算点名）', /这句话只交给 假 agent 甲；句中提到的 假 agent 乙 不会被叫起来/.test(v.h1) && !/只交给/.test(v.h2) && !/只交给/.test(v.h3) && v.h3.length > 4, v);

  if (SHOTS) {
    await page(async () => { __card('总指挥的拆解').scrollIntoView({ block: 'center' }); __t.click('.tab[data-tab=members]'); await __t.wait(250); });
    await shot('4-plan');
    await page(async () => { __card('讨论').scrollIntoView({ block: 'center' }); __t.click('.tab[data-tab=mail]'); await __t.wait(250); });
    await shot('5-disc');
    await page(async () => { __t.click('.mode[data-mode=disc]'); __t.send('截图用的议题'); await __t.until(() => __t.q('#layer .modal'), 3000); __t.pick('[data-chg=dStance][data-i="1"]', 'custom'); await __t.wait(250); });
    await shot('6-disc-dialog');
    await page(async () => { __t.key('body', 'Escape'); await __t.wait(80); __t.fill('#inp', ''); __t.click('.mode[data-mode=chat]'); await __t.wait(60); const s = __t.q('#stream'); s.scrollTop = s.scrollHeight; });
  }

  console.log('十五、附件：拖进来、粘贴');
  v = await page(async () => {
    const o = {};
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
    const dt = new DataTransfer(); dt.items.add(new File([png], '草图.png', { type: 'image/png' })); dt.items.add(new File(['说明文字'], '说明.txt', { type: 'text/plain' }));
    document.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true })); o.dropping = document.body.classList.contains('dropping');
    document.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    await __t.until(() => __t.qa('#atts .att').length === 2 && !(st.upBusy[st.roomId] > 0), 8000);
    o.chips = __t.qa('#atts .att b').map(e => e.textContent); o.thumb = !!__t.q('#atts .att img'); o.shown = !__t.q('#atts').hidden;
    const dt2 = new DataTransfer(); dt2.items.add(new File([png], 'image.png', { type: 'image/png' }));
    __t.q('#inp').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt2, bubbles: true, cancelable: true }));
    await __t.until(() => __t.qa('#atts .att').length === 3 && !(st.upBusy[st.roomId] > 0), 8000);
    o.pasted = (__t.qa('#atts .att b').map(e => e.textContent)[2]) || '';
    __t.qa('#atts [data-act=attDel]')[1].click(); await __t.wait(120); o.afterDel = __t.qa('#atts .att b').map(e => e.textContent);
    __t.click('[data-act=send]'); await __t.wait(60); o.needText = __t.toasts().slice(-1)[0];
    __t.send('@alpha 看看这两张图'); await __t.until(() => __t.last('.m.me') && __t.last('.m.me').querySelectorAll('.attimg img').length === 2, 8000); await __t.idle();
    const me = __t.last('.m.me'); o.bd = __t.txt(me.querySelector('.bd')); o.imgs = me.querySelectorAll('.attimg img').length;
    await __t.until(() => Array.from(me.querySelectorAll('.attimg img')).every(i => i.complete && i.naturalWidth > 0), 6000);
    o.loaded = Array.from(me.querySelectorAll('.attimg img')).every(i => i.complete && i.naturalWidth > 0);
    o.cleared = __t.qa('#atts .att').length === 0 && __t.q('#atts').hidden; o.raw = cur().msgs.filter(m => m.from === 'me').slice(-1)[0].text;
    o.reply = __t.txt(__t.last('.m:not(.me) .bd'));
    __t.last('.m.me').querySelector('.attimg').click(); await __t.until(() => __t.q('#layer .lbimg img'), 4000); o.view = !!__t.q('#layer .lbimg img'); o.viewPath = __t.txt('#layer .note'); __t.click('[data-act=closeLayer]');
    return o;
  });
  ok('把文件拖进窗口：聊天区亮起提示，文件变成输入框上方的小卡片（图片带缩略图）', v.dropping && v.shown && v.chips.join('|') === '草图.png|说明.txt' && v.thumb, v);
  ok('粘贴截图：自动起名，也变成一张小卡片；不想带的可以去掉', /^粘贴的图片-\d{6}\.png$/.test(v.pasted) && v.afterDel.length === 2 && v.afterDel[0] === '草图.png' && /^粘贴的图片/.test(v.afterDel[1]), v);
  ok('只带附件不写字：提醒再写一句', /附件带上了，再写一句要它做什么/.test(v.needText || ''), v.needText);
  ok('发出去以后：气泡里是缩略图而不是一长串路径，能点开看大图；agent 收到的是文件路径', /看看这两张图$/.test(v.bd) && !/附件|uploads/.test(v.bd) && v.imgs === 2 && v.loaded && v.cleared && (v.raw.match(/（附件：/g) || []).length === 2 && v.view && /uploads/.test(v.viewPath), v);

  console.log('十六、任务看板：等你');
  v = await page(async () => {
    const o = {}; await api('taskAdd', { r: st.roomId, title: '要你点头的任务 #跑命令' }); await __t.until(() => cur().tasks.some(t => /要你点头的任务/.test(t.title)), 4000);
    const t = cur().tasks.find(x => /要你点头的任务/.test(x.title)); await api('taskAssign', { r: st.roomId, id: t.id, to: 'fake1' }); await api('taskStart', { r: st.roomId, id: t.id });
    await __t.until(() => cur().tasks.find(x => x.id === t.id).state === 'wait' && __t.q('.card.apv [data-act=apv][data-d=ok]'), 8000);
    __t.click('.tab[data-tab=tasks]'); await __t.wait(80); __t.click('[data-act=kanban]'); await __t.wait(120);
    const col = n => { const c = __t.qa('#layer .kcol').find(e => new RegExp('^' + n).test(__t.txt(e.querySelector('h4')))); return c ? __t.txt(c) : ''; };
    o.wait = col('等你'); o.doing = col('进行中');
    __t.key('body', 'Escape'); await __t.wait(60);
    __t.qa('.card.apv [data-act=apv][data-d=ok]').slice(-1)[0].click(); await __t.until(() => cur().tasks.find(x => x.id === t.id).state === 'done', 8000); await __t.idle();
    __t.click('[data-act=kanban]'); await __t.wait(120); o.done = col('完成'); o.wait2 = col('等你'); __t.key('body', 'Escape'); await __t.wait(60);
    return o;
  });
  ok('任务做到一半要你批准：看板上挪到「等你」一列，写着在等什么', /要你点头的任务/.test(v.wait) && /等你批准/.test(v.wait) && !/要你点头的任务/.test(v.doing), v);
  ok('你批准以后做完，进「完成」', /要你点头的任务/.test(v.done) && !/要你点头的任务/.test(v.wait2), v);

  console.log('十七、每个 agent 一份独立副本');
  const REPO = path.join(TMP, 'repo'), G = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  fs.mkdirSync(REPO); G('init', '-q', '.'); G('config', 'user.name', 'tester'); G('config', 'user.email', 'tester@localhost');
  fs.writeFileSync(path.join(REPO, 'a.txt'), 'line1\nline2\nline3\n'); fs.writeFileSync(path.join(REPO, 'y.txt'), 'y1\ny2\ny3\n'); G('add', '-A'); G('commit', '-q', '-m', 'init');
  v = await page(async repo => {
    const o = {}; o.from = st.roomId;
    __t.click('[data-act=newRoom]'); await __t.until(() => __t.q('#layer .modal'), 4000); o.optOn = !!__t.q('#layer [data-act=dlgSet][data-k=iso][data-v=copy]') && !/下一期开放/.test(__t.txt('#layer .mb')); __t.click('[data-act=closeLayer]');
    const res = await api('newRoom', { name: '副本房间', use: 'code', dir: repo, iso: 'copy', mem: ['fake1', 'fake2'] });
    await __t.until(() => R[res.id], 4000); switchRoom(res.id); await __t.wait(200); o.id = res.id;
    o.chip = __t.txt('#rhead .meta'); __t.click('.tab[data-tab=outs]'); await __t.wait(80); o.empty = __t.txt('#right .pane');
    __t.send('@alpha #换(a.txt|line2|line2 改过) #写(n.txt|新的\\n)'); await __t.until(() => (cur().copies.fake1 || {}).n === 2 && !cur().busy.fake1, 20000); await __t.idle(); await __t.wait(250);
    o.sys = __t.qa('#stream .sys').map(e => __t.txt(e)).filter(t => /副本/.test(t));
    o.head = __t.txt('#right .cph'); o.rows = __t.qa('#right .fr[data-a=fake1]').map(e => __t.txt(e)); o.btns = __t.qa('#right .cph button').map(e => e.textContent.trim());
    __t.qa('#right .fr[data-a=fake1]').find(e => /a\.txt/.test(e.textContent)).click(); await __t.until(() => __t.q('#layer .modal .diff'), 5000);
    o.dlg = { title: __t.txt('#layer .mh'), head: __t.txt('#layer .diffh'), add: __t.qa('#layer .diff .a').map(e => e.textContent), del: __t.qa('#layer .diff .d').map(e => e.textContent), note: __t.txt('#layer .mb .note'), foot: __t.qa('#layer .mf button').map(e => e.textContent.trim()) };
    __t.click('#layer .mf [data-act=copyMerge]'); await __t.until(() => !__t.q('#layer .modal') && cur().copies.fake1.n === 1, 8000); await __t.wait(250);
    o.toast = __t.toasts().slice(-1)[0]; o.head2 = __t.txt('#right .cph'); o.merged = __t.qa('#right .fr[data-act=diff]:not([data-a])').map(e => __t.txt(e));
    __t.send('@alpha #慢'); await __t.until(() => cur().busy.fake1 && __t.qa('#right .cph button').length === 2 && __t.qa('#right .cph button').every(b => b.disabled), 8000);
    o.locked = __t.qa('#right .cph button').every(b => b.disabled); __t.click('#typing [data-act=stop]'); await __t.idle(); await __t.until(() => __t.qa('#right .cph button').some(b => !b.disabled), 6000);
    __t.click('#right .cph [data-act=copyDropAsk]'); await __t.until(() => __t.q('#layer .modal'), 4000); o.ask = __t.txt('#layer .mb'); o.askFoot = __t.qa('#layer .mf button').map(e => e.textContent.trim());
    __t.click('#layer [data-act=copyDrop]'); await __t.until(() => !__t.q('#layer .modal') && cur().copies.fake1.n === 0, 8000); await __t.wait(250);
    o.toast2 = __t.toasts().slice(-1)[0]; o.head3 = __t.txt('#right .cph');
    __t.send('@alpha #换(y.txt|y2|y2 甲改)'); await __t.until(() => cur().copies.fake1.n === 1 && !cur().busy.fake1, 20000); await __t.idle();
    return o;
  }, REPO);
  ok('建房间时可以选「每个 agent 一份独立副本」；房间顶上标着隔离方式', v.optOn && /各自独立副本/.test(v.chip) && /第一次干活时，Hub 会给它建一份项目副本/.test(v.empty), v);
  ok('它改完以后：右边按 agent 列出副本里没合并的文件，带「合并」「丢弃」', /假 agent 甲 的副本/.test(v.head) && /2 个没合并/.test(v.head) && v.rows.length === 2 && v.rows.some(t => /a\.txt/.test(t) && /\+1/.test(t) && /−1/.test(t)) && v.rows.some(t => /n\.txt/.test(t) && /新文件/.test(t)) && v.btns.join('|') === '丢弃|合并' && v.sys.some(t => /副本建好了/.test(t)) && v.sys.some(t => /2 个文件的改动还没合并/.test(t)), v);
  ok('点开一个文件：逐行看改动，说明改动还在它的副本里，可以合并或丢弃', /a\.txt/.test(v.dlg.title) && /副本里的改动，还没合并/.test(v.dlg.head) && v.dlg.add.join() === '+line2 改过' && v.dlg.del.join() === '-line2' && /由你决定去留/.test(v.dlg.note) && v.dlg.foot.join('|') === '丢弃|关闭|合并进主目录', v.dlg);
  ok('在弹窗里合并这一个文件：提示合并了，文件挪到「已经合并进主目录的」', /已合并进主目录：1 个文件/.test(v.toast || '') && /1 个没合并/.test(v.head2) && v.merged.some(t => /a\.txt/.test(t)) && fs.readFileSync(path.join(REPO, 'a.txt'), 'utf8').replace(/\r/g, '') === 'line1\nline2 改过\nline3\n' && !fs.existsSync(path.join(REPO, 'n.txt')), v);
  ok('它正在干活时，「合并」「丢弃」是灰的', v.locked, v.locked);
  ok('丢弃前要确认，写明找不回来；确认后副本里没有待处理的了', /丢弃后找不回来/.test(v.ask) && /主目录不受影响/.test(v.ask) && v.askFoot.join('|') === '取消|丢弃' && /已丢弃 1 个文件的改动/.test(v.toast2 || '') && /没有待处理的/.test(v.head3), v);
  fs.writeFileSync(path.join(REPO, 'y.txt'), 'y1\ny2 你改的\ny3\n');
  v = await page(async () => {
    const o = {};
    __t.click('#right .cph [data-act=copyMerge]'); await __t.until(() => __t.q('#layer .cfr'), 8000);
    o.title = __t.txt('#layer .mh'); o.note = __t.txt('#layer .mb .note'); o.row = __t.txt('#layer .cfr .t'); o.btns = __t.qa('#layer .cfr button').map(e => e.textContent.trim()); o.hint = __t.txt('#layer .mf .hint');
    __t.click('#layer .cfr [data-act=diff]'); await __t.until(() => __t.q('#layer .modal .diff'), 5000); o.inDiff = __t.txt('#layer .mb .note'); o.diffFoot = __t.qa('#layer .mf button').map(e => e.textContent.trim());
    __t.click('#layer [data-act=confBack]'); await __t.until(() => __t.q('#layer .cfr'), 4000); o.back = !!__t.q('#layer .cfr');
    __t.click('#layer .cfr [data-act=copyGive]'); await __t.wait(80); o.arm = __t.txt('#layer .cfr [data-act=copyGive]'); o.notYet = cur().copies.fake1.n === 1;
    __t.click('#layer .cfr [data-act=copyGive]'); await __t.until(() => !__t.q('#layer .modal') && cur().copies.fake1.n === 0, 8000); await __t.wait(250);
    o.toast = __t.toasts().slice(-1)[0]; o.sys = __t.txt(__t.last('.sys'));
    __t.click('#rhead [data-act=roomSet]'); await __t.until(() => __t.q('#layer .modal'), 4000); __t.click('[data-act=roomDel]'); await __t.wait(60); o.delConfirm = __t.txt('[data-act=roomDel]'); __t.click('[data-act=closeLayer]'); await __t.wait(40);
    return o;
  });
  ok('主目录和副本改了同一行：弹出「合不上」的列表，说明原因，两边任你选', /1 个文件合不上/.test(v.title) && /y\.txt/.test(v.row) && /同一处也改过/.test(v.row) && v.btns.join('|') === '看它的改动|留主目录的|用它的版本' && /会留一份备份/.test(v.hint), v);
  ok('可以先点进去看它的改动（提示主目录也改过），再返回列表', /主目录里的这个文件在副本建好之后也改过/.test(v.inDiff) && v.diffFoot.includes('返回') && v.back, v);
  ok('「用它的版本」要点两次；确认后主目录换成它的，并告诉你备份在哪', /再点一次确认：主目录的这个文件会被换掉/.test(v.arm) && v.notYet && /已经换成它的版本，原来的那一版留了备份/.test(v.toast || '') && /留了备份/.test(v.sys) && fs.readFileSync(path.join(REPO, 'y.txt'), 'utf8').replace(/\r/g, '') === 'y1\ny2 甲改\ny3\n', v);
  ok('删这个房间时提醒：各 agent 的副本会一起删掉', /各 agent 的副本会一起删掉/.test(v.delConfirm) && /主目录不动/.test(v.delConfirm), v.delConfirm);
  await page(from => { switchRoom(from); return true; }, (await page(() => ORDER.find(id => R[id].name === '界面自查·改') || ORDER[0])));
  await sleep(250);

  console.log('十八、刷新、断线重连');
  const before = await page(() => ({ room: st.roomId, n: cur().msgs.length, dom: __t.qa('#stream > *').length, ti: st.ti }));
  await cdp('Page.reload'); await sleep(300);
  await until(async () => await ev('typeof st !== "undefined" && st.loaded === true'), 20000, '刷新后加载完成'); await page(helpers);
  v = await page(() => ({ room: st.roomId, n: cur().msgs.length, dom: __t.qa('#stream > *').length, ti: st.ti, msg: document.body.dataset.msg, glyph: __t.txt('#left .ag[data-id=fake1] .av'), bottom: (() => { const s = __t.q('#stream'); return s.scrollHeight - s.scrollTop - s.clientHeight < 4; })(), tab: st.tab }));
  ok('刷新后：还在原来的房间，消息、主题、形象都在，停在最新一条', v.room === before.room && v.n === before.n && v.dom === before.dom && v.ti === 2 && v.msg === 'bubble' && v.glyph === '阿' && v.bottom, { v, before });
  const errsBefore = pageErrs.length;
  await page(() => { __t.fill('#inp', '写到一半的话'); });
  await sleep(900); await stopServer();
  const off = await page(() => __t.until(() => !__t.q('#conn').hidden, 8000).then(x => ({ shown: !!x, text: __t.txt('#conn') })));
  ok('Hub 关掉后页面提示连接断了', off.shown && /正在重连/.test(off.text), off);
  startServer(); await serverUp();
  v = await page(async () => { const back = !!(await __t.until(() => __t.q('#conn').hidden && st.loaded && !st.env.detecting && ready(A.fake1), 25000)); await __t.wait(400); return { back, n: cur().msgs.length, draft: __t.q('#inp').value, room: st.roomId }; });
  ok('Hub 重新启动后自动连回来，消息还在，写到一半的话没丢', v.back && v.n === before.n && v.draft === '写到一半的话' && v.room === before.room, { v, before });
  pageErrs.splice(errsBefore); // 断线那几秒里浏览器自己报的连接失败不算页面的错
  v = await page(async () => { __t.fill('#inp', ''); __t.send('@alpha 重连之后'); await __t.until(() => /重连之后/.test(__t.txt(__t.last('.m:not(.me) .bd'))), 8000); await __t.idle(); return { last: __t.txt(__t.last('.m:not(.me) .bd')) }; });
  ok('重连之后照常对话', /重连之后/.test(v.last), v);

  console.log('十九、窄窗口');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.reload'); await sleep(300);
  await until(async () => await ev('typeof st !== "undefined" && st.loaded === true'), 20000, '窄窗口加载完成'); await page(helpers);
  v = await page(async () => {
    const o = {}; const over = () => document.documentElement.scrollWidth - innerWidth;
    o.rpClosed = document.body.classList.contains('rp-closed'); o.over = over();
    __t.click('#rhead [data-act=rp]'); await __t.wait(80); o.open = !document.body.classList.contains('rp-closed') && __t.q('#right').getBoundingClientRect().width > 200; o.over2 = over();
    __t.key('body', 'Escape'); await __t.wait(60); o.esc = document.body.classList.contains('rp-closed');
    return o;
  });
  ok('1000 宽：右侧面板默认收起，点开是浮层，Esc 收回，页面不出横向滚动条', v.rpClosed && v.over <= 0 && v.open && v.over2 <= 0 && v.esc, v);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 700, height: 800, deviceScaleFactor: 1, mobile: false }); await sleep(200);
  v = await page(async () => ({ over: document.documentElement.scrollWidth - innerWidth, left: __t.q('#left').getBoundingClientRect().width, inp: __t.q('#inp').getBoundingClientRect().width, cmp: (() => { const c = __t.q('.card.cmp'); return c ? c.getBoundingClientRect().right - innerWidth : 0; })() }));
  ok('700 宽：左栏收成图标条，输入框还够用，不出横向滚动条', v.over <= 0 && v.left < 90 && v.inp > 300 && v.cmp <= 0, v);
  await shot('3-narrow');
  v = await page(async () => {
    const o = {}; const vis = e => !!e && e.getBoundingClientRect().width > 0 && getComputedStyle(e).display !== 'none';
    o.hdrHidden = !vis(__t.q('#left .sect [data-act=newRoom]')); o.nrn = vis(__t.q('#left .nrn'));
    o.footIcon = vis(__t.q('#left .lfoot [data-act=addAgent] .show-n')) && !vis(__t.q('#left .lfoot [data-act=addAgent] .ihold'));
    __t.click('#left .nrn'); await __t.until(() => __t.q('#layer .modal'), 3000); o.dlg = __t.txt('#layer .mh'); o.clone = !!__t.q('#layer [data-act=roomClone]'); o.over = document.documentElement.scrollWidth - innerWidth;
    __t.key('body', 'Escape'); await __t.wait(60); o.closed = !__t.q('#layer .modal');
    return o;
  });
  ok('700 宽：「房间」那行标题收起来以后，房间图标下面有「新建房间」，点开就是新建房间的弹窗', v.hdrHidden && v.nrn && /新建房间/.test(v.dlg) && v.clone && v.closed && v.over <= 0, v);
  ok('700 宽：左下角的「加 agent」换成人形图标，不和「新建房间」的 + 混在一起', v.footIcon, v);
  await shot('3-narrow-newroom');

  console.log('二十、子代理入口、思考强度、照样再开一间');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(250);
  v = await page(async work => {
    const o = {}; const vis = e => !!e && e.getBoundingClientRect().width > 0 && getComputedStyle(e).display !== 'none';
    o.wide = vis(__t.q('#left .sect [data-act=newRoom]')) && !vis(__t.q('#left .nrn')) && vis(__t.q('#left .lfoot [data-act=addAgent] .ihold')) && !vis(__t.q('#left .lfoot [data-act=addAgent] .show-n'));
    const res = await api('newRoom', { name: '编组自查', use: 'code', dir: work, iso: 'shared', mem: ['fake1', 'fake2', 'fake3'] }); switchRoom(res.id);
    o.entered = !!(await __t.until(() => cur() && cur().id === res.id && __t.qa('#rhead .stack .sm1').length === 3, 5000));
    __t.click('#rhead .stack .sm1[data-id=fake2] .av'); await __t.until(() => __t.q('#menuLayer .menu'), 2000); o.menu = __t.txt('#menuLayer .menu');
    __t.click('#menuLayer [data-act=setParent][data-p=fake1]'); o.set1 = !!(await __t.until(() => cur().hier.fake2 === 'fake1', 3000)); await __t.wait(200); o.sys1 = __t.txt('#stream'); o.menuClosed = !__t.q('#menuLayer .menu');
    __t.click('#rhead .stack .sm1[data-id=fake2] .av'); await __t.until(() => __t.q('#menuLayer .menu'), 2000); o.menu2 = __t.txt('#menuLayer .menu');
    __t.click('#menuLayer [data-act=tab][data-tab=members]'); await __t.wait(200); o.panel = !document.body.classList.contains('rp-closed') && /子代理/.test(__t.txt('#right'));
    return o;
  }, WORK);
  ok('1440 宽：新建房间还在「房间」标题旁边，窄窗口专用的那个不出现', v.wide, v);
  ok('点房间头部的成员头像：出它的菜单，里面能直接「设为谁的子代理」', v.entered && /假 agent 乙/.test(v.menu) && /设为谁的子代理/.test(v.menu) && /假 agent 甲/.test(v.menu) && v.set1 && /现在是 假 agent 甲 的子代理/.test(v.sys1) && v.menuClosed, v);
  ok('菜单顶上写明它现在是谁的子代理，最下面能打开编组面板', /假 agent 乙（假 agent 甲 的子代理）/.test(v.menu2) && v.panel, v);
  v = await page(async () => {
    const o = {};
    __t.click('#left .ag[data-id=fake3]'); await __t.until(() => __t.q('#layer .drawer [data-chg=agParent]'), 4000);
    o.label = __t.txt(__t.q('[data-chg=agParent]').closest('.field').querySelector('label')); o.popts = __t.qa('[data-chg=agParent] option').map(e => e.textContent + (e.disabled ? '×' : ''));
    __t.pick('[data-chg=agParent]', 'fake2'); o.set2 = !!(await __t.until(() => cur().hier.fake3 === 'fake2', 3000)); await __t.wait(250); o.sel = __t.q('[data-chg=agParent]').value; o.still = !!__t.q('#layer .drawer');
    __t.key('body', 'Escape'); await __t.wait(60);
    __t.click('#left .ag[data-id=fake1]'); await __t.until(() => __t.q('#layer .drawer [data-chg=agParent]'), 4000);
    o.popts1 = __t.qa('[data-chg=agParent] option').map(e => e.textContent + (e.disabled ? '×' : '')); o.kids = /它自己的子代理：假 agent 乙/.test(__t.txt('#layer .mb'));
    __t.pick('[data-chg=agParent]', 'fake3'); await __t.wait(500); o.loop = JSON.stringify(cur().hier); o.loopToast = __t.toasts().slice(-1)[0] || ''; o.selBack = __t.q('[data-chg=agParent]').value;
    return o;
  });
  ok('形象面板里也能指定：写明是哪个房间，选了马上生效，面板不关', /在「编组自查」里，它是谁的子代理/.test(v.label) && v.popts.length === 3 && v.set2 && v.sel === 'fake2' && v.still, v);
  ok('上级的面板里：列出它的子代理，自己的下级选不了，硬选会被拦住并恢复原样', v.kids && v.popts1.filter(x => /×$/.test(x)).length === 2 && v.loop === JSON.stringify({ fake2: 'fake1', fake3: 'fake2' }) && /成环/.test(v.loopToast) && v.selBack === '', v);
  v = await page(async () => {
    const o = {};
    o.loaded = !!(await __t.until(() => __t.qa('[data-chg=agEffort] option').length === 3, 6000)); o.eopts = __t.qa('[data-chg=agEffort] option').map(e => e.textContent);
    __t.pick('[data-chg=agEffort]', 'high'); o.set = !!(await __t.until(() => A.fake1.effort === 'high', 4000)); await __t.wait(80); o.toast = __t.toasts().slice(-1)[0] || '';
    __t.pick('[data-chg=agModel]', 'fake-big'); await __t.until(() => A.fake1.model === 'fake-big' && __t.qa('[data-chg=agEffort] option').length === 5, 4000); o.eopts2 = __t.qa('[data-chg=agEffort] option').map(e => e.textContent); o.kept = A.fake1.effort;
    __t.pick('[data-chg=agEffort]', 'max'); await __t.until(() => A.fake1.effort === 'max', 4000);
    __t.pick('[data-chg=agModel]', 'fake-small'); await __t.until(() => A.fake1.model === 'fake-small' && !A.fake1.effort, 4000); await __t.wait(150); o.reset = A.fake1.effort || ''; o.resetSel = __t.q('[data-chg=agEffort]').value; o.resetToast = __t.toasts().join(' | ');
    __t.pick('[data-chg=agEffort]', 'high'); await __t.until(() => A.fake1.effort === 'high', 4000);
    __t.key('body', 'Escape'); await __t.wait(60);
    __t.fill('#inp', ''); __t.send('@alpha 用高档想一想'); await __t.until(() => /用高档想一想/.test(__t.txt(__t.last('.m:not(.me) .bd'))), 8000); await __t.idle(); o.reply = __t.txt(__t.last('.m:not(.me) .bd'));
    const s = await (await fetch('/api/state')).json(); o.saved = s.agents.fake1.effort;
    return o;
  });
  ok('形象面板里有「思考强度」：档位是它自己报的，并写明它的默认档', v.loaded && /跟随它自己的默认设置（现在是 Low）/.test(v.eopts[0]) && v.eopts.slice(1).join() === 'Low,High', v);
  ok('选一档：提示下一轮起生效，发给它的那一轮确实带上了', v.set && /下一轮起生效/.test(v.toast) && /思考强度：high/.test(v.reply) && v.saved === 'high', v);
  ok('换模型：档位跟着变；换到没有那一档的模型，自动改回「跟随默认」并提醒', v.eopts2.length === 5 && /现在是 Medium/.test(v.eopts2[0]) && v.kept === 'high' && v.reset === '' && v.resetSel === '' && /没有原来选的那一档/.test(v.resetToast), v);
  v = await page(async () => {
    const o = {}; const src = cur().id;
    __t.click('#rhead [data-act=roomSet]'); await __t.until(() => __t.q('#layer .modal [data-act=roomClone]'), 3000); o.btn = __t.txt('#layer .modal [data-act=roomClone]');
    __t.click('#layer .modal [data-act=roomClone]'); o.made = !!(await __t.until(() => cur() && cur().name === '编组自查 2', 5000)); await __t.wait(250);
    const r = cur(); o.same = r.members.join() + '|' + JSON.stringify(r.hier) + '|' + r.dir; o.srcSame = R[src].members.join() + '|' + JSON.stringify(R[src].hier) + '|' + R[src].dir;
    o.closed = !__t.q('#layer .modal'); o.sys = __t.txt('#stream'); o.toast = __t.toasts().slice(-1)[0] || ''; o.empty = r.msgs.filter(m => !m.t).length;
    const names = __t.qa('#left .room .nm').map(e => e.textContent); o.after = names.indexOf('编组自查 2') === names.indexOf('编组自查') + 1; o.on = __t.txt('#left .room.on .nm');
    __t.click('#left .sect [data-act=newRoom]'); await __t.until(() => __t.q('#layer .modal [data-act=roomClone]'), 3000); o.tip = __t.txt(__t.q('#layer .modal [data-act=roomClone]').closest('.note'));
    __t.click('#layer .modal [data-act=roomClone]'); o.made3 = !!(await __t.until(() => cur() && cur().name === '编组自查 3', 5000));
    return o;
  });
  ok('房间设置里点「照样再开一间」：进到新房间，成员、编组、目录都一样，里面是空的', /照样再开一间/.test(v.btn) && v.made && v.same === v.srcSame && v.closed && v.empty === 0 && /照「编组自查」开的/.test(v.sys) && /照样开好了一间/.test(v.toast), v);
  ok('新房间排在原房间后面，左边选中的就是它', v.after && v.on === '编组自查 2', v);
  ok('新建房间的弹窗顶上也有这个入口，写明照的是哪一间', /和「编组自查 2」一样/.test(v.tip) && v.made3, v);
  await shot('4-clone');

  ok('整个过程页面没有报错', pageErrs.length === 0, pageErrs.slice(0, 6));
  ok('服务端没有报错', !/\[未处理的错误\]|TypeError|ReferenceError/.test(srvOut), srvOut.split('\n').filter(l => /错误|Error/.test(l)).slice(0, 6));
} catch (e) { fatal = e; console.log('  中断：' + (e.stack || e)); if (pageErrs.length) console.log('  页面报错：' + pageErrs.slice(0, 6).join('\n  ')); if (srvOut) console.log('--- 服务端输出（最后 15 行）---\n' + srvOut.split('\n').slice(-15).join('\n')); }
finally {
  try { if (ws && ws.readyState === 1) { await Promise.race([cdp('Browser.close'), sleep(1500)]); } } catch { /* 已经关了 */ }
  await sleep(500); if (edge && edge.exitCode == null) edge.kill();
  await stopServer(); await sleep(800);
  for (let i = 0; i < 5; i++) { try { fs.rmSync(TMP, { recursive: true, force: true }); break; } catch { await sleep(700); } }
  const bad = checks.filter(c => !c.ok);
  console.log('\n共 ' + checks.length + ' 项，失败 ' + bad.length + ' 项' + (fatal ? '，并且中途中断' : '') + (fs.existsSync(TMP) ? '（临时目录没删干净：' + TMP + '）' : ''));
  process.exit(bad.length || fatal ? 1 : 0);
}
