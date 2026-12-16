// AgentHub 的调度引擎：房间、点名分派、流式回复、审批、群发对比、用量、产出。
// 界面上看到的一切都由这里的状态决定；每次改动都推给浏览器并存盘。
import fs from 'node:fs';
import path from 'node:path';
import { uid, hhmm, DATA } from './store.mjs';
import { detectAll, HUB_ROOT } from './detect.mjs';
import { makeDriver, BUILTIN } from '../drivers/index.mjs';
import { preamble, catchup, P } from './prompts.mjs';
import { snapshot, changes, relTo, inside, isText, MEDIA, plainRead } from './files.mjs';
import { parseUnified, diffTexts, countLines } from './diff.mjs';
import { runShort } from './proc.mjs';
import { baseEnv, envInfo } from './env.mjs';
import { pathToFileURL } from 'node:url';
import { makeCollab } from './collab.mjs';
import { cleanPatch, cleanLook, themeDiff, jsonIn, snap as themeSnap, TLABEL, TKEYS } from './theme.mjs';
import { makeCopies, copyCheck } from './copies.mjs';
const CANCEL = Symbol('已停止');   // 等用户处理的卡片，被「停止」作废时用这个值

export const PERM = { ask: '每一步都先问你', edit: '改文件自动放行，跑命令先问', all: '全部自动放行' };
const SANDBOX = path.join(HUB_ROOT, 'sandbox');
// 还没做好的功能先关着，界面上对应的入口会是灰的。每做完一期放开一批。
export const FEATURES = { review: true, disc: true, lead: true, deleg: true, mail: true, iso: true, themeAgent: true, selfLook: true };
const LOOK = { shape: 'sq', bubble: 'soft', tone: 'concise', toneNote: '', permOv: 'room', model: '', effort: '' };
// 内置名册。前五个是已经对接好的；后面的是「装好以后填一条启动命令就能接」的预设。
const ROSTER = [
  { id: 'claude', handle: 'claude', name: 'Claude Code', vendor: 'Anthropic', glyph: 'Cl', color: '#d2703c', tone: 'concise' },
  { id: 'codex', handle: 'codex', name: 'Codex', vendor: 'OpenAI', glyph: 'Cx', color: '#12a37f', tone: 'strict' },
  // 模型都跟随各家自己的默认设置；默认的那个用不了时，在形象面板里换一个
  { id: 'opencode', handle: 'opencode', name: 'OpenCode', vendor: 'Anomaly', glyph: 'Oc', color: '#6d5efc', tone: 'lively' },
  { id: 'deepseek', handle: 'deepseek', name: 'DeepSeek Harness', vendor: 'DeepSeek', glyph: 'Ds', color: '#4d6bfe' },
  { id: 'agy', handle: 'antigravity', name: 'Antigravity', vendor: 'Google', glyph: 'Ag', color: '#8a56f0' },
  { id: 'gemini', handle: 'gemini', name: 'Gemini CLI', vendor: 'Google', glyph: 'Ge', color: '#1a9bd7', preset: true },
  { id: 'workbuddy', handle: 'workbuddy', name: 'WorkBuddy', vendor: '腾讯', glyph: 'Wb', color: '#1f9d8b', preset: true },
  { id: 'cursor', handle: 'cursor', name: 'Cursor Agent', vendor: 'Cursor', glyph: 'Cu', color: '#4b5563', preset: true },
  { id: 'copilot', handle: 'copilot', name: 'Copilot CLI', vendor: 'GitHub', glyph: 'Cp', color: '#8250df', preset: true },
  { id: 'qwen', handle: 'qwen', name: 'Qwen Code', vendor: '阿里', glyph: 'Qw', color: '#5b54e8', preset: true },
  { id: 'kimi', handle: 'kimi', name: 'Kimi Code', vendor: '月之暗面', glyph: 'Ki', color: '#273043', preset: true },
  { id: 'goose', handle: 'goose', name: 'Goose', vendor: 'AAIF', glyph: 'Go', color: '#5a6b2f', preset: true }
];
const short = (s, n = 160) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const brief = (t, n = 30) => { t = String(t).replace(/@[a-zA-Z][\w-]*\s*/g, '').replace(/^\/\w+\s*/, '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
const CNT = { read: ['读取', '个文件'], edit: ['修改', '个文件'], cmd: ['运行', '条命令'], search: ['搜索', '次'], fetch: ['联网', '次'], mcp: ['调用外部工具', '次'], hub: ['用协作工具', '次'], other: ['其他操作', '项'] };

export class Hub {
  constructor(store) {
    this.s = store; this.st = store.state; this.drivers = {}; this.det = {}; this.sess = new Map(); this.chains = new Map();
    this.waits = new Map(); this.snaps = new Map(); this.running = new Map(); this.ftimers = new Map(); // running: room.id → Map(aid → 这一轮)
    this.epochs = new Map(); this.gates = new Map(); // epochs：点「停止」时加一，排着队还没开始的那几轮就不再执行
    this.detecting = false; this.orphans = {};
    this.themeBusy = false; this.lookBusy = new Set(); this.copyTimers = new Map();
    this.initCollab();
  }
  // ───────────── 启动 ─────────────
  async init() {
    const A = this.st.agents;
    for (const d of ROSTER) {
      const saved = A[d.id] || {};
      A[d.id] = { ...LOOK, ...d, ...pick(saved, ['glyph', 'color', 'shape', 'bubble', 'tone', 'toneNote', 'permOv', 'model', 'effort', 'prevLook']), state: BUILTIN[d.id] ? 'checking' : 'none', ver: '', busy: null, wait: 0,
        found: d.found || (BUILTIN[d.id] ? '正在检查…' : '未安装'), link: d.preset ? '装好以后，点「加 agent」填它的 ACP 启动命令就能接入' : (BUILTIN[d.id] || {}).link || '' };
      delete A[d.id].preset;
    }
    for (const a of Object.values(A)) { // 用户自己加的
      if (a.custom) Object.assign(a, { ...LOOK, ...a, state: 'checking', busy: null, wait: 0, found: '自己添加的：' + a.custom.cmd, link: 'ACP 协议：' + a.custom.cmd });
      else if (!ROSTER.find(d => d.id === a.id)) { this.orphans[a.id] = a; delete A[a.id]; }   // 名册里已经没有的旧条目（自查用的假 agent 会从这里取回上次的形象）
    }
    for (const r of Object.values(this.st.rooms)) this._sanitize(r);
    try { this.copySweep(); } catch (e) { console.error('[hub] 清理上次没删干净的副本时出错', e.message); }
    if (this.st.firstRun) {
      fs.mkdirSync(SANDBOX, { recursive: true });
      const r = this._mkRoom({ id: 'sandbox', name: '试用房间', kind: 'code', color: '#3667f6', icon: 'zap', dir: SANDBOX, members: [] });
      this.st.rooms[r.id] = r; this.st.order.push(r.id); this.st.firstRun = false; this._starter = r.id;
      this.push(r, { t: 'sys', icon: 'info', ctx: false, text: '这是一个试用房间，工作目录是 `' + SANDBOX + '`，里面的文件可以随便折腾。输入 @ 点名让某个 agent 干活；要用在自己的项目上，点左边房间列表那里的 + 新建房间。' });
      this.s.touch('hub');
    }
    this.detect();
    this.reaper = setInterval(() => { for (const d of Object.values(this.drivers)) if (d && d.reap) d.reap(15 * 60 * 1000); }, 60 * 1000);
    this.reaper.unref();
  }
  _mkRoom(o) {
    return Object.assign({ kind: 'code', color: '#3667f6', icon: 'hash', dir: '', iso: 'shared', perm: 'edit', fallback: 'none', members: [], lead: null, hier: {},
      msgs: [], tasks: [], files: [], outs: [], docs: [], ups: [], mails: [], notes: [], claims: [], copies: {}, cost: {}, costx: {}, budget: 3000, disc: null, busy: {}, always: {}, sess: {}, diffs: {}, mseq: 0 }, o);
  }
  _sanitize(r) {
    Object.assign(r, { ...this._mkRoom({}), ...r }); r.busy = {};
    let n = 0; for (const m of r.msgs) { if (!(m.n > n)) m.n = n + 1; n = m.n; } r.mseq = Math.max(r.mseq || 0, n);
    if (r.disc && r.disc.state !== 'done') { r.disc.state = 'done'; r.disc.speaking = null; }
    for (const m of r.msgs) {
      if (m.streaming) { m.streaming = false; (m.tags = m.tags || []).push({ l: 'Hub 重启，这一轮中断了', c: 'warn' }); }
      for (const x of m.ex || []) {
        if (x.pending) { x.pending = false; if (x.type === 'apv') x.state = 'no'; if (x.type === 'ask') x.answer = '（Hub 重启，这个问题已失效）'; }
        if (x.type === 'plan' && x.state !== 'done' && x.state !== 'stop') { x.state = 'stop'; (x.items || []).forEach(it => { if (it.state === 'doing') it.state = 'fail'; }); }
        if (x.type === 'deleg' && !x.done) { x.done = true; x.fail = true; }
        if (x.type === 'cmp') { x.cols.forEach(c => { c.streaming = false; }); x.done = true; }
        if (x.type === 'disc' && x.d && x.d.state !== 'done') { x.d.state = 'done'; x.d.speaking = null; }
        if (x.type === 'flow' && !x.verdict) { x.verdict = 'stop'; x.sum = 'Hub 重启，流程中断了'; (x.steps || []).forEach(q => { if (q.s === 'now') q.s = 'bad'; }); }
      }
    }
    for (const t of r.tasks) { delete t.nw; if (t.state === 'doing' || t.state === 'wait') { t.state = 'todo'; t.why = ''; } }
    r.claims = (r.claims || []).filter(c => !c.auto);
  }
  // 检查本机装了哪些 agent，建立驱动
  detect() { if (!this.detP) this.detP = this._detect().finally(() => { this.detP = null; }); return this.detP; }
  async _detect() {
    this.detecting = true; this.s.send({ o: 'env', p: { detecting: true } });
    try {
      const det = this.det = await detectAll();
      const A = this.st.agents;
      for (const id of Object.keys(BUILTIN)) {
        const d = det[id] || {}, a = A[id]; if (!a) continue;
        a.ver = d.ver || ''; a.found = d.found || '未安装'; a.link = BUILTIN[id].link; a.loginCmd = d.loginCmd || '';
        a.state = !d.ok ? 'none' : d.login === 'need' ? 'login' : 'ready';
        if (d.ok && (!this.drivers[id] || this.drivers[id].det.exe !== d.exe)) {
          if (this.drivers[id]) this.drivers[id].shutdown();
          const drv = this.drivers[id] = makeDriver(id, d, a.name);
          if (drv) a.caps = drv.caps;
          if (id === 'codex' && drv) drv.onRate = rate => { A.codex.rate = rate; this.agentPatch('codex', ['rate']); };
        }
        if (!d.ok && this.drivers[id]) { this.drivers[id].shutdown(); delete this.drivers[id]; }
      }
      for (const a of Object.values(A)) if (a.custom) this._checkCustom(a);
      if (process.env.AGENTHUB_FAKE) { const m = await import(pathToFileURL(process.env.AGENTHUB_FAKE).href); m.install(this, { LOOK }); } // 只给自查脚本用：挂上不花钱的假 agent
      this.s.send({ o: 'agents', a: A });
      // 首次启动：把能用的 agent 拉进试用房间
      if (this._starter) {
        const r = this.st.rooms[this._starter]; this._starter = null;
        if (r) { r.members = ['claude', 'codex', 'opencode', 'deepseek', 'agy'].filter(id => A[id] && A[id].state === 'ready'); r.members.forEach(id => { r.cost[id] = 0; }); this.roomPatch(r, ['members', 'cost']); }
      }
    } catch (e) { console.error('[hub] 检测失败', e); }
    finally { this.detecting = false; this.s.send({ o: 'env', p: { detecting: false } }); }
  }
  async _checkCustom(a) {
    const drv = makeDriver(a.id, null, a.name, a.custom);
    if (!drv) { a.state = 'err'; a.found = '启动命令是空的'; this.agentPatch(a.id, ['state', 'found']); return; }
    try { await drv._start(); a.state = 'ready'; a.ver = (drv.agentInfo && drv.agentInfo.version) || ''; a.found = '自己添加的，握手成功：' + a.custom.cmd; a.caps = drv.caps; if (this.drivers[a.id]) this.drivers[a.id].shutdown(); this.drivers[a.id] = drv; }
    catch (e) { a.state = 'err'; a.found = '启动或握手失败：' + short(e.message, 200); drv.shutdown(); }
    this.agentPatch(a.id, ['state', 'ver', 'found', 'caps']);
  }
  // ───────────── 基础操作 ─────────────
  pub(r) { const { diffs, sess, always, lastDay, cpx, ...rest } = r; return rest; }
  snapshotState() {
    return { agents: this.st.agents, order: this.st.order, rooms: Object.fromEntries(Object.entries(this.st.rooms).map(([k, r]) => [k, this.pub(r)])), themes: this.st.themes, ti: this.st.ti,
      features: FEATURES, env: { ...envInfo(), root: HUB_ROOT, sandbox: SANDBOX, detecting: this.detecting } };
  }
  room(id) { const r = this.st.rooms[id]; if (!r) throw new Error('找不到这个房间'); return r; }
  agent(id) { const a = this.st.agents[id]; if (!a) throw new Error('找不到这个 agent'); return a; }
  ready(id) { const a = this.st.agents[id]; return !!a && a.state === 'ready' && !!this.drivers[id]; }
  members(r) { return r.members.filter(id => this.ready(id)); }
  push(room, m) {
    const now = new Date(), day = now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate();
    if (room.lastDay !== day) { room.lastDay = day; const d = { id: uid('m'), n: ++room.mseq, t: 'day', text: (now.getMonth() + 1) + '月' + now.getDate() + '日', ts: Date.now() }; room.msgs.push(d); this.s.send({ o: 'push', r: room.id, m: d }); }
    m.id = m.id || uid('m'); m.n = ++room.mseq; m.time = m.time || hhmm(now); m.ts = Date.now();
    room.msgs.push(m); this.s.send({ o: 'push', r: room.id, m }); this.s.touch(room.id); return m;
  }
  drop(room, m) { const i = room.msgs.indexOf(m); if (i < 0) return; room.msgs.splice(i, 1); this.s.send({ o: 'del', r: room.id, id: m.id }); this.s.touch(room.id); }
  patch(room, m) { this.s.send({ o: 'patch', r: room.id, m }); this.s.touch(room.id); }
  sys(room, text, icon, ctx) { return this.push(room, { t: 'sys', text, icon, ctx }); }
  roomPatch(room, keys) { const p = {}; for (const k of keys) p[k] = room[k]; this.s.send({ o: 'room', r: room.id, p }); this.s.touch(room.id); }
  agentPatch(id, keys) { const a = this.st.agents[id], p = {}; for (const k of keys) p[k] = a[k]; this.s.send({ o: 'agent', id, p }); if (keys.some(k => k in LOOK || k === 'glyph' || k === 'color' || k === 'custom' || k === 'prevLook')) this.s.touch('hub'); }
  setBusy(room, aid, label) {
    if ((room.busy[aid] || null) === (label || null)) return;
    if (label) room.busy[aid] = label; else delete room.busy[aid];
    this.s.send({ o: 'busy', r: room.id, a: aid, l: label || null });
  }
  permOf(room, aid) { const a = this.st.agents[aid]; return (a && a.permOv && a.permOv !== 'room') ? a.permOv : room.perm; }
  mentions(text) {
    const ids = []; let all = false; const A = Object.values(this.st.agents);
    String(text).replace(/@([a-zA-Z][a-zA-Z0-9_-]*)/g, (m, h) => { h = h.toLowerCase(); if (h === 'all') { all = true; return m; } const a = A.find(x => x.handle === h); if (a && !ids.includes(a.id)) ids.push(a.id); return m; });
    return { ids, all };
  }
  // 这句话是说给谁的：开头连着 @ 的那几个才算点名，后面再 @ 到的只是「提到」（比如「@甲 给 @乙 发个消息」只交给甲）；开头没有 @，句子里 @ 到的都算
  addressed(text) {
    const all = this.mentions(text), lead = /^\s*((?:@[a-zA-Z][a-zA-Z0-9_-]*[\s,，、和跟与]*)+)/.exec(String(text));
    const first = lead ? this.mentions(lead[1]) : null;
    if (!first || (!first.ids.length && !first.all)) return { ids: all.ids, all: all.all, refs: [] };
    return { ids: first.ids, all: first.all, refs: all.ids.filter(id => !first.ids.includes(id)) };
  }
  wait(key) { return new Promise(res => { this.waits.set(key, res); }); }
  settle(key, v) { const f = this.waits.get(key); if (!f) return false; this.waits.delete(key); f(v); return true; }
  addCost(room, aid, u) {
    const c = room.costx[aid] = room.costx[aid] || { in: 0, out: 0, cached: 0, usd: 0, turns: 0, approx: false };
    c.in += u.in || 0; c.out += u.out || 0; c.cached += u.cached || 0; if (u.usd) c.usd = Math.round((c.usd + u.usd) * 10000) / 10000; if (u.approx) c.approx = true; c.turns++;
    room.cost[aid] = Math.round((c.in + c.out) / 100) / 10;
    this.roomPatch(room, ['cost', 'costx']);
  }
  total(room) { return Object.values(room.cost).reduce((s, v) => s + (v || 0), 0); }
  // 用量到上限：停下来问用户
  budgetGate(room) {
    if (this.total(room) <= room.budget) return Promise.resolve(true);
    let g = this.gates.get(room.id);   // 同时有几件事要派，只问一次
    if (!g) { g = this._gate(room).finally(() => this.gates.delete(room.id)); this.gates.set(room.id, g); }
    return g;
  }
  async _gate(room) {
    const tot = this.total(room);
    const x = { type: 'ask', q: '这个房间的用量已经到上限了（' + tot.toFixed(1) + 'k / ' + room.budget + 'k）。要继续吗？', opts: ['继续，上限加 ' + Math.max(500, Math.round(room.budget / 2)) + 'k', '先停下'], pending: true };
    const m = this.push(room, { t: 'card', ex: [x] });
    const key = m.id + ':0'; this.asks.set(key, room.id);   // 房间被删时一起作废
    const k = await this.wait(key); this.asks.delete(key);
    x.pending = false; x.answer = k === 0 ? x.opts[0] : x.opts[1]; if (this.st.rooms[room.id]) this.patch(room, m);
    if (k === 0) { room.budget += Math.max(500, Math.round(room.budget / 2)); this.roomPatch(room, ['budget']); return true; }
    return false;
  }
  // ───────────── 会话 ─────────────
  cwdFor(room, aid) { return room.iso === 'copy' ? this.copyDir(room, aid) : room.dir; }   // 「各自独立副本」模式下，每个 agent 在自己的那一份里干活
  async session(room, aid) {
    const key = room.id + ':' + aid; let e = this.sess.get(key);
    if (e && !e.session.closed) return e.session;
    const drv = this.drivers[aid]; if (!drv) throw new Error(this.agent(aid).name + ' 还没接入');
    if (!fs.existsSync(room.dir)) throw new Error('工作目录不存在：' + room.dir);
    const info = this._info(room, aid), a = this.st.agents[aid], eff = a.effort || '';
    const session = await drv.open({ cwd: this.cwdFor(room, aid), resume: info.sid, model: a.model || undefined, effort: eff || undefined, effortReset: !eff && !!info.eff && !!info.sid, mcp: this.mcpFor(room, aid) });
    if ((info.eff || '') !== eff) { info.eff = eff; this.s.touch(room.id); }   // 记下这条会话上一次用的是哪一档
    this.sess.set(key, { session, room: room.id, aid });
    return session;
  }
  // 这个 agent 现在手上有没有活：任何房间里正在干，或者正在做改外观、设计形象这类临时问答
  agentIdle(aid) { for (const m of this.running.values()) if (m.has(aid)) return false; return !this.themeBusy && !this.lookBusy.has(aid); }
  // 让它的常驻进程退出，好放开它占着的目录。只在它手上没活时做；下次用到它会自己重新启动，并接上各个房间原来的会话。返回有没有停
  releaseAgent(aid) {
    const drv = this.drivers[aid]; if (!drv || typeof drv.release !== 'function' || !this.agentIdle(aid)) return false;
    this.dropSessions(e => e.aid === aid); drv.release(); return true;
  }
  dropSessions(pred) { for (const [k, e] of this.sess) if (pred(e)) { try { e.session.close(); } catch { /* 已经关了 */ } this.sess.delete(k); } }
  enqueue(key, fn) { const prev = this.chains.get(key) || Promise.resolve(); const p = prev.then(fn, fn); this.chains.set(key, p.catch(() => {})); return p; }
  _info(room, aid) { return room.sess[aid] = room.sess[aid] || { sid: null, mark: 0, got: [], intro: false }; }
  compose(room, aid, body, skip) {
    const info = this._info(room, aid), parts = [];
    if (!info.intro) { parts.push(preamble(room, aid, this.st.agents, { tools: this.mcpFor(room, aid).length > 0, copyDir: room.iso === 'copy' ? id => this.copyDir(room, id) : null })); info.intro = true; }
    const cu = catchup(room, aid, info, skip, this.st.agents); if (cu) parts.push(cu);   // 会同时推进 info 里的水位线
    parts.push(body);
    return parts.join('\n\n');
  }
  // ───────────── 一轮对话 ─────────────
  // o: { tags, to, sub, label, quiet（不单独出消息，用于群发对比的一栏）, onText, skip:[消息 id], readOnly }
  runTurn(room, aid, body, o = {}) {
    const key = room.id + ':' + aid, ep = this.epochs.get(key) || 0;
    return this.enqueue(key, () => (this.epochs.get(key) || 0) !== ep ? { stop: 'cancelled', error: null, text: '', m: null, ids: [], files: [], skipped: true } : this._turn(room, aid, body, o).catch(e => {
      console.error('[hub] 这一轮出错', e);
      this.setBusy(room, aid, null);
      if (this.st.rooms[room.id]) this.sys(room, this.agent(aid).name + ' 这一轮出错了：' + short(e.message, 300), 'alert', false);
      return { stop: 'error', error: e.message, text: '', m: null, ids: [], files: [] };
    }));
  }
  async _turn(room, aid, body, o) {
    if (!this.st.rooms[room.id] || !room.members.includes(aid)) return { stop: 'cancelled', error: null, text: '', m: null, ids: [], files: [] };
    const a = this.agent(aid), copy = room.iso === 'copy';
    let had = 0;
    if (copy) { this.setBusy(room, aid, '正在准备副本'); await this.copyEnsure(room, aid); had = (this._cp(room, aid) || {}).n || 0; }
    this.setBusy(room, aid, '正在连接');
    const session = await this.session(room, aid);
    const info = this._info(room, aid), was = { intro: info.intro, mark: info.mark, got: (info.got || []).slice() };
    const text = this.compose(room, aid, body, new Set(o.skip || []));
    // 一轮回复在聊天流里可能分成几段：中间插进审批或提问卡片时，卡片之后的话另起一条，保证从上到下就是发生的先后
    const ctx = { room, aid, o, m: null, segs: [], tagged: false, tool: null, cards: new Map(), lines: new Map(), buf: '', text: '', touched: new Set(), scanned: new Set(), ids: [], waitKeys: new Set(), cancelled: false, t0: Date.now() };
    if (!o.quiet) this._seg(ctx);
    const run = this.running.get(room.id) || new Map(); this.running.set(room.id, run); run.set(aid, { session, ctx });
    if (!copy && !this.snaps.has(room.id)) this.snaps.set(room.id, await snapshot(room.dir).catch(() => null));
    this.setBusy(room, aid, o.label || '正在思考');
    let r;
    try { r = await session.prompt(text, ev => { try { this._event(ctx, ev); } catch (e) { console.error('[hub] 处理事件出错', e); } }, { readOnly: !!o.readOnly }); }
    catch (e) { console.error('[hub] 这一轮出错', e); r = { stop: 'error', error: String((e && e.message) || e) }; }
    finally {
      run.delete(aid);
      for (const k of ctx.waitKeys) this.settle(k, CANCEL);
    }
    if (!r || !r.stop) r = { stop: 'error', error: '没有拿到这一轮的结果' };
    this._flushText(ctx); clearTimeout(ctx.pt); ctx.pt = null;
    if (r.stop === 'error' && !ctx.text && !ctx.lines.size) Object.assign(info, was);   // 话没送到：说明和补充的上下文下次重发
    if (r.auth) { a.state = 'login'; this.agentPatch(aid, ['state']); r.error = a.name + ' 还没登录。' + (a.loginCmd ? '请在终端里运行：' + a.loginCmd + ' ，登录后在「加 agent」里点「重新检测」。' : ''); this.dropSessions(e => e.aid === aid); }
    let m = ctx.m;
    if (!o.quiet) {
      if (m && ctx.segs.length > 1 && blank(m)) { this.drop(room, m); ctx.segs.pop(); m = null; }   // 卡片之后没再说话：多出来的空消息撤掉
      if (!m) m = ctx.segs[ctx.segs.length - 1] || null;
      if (!m && r.stop !== 'end') { ctx.m = null; m = this._seg(ctx); }
    }
    for (const [card, c] of ctx.cards) {   // 还显示「进行中」的工具行收个尾
      let ch = false;
      for (const l of c.lines) if (l.st === 'run') { l.st = 'end'; if (r.stop !== 'end') l.extra = '（没做完）'; ch = true; }
      if (ch) { this._card(card, c); if (c.m !== m) this.patch(room, c.m); }
    }
    if (m) {
      m.streaming = false;
      if (r.stop === 'cancelled') (m.tags = m.tags || []).push({ l: '已停止', c: 'warn' });
      if (r.stop === 'error') (m.tags = m.tags || []).push({ l: '出错了', c: 'bad' });
      if (!m.text.trim()) m.text = '';
      if (blank(m)) m.text = r.stop === 'error' ? '（没有回复）' : r.stop === 'cancelled' ? '（已停止，没有回复）' : '（这一轮没有文字回复）';
      if (m.ex && !m.ex.length) delete m.ex;
      this.patch(room, m);
    }
    if (r.stop === 'error' && r.error) this.sys(room, a.name + ' 这一轮出错了：' + short(r.error, 400), 'alert', false);
    if (r.note) this.sys(room, a.name + '：' + r.note, 'info', false);
    this.setBusy(room, aid, null);
    this.autoRelease(room, aid);
    if (copy) {
      // 这一轮之后它的副本里有哪些还没处理的改动
      const fl = await this.copyScan(room, aid).catch(e => { console.error('[hub] 数副本里的改动失败', e.message); return []; });
      ctx.touched.clear(); for (const f of fl) ctx.scanned.add(f.path);
      if (!had && fl.length && this.st.rooms[room.id]) this.sys(room, a.name + ' 的副本里有 ' + fl.length + ' 个文件的改动还没合并。在右边「产出」里可以逐个查看，合并进主目录或者丢弃', 'branch', false);
    } else await this._scan(room, aid, ctx).catch(e => console.error('[hub] 扫描改动失败', e.message));
    if (o.to && this.st.agents[o.to] && ctx.text) { room.mails.push({ from: aid, to: o.to, text: short(ctx.text, 400), time: hhmm() }); if (room.mails.length > 300) room.mails.shift(); this.roomPatch(room, ['mails']); }
    return { stop: r.stop, error: r.error || null, text: ctx.text, m, ids: ctx.ids.filter(id => room.msgs.some(x => x.id === id)), files: [...new Set([...ctx.touched, ...ctx.scanned])], asked: ctx.asked || 0 };
  }
  _flushText(ctx) {
    clearTimeout(ctx.ft); ctx.ft = null;
    if (!ctx.buf) return; const d = ctx.buf; ctx.buf = '';
    if (ctx.m) this.s.send({ o: 'delta', r: ctx.room.id, id: ctx.m.id, d });
    if (ctx.o.onText) ctx.o.onText(d);
    this.s.touch(ctx.room.id);
  }
  _patchSoon(ctx) { if (!ctx.m || ctx.pt) return; ctx.pt = setTimeout(() => { ctx.pt = null; this._flushText(ctx); if (ctx.m) this.patch(ctx.room, ctx.m); }, 150); }
  // 这一轮当前正在写的那条消息；没有就新起一条
  _seg(ctx) {
    if (ctx.m || ctx.o.quiet) return ctx.m;
    const o = ctx.o, tags = o.tags ? o.tags.map(t => ({ ...t })) : undefined;   // 这一轮被审批卡片切成几段时，每一段都带着这一轮的身份标记（审稿、正方、汇总…），不然结论那一段反而没有标记
    ctx.m = this.push(ctx.room, { from: ctx.aid, text: '', streaming: true, tags, to: o.to, sub: o.sub });
    ctx.segs.push(ctx.m); ctx.ids.push(ctx.m.id); ctx.tool = null; return ctx.m;
  }
  // 要插卡片了：把正在写的那条收住（还一个字没写就直接撤掉）
  _split(ctx) {
    const m = ctx.m; if (!m) return;
    this._flushText(ctx); clearTimeout(ctx.pt); ctx.pt = null;
    if (blank(m)) { this.drop(ctx.room, m); ctx.segs.pop(); ctx.tagged = false; }
    else { m.streaming = false; if (!m.text.trim()) m.text = ''; this.patch(ctx.room, m); }
    ctx.m = null; ctx.tool = null;
  }
  _card(card, c) {
    card.title = Object.entries(c.counts).map(([k, n]) => CNT[k][0] + ' ' + n + ' ' + CNT[k][1]).join(' · ');
    card.items = c.lines.slice(-60).map(l => short(l.title, 150) + (l.st === 'ok' ? ' ✓' : l.st === 'fail' ? ' ✗' : l.st === 'end' ? '' : ' …') + l.extra);
    if (c.lines.length > 60) card.items.unshift('……前面还有 ' + (c.lines.length - 60) + ' 项');
  }
  _event(ctx, ev) {
    const { room, aid } = ctx;
    if (ev.t === 'text') {
      let raw = ev.text || '';
      if (!raw && !ctx.m && !ctx.o.quiet) return;
      if (!(ctx.m ? ctx.m.text : ctx.o.quiet ? ctx.text : '')) { raw = raw.replace(/^[\r\n]+/, ''); if (!raw) return; }
      const m = this._seg(ctx), base = m ? m.text : ctx.text;
      const d = (ev.brk && base && !/\n\n$/.test(base) ? (/\n$/.test(base) ? '\n' : '\n\n') : '') + raw;
      if (!d) return;
      if (m && !m.text && ctx.text && !/\n\n$/.test(ctx.text)) ctx.text += '\n\n';   // 卡片之后新起的一段
      ctx.text += d; if (m) m.text += d; ctx.buf += d;
      if (!ctx.ft) ctx.ft = setTimeout(() => this._flushText(ctx), 60);
      if (ev.text) this.setBusy(room, aid, ctx.o.label || '正在回答');
      return;
    }
    if (ev.t === 'think') { if (!ctx.text) this.setBusy(room, aid, '正在思考'); return; }
    if (ev.t === 'sid') { const info = room.sess[aid]; if (info && info.sid !== ev.id) { info.sid = ev.id; this.s.touch(room.id); } this._effortSync(aid); return; }
    if (ev.t === 'note') {
      const info = this._info(room, aid), txt = short(ev.text, 300);
      if (ev.fresh) { const k = room.msgs[Math.max(0, room.msgs.length - 30)]; info.intro = false; info.mark = k ? k.n - 1 : 0; info.got = []; }
      else { info.notes = info.notes || []; if (info.notes.includes(txt)) return; info.notes.push(txt); if (info.notes.length > 20) info.notes.shift(); }
      this.sys(room, this.agent(aid).name + '：' + txt, 'info', false); return;
    }
    if (ev.t === 'usage') { this.addCost(room, aid, ev); return; }
    if (ev.t === 'tool') { this._tool(ctx, ev); return; }
    if (ev.t === 'ask') { this._approve(ctx, ev).catch(e => { console.error('[hub] 审批出错', e); try { ev.respond('deny'); } catch { /* 对方已经断开 */ } }); return; }
    if (ev.t === 'question') { this._question(ctx, ev).catch(e => { console.error('[hub] 提问出错', e); try { ev.respond(null); } catch { /* 对方已经断开 */ } }); return; }
  }
  _tool(ctx, ev) {
    const { room, aid } = ctx, kind = CNT[ev.kind] ? ev.kind : 'other';
    let line = ctx.lines.get(ev.id);
    if (!line) {
      line = { title: ev.title || '工具调用', kind, st: 'run', extra: '', card: null }; ctx.lines.set(ev.id, line);
      const m = this._seg(ctx);
      if (m) {
        if (!ctx.tool) { ctx.tool = { type: 'tool', pos: 'pre', title: '', items: [], open: false }; m.ex = [ctx.tool].concat(m.ex || []); ctx.cards.set(ctx.tool, { m, lines: [], counts: {} }); }
        const c = ctx.cards.get(ctx.tool); c.lines.push(line); c.counts[kind] = (c.counts[kind] || 0) + 1; line.card = ctx.tool;
      }
      if (ev.status === 'run') this.setBusy(room, aid, { cmd: '正在运行命令', edit: '正在改文件', read: '正在读文件', search: '正在搜索', fetch: '正在联网查', hub: '正在用协作工具' }[kind] || '正在用工具');
    } else if (ev.title && ev.title !== '工具调用' && ev.status === 'run') line.title = ev.title;
    if (ev.status !== 'run') line.st = ev.status;
    for (const f of ev.files || []) {
      const rel = relTo(this.cwdFor(room, aid), f.path); ctx.touched.add(rel);
      line.extra = '（+' + f.add + ' −' + f.del + '）';
      if (room.iso === 'copy' && !path.isAbsolute(rel)) { this.copyScanSoon(room, aid); continue; }   // 改在它自己的副本里：不算主目录的改动，稍后刷新它的待合并列表
      this.fileChange(room, rel, f.add, f.del, aid, f.lines, 'tool');
      this.autoClaim(room, aid, rel);
    }
    if (ev.status === 'fail' && ev.output) line.extra = '：' + short(ev.output, 120);
    if (line.card) {   // 这一行可能属于卡片之前的那一段：改的是它所在的那条消息
      const c = ctx.cards.get(line.card); this._card(line.card, c);
      if (c.m === ctx.m) this._patchSoon(ctx); else this.patch(room, c.m);
    }
  }
  async _approve(ctx, ev) {
    const { room, aid, o } = ctx, a = this.agent(aid);
    if (ev.kind === 'hub') return ev.respond('allow');
    // 读的正是用户自己交给它的附件：不用再问一遍（用读文件工具读，或者用一条只读这一个文件的命令读）
    if (((ev.kind === 'read' || ev.kind === 'other') && this._upRead(room, ev)) || (ev.kind === 'cmd' && plainRead(ev.detail, (room.ups || []).map(u => u.path)))) return ev.respond('allow');
    if (o.readOnly && ev.kind === 'edit') return ev.respond('deny', '这一轮你只看不改：不要动文件，把要说的写在回复里。');
    if (ev.kind === 'edit') {
      const c = this.claimBlock(room, aid, ev.detail);
      if (c) { const who = this.st.agents[c.by] ? this.st.agents[c.by].name : c.by; this.sys(room, '拦下了 ' + a.name + ' 对 `' + c.path + '` 的修改：这个文件正被 ' + who + ' 认领着', 'lock', false); return ev.respond('deny', '这个文件（' + c.path + '）正被 ' + who + ' 认领着' + (c.note ? '（' + c.note + '）' : '') + '，现在不能改。等它释放，或者跟它商量；不要换个办法绕过去。'); }
    }
    const bucket = (ev.kind === 'edit' || ev.kind === 'read' || ev.kind === 'search') ? 'edit' : 'cmd';
    const pm = this.permOf(room, aid);
    if (pm === 'all' || (pm === 'edit' && bucket === 'edit')) return ev.respond('allow');
    if (room.always[aid + ':' + bucket]) return ev.respond('allow');
    if (ctx.cancelled) return ev.respond('deny', '用户已经叫停了。');
    const title = ev.kind === 'edit' ? '想修改文件' : ev.kind === 'cmd' ? '想运行一条命令' : ev.kind === 'read' ? '想读取文件' : ev.kind === 'fetch' ? '想联网访问' : ev.kind === 'mcp' ? '想调用一个外部工具' : '想执行一个操作';
    const x = { type: 'apv', title, cmd: ev.detail || ev.title || '', why: (ev.why ? short(ev.why, 120) + ' · ' : '') + '策略：' + PERM[pm], state: 'pending', pending: true, bucket, pv: this._preview(ev.preview) };
    this._split(ctx);
    const m = this.push(room, { from: aid, text: '', ex: [x], sub: o.sub }); ctx.ids.push(m.id);
    a.wait = (a.wait || 0) + 1; this.agentPatch(aid, ['wait']);
    const prevLabel = room.busy[aid]; this.setBusy(room, aid, '等你批准');
    const key = m.id + ':0'; ctx.waitKeys.add(key);
    this.taskWait(room, o.task, '等你批准');
    const dec = await this.wait(key); ctx.waitKeys.delete(key);
    this.taskWait(room, o.task, null);
    x.pending = false; x.state = dec === 'ok' || dec === 'always' ? dec : 'no'; if (dec === CANCEL) x.why = '已停止，未执行';
    this.patch(room, m);
    a.wait = Math.max(0, (a.wait || 1) - 1); this.agentPatch(aid, ['wait']);
    if (dec === 'always') { room.always[aid + ':' + bucket] = true; this.s.touch(room.id); }
    ev.respond(dec === 'ok' || dec === 'always' ? 'allow' : 'deny', dec === CANCEL ? '用户已经叫停了。' : undefined);
    if (dec !== CANCEL) this.setBusy(room, aid, prevLabel && prevLabel !== '等你批准' ? prevLabel : '继续干活');
  }
  // 这次要读的是不是这个房间里用户交出来的附件（路径要一模一样；拿不准就不算，照常问）
  _upRead(room, ev) {
    const ups = room.ups || []; if (!ups.length) return false;
    const norm = p => path.resolve(p).toLowerCase();
    let want;
    if (ev.kind === 'other') {   // OpenCode 要碰工作目录以外的文件时，申请的是「访问这个文件（和它所在的目录）」：只认这一种形状
      let j = null; try { j = JSON.parse(String(ev.detail || '')); } catch { return false; }
      if (!j || typeof j !== 'object' || typeof j.filepath !== 'string' || Object.keys(j).some(k => k !== 'filepath' && k !== 'parentDir')) return false;
      if (j.parentDir != null && (typeof j.parentDir !== 'string' || norm(j.parentDir) !== norm(path.dirname(j.filepath)))) return false;
      want = [j.filepath];
    } else want = [ev.detail].concat(Array.isArray(ev.files) ? ev.files : []).filter(x => typeof x === 'string' && x.trim()).map(x => x.trim());
    if (!want.length || !want.every(p => path.isAbsolute(p))) return false;
    const have = new Set(ups.map(u => norm(u.path)));
    return want.every(p => have.has(norm(p)));
  }
  _preview(p) {
    if (!p) return null;
    let lines = null;
    if (Array.isArray(p.lines)) { lines = p.lines.slice(0, 40); if (p.lines.length > 40) lines.push('h…… 一共 ' + p.lines.length + ' 行，后面的省略 ……'); }
    else if (p.unified) lines = parseUnified(p.unified, { maxLines: 40 }).lines;
    else if (p.oldText != null) lines = diffTexts(p.oldText, p.text, { maxLines: 40 }).lines;
    else if (typeof p.text === 'string') { const L = p.text.replace(/\r\n/g, '\n').split('\n'); lines = L.slice(0, 30).map(l => 'a+' + l); if (L.length > 30) lines.push('h…… 一共 ' + L.length + ' 行，后面的省略 ……'); }
    return lines && lines.length ? lines : null;
  }
  async _question(ctx, ev) {
    const { room, aid } = ctx, a = this.agent(aid), answers = [];
    for (const q of ev.questions) {
      const x = { type: 'ask', q: (q.header ? '**' + q.header + '**　' : '') + q.q, opts: q.opts.map(o => o.label), descs: q.opts.map(o => o.desc), free: true, pending: true };
      this._split(ctx);
      const m = this.push(room, { from: aid, text: '', ex: [x], sub: ctx.o.sub }); ctx.ids.push(m.id);
      a.wait = (a.wait || 0) + 1; this.agentPatch(aid, ['wait']); this.setBusy(room, aid, '等你回答');
      const key = m.id + ':0'; ctx.waitKeys.add(key);
      this.taskWait(room, ctx.o.task, '等你回答');
      const k = await this.wait(key); ctx.waitKeys.delete(key);
      this.taskWait(room, ctx.o.task, null);
      a.wait = Math.max(0, (a.wait || 1) - 1); this.agentPatch(aid, ['wait']);
      x.pending = false;
      if (k === CANCEL) { x.answer = '（已停止，没有回答）'; this.patch(room, m); return ev.respond(null); }
      x.answer = typeof k === 'number' ? x.opts[k] : String(k); this.patch(room, m); answers.push(x.answer);
    }
    this.setBusy(room, aid, '继续干活');
    ev.respond(answers);
  }
  // ───────────── 产出：文件改动 ─────────────
  fileChange(room, rel, add, del, by, lines, src) {
    let f = room.files.find(x => x.path === rel);
    if (f) { f.add += add; f.del += del; f.by = by; f.ts = Date.now(); f.src = src; }
    else room.files.push(f = { path: rel, add, del, by, ts: Date.now(), src });
    if (path.isAbsolute(rel)) f.out = true;   // 不在房间的工作目录里
    if (lines && lines.length) {
      const d = room.diffs[rel] = room.diffs[rel] || [];
      d.push({ by, time: hhmm(), lines: lines.slice(0, 400) }); if (d.length > 4) d.shift();
      const keys = Object.keys(room.diffs); if (keys.length > 300) delete room.diffs[keys[0]];
    }
    clearTimeout(this.ftimers.get(room.id)); this.ftimers.set(room.id, setTimeout(() => { this.ftimers.delete(room.id); if (this.st.rooms[room.id]) this.roomPatch(room, ['files']); }, 200));
  }
  async _scan(room, aid, ctx) {
    const before = this.snaps.get(room.id); if (!before) return;
    const after = await snapshot(room.dir); this.snaps.set(room.id, after);
    let n = 0;
    for (const c of changes(before, after)) {
      if (ctx.touched.has(c.path) || n++ > 200) continue;
      ctx.scanned.add(c.path);
      const ext = path.extname(c.path).toLowerCase();
      if (MEDIA[ext]) { if (c.kind !== 'del') this.mediaOut(room, c.path, aid); continue; }
      if (c.kind === 'del') { this.fileChange(room, c.path, 0, 0, aid, ['h@@ 这个文件被删除了 @@'], 'scan'); const f = room.files.find(x => x.path === c.path); if (f) f.gone = true; continue; }
      const abs = path.join(room.dir, c.path);
      if (c.kind === 'add') {
        if (isText(abs)) { const t = fs.readFileSync(abs, 'utf8'); this.fileChange(room, c.path, countLines(t), 0, aid, ['h@@ 新文件 @@'].concat(t.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').slice(0, 300).map(l => 'a+' + l)), 'scan'); }
        else this.fileChange(room, c.path, 0, 0, aid, ['h@@ 新文件（不是文本，无法逐行显示）@@'], 'scan');
      } else { this.fileChange(room, c.path, 0, 0, aid, null, 'scan'); const f = room.files.find(x => x.path === c.path); if (f && f.src === 'scan') f.q = true; }
    }
  }
  outSrc(room, o) {   // 一个产出物现在在哪儿：独立副本模式下，没合并的还在作者自己的副本里
    if (room.iso === 'copy' && o.by && this.st.agents[o.by]) { const f = inside(this.copyDir(room, o.by), o.path); if (f && fs.existsSync(f)) return f; }
    return inside(room.dir, o.path);
  }
  mediaOut(room, rel, by, from = room.dir) {
    const ext = path.extname(rel).toLowerCase(), kind = MEDIA[ext];
    let o = room.outs.find(x => x.path === rel);
    if (o) { o.hist.push({ ver: o.ver, file: o.file || null }); o.ver++; o.by = by; o.ts = Date.now(); }
    else room.outs.push(o = { id: uid('o'), kind, title: path.basename(rel), path: rel, by, ver: 1, hist: [], ts: Date.now() });
    // 留一份当前版本的副本，之后被覆盖了也还能翻回去看（单个文件超过 50 MB 就不留）
    try {
      const abs = path.join(from, rel), sz = fs.statSync(abs).size;
      if (sz <= 50 * 1024 * 1024) { const dir = path.join(DATA, 'outs', room.id); fs.mkdirSync(dir, { recursive: true }); o.file = o.id + '-v' + o.ver + ext; fs.copyFileSync(abs, path.join(dir, o.file)); }
      else o.file = null;
    } catch { o.file = null; }
    this.roomPatch(room, ['outs']);
    return o;
  }
  async diffOf(roomId, rel, aid) {
    const room = this.room(roomId), f = room.files.find(x => x.path === rel);
    if (aid && room.iso === 'copy') return this.copyDiffOf(room, String(aid), rel);   // 看的是某个 agent 副本里还没合并的改动
    const out = { path: rel, file: f || null, parts: (room.diffs[rel] || []).slice(), claim: room.claims.find(c => c.path === rel) || null, iso: room.iso };
    if (!out.parts.length && fs.existsSync(path.join(room.dir, '.git'))) {
      const r = await runShort('git', ['-C', room.dir, 'diff', '--no-color', '--', rel], { env: baseEnv(), timeout: 8000 });
      if (r.ok && r.out.trim()) out.parts.push({ by: f && f.by, time: '', lines: parseUnified(r.out).lines, git: true });
    }
    return out;
  }
  // ───────────── 对话：点名、不点名、群发 ─────────────
  async chat(room, text) {
    const mt = this.addressed(text);
    if (/^\/all(\s|$)/i.test(text) || mt.all) return this.broadcast(room, text.replace(/^\/all\s*/i, '').replace(/@all\s*/ig, '').trim() || text);
    const um = this.push(room, { from: 'me', text });
    if (this.detP) await this.detP;
    let ids = mt.ids.filter(id => {
      const a = this.st.agents[id];
      if (!room.members.includes(id)) { this.sys(room, a.name + ' 不在这个房间里。先点右上角的「+」邀请它', 'info', false); return false; }
      if (!this.ready(id)) { this.sys(room, a.name + ' 现在用不了（' + (a.state === 'login' ? '需要登录' : '没有接入') + '），没法回答', 'info', false); return false; }
      return true;
    });
    let body = P.chat(text);
    if (!ids.length) {
      if (mt.ids.length) return;
      if (room.fallback === 'lead' && room.lead && this.ready(room.lead)) { ids = [room.lead]; body = P.fallback(text); }
      else { this.s.toast('没有点名，所以没有 agent 回答，只记在了房间里。输入 @ 点名，或者用「群发对比」', 4600); return; }
    }
    if (!(await this.budgetGate(room))) { this.sys(room, '按你的选择先停下了：上面这句话没有派给 agent', 'info', false); return; }
    const refs = mt.refs.filter(id => room.members.includes(id) && this.st.agents[id]);
    if (refs.length) this.s.toast('这句话只交给了 ' + ids.map(id => this.st.agents[id].name).join('、') + '。句子中间提到的 ' + refs.map(id => this.st.agents[id].name).join('、') + ' 不会被叫起来；想让它也回答，把 @ 写在开头', 5600);
    const rs = await Promise.all(ids.map(id => this.runTurn(room, id, body, { skip: [um.id] })));
    if (rs.length && rs.every(x => x.skipped)) { (um.tags = um.tags || []).push({ l: '点了停止，这句没有派出去', c: 'warn' }); this.patch(room, um); }
  }
  async broadcast(room, q) {
    const um = this.push(room, { from: 'me', text: q, tags: [{ l: '群发给所有人', c: 'acc', i: 'layers' }] });
    if (this.detP) await this.detP;
    const ids = this.members(room);
    if (ids.length < 2) { this.sys(room, '群发对比至少要两个可用的 agent，这次没有发出去', 'info', false); return; }
    if (!(await this.budgetGate(room))) { this.sys(room, '按你的选择先停下了：这次群发没有发出去', 'info', false); return; }
    const x = { type: 'cmp', q, cols: ids.map(a => ({ a, text: '', streaming: true, cmt: '' })), picked: null, done: false, cmted: false };
    const m = this.push(room, { t: 'card', ex: [x] });
    await Promise.all(x.cols.map((c, ci) => this.runTurn(room, c.a, P.broadcast(q), { quiet: true, label: '正在回答', skip: [um.id],
      onText: d => { c.text += d; this.s.send({ o: 'col', r: room.id, id: m.id, ci, d }); } }).then(r => {
      c.streaming = false;
      if (r.stop === 'error') c.text += (c.text ? '\n\n' : '') + '（这一家出错了，没有答完）';
      else if (r.stop === 'cancelled') c.text += (c.text ? '\n\n' : '') + '（已停止）';
      else if (!c.text) c.text = '（没有文字回复）';
      this.patch(room, m);
    })));
    x.done = true; this.patch(room, m);
  }
  async crossComment(room, m, x) {
    if (x.cmted || !x.done) return; x.cmted = true; this.patch(room, m);
    const n = x.cols.length;
    for (let i = 0; i < n; i++) {
      const c = x.cols[i], by = x.cols[(i + 1) % n].a;
      if (!this.ready(by) || !room.members.includes(by)) continue;
      const r = await this.runTurn(room, by, P.cross(x.q, this.agent(c.a).name, c.text), { quiet: true, label: '正在点评' });
      c.cmt = '**' + this.agent(by).name + ' 评：**' + (r.text ? short(r.text, 600) : '（没有给出点评）');
      this.patch(room, m);
    }
  }
  pickCmp(room, m, x, aid) {
    if (x.picked || !x.done) return; x.picked = aid; this.patch(room, m);
    const col = x.cols.find(c => c.a === aid), a = this.agent(aid);
    const line = String(col ? col.text : '').split('\n').map(s => s.replace(/[*#`>]/g, '').trim()).filter(Boolean)[0] || '';
    room.notes.push({ by: 'me', text: '关于「' + brief(x.q, 30) + '」：' + short(line, 200) + '（采纳 ' + a.name + ' 的方案）' });
    this.roomPatch(room, ['notes']);
    this.sys(room, '已采纳 ' + a.name + ' 的方案，并记到了留言板。房间里的 agent 之后都看得到', 'check');
  }
  async runTask(room, t) {
    const aid = t.to;
    if (!aid || !this.ready(aid) || !room.members.includes(aid)) throw new Error('先把这个任务分配给房间里一个可用的 agent');
    if (!(await this.budgetGate(room))) return;
    t.state = 'doing'; this.roomPatch(room, ['tasks']);
    this.sys(room, '任务「' + brief(t.title, 20) + '」交给了 ' + this.agent(aid).name, 'columns');
    const r = await this.runTurn(room, aid, P.task(t.title), { task: t });
    this.taskAfter(room, t, r);
  }
  // 任务做到一半要等用户（批准、回答）：挪到「等你」一列，等到了再挪回「进行中」
  taskWait(room, t, why) {
    if (!t || !room.tasks.includes(t)) return;
    if (why) { if (t.state === 'doing') { t.state = 'wait'; t.why = why; t.nw = 1; } else if (t.state === 'wait' && t.nw > 0) { t.nw++; return; } else return; }
    else { if (t.state !== 'wait' || !t.nw) return; if (--t.nw > 0) return; t.state = 'doing'; t.why = ''; }
    this.roomPatch(room, ['tasks']);
  }
  // 负责这个任务的那一轮结束了：做完 / 没做完 / 它问了你一个问题、还在等回答
  taskAfter(room, t, r) {
    if (!t || !room.tasks.includes(t)) return;
    t.nw = 0;
    if (r.stop === 'end' && r.asked) { t.state = 'wait'; t.why = '等你回答它的问题'; }
    else { t.state = r.stop === 'end' ? 'done' : 'todo'; t.why = r.stop === 'end' ? '' : (r.stop === 'cancelled' ? '被叫停了' : '出错了，没做完'); }
    this.roomPatch(room, ['tasks']);
  }
  stop(room, aid) {
    const run = this.running.get(room.id); let n = 0;
    for (const id of aid ? [aid] : Object.keys(this.st.agents)) { const k = room.id + ':' + id; if (this.chains.has(k)) this.epochs.set(k, (this.epochs.get(k) || 0) + 1); }
    if (run) for (const [id, e] of run) {
      if (aid && id !== aid) continue;
      e.ctx.cancelled = true; n++;
      for (const k of e.ctx.waitKeys) this.settle(k, CANCEL);
      try { e.session.cancel(); } catch (err) { console.error('[hub] 停止失败', err.message); }
    }
    return n + ((this.onStop && this.onStop(room, aid)) || 0);
  }
  // ───────────── 界面发来的操作 ─────────────
  async act(a, p) {
    const fn = this['a_' + a]; if (!fn) throw new Error('不认识的操作：' + a);
    return (await fn.call(this, p || {})) || {};
  }
  bg(room, pr) { pr.catch(e => { console.error('[hub]', e); this.s.toast('出错了：' + short(e.message, 200), 5000); }); }
  a_send({ r, text, mode }) {
    const room = this.room(r); text = String(text || '').trim(); if (!text) throw new Error('先写点内容');
    if (text.length > 60000) throw new Error('这条消息太长了');
    if (room.disc && room.disc.state !== 'done' && this.interject) { this.interject(room, text); return; }
    this.hops.set(room.id, 0);   // 用户发话了：agent 之间的接力次数重新算
    if (mode === 'all') { if (!this.detP && this.members(room).length < 2) throw new Error('群发对比至少要两个可用的 agent'); this.bg(room, this.broadcast(room, text.replace(/^\/all\s*/i, ''))); }
    else this.bg(room, this.chat(room, text));
  }
  a_stop({ r, a }) { const n = this.stop(this.room(r), a || null); if (!n) throw new Error('现在没有正在进行的任务'); }
  _ex(r, mid, i) { const room = this.room(r), m = room.msgs.find(x => x.id === mid), x = m && m.ex && m.ex[+i]; if (!x) throw new Error('这张卡片已经不在了'); return { room, m, x }; }
  a_apv({ r, m, i, d }) { const f = this._ex(r, m, i); if (!f.x.pending || !['ok', 'always', 'no'].includes(d)) return; if (!this.settle(m + ':' + i, d)) { f.x.pending = false; f.x.state = 'no'; f.x.why = '已失效'; this.patch(f.room, f.m); } }
  a_ask({ r, m, i, k, text }) {
    const f = this._ex(r, m, i); if (!f.x.pending) return;
    this.hops.set(f.room.id, 0);
    const v = text != null && String(text).trim() ? String(text).trim().slice(0, 4000) : +k;
    if (typeof v === 'number' && !(v >= 0 && v < f.x.opts.length)) throw new Error('没有这个选项');
    if (!this.settle(m + ':' + i, v)) { f.x.pending = false; f.x.answer = '（已失效）'; this.patch(f.room, f.m); }
  }
  a_cmpPick({ r, m, i, a }) { const f = this._ex(r, m, i); if (f.x.type === 'cmp' && f.x.cols.some(c => c.a === a)) this.pickCmp(f.room, f.m, f.x, a); }
  a_cmpCross({ r, m, i }) { const f = this._ex(r, m, i); if (f.x.type === 'cmp') this.bg(f.room, this.crossComment(f.room, f.m, f.x)); }
  a_toolToggle({ r, m, i }) { const f = this._ex(r, m, i); if (f.x.type === 'tool') { f.x.open = !f.x.open; this.s.touch(f.room.id); } }
  // 房间
  async a_newRoom({ name, use, dir, iso, mem }) {
    name = String(name || '').trim(); dir = String(dir || '').trim(); if (!name) throw new Error('先给房间起个名字');
    if (!dir) throw new Error('要填一个工作目录');
    if (!path.isAbsolute(dir)) throw new Error('工作目录要写完整路径，比如 D:\\Projects\\demo');
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('这个目录不存在：' + dir);
    const members = (mem || []).filter(id => this.ready(id)); if (!members.length) throw new Error('至少拉一个可用的 agent 进来');
    const look = { code: ['#3667f6', 'zap'], research: ['#7c5cff', 'msg'], creative: ['#f0638a', 'film'] }[use] || ['#3667f6', 'zap'];
    const room = this._mkRoom({ id: uid('room'), name: name.slice(0, 40), kind: use || 'code', color: look[0], icon: look[1], dir: path.resolve(dir), iso: iso === 'copy' ? 'copy' : 'shared', members, cost: Object.fromEntries(members.map(k => [k, 0])) });
    if (room.iso === 'copy' && !FEATURES.iso) throw new Error('「各自独立副本」还没做好，先用「共享目录」');
    if (room.iso === 'copy') await copyCheck(room.dir);
    this.st.rooms[room.id] = room; this.st.order.push(room.id); this.s.touch('hub');
    this.s.send({ o: 'newroom', room: this.pub(room), order: this.st.order });
    this.sys(room, '房间建好了。输入 @ 点名让 agent 干活，或者用输入框上面的几种协作方式', 'info', false);
    return { id: room.id };
  }
  // 照样再开一间：同样的工作目录、成员、编组和放行策略，另开一间空房间。聊天记录、任务、产出、「以后都允许」的记录都不带过去
  async a_roomClone({ r }) {
    const src = this.room(r), A = this.st.agents;
    if (!fs.existsSync(src.dir) || !fs.statSync(src.dir).isDirectory()) throw new Error('这间房的工作目录已经不在了：' + src.dir);
    const members = src.members.filter(id => A[id]); if (!members.length) throw new Error('这间房里还没有成员，没法照样再开一间');
    if (src.iso === 'copy') await copyCheck(src.dir);
    const base = (src.name.replace(/\s+\d+$/, '').trim() || src.name).slice(0, 36), names = new Set(Object.values(this.st.rooms).map(x => x.name));
    let n = 2; while (names.has(base + ' ' + n)) n++;
    const hier = {}; for (const id of members) { const p = src.hier[id]; if (p && members.includes(p)) hier[id] = p; }
    const lead = members.includes(src.lead) ? src.lead : null;
    const room = this._mkRoom({ id: uid('room'), name: base + ' ' + n, kind: src.kind, color: src.color, icon: src.icon, dir: src.dir, iso: src.iso === 'copy' ? 'copy' : 'shared', perm: PERM[src.perm] ? src.perm : 'edit',
      fallback: src.fallback === 'lead' && lead ? 'lead' : 'none', members, lead, hier, budget: src.budget, cost: Object.fromEntries(members.map(k => [k, 0])) });
    this.st.rooms[room.id] = room; const at = this.st.order.indexOf(src.id); this.st.order.splice(at < 0 ? this.st.order.length : at + 1, 0, room.id); this.s.touch('hub');
    this.s.send({ o: 'newroom', room: this.pub(room), order: this.st.order });
    this.sys(room, '这间房是照「' + src.name + '」开的：工作目录、成员、编组和放行策略都一样。聊天记录、任务和产出没有带过来，agent 在这里都从新的会话开始。', 'info', false);
    return { id: room.id };
  }
  async a_roomSave({ r, name, dir, iso, perm, fallback, lead }) {
    const room = this.room(r), ch = [], A = this.st.agents;
    lead = lead && room.members.includes(lead) ? lead : null;
    if (fallback === 'lead' && !lead) fallback = 'none';
    if (!PERM[perm]) perm = room.perm; iso = iso === 'copy' ? 'copy' : 'shared'; fallback = fallback === 'lead' ? 'lead' : 'none';
    dir = String(dir || '').trim() || room.dir;
    if (dir !== room.dir) {
      if (!path.isAbsolute(dir) || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('这个目录不存在：' + dir);
      if ((this.running.get(room.id) || new Map()).size) throw new Error('有 agent 正在干活，等它停下再换目录');
      dir = path.resolve(dir); ch.push('工作目录改为 `' + dir + '`');
    }
    if (iso === 'copy' && !FEATURES.iso) throw new Error('「各自独立副本」还没做好，先用「共享目录」');
    if (iso === 'copy' && (iso !== room.iso || dir !== room.dir)) await copyCheck(dir);
    if (room.iso === 'copy' && (iso !== room.iso || dir !== room.dir)) {   // 要离开现在这批副本了：里面还有没处理的改动就先拦住
      if ((this.running.get(room.id) || new Map()).size) throw new Error('有 agent 正在干活，等它停下再改');
      for (const id of Object.keys(room.copies || {})) { const n = await this.copyLeft(room, id); if (n) throw new Error((A[id] ? A[id].name : id) + ' 的副本里还有 ' + n + ' 个文件的改动没处理。先合并进主目录或者丢弃，再' + (iso !== room.iso ? '换隔离方式' : '换目录')); }
      this.dropSessions(e => e.room === room.id); room.sess = {};   // 先让在副本里的 agent 进程退出，目录才删得掉
      await this.copyRemoveAll(room);
    }
    if (iso !== room.iso) { if ((this.running.get(room.id) || new Map()).size) throw new Error('有 agent 正在干活，等它停下再换隔离方式'); ch.push('隔离方式改为「' + (iso === 'shared' ? '共享目录 + 文件认领' : '各自独立副本') + '」'); }
    if (perm !== room.perm) ch.push('放行策略改为「' + PERM[perm] + '」');
    if (lead !== room.lead) ch.push(lead ? A[lead].name + ' 成为总指挥' : '不再设总指挥');
    if (fallback !== room.fallback) ch.push(fallback === 'lead' ? '没点名时由总指挥来接' : '没点名时没人回答');
    const moved = dir !== room.dir || iso !== room.iso;
    Object.assign(room, { name: String(name || '').trim().slice(0, 40) || room.name, dir, iso, perm, fallback, lead });
    if (room.iso === 'copy') room.claims = [];
    if (moved && room.iso === 'copy') { room.files = []; room.diffs = {}; }   // 这个列表从现在起记的是「合并进主目录的改动」
    if (moved) { this.dropSessions(e => e.room === room.id); room.sess = {}; this.snaps.delete(room.id); this.onRoomMoved && this.onRoomMoved(room); }
    this.roomPatch(room, ['name', 'dir', 'iso', 'perm', 'fallback', 'lead', 'claims', 'copies', 'files']);
    if (ch.length) this.sys(room, '房间设置已更新：' + ch.join('；'), 'sliders');
  }
  async a_delRoom({ r }) {
    const room = this.room(r);
    if (this.st.order.length <= 1) throw new Error('至少要留一个房间');
    this.stop(room, null); this.dropAsks(room); this.dropSessions(e => e.room === r);
    await this.copyRemoveAll(room).catch(e => console.error('[hub] 删副本失败', e.message));   // 副本连同里面没合并的改动一起删（界面上删之前提醒过）
    delete this.st.rooms[r]; this.st.order = this.st.order.filter(x => x !== r); this.snaps.delete(r); this.running.delete(r);
    for (const d of ['outs', 'uploads']) { const dir = path.join(DATA, d, path.basename(String(r))); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清不掉就留着 */ } }
    this.s.touch('hub'); this.s.touch(r); this.s.flush();   // 删房间马上落盘：免得刚删完就关掉 Hub，下次启动它又回来了
    this.s.send({ o: 'delroom', r, order: this.st.order });
  }
  a_invite({ r, id }) {
    const room = this.room(r), a = this.agent(id);
    if (room.members.includes(id)) return;
    if (!this.ready(id)) throw new Error(a.name + ' 现在用不了，没法邀请');
    room.members.push(id); if (room.cost[id] == null) room.cost[id] = 0;
    this.roomPatch(room, ['members', 'cost']); this.sys(room, a.name + ' 加入了房间', 'users');
  }
  async a_kick({ r, id }) {
    const room = this.room(r), a = this.agent(id);
    if (room.busy[id]) throw new Error(a.name + ' 正在干活，等它停下再移出');
    if (room.iso === 'copy' && this._cp(room, id)) { const n = await this.copyLeft(room, id); if (n) throw new Error(a.name + ' 的副本里还有 ' + n + ' 个文件的改动没处理。先合并进主目录或者丢弃，再把它移出'); }
    if (room.disc && room.disc.state !== 'done' && room.disc.parts.some(p => p.a === id)) throw new Error(a.name + ' 正在参加讨论，先结束讨论');
    room.members = room.members.filter(x => x !== id);
    room.members.forEach(x => { if (room.hier[x] === id) delete room.hier[x]; }); delete room.hier[id];
    if (room.lead === id) { room.lead = null; if (room.fallback === 'lead') room.fallback = 'none'; }
    room.claims = room.claims.filter(c => c.by !== id);
    this.dropSessions(e => e.room === r && e.aid === id);
    if (room.copies && room.copies[id]) await this.copyRemove(room, id);
    this.roomPatch(room, ['members', 'hier', 'lead', 'fallback', 'claims', 'copies']); this.sys(room, a.name + ' 被移出了房间', 'users');
  }
  a_leadToggle({ r, id }) {
    const room = this.room(r), a = this.agent(id);
    if (room.lead === id) { room.lead = null; if (room.fallback === 'lead') room.fallback = 'none'; this.sys(room, a.name + ' 不再是总指挥', 'award'); }
    else { if (!room.members.includes(id)) throw new Error('它不在这个房间里'); room.lead = id; this.sys(room, a.name + ' 成为本房间的总指挥', 'award'); }
    this.roomPatch(room, ['lead', 'fallback']);
  }
  // 任务、留言板、预算
  a_taskAdd({ r, title }) { const room = this.room(r); title = String(title || '').trim(); if (!title) return; room.tasks.push({ id: uid('t'), title: title.slice(0, 300), to: null, state: 'todo', why: '', src: '手动' }); this.roomPatch(room, ['tasks']); }
  a_taskAssign({ r, id, to }) { const room = this.room(r), t = room.tasks.find(x => x.id === id); if (!t) return; t.to = to && room.members.includes(to) ? to : null; this.roomPatch(room, ['tasks']); }
  a_taskStart({ r, id }) { const room = this.room(r), t = room.tasks.find(x => x.id === id); if (!t || t.state !== 'todo') return; if (!t.to || !this.ready(t.to) || !room.members.includes(t.to)) throw new Error('先把这个任务分配给房间里一个可用的 agent'); this.bg(room, this.runTask(room, t)); }
  a_taskDel({ r, id }) { const room = this.room(r); const t = room.tasks.find(x => x.id === id); if (t && t.state === 'doing') throw new Error('这个任务正在做，先停下'); room.tasks = room.tasks.filter(x => x.id !== id); this.roomPatch(room, ['tasks']); }
  a_noteAdd({ r, text }) { const room = this.room(r); text = String(text || '').trim(); if (!text) return; room.notes.push({ by: 'me', text: text.slice(0, 1000) }); this.roomPatch(room, ['notes']); this.sys(room, '你在留言板加了一条：' + short(text, 200), 'mail'); }
  a_noteDel({ r, i }) { const room = this.room(r); room.notes.splice(+i, 1); this.roomPatch(room, ['notes']); }
  a_claimDel({ r, i }) { const room = this.room(r), c = room.claims[+i]; if (!c) return; room.claims.splice(+i, 1); this.roomPatch(room, ['claims']); this.sys(room, '你释放了 ' + this.agent(c.by).name + ' 对 `' + c.path + '` 的认领', 'lock'); }
  a_budget({ r, v }) { const room = this.room(r); room.budget = Math.max(50, Math.min(1e7, parseInt(v, 10) || room.budget)); this.roomPatch(room, ['budget']); }
  async a_diff({ r, path: p, a }) { return { diff: await this.diffOf(r, String(p || ''), a) }; }
  a_fileForget({ r, path: p }) { const room = this.room(r); room.files = room.files.filter(f => f.path !== p); delete room.diffs[p]; this.roomPatch(room, ['files']); }
  // 名册
  a_agLook({ id, look }) {
    const a = this.agent(id), L = look || {};
    if (typeof L.glyph === 'string') a.glyph = [...L.glyph.trim()].slice(0, 2).join('') || a.glyph;
    if (/^#[0-9a-fA-F]{6}$/.test(L.color || '')) a.color = L.color;
    if (['sq', 'round'].includes(L.shape)) a.shape = L.shape;
    if (['soft', 'outline', 'solid'].includes(L.bubble)) a.bubble = L.bubble;
    if (['concise', 'strict', 'lively'].includes(L.tone)) { if (a.tone !== L.tone) this._toneChanged(id); a.tone = L.tone; }
    if (typeof L.toneNote === 'string') { const v = L.toneNote.slice(0, 200); if (a.toneNote !== v) this._toneChanged(id); a.toneNote = v; }
    if (['room', 'ask', 'edit', 'all'].includes(L.permOv)) a.permOv = L.permOv;
    if ('prevLook' in L) a.prevLook = L.prevLook || null;
    this.agentPatch(id, ['glyph', 'color', 'shape', 'bubble', 'tone', 'toneNote', 'permOv', 'prevLook']);
  }
  _toneChanged(id) { for (const r of Object.values(this.st.rooms)) if (r.sess[id]) r.sess[id].intro = false; } // 下一轮把新的口吻要求再发一遍
  async a_agModels({ id }) {
    const a = this.agent(id), drv = this.drivers[id]; if (!drv) throw new Error(a.name + ' 还没接入');
    try { a.models = await drv.listModels(SANDBOX); } catch (e) { throw new Error('没能拿到模型列表：' + short(e.message, 200)); }
    await this._effortLearn(id);
    const gone = this._effortInfo(id);
    this.agentPatch(id, ['models', 'efforts', 'effortDef', 'effortKnown', 'effortSoft', 'effort']);
    if (gone) this.s.toast(a.name + ' 现在用的模型没有原来选的那一档思考强度，已经改回「跟随它自己的默认设置」', 5200);
  }
  // 思考强度有哪几档：各家自己报的，按现在选的模型取。返回 true 表示原来选的那一档在这个模型上没有，已经改回「跟随默认」
  _effortInfo(id, force) {
    const a = this.agent(id), drv = this.drivers[id]; let e = null;
    try { e = drv && typeof drv.effortsFor === 'function' ? drv.effortsFor(a.model || '') : null; } catch { e = null; }
    a.efforts = (e && Array.isArray(e.levels) ? e.levels : []).map(x => ({ id: String(x.id), name: String(x.name || x.id) })); a.effortDef = String((e && e.def) || '');
    a.effortKnown = !!e && e.known !== false;   // 问过它了没有（有的 agent 要握一次手才知道；有的模型本来就没有这一项）
    a.effortSoft = !!(e && e.soft);              // 没选定模型、而它每条新会话可能自己挑不同的模型：清单只当参考
    // 选的那一档在这个模型上没有：改回「跟随默认」。清单只当参考的时候不动用户选的（除非是用户自己刚换的模型），到时候设不上会在房间里说
    if (a.effort && a.effortKnown && (force || !a.effortSoft) && !a.efforts.some(x => x.id === a.effort)) { a.effort = ''; return true; }
    return false;
  }
  // 有的 agent 的档位是跟着模型走的，要先在它那边问一下（只握手，不调用模型）。问不到不算出错
  async _effortLearn(id) {
    const a = this.st.agents[id], drv = this.drivers[id]; if (!a || !drv || typeof drv.learnEffort !== 'function') return;
    try { await drv.learnEffort(SANDBOX, a.model || ''); } catch (e) { console.error('[hub] 没问到 ' + a.name + ' 的思考强度档位：' + short(e.message, 200)); }
  }
  // 会话开起来以后，有的 agent 才报出换了模型之后的档位：和界面上的对一下，变了就更新
  _effortSync(id) {
    const a = this.st.agents[id]; if (!a || !this.drivers[id]) return;
    const before = JSON.stringify([a.efforts || [], a.effortDef || '', !!a.effortKnown, !!a.effortSoft]), gone = this._effortInfo(id);
    if (gone || JSON.stringify([a.efforts, a.effortDef, a.effortKnown, a.effortSoft]) !== before) this.agentPatch(id, ['efforts', 'effortDef', 'effortKnown', 'effortSoft', 'effort']);
    if (gone) this.s.toast(a.name + ' 现在用的模型没有原来选的那一档思考强度，已经改回「跟随它自己的默认设置」', 5200);
  }
  async a_agModel({ id, model }) {
    const a = this.agent(id); model = String(model || '');
    if (a.model === model) return;
    for (const [rid, run] of this.running) if (run.has(id)) throw new Error(a.name + ' 正在干活，等它停下再换模型');
    a.model = model; this.dropSessions(e => e.aid === id); this.agentPatch(id, ['model']);
    await this._effortLearn(id);
    if (a.model !== model) return;   // 等它回话的这一会儿又换了别的模型：以后一次为准
    const gone = this._effortInfo(id, true);
    this.agentPatch(id, ['model', 'efforts', 'effortDef', 'effortKnown', 'effortSoft', 'effort']);
    if (gone) this.s.toast('这个模型没有原来选的那一档思考强度，已经改回「跟随它自己的默认设置」', 5200);
  }
  a_agEffort({ id, effort }) {
    const a = this.agent(id); effort = String(effort || '');
    if ((a.effort || '') === effort) return;
    if (effort && !(a.efforts || []).some(x => x.id === effort)) throw new Error(a.name + ' 没有「' + short(effort, 30) + '」这一档思考强度');
    for (const run of this.running.values()) if (run.has(id)) throw new Error(a.name + ' 正在干活，等它停下再改思考强度');
    a.effort = effort; this.dropSessions(e => e.aid === id); this.agentPatch(id, ['effort']);   // 会话不丢：下一轮接着原来的对话，用新的档位
  }
  async a_agAdd({ name, cmd }) {
    name = String(name || '').trim().slice(0, 30); cmd = String(cmd || '').trim(); if (!name) throw new Error('先填名字'); if (!cmd) throw new Error('要填它的 ACP 启动命令，比如 gemini --acp');
    const A = this.st.agents; let handle = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'agent';
    while (Object.values(A).some(a => a.handle === handle) || handle === 'all' || handle === 'me') handle += '2';
    const id = uid('ag'), g = /^[\x00-\x7f]/.test(name) ? (name[0].toUpperCase() + (name[1] || '').toLowerCase()) : [...name][0];
    const sw = ['#d2703c', '#12a37f', '#6d5efc', '#4d6bfe', '#1a9bd7', '#f0638a', '#e5484d', '#b8860b', '#0f8f8f', '#374151'];
    A[id] = { ...LOOK, id, handle, name, vendor: '自己添加', glyph: g, color: sw[Object.keys(A).length % sw.length], state: 'checking', ver: '', busy: null, wait: 0, custom: { cmd }, found: '自己添加的：' + cmd, link: 'ACP 协议：' + cmd };
    this.s.send({ o: 'agents', a: A }); this.s.touch('hub');
    await this._checkCustom(A[id]);
    return { id, state: A[id].state, found: A[id].found };
  }
  a_agDel({ id }) {
    const a = this.agent(id); if (!a.custom) throw new Error('内置的 agent 不能删');
    for (const r of Object.values(this.st.rooms)) if (r.members.includes(id)) throw new Error('先把它从「' + r.name + '」里移出去');
    this.dropSessions(e => e.aid === id); if (this.drivers[id]) { this.drivers[id].shutdown(); delete this.drivers[id]; }
    delete this.st.agents[id]; this.s.send({ o: 'agents', a: this.st.agents }); this.s.touch('hub');
  }
  async a_redetect() { await this.detect(); }
  // 外观
  a_themes({ themes, ti, by }) {
    if (!Array.isArray(themes) || !themes.length || themes.length > 60) throw new Error('主题数据不对');
    this.st.themes = themes; this.st.ti = Math.max(0, Math.min(themes.length - 1, +ti || 0)); this.s.touch('hub');
    this.s.send({ o: 'hub', themes: this.st.themes, ti: this.st.ti, by: by || null });
  }
  // agent 改整套主题：把它给的改动洗干净，落到当前主题上（预设不会被改，改的是它的副本），并告诉所有打开着的页面
  themeBy(who, raw) {
    const list = this.st.themes; if (!Array.isArray(list) || !list.length) throw new Error('界面的主题数据还没同步过来，先打开一次 AgentHub 的页面');
    let t = list[this.st.ti] || list[0];
    const { patch, notes } = cleanPatch(raw, t);
    if (!TKEYS.some(k => patch[k] !== undefined)) return { diff: [], notes };
    if (t.locked) { t = { ...t, id: uid('th'), name: t.name + ' · 改', note: '还没保存的修改', locked: false, tmp: true, from: t.name }; list.push(t); this.st.ti = list.length - 1; }
    const before = themeSnap(t); Object.assign(t, patch);
    const diff = themeDiff(before, t);
    this.s.touch('hub');
    this.s.send({ o: 'hub', themes: list, ti: this.st.ti, by: null, patch: { id: t.id, before, last: { who, diff } } });
    return { diff, notes };
  }
  // 不属于任何房间的一问一答（改主题、设计形象）：单开一条临时会话，问完就关。不给工具，它想动手的一律拒绝。
  async utilTurn(aid, text, { ms = 150000, room = null } = {}) {
    const a = this.agent(aid), drv = this.drivers[aid];
    if (!drv || !this.ready(aid)) throw new Error(a.name + ' 现在用不了');
    const dir = path.join(DATA, 'scratch'); fs.mkdirSync(dir, { recursive: true });
    const session = await drv.open({ cwd: dir, model: a.model || undefined, effort: a.effort || undefined, mcp: [] });
    let out = ''; const used = { in: 0, out: 0, cached: 0 };
    const timer = setTimeout(() => { try { session.cancel(); } catch { /* 已经结束 */ } }, ms);
    try {
      const r = await session.prompt(text, ev => {
        if (ev.t === 'text') out += (ev.brk && out && !/\n$/.test(out) ? '\n\n' : '') + (ev.text || '');
        else if (ev.t === 'ask') { try { ev.respond('deny', '这一步只需要回答，不要动手。'); } catch { /* 对方已经断开 */ } }
        else if (ev.t === 'question') { try { ev.respond(null); } catch { /* 对方已经断开 */ } }
        else if (ev.t === 'usage') { used.in += ev.in || 0; used.out += ev.out || 0; used.cached += ev.cached || 0; if (room && this.st.rooms[room.id] && room.members.includes(aid)) this.addCost(room, aid, ev); }
      }, { readOnly: true });
      if (r && r.auth) { a.state = 'login'; this.agentPatch(aid, ['state']); this.dropSessions(e => e.aid === aid); throw new Error(a.name + ' 还没登录'); }
      if (!r || r.stop !== 'end') throw new Error(r && r.stop === 'cancelled' ? a.name + ' 太久没答完，先停下了' : a.name + ' 出错了：' + short((r && r.error) || '没有拿到结果', 200));
      return { text: out, used };
    } finally { clearTimeout(timer); try { session.close(); } catch { /* 已经关了 */ } }
  }
  async a_themeAsk({ agent, text, r }) {
    if (!FEATURES.themeAgent) throw new Error('这个功能还没开放');
    const a = this.agent(agent); text = String(text || '').trim().slice(0, 500);
    if (!text) throw new Error('先写一句你想要的样子');
    const list = this.st.themes; if (!Array.isArray(list) || !list.length) throw new Error('主题数据还没同步过来，稍等一下再试');
    if (this.themeBusy) throw new Error('上一次还没改完，稍等一下');
    this.themeBusy = true;
    try {
      const room = this.st.rooms[r] || null;
      const res = await this.utilTurn(agent, P.themeAsk(text, themeSnap(list[this.st.ti] || list[0])), { room });
      const raw = jsonIn(res.text, 'theme');
      if (!raw) return { diff: [], note: a.name + ' 的回复里没有找到可用的改动，界面没动。它说的是：' + short(res.text, 160), used: res.used };
      const out = this.themeBy(agent, raw);
      if (out.diff.length && room) this.sys(room, a.name + ' 按「' + brief(text, 26) + '」改了界面外观：' + out.diff.map(x => TLABEL[x.k]).join('、') + '。左下角「改风格」里可以撤销或存成主题', 'drop', false);
      return { diff: out.diff, note: out.notes.join(' ') || (out.diff.length ? '' : '它给出的样子和现在一样，没有改动。'), used: res.used };
    } finally { this.themeBusy = false; }
  }
  async a_agSelf({ id, r }) {
    if (!FEATURES.selfLook) throw new Error('这个功能还没开放');
    const a = this.agent(id); if (!this.ready(id)) throw new Error(a.name + ' 还没接入，没法自己设计');
    if (this.lookBusy.has(id)) throw new Error('它正在设计，稍等一下');
    this.lookBusy.add(id);
    try {
      const room = this.st.rooms[r] || null, cur = pick(a, ['glyph', 'color', 'shape', 'bubble', 'tone', 'toneNote']);
      const others = Object.values(this.st.agents).filter(x => x.id !== id && this.ready(x.id)).map(x => x.name + '：' + x.color + '，头像字「' + x.glyph + '」');
      const res = await this.utilTurn(id, P.lookAsk(a.name, cur, others), { room });
      const raw = jsonIn(res.text, 'look');
      if (!raw) throw new Error(a.name + ' 的回复里没有找到可用的设计。它说的是：' + short(res.text, 160));
      const { look, say, notes } = cleanLook(raw, cur);
      if (!Object.keys(look).length) return { changed: false, note: notes.join(' ') || '它觉得现在的形象就挺好，没有改动。', used: res.used };
      a.prevLook = cur; if (look.tone !== undefined || look.toneNote !== undefined) this._toneChanged(id);
      Object.assign(a, look); this.agentPatch(id, ['glyph', 'color', 'shape', 'bubble', 'tone', 'toneNote', 'prevLook']);
      if (room && room.members.includes(id)) this.push(room, { from: id, tags: [{ l: '换了形象', c: 'acc', i: 'edit' }],
        text: '我给自己换了个形象：头像字「' + a.glyph + '」，' + (a.shape === 'round' ? '圆' : '方') + '头像，消息用' + ({ soft: '柔和', outline: '描边', solid: '实心' }[a.bubble] || a.bubble) + '样式，口吻是' + ({ concise: '简洁直接', strict: '严谨审稿', lively: '活泼' }[a.tone] || a.tone) + '。' + (say ? '\n\n' + say : '') + '\n\n不喜欢的话，在我的形象面板里点「撤销」。' });
      return { changed: true, note: notes.join(' '), used: res.used };
    } finally { this.lookBusy.delete(id); }
  }
  async a_pickDir() {
    const ps = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;Add-Type -AssemblyName System.Windows.Forms;$f=New-Object System.Windows.Forms.Form;$f.TopMost=$true;$f.ShowInTaskbar=$false;$f.Opacity=0;$f.Show();$f.Activate();" +
      "$d=New-Object System.Windows.Forms.FolderBrowserDialog;$d.Description='选择房间的工作目录';$d.ShowNewFolderButton=$true;if($d.ShowDialog($f) -eq 'OK'){$d.SelectedPath};$f.Close()";
    const r = await runShort('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { env: baseEnv(), timeout: 300000 });
    return { dir: r.out.trim().split(/\r?\n/).pop() || '' };
  }
  // ───────────── 附件 ─────────────
  // 拖进来、粘贴进来的文件存在 Hub 自己的数据目录里（own）；从本机选的文件只记下路径，不复制。
  // 交给 agent 的方式都一样：把路径写进那句话里，它需要时自己去读。
  upDir(room) { return path.join(DATA, 'uploads', room.id); }
  addUp(room, { name, file, own }) {
    const st = fs.statSync(file); if (!st.isFile()) throw new Error('这不是一个文件');
    room.ups = room.ups || [];
    const had = room.ups.find(u => u.path === file); if (had) { had.size = st.size; return had; }
    const u = { id: uid('u'), name: String(name || path.basename(file)).slice(0, 160), path: file, kind: MEDIA[path.extname(file).toLowerCase()] || 'file', size: st.size, own: !!own, ts: Date.now() };
    room.ups.push(u);
    while (room.ups.length > 300) { const old = room.ups.shift(); if (old.own) { try { fs.rmSync(old.path, { force: true }); } catch { /* 留着也无妨 */ } } }
    this.roomPatch(room, ['ups']);
    return u;
  }
  a_upDel({ r, id }) {   // 还没发出去就不要了的附件
    const room = this.room(r), i = (room.ups || []).findIndex(u => u.id === id); if (i < 0) return;
    const u = room.ups[i];
    if (room.msgs.some(m => m.from === 'me' && String(m.text || '').includes('（附件：' + u.path + '）'))) return;   // 已经发出去的留着，聊天记录里还要显示
    room.ups.splice(i, 1); if (u.own) { try { fs.rmSync(u.path, { force: true }); } catch { /* 留着也无妨 */ } }
    this.roomPatch(room, ['ups']);
  }
  async a_pickFile({ r } = {}) {
    const room = r ? this.room(r) : null;
    const files = await this._pickFiles();
    return { files, ups: room ? files.map(f => { try { return this.addUp(room, { file: f, own: false }); } catch { return null; } }).filter(Boolean) : [] };
  }
  async _pickFiles() {
    const ps = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;Add-Type -AssemblyName System.Windows.Forms;$f=New-Object System.Windows.Forms.Form;$f.TopMost=$true;$f.ShowInTaskbar=$false;$f.Opacity=0;$f.Show();$f.Activate();" +
      "$d=New-Object System.Windows.Forms.OpenFileDialog;$d.Title='选择要交给 agent 的文件';$d.Multiselect=$true;if($d.ShowDialog($f) -eq 'OK'){$d.FileNames};$f.Close()";
    const r = await runShort('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { env: baseEnv(), timeout: 300000 });
    return r.out.split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 20);
  }
  shutdown() { clearInterval(this.reaper); for (const d of Object.values(this.drivers)) { try { d && d.shutdown(); } catch { /* 忽略 */ } } this.s.flush(); }
}
Object.assign(Hub.prototype, makeCollab({ FEATURES, CANCEL }), makeCopies());
function blank(m) { return !String(m.text || '').trim() && !(m.ex && m.ex.length); }
function pick(o, keys) { const r = {}; for (const k of keys) if (o[k] !== undefined) r[k] = o[k]; return r; }
