// 第三期自查：用假 agent（不花钱）把这一期的东西跑一遍——agent 改整套界面外观、agent 给自己设计形象、拖进来的附件、任务的「等你」状态、每个 agent 一份独立副本。
// 用法：node more-check.mjs [-v]      数据和工作目录都放在临时文件夹里，跑完删掉。
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = process.env.AGENTHUB_APP || path.join(HERE, '..', 'app');
const { plainRead } = await import(pathToFileURL(path.join(APP, 'lib', 'files.mjs')).href);
const TMP = fs.mkdtempSync(path.join(process.env.AGENTHUB_TMP || os.tmpdir(), 'agenthub-more-'));
const DATA = path.join(TMP, 'data'), WORK = path.join(TMP, 'work');
fs.mkdirSync(WORK, { recursive: true });
const PORT = 8936, BASE = 'http://127.0.0.1:' + PORT, V = process.argv.includes('-v');
const ONLY = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
const want = k => !ONLY.length || ONLY.includes(k);
const checks = []; let fatal = null;
const ok = (name, cond, info) => { checks.push({ name, ok: !!cond, info }); if (V || !cond) console.log((cond ? '  通过 ' : '  失败 ') + name + (cond || info === undefined ? '' : '  → ' + JSON.stringify(info))); return !!cond; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
let proc = null, out = '';
function start() {
  proc = spawn(process.execPath, ['server.mjs', '--no-open'], { cwd: APP, env: { ...process.env, AGENTHUB_DATA: DATA, AGENTHUB_PORT: String(PORT), AGENTHUB_FAKE: path.join(HERE, 'fake-driver.mjs'), AGENTHUB_FAKE_ONLY: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  proc.stdout.on('data', d => { out += d; }); proc.stderr.on('data', d => { out += d; });
}
async function stop() { if (!proc) return; const p = proc; proc = null; p.kill(); await new Promise(r => { p.on('exit', r); setTimeout(r, 3000); }); }
const raw = (method, p, { headers = {}, body } = {}) => new Promise((res, rej) => {
  const rq = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers }, r => { const b = []; r.on('data', c => b.push(c)); r.on('end', () => { const buf = Buffer.concat(b); res({ status: r.statusCode, headers: r.headers, body: buf.toString('utf8'), buf }); }); });
  rq.on('error', rej); if (body != null) rq.write(body); rq.end();
});
let COOKIE = '';
const HOST = { Host: '127.0.0.1:' + PORT };
const H = () => ({ Cookie: COOKIE, ...HOST });
const state = async () => JSON.parse((await raw('GET', '/api/state', { headers: H() })).body);
const act = async (a, p) => JSON.parse((await raw('POST', '/api/act', { headers: { ...H(), 'Content-Type': 'application/json', Origin: BASE }, body: JSON.stringify({ a, p }) })).body);
async function until(f, ms = 15000, what = '') { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await f(); if (v) return v; } catch { /* 再试 */ } await sleep(50); } throw new Error('等不到：' + what + '（' + ms + ' ms）'); }
const up = () => until(async () => (await raw('GET', '/api/ping', { headers: HOST })).status === 200, 20000, '服务启动');
const settled = () => until(async () => { const x = await state(); return x.agents.fake1 && !x.env.detecting ? x : null; }, 30000, '检测完成');
const room = async id => (await state()).rooms[id];
const cards = r => r.msgs.flatMap(m => (m.ex || []).map((x, i) => ({ m, x, i })));
async function calm(id, ms = 450, max = 40000) { let since = 0; const t0 = Date.now(); for (;;) { const r = await room(id); if (Object.keys(r.busy).length) since = 0; else if (!since) since = Date.now(); else if (Date.now() - since >= ms) return r; if (Date.now() - t0 > max) throw new Error('等不到房间安静下来'); await sleep(50); } }
const lastFrom = (r, from) => [...r.msgs].reverse().find(m => m.from === from);
const flog = async () => (await act('fakeLog')).log;
const sysHas = (r, re) => r.msgs.some(x => x.t === 'sys' && re.test(x.text));
const login = async () => { await up(); const TOKEN = fs.readFileSync(path.join(DATA, 'token.txt'), 'utf8').trim(); COOKIE = String((await raw('GET', '/?k=' + TOKEN, { headers: HOST })).headers['set-cookie']).split(';')[0]; return settled(); };
const LIGHT = { dark: false, bg: '#f1f4f9', panel: '#ffffff', panel2: '#f6f8fb', rail: '#e8edf5', text: '#1a2233', muted: '#667085', faint: '#98a2b3', border: '#e1e6ef', codebg: '#111827' };
const PRESETS = [
  { id: 'a', name: '晴空', note: '浅色 · 平铺消息', accent: '#3667f6', ok: '#12a05a', warn: '#d98200', danger: '#e0444a', radius: 12, fs: 14, font: 'sans', msg: 'flow', density: 'cozy', locked: true, ...LIGHT },
  { id: 'c', name: '奶油气泡', note: '浅色 · 气泡消息', dark: false, bg: '#fbf4ee', panel: '#fffdfb', panel2: '#fdf6f0', rail: '#f6e9df', text: '#3b2f2b', muted: '#8f7a72', faint: '#bba79e', border: '#f0ddd0', codebg: '#33272a', accent: '#f0638a', ok: '#2fa66a', warn: '#d98200', danger: '#de4f4f', radius: 20, fs: 15, font: 'sans', msg: 'bubble', density: 'cozy', locked: true }
];

try {
  start(); let s = await login();
  ok('第三期的功能都打开了', ['themeAgent', 'selfLook', 'iso'].every(k => s.features[k] === true), s.features);
  const r0 = await act('newRoom', { name: '第三期自查', use: 'code', dir: WORK, mem: ['fake1', 'fake2', 'fake3'], iso: 'shared' });
  const RID = r0.id; let r, log, e, m, n0, c;
  const send = text => act('send', { r: RID, text });
  const ops = []; let sse = '';
  const es = http.get({ host: '127.0.0.1', port: PORT, path: '/api/events', headers: H() }, rs => { rs.setEncoding('utf8'); rs.on('data', ch => { sse += ch; let k; while ((k = sse.indexOf('\n\n')) >= 0) { const blk = sse.slice(0, k); sse = sse.slice(k + 2); const mm = /^data: (.*)$/m.exec(blk); if (mm) ops.push(JSON.parse(mm[1])); } }); });
  es.on('error', () => {});

  if (want('theme')) {
    console.log('一、agent 改整套界面外观');
    e = await act('themeAsk', { agent: 'fake1', text: '改成粉色', r: RID });
    ok('界面还没打开过（Hub 里没有主题数据）：说明原因，不乱改', !e.ok && /主题数据还没同步过来/.test(e.error), e);
    await act('themes', { themes: PRESETS, ti: 0, by: 'check' });
    e = await act('themeAsk', { agent: 'fake1', text: '', r: RID });
    ok('没写要求：不派出去', !e.ok && /先写一句/.test(e.error), e);
    n0 = (await flog()).length; const op0 = ops.length;
    e = await act('themeAsk', { agent: 'fake1', text: '改成粉色，圆角大一点，消息用气泡', r: RID });
    s = await state(); log = (await flog()).slice(n0);
    const t1 = s.themes[s.ti];
    ok('一句话改外观：改动落到了当前主题上', e.ok && e.diff.map(x => x.k).sort().join() === 'accent,msg,radius' && t1.accent === '#f0638a' && t1.radius === 22 && t1.msg === 'bubble', { e, t1 });
    ok('预设没有被改，改的是它的副本（还没保存）', s.themes.length === 3 && s.themes[0].accent === '#3667f6' && s.themes[0].locked && s.ti === 2 && t1.tmp === true && !t1.locked && t1.from === '晴空' && t1.name === '晴空 · 改', s.themes.map(t => [t.name, t.locked, t.tmp]));
    const op = ops.slice(op0).find(o => o.o === 'hub' && o.patch);
    ok('推给页面的消息里带着「改之前的样子」和「谁改的」，页面可以撤销', op && op.by === null && op.patch.id === t1.id && op.patch.before.accent === '#3667f6' && op.patch.before.radius === 12 && op.patch.last.who === 'fake1' && op.patch.last.diff.length === 3, op && op.patch);
    r = await room(RID);
    ok('群里有一行说明：谁按哪句话改了哪些', sysHas(r, /假 agent 甲 按「改成粉色，圆角大一点，消息用气泡」改了界面外观：主色、圆角、消息样式。左下角「改风格」里可以撤销或存成主题/), r.msgs.slice(-2).map(x => x.text));
    ok('问的是一条临时会话：不带协作工具、只看不改、不在房间的工作目录里', log.length === 1 && log[0].agent === 'fake1' && log[0].mcp.length === 0 && log[0].readOnly && path.resolve(log[0].cwd) === path.resolve(DATA, 'scratch') && log[0].text.includes('【请帮用户改 AgentHub 聊天界面的外观】') && log[0].text.includes('"accent":"#3667f6"'), log.map(l => ({ a: l.agent, mcp: l.mcp, ro: l.readOnly, cwd: l.cwd })));
    ok('房间里那条会话没有被占用，也没有多出消息', !r.msgs.some(x => x.from === 'fake1'), r.msgs.map(x => x.from));
    e = await act('themeAsk', { agent: 'fake2', text: '深色', r: RID }); s = await state(); const t2 = s.themes[s.ti];
    ok('接着改：还是改这份副本，不会越改越多', e.ok && s.themes.length === 3 && t2.id === t1.id && t2.dark === true, s.themes.map(t => t.name));
    ok('换明暗时没给的底色、文字色自动补齐，不会深底配深字', t2.bg === '#0e1117' && t2.text === '#e7eaf1' && t2.panel === '#151922' && t2.accent === '#f0638a' && e.diff.some(x => x.k === 'dark') && e.diff.some(x => x.k === 'text'), { bg: t2.bg, text: t2.text, diff: e.diff.map(x => x.k) });
    await act('themes', { themes: PRESETS, ti: 0, by: 'check' });
    e = await act('themeAsk', { agent: 'fake1', text: '看不清', r: RID }); s = await state();
    ok('它给的文字颜色和背景太接近：不采用，并说明', e.ok && e.diff.length === 0 && /文字的颜色和背景太接近/.test(e.note) && s.themes.length === 2 && s.themes[0].text === '#1a2233', e);
    e = await act('themeAsk', { agent: 'fake1', text: '乱写', r: RID }); s = await state();
    ok('它乱写的值：不认识的不采用，超范围的收回范围内，多余的字段丢掉', e.ok && e.diff.map(x => x.k).join() === 'radius' && s.themes[s.ti].radius === 28 && /没有采用：accent、font/.test(e.note) && !('evil' in s.themes[s.ti]) && s.themes[s.ti].font === 'sans', { e, t: s.themes[s.ti] });
    e = await act('themeAsk', { agent: 'fake1', text: '不给代码块', r: RID });
    ok('它没按格式回答：界面不动，把它说的话给你看', e.ok && e.diff.length === 0 && /没有找到可用的改动，界面没动。它说的是：我觉得现在这样就挺好/.test(e.note), e);
    e = await act('themeAsk', { agent: 'fake1', text: '主题出错', r: RID });
    ok('它出错了：报出来，界面不动', !e.ok && /假 agent 甲 出错了：假的错误：改不了/.test(e.error), e);
    e = await act('themeAsk', { agent: 'fake1', text: '想动手', r: RID }); s = await state();
    ok('它想顺手改文件：被拦下，只采用外观改动', e.ok && s.themes[s.ti].accent === '#17a673' && !fs.existsSync(path.join(DATA, 'scratch', 'fake_fake1.txt')), { e, files: fs.existsSync(path.join(DATA, 'scratch')) ? fs.readdirSync(path.join(DATA, 'scratch')) : null });
    const [a1, a2] = await Promise.all([act('themeAsk', { agent: 'fake1', text: '慢慢改 粉', r: RID }), sleep(60).then(() => act('themeAsk', { agent: 'fake2', text: '粉', r: RID }))]);
    ok('同时来两个改外观的要求：后来的那个先挡回', a1.ok && !a2.ok && /上一次还没改完/.test(a2.error), { a1, a2 });
    e = await act('themeAsk', { agent: 'fake9', text: '粉', r: RID });
    ok('不存在的 agent：报错', !e.ok, e);
    // 聊天里让它改：走协作工具
    await act('themes', { themes: PRESETS, ti: 1, by: 'check' });
    const op1 = ops.length;
    await send('@alpha #改主题({"accent":"#17a673","radius":8,"density":"compact"})'); r = await calm(RID); s = await state(); m = lastFrom(r, 'fake1');
    const t3 = s.themes[s.ti];
    ok('聊天里让它改：它用协作工具改，立刻生效', t3.accent === '#17a673' && t3.radius === 8 && t3.density === 'compact' && t3.from === '奶油气泡' && t3.msg === 'bubble' && s.themes[1].accent === '#f0638a', t3);
    ok('它拿到了改动清单，回复带「改了界面外观」的标记', /工具结果：改好了，已经生效：\n- 主色：#f0638a → #17a673\n- 圆角：20 px → 8 px\n- 疏密：宽松 → 紧凑/.test(r.msgs.filter(x => x.from === 'fake1').map(x => x.text).join('\n')) && r.msgs.some(x => x.from === 'fake1' && (x.tags || []).some(t => t.l === '改了界面外观')), r.msgs.filter(x => x.from === 'fake1').map(x => ({ t: x.text.slice(0, 120), tags: x.tags })));
    ok('群里有一行说明，页面也收到了可撤销的改动', sysHas(r, /假 agent 甲 改了界面外观：主色、圆角、疏密/) && ops.slice(op1).some(o => o.o === 'hub' && o.patch && o.patch.last.who === 'fake1' && o.patch.before.radius === 20));
    await send('@alpha #改主题({"accent":"#17a673"})'); r = await calm(RID);
    ok('给的值和现在一样：告诉它界面没有变化', /工具结果：界面没有变化/.test(lastFrom(r, 'fake1').text), lastFrom(r, 'fake1').text);
    await stop(); start(); await login(); s = await state();
    ok('重启以后，改出来的外观还在', s.themes.length === 3 && s.themes[s.ti].accent === '#17a673' && s.themes[s.ti].tmp === true, s.themes.map(t => [t.name, t.accent]));
  }

  if (want('look')) {
    console.log('二、agent 给自己设计形象');
    s = await state(); const before = s.agents.fake1; n0 = (await flog()).length;
    e = await act('agSelf', { id: 'fake1', r: RID }); s = await state(); r = await room(RID); log = (await flog()).slice(n0);
    const a = s.agents.fake1;
    ok('让它自己设计：新形象立刻生效', e.ok && e.changed && a.glyph === '新' && a.color === '#0e8f6f' && a.shape === 'round' && a.bubble === 'outline' && a.tone === 'strict' && a.toneNote === '每个结论都带依据' && !('junk' in a) && !('say' in a), { e, a: [a.glyph, a.color, a.shape, a.bubble, a.tone, a.toneNote] });
    ok('原来的形象留着，可以撤销', a.prevLook && a.prevLook.glyph === before.glyph && a.prevLook.color === before.color && a.prevLook.shape === before.shape && a.prevLook.tone === before.tone, a.prevLook);
    m = lastFrom(r, 'fake1');
    ok('它在群里说了一声，带上它自己的理由', m && (m.tags || []).some(t => t.l === '换了形象') && /我给自己换了个形象：头像字「新」，圆头像，消息用描边样式，口吻是严谨审稿。/.test(m.text) && /我负责把关，所以选了沉稳的绿色。/.test(m.text) && /点「撤销」/.test(m.text), m && m.text);
    ok('问的是临时会话，告诉了它别人在用什么颜色', log.length === 1 && log[0].mcp.length === 0 && log[0].text.includes('【请给你自己在 AgentHub 里设计一个形象】') && log[0].text.includes('假 agent 乙：#12a37f，头像字「乙」'), log[0] && log[0].text.slice(0, 400));
    n0 = (await flog()).length; await send('@alpha 你好'); await calm(RID); log = (await flog()).slice(n0);
    ok('口吻变了：下一轮把新的口吻要求重新告诉它', log[0].text.includes('每个结论都带依据'), log[0].text.slice(0, 600));
    e = await act('agSelf', { id: 'fake2', r: RID }); s = await state();
    ok('它觉得不用改：说明没有改动，不留撤销记录', e.ok && e.changed === false && /没有改动/.test(e.note) && !s.agents.fake2.prevLook, e);
    e = await act('agSelf', { id: 'fake3', r: RID });
    ok('它没按格式回答：报出来，形象不动', !e.ok && /没有找到可用的设计。它说的是：我不太会设计/.test(e.error), e);
    await act('agLook', { id: 'fake1', look: { ...a.prevLook, prevLook: null } }); s = await state();
    ok('撤销：回到原来的形象', s.agents.fake1.glyph === before.glyph && s.agents.fake1.color === before.color && s.agents.fake1.shape === before.shape && !s.agents.fake1.prevLook, s.agents.fake1);
    e = await act('agSelf', { id: 'claude', r: RID });
    ok('没接入的 agent 不能自己设计', !e.ok && /没法自己设计/.test(e.error), e);
  }
  if (want('att')) {
    console.log('四、附件：拖进来、粘贴、从本机选');
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const upload = (rid, name, buf, h = {}) => raw('POST', '/api/upload?r=' + encodeURIComponent(rid) + '&name=' + encodeURIComponent(name), { headers: { ...H(), 'Content-Type': 'application/octet-stream', Origin: BASE, 'Content-Length': buf.length, ...h }, body: buf });
    let u = await upload(RID, '草图 一.png', PNG); let j = JSON.parse(u.body);
    ok('把图片交给 Hub：存到 Hub 自己的数据目录里，登记在房间里', u.status === 200 && j.ok && j.up.kind === 'img' && j.up.name === '草图 一.png' && j.up.size === PNG.length && j.up.own === true && path.resolve(path.dirname(j.up.path)) === path.resolve(DATA, 'uploads', RID) && fs.readFileSync(j.up.path).equals(PNG), j);
    const up1 = j.up;
    r = await room(RID);
    ok('没有放进工作目录（不会弄脏你的项目）', !fs.readdirSync(WORK).some(f => /草图/.test(f)) && r.ups.some(x => x.id === up1.id), fs.readdirSync(WORK));
    let g = await raw('GET', '/api/upload?r=' + RID + '&u=' + up1.id, { headers: H() });
    ok('页面能把它显示出来', g.status === 200 && g.headers['content-type'] === 'image/png' && g.buf.equals(PNG) && /sandbox/.test(g.headers['content-security-policy'] || '') && g.headers['x-content-type-options'] === 'nosniff', { s: g.status, h: g.headers });
    g = await raw('GET', '/api/upload?r=' + RID + '&u=' + up1.id, { headers: HOST });
    ok('没有凭证读不到附件', g.status === 403, g.status);
    g = await raw('GET', '/api/upload?r=' + RID + '&u=../../token.txt', { headers: H() });
    ok('只认登记过的附件，编个名字读不到别的文件', g.status === 404, g.status);
    u = await upload(RID, '..\\..\\evil?.txt', Buffer.from('x')); j = JSON.parse(u.body);
    ok('文件名里的路径和怪字符被换掉，跑不出附件目录', u.status === 200 && path.resolve(path.dirname(j.up.path)) === path.resolve(DATA, 'uploads', RID) && !/[\\/:*?]/.test(j.up.name) && j.up.kind === 'file', j);
    u = await upload(RID, 'a.txt', Buffer.alloc(0));
    ok('空文件不收', u.status === 400 && /空的/.test(u.body), u.body);
    u = await upload(RID, 'a.txt', Buffer.from('x'), { 'Content-Length': 300 * 1024 * 1024 }).catch(e2 => ({ status: 0, body: String(e2) }));
    ok('超过上限的文件直接挡回，并说明该怎么办', u.status === 413 && /上限 200 MB/.test(u.body) && /从本机选/.test(u.body), u.status);
    u = await upload(RID, 'a.txt', Buffer.from('x'), { Origin: 'http://evil.example' });
    ok('别的网站发来的上传不收', u.status === 403, u.status);
    u = await raw('POST', '/api/upload?r=' + RID + '&name=a.txt', { headers: { ...HOST, 'Content-Type': 'application/octet-stream' }, body: 'x' });
    ok('没有凭证不能上传', u.status === 403, u.status);
    u = await upload('nope', 'a.txt', Buffer.from('x'));
    ok('房间不存在不能上传', u.status === 404, u.status);
    n0 = (await flog()).length;
    await send('@alpha 按这张草图说说你的看法\n（附件：' + up1.path + '）'); r = await calm(RID); log = (await flog()).slice(n0);
    ok('发出去以后，agent 拿到了文件的路径', log.length === 1 && log[0].text.includes('（附件：' + up1.path + '）'), log[0] && log[0].text.slice(-200));
    n0 = (await flog()).length; await act('agLook', { id: 'fake2', look: { tone: 'lively' } }); await send('@beta 你好'); await calm(RID); log = (await flog()).slice(n0);
    ok('给 agent 的说明里讲了「附件」是什么、该怎么看', log[0].text.includes('（附件：某个路径）') && log[0].text.includes('只读不改'), log[0].text.slice(0, 900));
    // 「每一步都先问你」的房间里：读你交给它的附件不用再问；读别的工作目录以外的文件照常要问
    const rs = await room(RID); await act('roomSave', { r: RID, name: rs.name, dir: rs.dir, iso: rs.iso, perm: 'ask', fallback: rs.fallback, lead: rs.lead });
    u = await upload(RID, '备忘.txt', Buffer.from('口令是海豹\n第二行\n', 'utf8')); j = JSON.parse(u.body);
    await send('@alpha #读附件 看看这个\n（附件：' + j.up.path + '）'); r = await calm(RID); m = lastFrom(r, 'fake1');
    const cardsOf = rr => rr.msgs.flatMap(x => (x.ex || []).filter(q => q.type === 'apv'));
    ok('读你交给它的附件：不弹审批卡片，直接读到', /读到了：口令是海豹/.test(m.text) && !cardsOf(r).some(q => q.title === '想读取文件'), { text: m.text, cards: cardsOf(r).map(q => q.title + ' ' + q.cmd) });
    fs.writeFileSync(path.join(WORK, '..', 'outside.txt'), '外面的文件\n');
    await send('@alpha #读外面'); const rq = await until(async () => { const rr = await room(RID); return cardsOf(rr).some(q => q.title === '想读取文件' && q.pending) ? rr : null; }, 8000, '读别的文件时弹出审批');
    const cm = rq.msgs.find(x => (x.ex || []).some(q => q.type === 'apv' && q.pending));
    ok('读别的工作目录以外的文件：照常先问你', !!cm && /outside\.txt/.test(cm.ex[0].cmd), cm && cm.ex[0]);
    await act('apv', { r: RID, m: cm.id, i: 0, d: 'no' }); await calm(RID);
    const nCards = cardsOf(await room(RID)).length;
    await send('@alpha #命令读附件 再看一眼\n（附件：' + j.up.path + '）'); r = await calm(RID); m = lastFrom(r, 'fake1');
    ok('用一条「只读这一个附件」的命令来读：也不用再问', /读到了：口令是海豹/.test(m.text) && cardsOf(r).length === nCards, { text: m.text, cards: cardsOf(r).length - nCards });
    await send('@alpha #命令读附件并删 再看一眼\n（附件：' + j.up.path + '）'); const rq2 = await until(async () => { const rr = await room(RID); return cardsOf(rr).some(q => q.pending) ? rr : null; }, 8000, '命令里夹了别的动作时弹出审批');
    const cm2 = rq2.msgs.find(x => (x.ex || []).some(q => q.type === 'apv' && q.pending));
    ok('命令里除了读附件还夹着别的动作：照常先问你', !!cm2 && cm2.ex[0].title === '想运行一条命令' && /Remove-Item/.test(cm2.ex[0].cmd), cm2 && cm2.ex[0]);
    await act('apv', { r: RID, m: cm2.id, i: 0, d: 'no' }); await calm(RID);
    const nC2 = cardsOf(await room(RID)).length;
    await send('@alpha #外部读附件 再看一眼\n（附件：' + j.up.path + '）'); r = await calm(RID); m = lastFrom(r, 'fake1');
    ok('有的 agent 会先申请「访问工作目录以外的这个文件」：是你给的附件就不用再问', /可以访问了/.test(m.text) && cardsOf(r).length === nC2, { text: m.text, cards: cardsOf(r).length - nC2 });
    await send('@alpha #外部读附件别处'); const rq3 = await until(async () => { const rr = await room(RID); return cardsOf(rr).some(q => q.pending) ? rr : null; }, 8000, '申请访问别的文件时弹出审批');
    const cm3 = rq3.msgs.find(x => (x.ex || []).some(q => q.type === 'apv' && q.pending));
    ok('申请访问的不是附件：照常先问你', !!cm3 && /outside\.txt/.test(cm3.ex[0].cmd), cm3 && cm3.ex[0]);
    await act('apv', { r: RID, m: cm3.id, i: 0, d: 'no' }); await calm(RID);
    const P = 'D:\\data\\uploads\\r1\\abc-备忘 (1).txt', PS = [P], yes = c => plainRead(c, PS), dbl = P.replace(/\\/g, '\\\\');
    ok('认得出的「只读一个附件」的写法', yes("Get-Content -LiteralPath '" + dbl + "' -Raw -Encoding UTF8") && yes("Get-Content '" + P + "'") && yes("cat '" + P + "'") && yes("type '" + P + "'") && yes("gc -Path '" + P + "' -TotalCount 50") && yes("get-content -literalpath '" + P.toLowerCase() + "' -raw"), null);
    const bad = ["Get-Content '" + P + "'; Remove-Item x", "Get-Content '" + P + "' | iex", "Get-Content '" + P + "' > out.txt", "Get-Content '" + P + "' && del x", "Get-Content '" + P + "'\nRemove-Item x", "Get-Content 'D:\\data\\uploads\\r1\\other.txt'", "Get-Content '" + P + "' 'C:\\secret.txt'", "Get-Content \"$(rm x)" + P + "\"", "Remove-Item '" + P + "'", "Get-Content '" + P + "' -Wait", "powershell -c \"Get-Content '" + P + "'\"", "Get-Content 'abc-备忘 (1).txt'", "Get-Content '" + P + "\\..\\..\\..\\secret.txt'", ''];
    ok('别的写法一律不算（夹了别的命令、管道、重定向、读的不是附件、相对路径……）', bad.every(c => !yes(c)) && !plainRead("Get-Content '" + P + "'", []), bad.filter(yes));
    await act('roomSave', { r: RID, name: rs.name, dir: rs.dir, iso: rs.iso, perm: rs.perm, fallback: rs.fallback, lead: rs.lead });
    await act('upDel', { r: RID, id: up1.id }); r = await room(RID);
    ok('已经发出去的附件删不掉（聊天记录里还要显示）', r.ups.some(x => x.id === up1.id) && fs.existsSync(up1.path));
    u = await upload(RID, '不要了.png', PNG); j = JSON.parse(u.body);
    await act('upDel', { r: RID, id: j.up.id }); r = await room(RID);
    ok('还没发出去就不要了的附件：记录和文件一起删掉', !r.ups.some(x => x.id === j.up.id) && !fs.existsSync(j.up.path));
    await stop(); start(); await login(); r = await room(RID);
    ok('重启以后附件还在', r.ups.some(x => x.id === up1.id) && (await raw('GET', '/api/upload?r=' + RID + '&u=' + up1.id, { headers: H() })).status === 200);
    const r9 = await act('newRoom', { name: '临时房间', use: 'code', dir: WORK, mem: ['fake1'], iso: 'shared' });
    u = await upload(r9.id, 'x.png', PNG); j = JSON.parse(u.body);
    await act('delRoom', { r: r9.id });
    ok('删掉房间：Hub 替它存的附件一起清掉', !fs.existsSync(j.up.path) && !fs.existsSync(path.join(DATA, 'uploads', r9.id)), fs.existsSync(path.join(DATA, 'uploads')) ? fs.readdirSync(path.join(DATA, 'uploads')) : null);
  }
  if (want('task')) {
    console.log('三、任务的「等你」状态');
    const task = async (title, to) => { await act('taskAdd', { r: RID, title }); const x = (await room(RID)).tasks.find(t => t.title === title); await act('taskAssign', { r: RID, id: x.id, to }); return x.id; };
    const tk = async id => (await room(RID)).tasks.find(t => t.id === id);
    const pend = async type => until(async () => { const x = await room(RID); return cards(x).filter(q => q.x.type === type && q.x.pending).pop() || null; }, 8000, '卡片出现');
    let id = await task('要批准才能做的活 #跑命令', 'fake1'); await act('taskStart', { r: RID, id });
    c = await pend('apv'); let t = await tk(id);
    ok('任务做到一半要你批准：挪到「等你」，写明在等什么', t.state === 'wait' && t.why === '等你批准', t);
    await act('apv', { r: RID, m: c.m.id, i: c.i, d: 'ok' }); await calm(RID); t = await tk(id);
    ok('批准以后接着做，做完进「完成」', t.state === 'done' && t.why === '' && !('nw' in t && t.nw), t);
    id = await task('要先问清楚的活 #提问', 'fake2'); await act('taskStart', { r: RID, id });
    c = await pend('ask'); t = await tk(id);
    ok('它中途向你提问：任务在「等你」', t.state === 'wait' && t.why === '等你回答', t);
    await act('ask', { r: RID, m: c.m.id, i: c.i, k: 0 }); await calm(RID); t = await tk(id);
    ok('回答以后做完', t.state === 'done', t);
    id = await task('问完就收工的活 #问用户(用哪个方案|甲方案|乙方案)', 'fake1'); await act('taskStart', { r: RID, id });
    c = await pend('ask'); await calm(RID); t = await tk(id);
    ok('它用协作工具问完就先收工了：任务不算完成，留在「等你」', t.state === 'wait' && t.why === '等你回答它的问题', t);
    n0 = (await flog()).length;
    await act('ask', { r: RID, m: c.m.id, i: c.i, k: 1 });
    await until(async () => (await flog()).length > n0, 8000, '答案送到'); await calm(RID); t = await tk(id); log = (await flog()).slice(n0);
    ok('你回答以后，答案送回给它，它接着做完，任务才进「完成」', t.state === 'done' && log.length === 1 && log[0].text.includes('【用户回答了你的提问】') && log[0].text.includes('乙方案'), { t, log: log.map(l => l.text.slice(-120)) });
    id = await task('等着等着被叫停的活 #跑命令', 'fake3'); await act('taskStart', { r: RID, id });
    await pend('apv'); await act('stop', { r: RID }); await calm(RID); t = await tk(id);
    ok('在「等你」的时候点停止：任务回到「待办」，写明被叫停了', t.state === 'todo' && t.why === '被叫停了', t);
    id = await task('问了以后房间重启的活 #问用户(继续吗|继续|算了)', 'fake2'); await act('taskStart', { r: RID, id });
    await pend('ask'); await calm(RID);
    await stop(); start(); await login(); t = await tk(id);
    ok('Hub 重启：等着的任务回到「待办」，不会一直挂在「等你」', t.state === 'todo' && !('nw' in t), t);
  }
  if (want('copy')) {
    console.log('五、每个 agent 一份独立副本');
    const REPO = path.join(TMP, 'repo'), G = (cwd, ...a) => execFileSync('git', ['-c', 'core.hooksPath=' + path.join(TMP, 'nohooks'), ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const rd = (dir, p) => fs.readFileSync(path.join(dir, p), 'utf8'), wr = (dir, p, t) => { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), t); };
    const has = (dir, p) => fs.existsSync(path.join(dir, p));
    const lf = s => s.replace(/\r\n/g, '\n');
    fs.mkdirSync(REPO); G(REPO, 'init', '-q', '.'); G(REPO, 'config', 'user.name', 'tester'); G(REPO, 'config', 'user.email', 'tester@localhost');
    wr(REPO, 'a.txt', 'line1\nline2\nline3\nline4\nline5\n'); wr(REPO, 'b.txt', 'b1\n'); wr(REPO, 'sub/c.txt', 'deep\n'); wr(REPO, '文档/说明 一.txt', '第一行\n第二行\n第三行\n'); wr(REPO, '.gitignore', 'ignored.log\n');
    wr(REPO, 'x.txt', 'x1\nx2\nx3\nx4\nx5\n'); wr(REPO, 'y.txt', 'y1\ny2\ny3\n'); wr(REPO, 'z.txt', 'z1\nz2\nz3\n');
    // 用户项目里自己装的钩子：Hub 干活时一个都不该被触发
    for (const hk of ['post-checkout', 'pre-commit', 'post-commit', 'post-index-change']) wr(REPO, '.git/hooks/' + hk, '#!/bin/sh\necho ' + hk + ' >> "$(git rev-parse --git-common-dir)/HOOK_RAN"\n');
    G(REPO, '-c', 'core.hooksPath=' + path.join(TMP, 'nohooks'), 'add', '-A'); G(REPO, '-c', 'core.hooksPath=' + path.join(TMP, 'nohooks'), 'commit', '-q', '-m', 'init');
    G(REPO, 'branch', 'feature');
    wr(REPO, 'b.txt', 'b1\n还没提交的一行\n'); wr(REPO, 'u.txt', '没纳入 git 的新文件\n'); wr(REPO, 'ignored.log', 'zzz'); fs.writeFileSync(path.join(REPO, 'big.bin'), Buffer.alloc(51 * 1024 * 1024));
    const HEAD0 = G(REPO, 'rev-parse', 'HEAD'), refs0 = G(REPO, 'for-each-ref'), stat0 = G(REPO, 'status', '--porcelain');
    const mainClean = () => G(REPO, 'rev-parse', 'HEAD') === HEAD0 && G(REPO, 'for-each-ref') === refs0 && G(REPO, 'stash', 'list') === '' && G(REPO, 'diff', '--cached', '--name-only') === '' && G(REPO, 'symbolic-ref', 'HEAD') === 'refs/heads/' + G(REPO, 'branch', '--show-current');

    e = await act('newRoom', { name: '副本房间', use: 'code', dir: WORK, mem: ['fake1'], iso: 'copy' });
    ok('不是 git 项目的目录：不让选「各自独立副本」，说明原因', !e.ok && /要求这个目录是 git 项目/.test(e.error), e);
    e = await act('newRoom', { name: '副本房间', use: 'code', dir: path.join(REPO, 'sub'), mem: ['fake1'], iso: 'copy' });
    ok('填的是 git 项目里的子目录：提示要填最上层的目录', !e.ok && /最上层/.test(e.error), e);
    const EMPTY = path.join(TMP, 'empty'); fs.mkdirSync(EMPTY); G(EMPTY, 'init', '-q', '.');
    e = await act('newRoom', { name: '副本房间', use: 'code', dir: EMPTY, mem: ['fake1'], iso: 'copy' });
    ok('git 项目还没提交过任何东西：说明没法做副本', !e.ok && /还没有提交过/.test(e.error), e);
    e = await act('newRoom', { name: '副本房间', use: 'code', dir: REPO, mem: ['fake1', 'fake2'], iso: 'copy' });
    ok('git 项目可以建「各自独立副本」的房间', e.ok && e.id, e);
    const CR = e.id, C1 = path.join(DATA, 'copies', CR, 'fake1'), C2 = path.join(DATA, 'copies', CR, 'fake2');
    const say = text => act('send', { r: CR, text });
    const cp = async id => ((await room(CR)).copies || {})[id] || null;
    const pend = async (id, n, what) => until(async () => { const c = await cp(id); return c && c.n === n && !(await room(CR)).busy[id] ? c : null; }, 15000, what || (id + ' 的待合并数变成 ' + n));
    const turn = async (text, id, n) => { await say(text); await calm(CR); return pend(id, n); };

    n0 = (await flog()).length;
    c = await turn('@alpha 你好', 'fake1', 0); log = (await flog()).slice(n0); r = await room(CR);
    ok('第一次干活：给它建了一份副本，它就在副本里干活', log.length === 1 && path.resolve(log[0].cwd) === path.resolve(C1) && has(C1, 'a.txt') && has(C1, '.git') && path.resolve(c.dir) === path.resolve(C1), { cwd: log[0] && log[0].cwd, c });
    ok('主目录里还没提交的改动、没纳入 git 的新文件，一起带进了副本', lf(rd(C1, 'b.txt')) === lf(rd(REPO, 'b.txt')) && has(C1, 'u.txt') && has(C1, '文档/说明 一.txt'), { b: rd(C1, 'b.txt') });
    ok('被 .gitignore 忽略的文件不进副本；太大的没纳入 git 的文件不带，并且告诉你', !has(C1, 'ignored.log') && !has(C1, 'big.bin') && c.skipped === 1 && sysHas(r, /副本建好了.*1 个没纳入 git 的大文件没有带进副本/), { skipped: c.skipped });
    ok('建副本没有动你的项目：提交、分支、暂存区、工作区都和原来一样', mainClean() && G(REPO, 'status', '--porcelain') === stat0, { status: G(REPO, 'status', '--porcelain'), stat0 });
    ok('给它的说明里讲清了：自己的副本在哪、主目录在哪、不要自己提交、别人的副本在哪', log[0].text.includes(C1) && log[0].text.includes('主目录）在：' + REPO) && /不要自己做 git 提交/.test(log[0].text) && log[0].text.includes('- 假 agent 乙：' + C2) && !/claim_file/.test(log[0].text), log[0].text.slice(0, 1400));
    ok('它在自己的副本里用 git 看到的是干净的', G(C1, 'status', '--porcelain') === '', G(C1, 'status', '--porcelain'));

    c = await turn('@alpha 干活 #换(a.txt|line2|line2 改过) #写(new/n.txt|新文件\\n第二行\\n) #删(sub/c.txt) #换(文档/说明 一.txt|第二行|第二行（改）)', 'fake1', 4); r = await room(CR);
    const byp = Object.fromEntries(c.files.map(f => [f.path, f]));
    ok('它改的文件列在它的副本名下：改了什么、加减多少行都对', byp['a.txt'] && byp['a.txt'].st === 'mod' && byp['a.txt'].add === 1 && byp['a.txt'].del === 1 && byp['new/n.txt'].st === 'add' && byp['new/n.txt'].add === 2 && byp['sub/c.txt'].st === 'del' && byp['文档/说明 一.txt'].st === 'mod', c.files);
    ok('主目录一个字都没变，也不算进「主目录的改动」', lf(rd(REPO, 'a.txt')) === 'line1\nline2\nline3\nline4\nline5\n' && !has(REPO, 'new/n.txt') && has(REPO, 'sub/c.txt') && r.files.length === 0 && G(REPO, 'status', '--porcelain') === stat0);
    ok('第一次有改动时提醒你去哪里处理', sysHas(r, /假 agent 甲 的副本里有 4 个文件的改动还没合并/));
    e = await act('diff', { r: CR, path: 'a.txt', a: 'fake1' });
    ok('能逐行看它副本里的改动', e.ok && e.diff.copy === 'fake1' && e.diff.parts[0].lines.includes('d-line2') && e.diff.parts[0].lines.includes('a+line2 改过') && e.diff.mainChanged === false, e.diff);
    e = await act('diff', { r: CR, path: 'new/n.txt', a: 'fake1' });
    ok('新文件能看到全文', e.ok && e.diff.parts[0].lines.join('|') === 'h@@ 新文件 @@|a+新文件|a+第二行', e.diff && e.diff.parts);

    await say('@alpha #慢'); await until(async () => (await room(CR)).busy.fake1, 8000, '开始干活');
    e = await act('copyMerge', { r: CR, a: 'fake1' });
    ok('它正在干活的时候不能合并', !e.ok && /正在干活/.test(e.error), e);
    await act('stop', { r: CR }); await calm(CR); await pend('fake1', 4);

    e = await act('copyMerge', { r: CR, a: 'fake1', paths: ['a.txt'] }); c = await cp('fake1'); r = await room(CR);
    ok('只合并一个文件：主目录里那个文件变了，别的还留在副本里', e.ok && e.done === 1 && !e.conflicts.length && lf(rd(REPO, 'a.txt')) === 'line1\nline2 改过\nline3\nline4\nline5\n' && c.n === 3 && !has(REPO, 'new/n.txt'), { e, n: c.n });
    ok('主目录那个文件原来的换行符没被换掉', !/\r\n/.test(rd(REPO, 'a.txt')) && /\r\n/.test(rd(C1, 'a.txt')), { main: JSON.stringify(rd(REPO, 'a.txt')), copy: JSON.stringify(rd(C1, 'a.txt')) });
    ok('合并只动了工作区的文件：没有替你提交，也没有动暂存区和分支', mainClean() && /^ ?M a\.txt$/m.test(G(REPO, 'status', '--porcelain')), G(REPO, 'status', '--porcelain'));
    ok('合并过的文件记在「已经合并进主目录的」里，能看到是谁改的、改了什么', r.files.length === 1 && r.files[0].path === 'a.txt' && r.files[0].by === 'fake1' && r.files[0].src === 'merge' && sysHas(r, /已把 假 agent 甲 副本里 1 个文件的改动合并进主目录/), r.files);
    e = await act('diff', { r: CR, path: 'a.txt' });
    ok('合并以后还能翻出当时合进来的内容', e.ok && e.diff.parts.length && e.diff.parts[0].lines.includes('a+line2 改过'), e.diff && e.diff.parts);
    e = await act('copyMerge', { r: CR, a: 'fake1' }); c = await cp('fake1');
    ok('全部合并：新文件、删除、中文路径都到了主目录', e.ok && e.done === 3 && c.n === 0 && lf(rd(REPO, 'new/n.txt')) === '新文件\n第二行\n' && !has(REPO, 'sub/c.txt') && !has(REPO, 'sub') && /第二行（改）/.test(fs.readFileSync(path.join(REPO, '文档/说明 一.txt'), 'utf8')) && mainClean(), { e, n: c.n });
    e = await act('copyMerge', { r: CR, a: 'fake1' });
    ok('没有要合并的改动时，说明一下', !e.ok && /没有要合并的改动/.test(e.error), e);

    c = await turn('@alpha #出图', 'fake1', 1); r = await room(CR);
    const o1 = r.outs.find(o => o.path === 'shot_fake1.png');
    ok('它在副本里出的图，不用等合并就进了「产出物」', !!o1 && o1.by === 'fake1' && c.files[0].path === 'shot_fake1.png' && c.files[0].bin === true && !has(REPO, 'shot_fake1.png'), { outs: r.outs, c });
    ok('这张图能直接看', o1 && (await raw('GET', '/api/media?r=' + CR + '&o=' + o1.id, { headers: H() })).status === 200);
    await act('copyMerge', { r: CR, a: 'fake1' }); await pend('fake1', 0);
    ok('图也能合并进主目录', has(REPO, 'shot_fake1.png') && fs.readFileSync(path.join(REPO, 'shot_fake1.png')).equals(fs.readFileSync(path.join(C1, 'shot_fake1.png'))));

    console.log('  —— 跟上主目录 ——');
    wr(REPO, 'b.txt', 'b1\n还没提交的一行\n你后来又加的一行\n'); wr(REPO, 'main_only.txt', '你在主目录新建的\n'); fs.rmSync(path.join(REPO, 'u.txt'));
    await turn('@alpha 你好', 'fake1', 0);
    ok('副本里没有待处理的改动时，下次干活前自动跟上主目录的最新样子', lf(rd(C1, 'b.txt')) === lf(rd(REPO, 'b.txt')) && has(C1, 'main_only.txt') && !has(C1, 'u.txt') && lf(rd(C1, 'a.txt')) === lf(rd(REPO, 'a.txt')) && has(C1, 'new/n.txt') && G(C1, 'status', '--porcelain') === '', { b: rd(C1, 'b.txt'), st: G(C1, 'status', '--porcelain') });
    await turn('@alpha #换(x.txt|x4|x4 甲改)', 'fake1', 1);
    wr(REPO, 'b.txt', 'b1\n主目录又变了\n');
    await turn('@alpha 你好', 'fake1', 1);
    ok('副本里还有没合并的改动时不去动它（免得盖掉它的活）', !/主目录又变了/.test(rd(C1, 'b.txt')) && /x4 甲改/.test(rd(C1, 'x.txt')));

    console.log('  —— 两边都改了 ——');
    wr(REPO, 'x.txt', 'x1 你改的\nx2\nx3\nx4\nx5\n');
    e = await act('diff', { r: CR, path: 'x.txt', a: 'fake1' });
    ok('看改动时会提醒：主目录里这个文件后来也改过', e.ok && e.diff.mainChanged === true, e.diff && e.diff.mainChanged);
    e = await act('copyMerge', { r: CR, a: 'fake1' }); c = await cp('fake1'); r = await room(CR);
    ok('主目录和副本改的是同一个文件的不同地方：两边的改动合在一起', e.ok && e.done === 1 && e.both === 1 && !e.conflicts.length && lf(rd(REPO, 'x.txt')) === 'x1 你改的\nx2\nx3\nx4 甲改\nx5\n' && !/\r\n/.test(rd(REPO, 'x.txt')) && c.n === 0 && sysHas(r, /其中 1 个主目录里也改过，两边的改动合在了一起/), { e, x: rd(REPO, 'x.txt') });
    ok('合完以后它的副本里也是合好的那一版', lf(rd(C1, 'x.txt')) === 'x1 你改的\nx2\nx3\nx4 甲改\nx5\n');
    await turn('@alpha #换(y.txt|y2|y2 甲改) #换(z.txt|z2|z2 甲改) #写(same.txt|一样的内容\\n)', 'fake1', 3);
    wr(REPO, 'y.txt', 'y1\ny2 你改的\ny3\n'); wr(REPO, 'z.txt', 'z1\nz2 你也改了\nz3\n'); wr(REPO, 'same.txt', '一样的内容\n');
    e = await act('copyMerge', { r: CR, a: 'fake1' }); c = await cp('fake1'); r = await room(CR);
    ok('同一行两边都改了：不合、不覆盖，原样留着并且告诉你是哪几个', e.ok && e.done === 1 && e.conflicts.length === 2 && e.conflicts.every(x => x.kind === 'overlap' && /同一处也改过/.test(x.why)) && lf(rd(REPO, 'y.txt')) === 'y1\ny2 你改的\ny3\n' && lf(rd(REPO, 'z.txt')) === 'z1\nz2 你也改了\nz3\n' && c.n === 2 && sysHas(r, /还有 2 个文件合不上，留在副本里等你处理/), { e, n: c.n });
    ok('两边碰巧改成一样的：直接算合并好了', !c.files.some(f => f.path === 'same.txt'));
    e = await act('copyGive', { r: CR, a: 'fake1', path: 'y.txt' }); c = await cp('fake1');
    ok('选「用它的版本」：主目录换成它的，原来那一版留了备份', e.ok && lf(rd(REPO, 'y.txt')) === 'y1\ny2 甲改\ny3\n' && e.backup && lf(fs.readFileSync(e.backup, 'utf8')) === 'y1\ny2 你改的\ny3\n' && path.resolve(path.dirname(e.backup)) === path.resolve(DATA, 'backup', CR) && c.n === 1, { e, n: c.n });
    e = await act('copyTake', { r: CR, a: 'fake1', path: 'z.txt' }); c = await cp('fake1'); r = await room(CR);
    ok('选「留主目录的」：主目录不动，副本里换成主目录的版本，这个改动作废', e.ok && lf(rd(REPO, 'z.txt')) === 'z1\nz2 你也改了\nz3\n' && lf(rd(C1, 'z.txt')) === 'z1\nz2 你也改了\nz3\n' && c.n === 0 && sysHas(r, /`z\.txt` 保留主目录的版本/), { e, n: c.n, z: rd(C1, 'z.txt') });
    await turn('@alpha #删(b.txt) #换(a.txt|line5|line5 甲改) #写(both.txt|甲写的\\n)', 'fake1', 3);
    wr(REPO, 'b.txt', 'b1\n主目录又变了\n你还在改它\n'); fs.rmSync(path.join(REPO, 'a.txt')); wr(REPO, 'both.txt', '你写的\n');
    e = await act('copyMerge', { r: CR, a: 'fake1' });
    const kinds = Object.fromEntries(((e.conflicts) || []).map(x => [x.path, x.kind]));
    ok('它删了你改过的文件、它改了你删掉的文件、两边新建了同名文件：都不擅自处理', e.ok && e.done === 0 && kinds['b.txt'] === 'del' && kinds['a.txt'] === 'gone' && kinds['both.txt'] === 'both' && has(REPO, 'b.txt') && !has(REPO, 'a.txt') && rd(REPO, 'both.txt') === '你写的\n', { e });
    await act('copyTake', { r: CR, a: 'fake1', path: 'b.txt' }); await act('copyTake', { r: CR, a: 'fake1', path: 'a.txt' }); e = await act('copyGive', { r: CR, a: 'fake1', path: 'both.txt' }); c = await cp('fake1');
    ok('逐个选完以后都处理干净了', e.ok && c.n === 0 && has(C1, 'b.txt') && !has(C1, 'a.txt') && fs.readFileSync(path.join(REPO, 'both.txt'), 'utf8').replace(/\r/g, '') === '甲写的\n' && mainClean(), { n: c.n });

    // 它在副本里放了另一个 git 项目（比如克隆了一个仓库进来）
    const NEST = path.join(C1, 'vendor', 'lib'), GX = (...a) => G(NEST, '-c', 'user.name=x', '-c', 'user.email=x@localhost', ...a);
    fs.mkdirSync(NEST, { recursive: true }); GX('init', '-q', '.'); wr(NEST, 'f.txt', '别人的仓库\n'); GX('add', '-A'); GX('commit', '-q', '-m', 'x');
    c = await turn('@alpha 你好', 'fake1', 1);
    ok('它在副本里放了另一个 git 项目：单独标出来', c.files.length === 1 && c.files[0].path === 'vendor/lib/' && c.files[0].nested === true, c.files);
    e = await act('diff', { r: CR, path: 'vendor/lib/', a: 'fake1' });
    ok('点开它：说明这是嵌在里面的另一个 git 项目', e.ok && /嵌在里面的另一个 git 项目/.test(e.diff.parts[0].lines[0]), e);
    e = await act('copyMerge', { r: CR, a: 'fake1' }); const eg = await act('copyGive', { r: CR, a: 'fake1', path: 'vendor/lib/' });
    ok('合并时不替你搬这种目录，写明原因', e.ok && e.done === 0 && e.conflicts.length === 1 && e.conflicts[0].kind === 'nested' && /Hub 不替你搬/.test(e.conflicts[0].why) && !eg.ok && !has(REPO, 'vendor'), { e, eg });
    e = await act('copyDrop', { r: CR, a: 'fake1' }); c = await cp('fake1');
    ok('可以丢弃：整个目录删掉', e.ok && e.done === 1 && c.n === 0 && !has(C1, 'vendor'), { e, n: c.n });

    console.log('  —— 丢弃 ——');
    await turn('@beta #换(x.txt|x3|x3 乙改) #写(junk/t.txt|临时\\n) #写(keep.txt|要留的\\n)', 'fake2', 3);
    e = await act('copyDrop', { r: CR, a: 'fake2', paths: ['junk/t.txt'] }); c = await cp('fake2');
    ok('只丢弃一个文件：它新建的那个文件删掉了，别的改动还在', e.ok && e.done === 1 && !has(C2, 'junk/t.txt') && !has(C2, 'junk') && c.n === 2 && /x3 乙改/.test(rd(C2, 'x.txt')), { e, n: c.n });
    e = await act('copyDrop', { r: CR, a: 'fake2' }); c = await cp('fake2'); r = await room(CR);
    ok('全部丢弃：副本变回改动之前的样子，主目录不受影响', e.ok && e.done === 2 && c.n === 0 && !/乙改/.test(rd(C2, 'x.txt')) && !has(C2, 'keep.txt') && !has(REPO, 'keep.txt') && sysHas(r, /已丢弃 假 agent 乙 副本里 2 个文件的改动/) && G(C2, 'status', '--porcelain') === '', { e, n: c.n, st: G(C2, 'status', '--porcelain') });

    console.log('  —— 两个 agent 各改各的 ——');
    wr(REPO, 'p.txt', 'p1\np2\np3\np4\np5\n');
    await say('@all 开工'); await calm(CR); await pend('fake1', 0); await pend('fake2', 0);
    ok('两份副本都跟上了主目录', has(C1, 'p.txt') && has(C2, 'p.txt'));
    await say('@alpha #换(p.txt|p1|p1 甲改)'); await say('@beta #换(p.txt|p5|p5 乙改)'); await calm(CR); await pend('fake1', 1); await pend('fake2', 1);
    ok('两个 agent 同时改同一个文件，互不影响', /p1 甲改/.test(rd(C1, 'p.txt')) && !/乙改/.test(rd(C1, 'p.txt')) && /p5 乙改/.test(rd(C2, 'p.txt')) && !/甲改/.test(rd(C2, 'p.txt')) && lf(rd(REPO, 'p.txt')) === 'p1\np2\np3\np4\np5\n');
    await act('copyMerge', { r: CR, a: 'fake1' }); e = await act('copyMerge', { r: CR, a: 'fake2' });
    ok('先后合并：两个人的改动都进了主目录', e.ok && e.both === 1 && lf(rd(REPO, 'p.txt')) === 'p1 甲改\np2\np3\np4\np5 乙改\n', { e, p: rd(REPO, 'p.txt') });
    n0 = (await flog()).length;
    await say('@alpha #房间信息'); await calm(CR); r = await room(CR); m = lastFrom(r, 'fake1');
    ok('agent 查房间信息时能看到各自副本在哪', m.text.includes('你的副本（你的工作目录）：' + C1) && m.text.includes('用户的主目录：' + REPO) && m.text.includes('它的副本（只读）：' + C2) && !/文件认领/.test(m.text), m.text);

    console.log('  —— 协作流程、它自己提交、重启 ——');
    n0 = (await flog()).length;
    await act('flowReview', { r: CR, task: '给 p.txt 加一行 #改文件', author: 'fake1', reviewer: 'fake2', max: 1 }); await calm(CR, 600); log = (await flog()).slice(n0);
    const rv = log.find(l => l.agent === 'fake2' && /你是审稿人/.test(l.text));
    ok('接力互审：告诉审稿人作者的改动在作者的副本里，去那里看', !!rv && rv.text.includes('- 假 agent 甲：' + C1) && /没有合并进主目录/.test(rv.text) && rv.text.includes('fake_fake1.txt'), rv && rv.text.slice(0, 900));
    await pend('fake1', 1);
    G(C1, '-c', 'user.name=agent', '-c', 'user.email=agent@localhost', '-c', 'core.hooksPath=' + path.join(TMP, 'nohooks'), 'add', '-A'); G(C1, '-c', 'user.name=agent', '-c', 'user.email=agent@localhost', '-c', 'core.hooksPath=' + path.join(TMP, 'nohooks'), 'commit', '-q', '-m', 'agent 自己提交了');
    await turn('@alpha #写(after.txt|提交之后又写的\\n)', 'fake1', 2);
    ok('它在副本里自己做了 git 提交：没合并的改动照样列得出来', (await cp('fake1')).files.map(f => f.path).sort().join() === 'after.txt,fake_fake1.txt');
    await sleep(900);   // 存盘会攒 0.7 秒再写，等它写完再强行结束
    await stop(); start(); await login(); c = await cp('fake1');
    ok('Hub 重启：副本和里面没合并的改动都还在', c && c.n === 2 && has(C1, 'after.txt'), c);
    e = await act('copyMerge', { r: CR, a: 'fake1', paths: ['after.txt'] }); c = await cp('fake1');
    ok('只合并其中一个：另一个（它自己提交过的）还留在待处理里，不会被悄悄算成已合并', e.ok && e.done === 1 && c.n === 1 && c.files[0].path === 'fake_fake1.txt' && has(REPO, 'after.txt') && !has(REPO, 'fake_fake1.txt') && mainClean(), { e, c });

    console.log('  —— 收尾：拦住会丢东西的操作、清理 ——');
    e = await act('roomSave', { r: CR, name: '副本房间', dir: REPO, iso: 'shared', perm: 'edit', fallback: 'none', lead: null });
    ok('副本里还有没处理的改动：不让换回「共享目录」', !e.ok && /假 agent 甲 的副本里还有 1 个文件的改动没处理/.test(e.error) && has(C1, 'fake_fake1.txt'), e);
    e = await act('kick', { r: CR, id: 'fake1' });
    ok('也不让把它移出房间', !e.ok && /先合并进主目录或者丢弃/.test(e.error), e);
    const wl = () => G(REPO, 'worktree', 'list', '--porcelain').split('\n').filter(l => l.startsWith('worktree ')).length;
    ok('这时你的项目里登记着两份副本', wl() === 3, G(REPO, 'worktree', 'list'));
    e = await act('kick', { r: CR, id: 'fake2' }); r = await room(CR);
    ok('没有待处理改动的成员可以移出：它的副本和登记一起删掉', e.ok && !has(C2, '.') && wl() === 2 && !(r.copies || {}).fake2, { e, wl: wl() });
    // 副本目录还被它的进程占着的时候把它移出、马上又请回来：过几秒的补删不能把新建的副本删掉
    await act('invite', { r: CR, id: 'fake2' }); await turn('@beta 你好', 'fake2', 0);
    const hold = spawn(process.execPath, ['-e', 'setTimeout(()=>{},7000)'], { cwd: C2, stdio: 'ignore', windowsHide: true }); await sleep(600);
    e = await act('kick', { r: CR, id: 'fake2' }); const stuck = has(C2, '.');   // 被占着，这一下删不掉
    await act('invite', { r: CR, id: 'fake2' }); await turn('@beta #写(again.txt|又来了\\n)', 'fake2', 1);
    await sleep(7500); c = await cp('fake2'); r = await room(CR);
    ok('副本目录还被占着时把它移出、又马上请回来：新副本不会被稍后的清理误删，也不会被当成坏掉的副本', e.ok && stuck && has(C2, 'again.txt') && has(C2, 'p.txt') && c && c.n === 1 && !sysHas(r, /原来的副本用不了了/) && G(C2, 'status', '--porcelain') === '?? again.txt', { stuck, n: c && c.n, files: has(C2, '.') && fs.readdirSync(C2) });
    await act('copyDrop', { r: CR, a: 'fake2' }); e = await act('kick', { r: CR, id: 'fake2' });
    ok('之后照常能移出，副本和登记清干净', e.ok && !has(C2, '.') && wl() === 2, { e, wl: wl() });
    await act('copyDrop', { r: CR, a: 'fake1' });
    // 副本坏掉了（比如你自己清理过 .git/worktrees）：不删它的文件，挪到一边重新建
    await turn('@alpha #写(precious.txt|很重要\\n)', 'fake1', 1);
    const adm = path.resolve(fs.readFileSync(path.join(C1, '.git'), 'utf8').replace(/^gitdir:\s*/, '').trim()); fs.rmSync(adm, { recursive: true, force: true });
    await say('@alpha 你好'); await calm(CR); await pend('fake1', 0); r = await room(CR);
    const olds = fs.readdirSync(path.join(DATA, 'copies', CR)).filter(n => n.startsWith('fake1.old-'));
    ok('副本和你的项目对不上了：原来的文件挪到一边不删，重新建一份，并且告诉你挪到了哪', olds.length === 1 && has(path.join(DATA, 'copies', CR, olds[0]), 'precious.txt') && has(C1, 'a.txt') === has(REPO, 'a.txt') && has(C1, 'p.txt') && sysHas(r, /原来的副本用不了了.*挪到了/), { olds });
    e = await act('roomSave', { r: CR, name: '副本房间', dir: REPO, iso: 'shared', perm: 'edit', fallback: 'none', lead: null }); r = await room(CR);
    ok('都处理完以后可以换回「共享目录」：副本和登记都清掉', e.ok && r.iso === 'shared' && !has(C1, '.') && wl() === 1 && !Object.keys(r.copies || {}).length, { e, wl: wl() });
    n0 = (await flog()).length; await say('@alpha 你好'); await calm(CR); log = (await flog()).slice(n0);
    ok('换回共享目录后，它直接在主目录里干活', path.resolve(log[0].cwd) === path.resolve(REPO), log[0] && log[0].cwd);
    await act('roomSave', { r: CR, name: '副本房间', dir: REPO, iso: 'copy', perm: 'edit', fallback: 'none', lead: null });
    await turn('@alpha #写(lost.txt|没合并\\n)', 'fake1', 1);
    // 删房间的时候，副本目录正被别的进程占着：先记下来，等占用解除（这里是下次启动）再补删
    const hold2 = spawn(process.execPath, ['-e', 'setTimeout(()=>{},2500)'], { cwd: C1, stdio: 'ignore', windowsHide: true }); await sleep(600);
    e = await act('delRoom', { r: CR });
    const TRASH = path.join(DATA, 'copies', '.trash.json'), listed = () => { try { return JSON.parse(fs.readFileSync(TRASH, 'utf8')); } catch { return []; } };
    ok('删掉房间时副本目录被占着：房间照样删掉，没删掉的目录记进了补删清单，主目录不动', e.ok && has(C1, '.') && listed().length === 1 && path.resolve(listed()[0]) === path.resolve(C1) && !(await state()).rooms[CR] && !has(REPO, 'lost.txt') && has(REPO, 'p.txt'), { e, listed: listed() });
    await stop(); await new Promise(res => hold2.on('exit', res)); await sleep(300);
    const KEEP = path.join(DATA, 'copies', 'room-not-listed', 'fake1'); fs.mkdirSync(KEEP, { recursive: true }); fs.writeFileSync(path.join(KEEP, 'mine.txt'), 'x');
    start(); await login();
    ok('下次启动时补删：副本目录和登记都清掉了，清单也清空', !has(C1, '.') && wl() === 1 && !fs.existsSync(TRASH), { c1: has(C1, '.'), wl: wl(), listed: listed() });
    ok('补删只照清单办：不在清单里的目录、之前挪到一边的旧副本一概不动', fs.existsSync(path.join(KEEP, 'mine.txt')) && has(path.join(DATA, 'copies', CR, olds[0]), 'precious.txt'), fs.readdirSync(path.join(DATA, 'copies')));
    ok('从头到尾：没有替你提交、没有动分支和暂存区', mainClean(), { head: G(REPO, 'rev-parse', 'HEAD') === HEAD0, refs: G(REPO, 'for-each-ref') === refs0, cached: G(REPO, 'diff', '--cached', '--name-only') });
    ok('你项目里自己装的 git 钩子一次都没被触发', !has(REPO, '.git/HOOK_RAN'), has(REPO, '.git/HOOK_RAN') && rd(REPO, '.git/HOOK_RAN'));
  }
  if (want('clone')) {
    console.log('六、照样再开一间');
    const A0 = (await act('newRoom', { name: '原房间', use: 'research', dir: WORK, mem: ['fake1', 'fake2', 'fake3'], iso: 'shared' })).id;
    await act('setParent', { r: A0, id: 'fake2', p: 'fake1' }); await act('setParent', { r: A0, id: 'fake3', p: 'fake2' });
    await act('roomSave', { r: A0, name: '原房间', dir: WORK, iso: 'shared', perm: 'ask', fallback: 'lead', lead: 'fake1' });
    await act('budget', { r: A0, v: 777 }); await act('taskAdd', { r: A0, title: '不该带过去的任务' }); await act('noteAdd', { r: A0, text: '不该带过去的留言' });
    await act('send', { r: A0, text: '@alpha 你好' }); await calm(A0);
    e = await act('roomClone', { r: A0 }); s = await state(); const Bn = s.rooms[e.id] || {}, An = s.rooms[A0];
    ok('照样再开一间：工作目录、成员、编组、总指挥、放行策略、预算、用途都和原来一样', e.ok && Bn.dir === An.dir && Bn.members.join() === 'fake1,fake2,fake3' && JSON.stringify(Bn.hier) === JSON.stringify({ fake2: 'fake1', fake3: 'fake2' }) && Bn.lead === 'fake1' && Bn.perm === 'ask' && Bn.fallback === 'lead' && Bn.budget === 777 && Bn.kind === 'research' && Bn.iso === 'shared' && Bn.color === An.color, { e, Bn: { ...Bn, msgs: undefined } });
    ok('新房间的名字自动加序号，排在原房间的后面', Bn.name === '原房间 2' && s.order.indexOf(e.id) === s.order.indexOf(A0) + 1, { name: Bn.name, order: s.order });
    ok('新房间是空的：聊天记录、任务、留言、花费都没带过来，只有一句说明', (Bn.msgs || []).filter(x => !x.t).length === 0 && !Bn.tasks.length && !Bn.notes.length && Object.values(Bn.cost).every(x => x === 0) && sysHas(Bn, /照「原房间」开的/), { msgs: (Bn.msgs || []).map(x => x.text), tasks: Bn.tasks, notes: Bn.notes, cost: Bn.cost });
    ok('原房间原样不动', An.msgs.some(x => x.from === 'fake1') && An.tasks.length === 1 && An.notes.length === 1 && An.name === '原房间', { tasks: An.tasks.length, notes: An.notes.length });
    n0 = (await flog()).length; await act('send', { r: e.id, text: '@alpha 在新房间里' }); await calm(e.id); log = (await flog()).slice(n0);
    ok('agent 在新房间里从新的会话开始，不带原房间的上下文', log.length === 1 && log[0].resumed === false && log[0].turn === 1, log);
    const e2 = await act('roomClone', { r: e.id }); s = await state();
    ok('从「原房间 2」再照样开一间：叫「原房间 3」，编组照样带着', e2.ok && s.rooms[e2.id].name === '原房间 3' && s.rooms[e2.id].hier.fake3 === 'fake2', s.rooms[e2.id] && s.rooms[e2.id].name);
    const GONE = path.join(TMP, 'gone'); fs.mkdirSync(GONE); const G0 = (await act('newRoom', { name: '目录会消失', use: 'code', dir: GONE, mem: ['fake1'], iso: 'shared' })).id; fs.rmdirSync(GONE);
    e = await act('roomClone', { r: G0 }); s = await state();
    ok('原房间的工作目录已经不在了：说明原因，不开', !e.ok && /工作目录已经不在了/.test(e.error) && !Object.values(s.rooms).some(x => x.name === '目录会消失 2'), e);
    const GR = path.join(TMP, 'clonerepo'); fs.mkdirSync(GR); const git = (...a) => execFileSync('git', ['-c', 'user.name=check', '-c', 'user.email=check@example.invalid', ...a], { cwd: GR, encoding: 'utf8', windowsHide: true });
    git('init', '-q'); fs.writeFileSync(path.join(GR, 'a.txt'), 'a\n'); git('add', '.'); git('commit', '-q', '-m', 'init');
    const C0 = await act('newRoom', { name: '副本房间', use: 'code', dir: GR, mem: ['fake1', 'fake2'], iso: 'copy' });
    e = await act('roomClone', { r: C0.id }); s = await state();
    ok('「各自独立副本」的房间也能照样再开：新房间同样是独立副本，副本等用到时再建', C0.ok && e.ok && s.rooms[e.id].iso === 'copy' && Object.keys(s.rooms[e.id].copies || {}).length === 0, { C0, e });
    for (const id of [e.id, C0.id]) await act('delRoom', { r: id });
  }
  if (want('tune')) {
    console.log('七、思考强度');
    const ops2 = []; let buf2 = '';
    const es2 = http.get({ host: '127.0.0.1', port: PORT, path: '/api/events', headers: H() }, rs => { rs.setEncoding('utf8'); rs.on('data', ch => { buf2 += ch; let k; while ((k = buf2.indexOf('\n\n')) >= 0) { const blk = buf2.slice(0, k); buf2 = buf2.slice(k + 2); const mm = /^data: (.*)$/m.exec(blk); if (mm) { try { ops2.push(JSON.parse(mm[1])); } catch { /* 不是数据行 */ } } } }); });
    es2.on('error', () => {});
    const TR = (await act('newRoom', { name: '强度自查', use: 'code', dir: WORK, mem: ['fake2'], iso: 'shared' })).id;
    const lastLog = async () => { const L = (await flog()).filter(x => x.agent === 'fake2'); return L[L.length - 1]; };
    const say2 = async t => { await act('send', { r: TR, text: '@beta ' + t }); await calm(TR); return lastLog(); };
    await act('agModel', { id: 'fake2', model: '' }); await act('agEffort', { id: 'fake2', effort: '' });
    e = await act('agModels', { id: 'fake2' }); s = await state(); let a2 = s.agents.fake2;
    ok('打开形象面板时：连同模型清单拿到它自己报的档位和默认档', e.ok && a2.efforts.map(x => x.id).join() === 'low,high' && a2.effortDef === 'low' && (a2.effort || '') === '', { efforts: a2.efforts, def: a2.effortDef, effort: a2.effort });
    const l0 = await say2('第一句');
    ok('没选档位：什么都不带，按它自己的默认跑', l0.effort === '' && l0.effortReset === false, l0);
    e = await act('agEffort', { id: 'fake2', effort: 'ultra' });
    ok('它没有的档位：不收，并说明', !e.ok && /没有「ultra」这一档/.test(e.error), e);
    e = await act('agEffort', { id: 'fake2', effort: 'high' }); s = await state();
    ok('选一档：记下来了', e.ok && s.agents.fake2.effort === 'high', s.agents.fake2.effort);
    const l1 = await say2('第二句'); r = await room(TR);
    ok('下一轮起生效，而且接着原来的对话（会话没丢）', l1.effort === 'high' && l1.resumed === true && l1.sid === l0.sid && /思考强度：high/.test(lastFrom(r, 'fake2').text), { l1, text: lastFrom(r, 'fake2').text });
    e = await act('agEffort', { id: 'fake2', effort: '' }); const l2 = await say2('第三句');
    ok('改回「跟随默认」：告诉 agent 把这条旧对话恢复成它自己的默认档', e.ok && l2.effort === '' && l2.effortReset === true && l2.sid === l0.sid, l2);
    e = await act('agModel', { id: 'fake2', model: 'fake-big' }); s = await state(); a2 = s.agents.fake2; const l3 = await say2('第四句');
    ok('换模型：档位清单跟着换成这个模型的', e.ok && a2.efforts.map(x => x.id).join() === 'low,medium,high,max' && a2.effortDef === 'medium' && (a2.effort || '') === '', { efforts: a2.efforts, def: a2.effortDef });
    ok('恢复过一次以后不再重复恢复', l3.model === 'fake-big' && l3.effort === '' && l3.effortReset === false && l3.sid === l0.sid, l3);
    e = await act('agEffort', { id: 'fake2', effort: 'max' }); const l4 = await say2('第五句');
    ok('大模型才有的档位：能选、能用', e.ok && l4.effort === 'max' && l4.model === 'fake-big', l4);
    const t0 = ops2.length; e = await act('agModel', { id: 'fake2', model: 'fake-small' }); s = await state(); a2 = s.agents.fake2;
    await until(() => ops2.slice(t0).some(o => o.o === 'toast' && /没有原来选的那一档/.test(o.text)), 4000, '换模型后的提醒').catch(() => {});
    ok('换到没有那一档的模型：自动改回「跟随默认」并提醒', e.ok && (a2.effort || '') === '' && a2.efforts.map(x => x.id).join() === 'low,high' && ops2.slice(t0).some(o => o.o === 'toast' && /没有原来选的那一档/.test(o.text)), { effort: a2.effort, toasts: ops2.slice(t0).filter(o => o.o === 'toast') });
    const l5 = await say2('第六句');
    ok('这时旧对话也恢复成默认档', l5.model === 'fake-small' && l5.effort === '' && l5.effortReset === true, l5);
    await act('send', { r: TR, text: '@beta #慢' }); await until(async () => (await room(TR)).busy.fake2, 8000, '开始干活');
    e = await act('agEffort', { id: 'fake2', effort: 'high' });
    ok('它正在干活时改档位：先拦住', !e.ok && /正在干活/.test(e.error), e);
    await act('stop', { r: TR }); await calm(TR);
    e = await act('agEffort', { id: 'fake2', effort: 'high' });
    await act('themes', { themes: PRESETS, ti: 0, by: 'check' }); n0 = (await flog()).length;
    await act('themeAsk', { agent: 'fake2', text: '改成粉色', r: TR }); log = (await flog()).slice(n0);
    ok('改外观这类临时问答也用同一档', e.ok && log.length === 1 && log[0].effort === 'high' && /scratch/.test(log[0].cwd), log);
    await sleep(900); await stop(); start(); await login(); s = await state();
    ok('重启以后：选的档位还在', s.agents.fake2.effort === 'high' && s.agents.fake2.model === 'fake-small', { effort: s.agents.fake2.effort, model: s.agents.fake2.model });
    const l6 = await say2('重启之后');
    ok('重启以后接着原来的对话，档位照旧', l6.effort === 'high' && l6.resumed === true && l6.sid === l0.sid && l6.effortReset === false, l6);
    e = await act('agEffort', { id: 'fake2', effort: '' });
    ok('还没打开过形象面板（档位清单没取过）也能改回「跟随默认」', e.ok && ((await state()).agents.fake2.effort || '') === '', e);
    es2.destroy();
  }
  if (want('acp')) {
    console.log('八、ACP 这条线的思考强度（自己添加一个假 ACP agent，走真的 ACP 驱动，不调用模型）');
    const cmd = '"' + process.execPath + '" "' + path.join(HERE, 'fake-acp.mjs') + '" "--store=' + path.join(TMP, 'fake-acp-sessions.json') + '" --flip';
    const add = await act('agAdd', { name: '假 ACP', cmd });
    ok('自己添加的 ACP agent 握手成功', add.ok && add.state === 'ready', add);
    const AID = add.id; s = await state(); const hd = '@' + s.agents[AID].handle;
    const AR = (await act('newRoom', { name: 'ACP 档位', use: 'code', dir: WORK, mem: [AID], iso: 'shared' })).id;
    const kv = t => Object.fromEntries(String(t || '').trim().split(';').map(x => x.split('=')));
    const say3 = async t => { const n = ((await room(AR)).msgs.slice(-1)[0] || {}).n || 0; await act('send', { r: AR, text: hd + ' ' + t }); const rr = await calm(AR); const mm = lastFrom(rr, AID); return { kv: kv(mm && mm.text), sys: rr.msgs.filter(x => x.t === 'sys' && x.n > n).map(x => x.text), text: mm && mm.text }; };
    const ag = async () => (await state()).agents[AID];
    e = await act('agModels', { id: AID }); let a3 = await ag();
    ok('打开形象面板：拿到 3 个模型，和它给新会话挑的那个模型的档位（清单只当参考）', e.ok && a3.models.length === 3 && a3.efforts.map(x => x.id).join() === 'low,medium,high' && a3.effortDef === 'low' && a3.effortKnown === true && a3.effortSoft === true, { efforts: a3.efforts, def: a3.effortDef, known: a3.effortKnown, soft: a3.effortSoft });
    e = await act('agEffort', { id: AID, effort: 'high' });
    let x = await say3('第一句'); a3 = await ag();
    ok('没选定模型、这条新会话它挑了个没有思考强度的模型：照常跑完，并在房间里说一声', e.ok && x.kv.model === 'm-plain' && x.kv.n === '1' && x.sys.some(t => /思考强度没有设上/.test(t)), x);
    ok('用户选的那一档没有被悄悄清掉；面板上的清单换成了它这次用的模型的', a3.effort === 'high' && a3.efforts.length === 0 && a3.effortKnown === true, { effort: a3.effort, efforts: a3.efforts });
    e = await act('agModel', { id: AID, model: 'm-four' }); a3 = await ag();
    ok('选定一个模型：清单换成这个模型的四档，默认 high；原来选的 high 这里有，留着', e.ok && a3.efforts.map(z => z.id).join() === 'off,low,high,max' && a3.effortDef === 'high' && a3.effort === 'high' && a3.effortSoft === false, { efforts: a3.efforts, def: a3.effortDef, effort: a3.effort });
    x = await say3('第二句');
    ok('换模型以后接着用还开着的那条会话（第 2 轮），没有丢上下文', x.kv.model === 'm-four' && x.kv.effort === 'high' && x.kv.n === '2' && !x.sys.some(t => /没能接上|思考强度没有设上/.test(t)), x);
    e = await act('agEffort', { id: AID, effort: 'max' }); x = await say3('第三句');
    ok('换档位：下一轮生效，还是那条会话（第 3 轮）', e.ok && x.kv.effort === 'max' && x.kv.n === '3' && !x.sys.some(t => /没能接上|思考强度没有设上/.test(t)), x);
    e = await act('agModel', { id: AID, model: '' }); a3 = await ag();
    ok('用户自己把模型改回「跟随默认」、而它默认的模型没有 max 这一档：这时才改回「跟随默认」', e.ok && (a3.effort || '') === '' && a3.effortSoft === true && a3.efforts.length === 0, { effort: a3.effort, efforts: a3.efforts, soft: a3.effortSoft });   // 清单是它最近一次给新会话挑的那个模型的（m-plain，没有档位）
    e = await act('agModel', { id: AID, model: 'm-three' }); a3 = await ag();
    ok('再选定三档的模型：清单和默认档是这个模型的', e.ok && (a3.effort || '') === '' && a3.efforts.map(z => z.id).join() === 'low,medium,high' && a3.effortDef === 'low' && a3.effortSoft === false, { effort: a3.effort, efforts: a3.efforts });
    x = await say3('第四句');
    ok('这个模型按它自己的默认档 low 跑（第 4 轮）', x.kv.model === 'm-three' && x.kv.effort === 'low' && x.kv.n === '4' && !x.sys.some(t => /没能接上|思考强度没有设上/.test(t)), x);
    await act('agEffort', { id: AID, effort: 'medium' }); x = await say3('第五句');
    e = await act('agEffort', { id: AID, effort: '' }); const x2 = await say3('第六句');
    ok('选 medium 再改回「跟随默认」：先 medium，再回到 low（第 5、6 轮）', e.ok && x.kv.effort === 'medium' && x.kv.n === '5' && x2.kv.effort === 'low' && x2.kv.n === '6', { x, x2 });
    await act('agEffort', { id: AID, effort: 'high' }); await sleep(900);
    await stop(); start(); s = await login();
    a3 = await until(async () => { const z = (await state()).agents[AID]; return z && z.state === 'ready' ? z : null; }, 20000, '假 ACP agent 重新握手');
    ok('重启以后：自己添加的 agent、选的模型和档位都还在', a3.model === 'm-three' && a3.effort === 'high', { model: a3.model, effort: a3.effort });
    x = await say3('第七句');
    ok('重启以后接上旧会话（第 7 轮），模型和档位重新设上', x.kv.model === 'm-three' && x.kv.effort === 'high' && x.kv.n === '7' && !x.sys.some(t => /没能接上|思考强度没有设上/.test(t)), x);
    await act('delRoom', { r: AR }); e = await act('agDel', { id: AID });
    ok('删掉这个 agent', e.ok && !(await state()).agents[AID], e);
  }
  es.destroy();
} catch (err) { fatal = err; console.log('\n中途出错：' + (err && err.stack || err)); }
await stop();
if (V || fatal) { const tail = out.split('\n').filter(Boolean).slice(-25).join('\n'); if (tail) console.log('\n── Hub 的输出（最后几行）──\n' + tail); }
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 留着也无妨 */ }
const bad = checks.filter(c => !c.ok).length;
console.log('\n共 ' + checks.length + ' 项，失败 ' + bad + ' 项' + (fatal ? '（中途出错，后面的没跑）' : ''));
process.exit(bad || fatal ? 1 : 0);
