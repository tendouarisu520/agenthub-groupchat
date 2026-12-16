// ACP（Agent Client Protocol）通用驱动：OpenCode、DeepSeek Harness、Antigravity 都走这一套。
// 以后本机再装了支持 ACP 的 agent，在名册里加一条启动命令就能接入。
// 每个 agent 只起一个进程，每个「房间 × agent」对应其中一条会话（session）。
import { spawnLines } from '../lib/proc.mjs';
import { withEnv } from '../lib/env.mjs';
import { diffTexts, parseUnified } from '../lib/diff.mjs';

const short = (s, n = 160) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const KIND = { execute: 'cmd', edit: 'edit', delete: 'edit', move: 'edit', read: 'read', search: 'search', fetch: 'fetch', think: 'think' };
const DEBUG = !!process.env.AGENTHUB_DEBUG_PROTO;
// Hub 自己的协作工具（会被直接放行，所以认得很严）：各家起的名字不一样（agenthub_room_info、mcp__agenthub__room_info、agenthub.room_info……），
// 只认「整个名字就是 agenthub + 某个已知工具名」的；agent 自己标成命令或改文件的、带命令行的，一律不算。
const HUB_RE = /^(?:mcp[\s_.:/-]+)?agenthub[\s_.:/·-]+(room_info|send_message|delegate|claim_file|release_file|add_note|ask_user|set_theme)$/i;
function hubTool(tc) {
  if (['execute', 'edit', 'delete', 'move'].includes(tc.kind)) return null;
  const ri = tc.rawInput || {}; if (typeof ri.command === 'string' || typeof ri.cmd === 'string') return null;
  const m = HUB_RE.exec(String(tc.title || '').trim()); return m ? m[1].toLowerCase() : null;
}
function kindOf(tc) {
  if (hubTool(tc)) return 'hub';
  const k = KIND[tc.kind]; if (k) return k;
  const t = String(tc.title || '').toLowerCase(), ri = tc.rawInput || {};
  if (/^(bash|pwsh|powershell|shell|terminal|exec|run|cmd)\b/.test(t) || typeof ri.command === 'string') return 'cmd';
  if (/^(write|edit|patch|apply_patch|multiedit|create|delete|move|rename)\b/.test(t)) return 'edit';
  if (/^(read|view|cat|list|ls)\b/.test(t)) return 'read';
  if (/^(grep|glob|search|find)\b/.test(t)) return 'search';
  if (/^(fetch|web|http)/.test(t)) return 'fetch';
  return 'other';
}
function describe(tc, kind) {
  const ri = tc.rawInput || {}, loc = (tc.locations || [])[0];
  const path = ri.filePath || ri.file_path || ri.filepath || ri.path || (loc && loc.path) || '';
  if (kind === 'hub') return { title: '调用工具 agenthub · ' + hubTool(tc), detail: short(JSON.stringify(ri), 300) };
  if (kind === 'cmd') { const c = ri.command || ri.cmd || ''; return { title: '运行 ' + short(c || tc.title, 120), detail: String(c || tc.title || '') }; }
  if (kind === 'edit') return { title: '修改 ' + (path || tc.title || ''), detail: path };
  if (kind === 'read') return { title: '读取 ' + (path || tc.title || ''), detail: path };
  if (kind === 'search') return { title: '搜索 ' + short(ri.pattern || ri.query || tc.title, 80), detail: short(JSON.stringify(ri), 300) };
  if (kind === 'fetch') return { title: '访问 ' + short(ri.url || ri.query || tc.title, 100), detail: String(ri.url || ri.query || '') };
  return { title: String(tc.title || '工具调用'), detail: short(JSON.stringify(ri), 300) };
}
function filesOf(content) {
  const out = [];
  for (const c of content || []) {
    if (c.type !== 'diff' || !c.path) continue;
    const d = diffTexts(c.oldText || '', c.newText || '');
    out.push({ path: c.path, add: d.add, del: d.del, lines: d.lines, created: c.oldText == null || c.oldText === '' });
  }
  return out.length ? out : null;
}
// 模型值一般是一段文字（DeepSeek Harness 的长得像 ["线路","模型"]，但它本身就是文字，要原样传回去）。
// 万一哪家给的不是文字，这里编成文字来存，原值记在 modelVals 里，用的时候取回。
const enc = v => typeof v === 'string' ? v : JSON.stringify(v);
const textOf = content => (content || []).map(c => c.type === 'content' && c.content && c.content.type === 'text' ? c.content.text : '').filter(Boolean).join('\n');

class AcpSession {
  constructor(drv, o) { this.drv = drv; this.o = o; this.sid = o.resume || null; this.turn = null; this.tools = new Map(); this.closed = false; this.ready = false; this.used = 0; }
  _emit(ev) { const t = this.turn; if (t && t.onEvent) { try { t.onEvent(ev); } catch (e) { console.error('[acp] 事件处理出错', e); } } }
  async _ensure() {
    await this.drv._start();
    if (this.ready) return;
    const o = this.o, drv = this.drv, caps = drv.agentCaps || {}, sc = caps.sessionCapabilities || {};
    const mcpServers = (o.mcp || []).map(m => ({ name: m.name, command: m.command, args: m.args, env: Object.entries(m.env || {}).map(([name, value]) => ({ name, value })) }));
    let r = null, fresh = false, now;   // now：这条会话现在的思考强度；不知道就是 undefined
    const reuse = !!(this.sid && drv.live.has(this.sid));
    if (reuse) drv.sessions.set(this.sid, this);   // 这条会话在它的进程里还开着（比如刚换了模型或思考强度）：直接接着用。有的 agent 不让把还开着的会话再「接上」一遍
    else if (this.sid) {
      try {
        this.loading = true;
        if (sc.resume) r = await drv.call('session/resume', { sessionId: this.sid, cwd: o.cwd, mcpServers });
        else if (caps.loadSession) r = await drv.call('session/load', { sessionId: this.sid, cwd: o.cwd, mcpServers });
        else throw new Error('这个 agent 不支持接上旧会话');
        r = r || {}; drv.sessions.set(this.sid, this); drv.live.set(this.sid, { model: undefined });
      } catch (e) { this.resumeError = e.message; this.sid = null; r = null; }
      finally { this.loading = false; }
    }
    if (!this.sid) { r = await drv.call('session/new', { cwd: o.cwd, mcpServers }); this.sid = r.sessionId; drv.sessions.set(this.sid, this); drv.live.set(this.sid, { model: undefined }); fresh = true; }
    const st = drv.live.get(this.sid);
    if (r) { drv._learnModels(r, fresh); now = drv._learnEffort(r, undefined, fresh); const mk = drv._modelKey(r); if (mk !== undefined) st.model = mk; }
    // 模型：选了就设上。没选、而这条还开着的会话之前被换到过别的模型，就换回它默认的那个。
    // 注意顺序：各家都是一换模型就把思考强度退回那个模型的默认档，所以先定模型、再定思考强度
    const want = reuse ? ((o.model || drv.defModel || '') !== (st.model === undefined ? '' : st.model) ? (o.model || drv.defModel || '') : '') : (o.model || '');
    if (want) { const c = drv._learnEffort(await drv._setModel(this.sid, want), want, fresh); st.model = want; if (c !== undefined) now = c; }
    if (DEBUG) console.log('[acp 调试] ' + drv.spec.name + (fresh ? ' 新会话' : reuse ? ' 接着用还开着的会话' : ' 接上旧会话') + '，模型：' + (st.model === undefined ? '（没报）' : st.model) + '，它报的思考强度：' + (now === undefined ? '（没报）' : now || '（空）'));
    await this._applyEffort(now, st.model !== undefined ? st.model : (o.model || drv.defModel || ''));
    this.ready = true;
  }
  // 思考强度：选了就设上；改回「跟随默认」的旧会话，把这个模型自己的默认档设回去。设不上不算出错：这一轮按它现在的档位跑，并在房间里说一声
  async _applyEffort(now, key) {
    const o = this.o, drv = this.drv; let want = o.effort || '';
    try {
      if (!want && o.effortReset) { const e = drv.effortBy.get(key); if (!e || !e.defKnown) await drv.learnEffort(o.cwd, key); want = (drv.effortBy.get(key) || {}).def || ''; }
      if (want && want !== now) await drv._setEffort(this.sid, want, key);
    } catch (e) { this.effortNote = '思考强度没有设上（' + short(e.message, 160) + '），这一轮按它现在的档位跑'; }
  }
  async prompt(text, onEvent) {
    if (this.closed) return { stop: 'error', error: '会话已关闭' };
    if (this.turn) return { stop: 'error', error: '上一轮还没结束' };
    const t = this.turn = { onEvent, cancelled: false, lastAt: Date.now(), usedSum: 0, n: 0, hadText: false, lastMsg: null };
    try {
      await this._ensure();
      this._emit({ t: 'sid', id: this.sid });
      if (this.resumeError) { this._emit({ t: 'note', text: '没能接上之前的会话，已经新开了一条（' + short(this.resumeError, 120) + '）', fresh: true }); this.resumeError = null; }
      if (this.effortNote) { this._emit({ t: 'note', text: this.effortNote }); this.effortNote = null; }
      const r = await this.drv.call('session/prompt', { sessionId: this.sid, prompt: [{ type: 'text', text }] }, 0);
      // 有的 agent（OpenCode）收尾的文字会晚于「本轮结束」到达：等输出安静下来再收工
      const t0 = Date.now();
      while (Date.now() - t.lastAt < 400 && Date.now() - t0 < 2500) await new Promise(z => setTimeout(z, 120));
      const u = r && r.usage;
      if (u && (u.inputTokens || u.outputTokens || u.totalTokens)) this._emit({ t: 'usage', in: u.inputTokens || 0, out: (u.outputTokens || 0) + (u.thoughtTokens || 0), cached: u.cachedReadTokens || 0, usd: t.cost });
      else if (t.usedSum) this._emit({ t: 'usage', in: t.usedSum, out: 0, cached: 0, approx: true });
      this.turn = null;
      const sr = r && r.stopReason;
      if (!t.hadText && !t.n && sr === 'end_turn' && !(u && u.totalTokens)) return { stop: 'error', error: '这一轮没有任何输出。常见原因是它默认用的模型当前不可用，可以在它的形象面板里换一个模型。' };
      return { stop: sr === 'cancelled' || t.cancelled ? 'cancelled' : sr === 'refusal' ? 'error' : 'end', error: sr === 'refusal' ? '它拒绝了这个请求' : sr === 'max_tokens' ? null : null, note: sr === 'max_tokens' || sr === 'max_turn_requests' ? '到了它单轮的上限，可能没说完' : null };
    } catch (e) {
      this.turn = null;
      if (t.cancelled) return { stop: 'cancelled' };
      if (e.code === -32000 || /auth/i.test(e.message)) return { stop: 'error', error: '需要先登录', auth: true };
      return { stop: 'error', error: short(e.message, 400) };
    }
  }
  _update(u) {
    if (this.loading) return; // 接上旧会话时对方会把历史重放一遍，不要
    const t = this.turn; if (!t) return; t.lastAt = Date.now();
    const k = u.sessionUpdate;
    if (k === 'agent_message_chunk') {
      const c = u.content || {}; if (c.type !== 'text') return;
      if (u.messageId && t.lastMsg !== u.messageId) { t.lastMsg = u.messageId; this._emit({ t: 'text', text: '', brk: true }); }
      t.hadText = true; this._emit({ t: 'text', text: c.text }); return;
    }
    if (k === 'agent_thought_chunk') { this._emit({ t: 'think' }); return; }
    if (k === 'tool_call' || k === 'tool_call_update') {
      const prev = this.tools.get(u.toolCallId) || {};
      const tc = { ...prev, ...u, rawInput: (u.rawInput && Object.keys(u.rawInput).length) ? u.rawInput : prev.rawInput, title: u.title || prev.title, kind: u.kind || prev.kind, locations: (u.locations && u.locations.length) ? u.locations : prev.locations };
      this.tools.set(u.toolCallId, tc); t.n++;
      const kind = kindOf(tc), d = describe(tc, kind);
      if (DEBUG && k === 'tool_call') console.log('[acp 调试] 工具 ' + short(JSON.stringify({ title: tc.title, kind: tc.kind, rawInput: tc.rawInput }), 600) + ' → ' + kind);
      if (kind === 'think') return;
      const st = tc.status === 'completed' ? 'ok' : tc.status === 'failed' ? 'fail' : 'run';
      this._emit({ t: 'tool', id: u.toolCallId, kind, title: d.title, detail: d.detail, status: st, output: st !== 'run' ? short(textOf(tc.content), 600) : undefined, files: st === 'ok' ? filesOf(tc.content) : null });
      return;
    }
    if (k === 'usage_update') { if (typeof u.used === 'number') { t.usedSum += u.used; this.used = u.used; } if (u.cost && typeof u.cost.amount === 'number') t.cost = u.cost.amount; return; }
  }
  _request(id, method, pr) {
    const send = result => this.drv.proc && this.drv.proc.send({ jsonrpc: '2.0', id, result });
    if (DEBUG) console.log('[acp 调试] 请求 ' + method + ' ' + short(JSON.stringify(pr), 900));
    if (method !== 'session/request_permission') { this.drv.proc.send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }); return; }
    const opts = pr.options || [], by = k => opts.find(o => o.kind === k);
    const tcIn = pr.toolCall || {}, prev = this.tools.get(tcIn.toolCallId) || {};
    const tc = { ...prev, ...tcIn, rawInput: (tcIn.rawInput && Object.keys(tcIn.rawInput).length) ? tcIn.rawInput : prev.rawInput, title: tcIn.title || prev.title, kind: tcIn.kind || prev.kind };
    const kind = kindOf(tc), d = describe(tc, kind), ri = tc.rawInput || {};
    if (!this.turn) { send({ outcome: { outcome: 'cancelled' } }); return; }
    let preview = null;
    if (kind === 'edit') { if (typeof ri.diff === 'string') preview = { unified: ri.diff }; else if (typeof ri.content === 'string') preview = { path: d.detail, text: ri.content }; }
    this._emit({ t: 'ask', id: 'acp' + id, kind: kind === 'think' ? 'other' : kind, title: d.title, detail: d.detail, why: ri.justification || ri.description || '', preview,
      respond: dec => {
        const o = dec === 'allow' ? (by('allow_once') || by('allow_always') || opts[0]) : (by('reject_once') || by('reject_always'));
        send(o ? { outcome: { outcome: 'selected', optionId: o.optionId } } : { outcome: { outcome: 'cancelled' } });
      } });
  }
  cancel() {
    const t = this.turn; if (!t) return; t.cancelled = true;
    if (this.drv.proc && this.sid) this.drv.proc.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sid } });
  }
  get busy() { return !!this.turn; }
  close() { this.closed = true; if (this.sid) this.drv.sessions.delete(this.sid); this.drv.all.delete(this); }
  _dead(msg) { this.ready = false; }
}

export class AcpDriver {
  // spec: { args:[...], env:{...}, name }
  constructor(det, spec) {
    this.det = det; this.spec = spec; this.kind = 'acp'; this.proc = null; this.sessions = new Map(); this.all = new Set(); this.pending = new Map(); this.nextId = 1; this.starting = null; this.models = null; this.modelVals = new Map();
    this.live = new Map();       // 这个进程里还开着的会话：会话号 → { model: 它现在用的模型 }
    this.effortBy = new Map();   // 思考强度是跟着模型走的：模型 → { cfg, levels, vals, def, defKnown }
    this.defModel = ''; this.defModelKnown = false; this.probeSid = null;
    this.caps = { asksEdit: spec.asksEdit !== false, asksCmd: true, question: false, resume: true };
  }
  _start() {
    if (this.proc && this.proc.alive) return this.starting || Promise.resolve();
    this.stderr = '';
    const me = this.proc = spawnLines(this.det.exe, [...(this.det.pre || []), ...this.spec.args], {
      env: withEnv({ ...(this.det.env || {}), ...(this.spec.env || {}) }), shell: !!this.det.shell,
      onLine: l => this._line(l),
      onErr: s => { this.stderr = (this.stderr + s).slice(-4000); },
      onExit: r => {
        if (this.proc !== me) return;   // 这个进程是被 release() 主动停掉的，状态已经收拾过了
        const msg = this.spec.name + ' 进程意外退出' + (r.error ? '：' + r.error.message : '（退出码 ' + r.code + '）') + (this.stderr ? '\n' + this.stderr.trim().split('\n').slice(-3).join('\n') : '');
        for (const w of this.pending.values()) w.rej(new Error(msg)); this.pending.clear();
        for (const s of this.all) s._dead(msg);
        this.sessions.clear(); this.live.clear(); this.probeSid = null; this.proc = null; this.starting = null;
      }
    });
    this.starting = this.call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'agenthub', title: 'AgentHub', version: '0.1.0' } }, 30000)
      .then(r => { this.agentCaps = r.agentCapabilities || {}; this.agentInfo = r.agentInfo || {}; this.authMethods = r.authMethods || []; });
    return this.starting;
  }
  call(method, params, ms = 60000) {
    return new Promise((res, rej) => {
      if (!this.proc || !this.proc.alive) return rej(new Error(this.spec.name + ' 进程没有在运行'));
      const id = this.nextId++; let t = null;
      if (ms) t = setTimeout(() => { this.pending.delete(id); rej(new Error(method + ' 超时')); }, ms);
      this.pending.set(id, { res: v => { clearTimeout(t); res(v); }, rej: e => { clearTimeout(t); rej(e); } });
      this.proc.send({ jsonrpc: '2.0', id, method, params });
    });
  }
  _line(line) {
    let m; try { m = JSON.parse(line); } catch { return; } // 有的 agent 会往标准输出里夹日志行，忽略
    if (m.id != null && m.method) { const s = this.sessions.get((m.params || {}).sessionId); if (s) s._request(m.id, m.method, m.params || {}); else this.proc.send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } }); return; }
    if (m.id != null) { const w = this.pending.get(m.id); if (!w) return; this.pending.delete(m.id); if (m.error) { const e = new Error(m.error.message || JSON.stringify(m.error)); e.code = m.error.code; w.rej(e); } else w.res(m.result); return; }
    if (m.method === 'session/update') { const p = m.params || {}, s = this.sessions.get(p.sessionId); if (s && p.update) s._update(p.update); }
  }
  // 一次回应里说的「这条会话现在用的模型」；回应里没带就是 undefined
  _modelKey(r) {
    if (!r) return undefined;
    const co = Array.isArray(r.configOptions) ? r.configOptions.find(c => c && (c.id === 'model' || c.category === 'model')) : null;
    if (co) return co.currentValue == null ? '' : enc(co.currentValue);
    if (r.models && r.models.currentModelId != null) return String(r.models.currentModelId);
    return undefined;
  }
  _learnModels(r, fresh) {
    if (!r) return;
    const out = [], co = (r.configOptions || []).find(c => c.id === 'model' || c.category === 'model');
    const walk = (opts, g) => { for (const o of opts || []) { if (o.options) walk(o.options, o.name || o.group); else if (o.value != null) { const id = enc(o.value); this.modelVals.set(id, o.value); out.push({ id, name: (g ? g + ' / ' : '') + (o.name || o.value) }); } } };
    if (co) { walk(co.options); this.modelVia = 'config'; this.modelCfg = co.id; }
    else if (r.models && r.models.availableModels) { for (const m of r.models.availableModels) out.push({ id: m.modelId, name: m.name || m.modelId }); this.modelVia = 'set_model'; }
    if (out.length) this.models = out;
    if (fresh) { const mk = this._modelKey(r); this.defModel = mk === undefined ? '' : mk; this.defModelKnown = true; }   // 新会话上的模型就是它自己默认的那个
  }
  async _setModel(sid, model) {
    try {
      if (this.modelVia === 'set_model') return await this.call('session/set_model', { sessionId: sid, modelId: model });
      return await this.call('session/set_config_option', { sessionId: sid, configId: this.modelCfg || 'model', value: this.modelVals.has(model) ? this.modelVals.get(model) : model });
    } catch (e) { throw new Error('切换模型失败（' + model + '）：' + short(e.message, 200) + '。可以在它的形象面板里换一个模型'); }
  }
  // 从一次回应里读「思考强度」这一项：按模型记下有哪几档，返回这条会话现在是哪一档。回应里根本没带配置项时返回 undefined（不知道）。
  // key：这条会话现在用的模型（回应里自己带了就以回应为准）；pristine：这条会话的档位我们还没动过，所以它现在的值就是这个模型自己的默认档
  _learnEffort(r, key, pristine) {
    const list = r && r.configOptions, said = this._modelKey(r), mk = said !== undefined ? said : (key !== undefined ? key : (this.defModel || ''));
    const old = this.effortBy.get(mk);
    if (!Array.isArray(list)) {
      // 回应里没带配置项：新会话上没带，说明这个 agent 没有思考强度可调；换模型的回应里没带，就当它和默认模型一样
      if (pristine && r && !old) { const base = key !== undefined ? this.effortBy.get(this.defModel || '') : null; this.effortBy.set(mk, base ? { ...base } : { cfg: null, levels: [], vals: new Map(), def: '', defKnown: true }); }
      return undefined;
    }
    const eo = list.find(c => c && (c.category === 'thought_level' || c.id === 'effort' || c.id === 'reasoning_effort'));
    const lv = [], vals = new Map();
    const walk = opts => { for (const o of opts || []) { if (o.options) walk(o.options); else if (o.value != null) { const id = enc(o.value); vals.set(id, o.value); lv.push({ id, name: String(o.name || o.value) }); } } };
    if (eo) walk(eo.options);
    const cur = eo && eo.currentValue != null ? enc(eo.currentValue) : '';
    this.effortBy.set(mk, { cfg: eo ? eo.id : null, levels: lv, vals, def: pristine ? cur : (old ? old.def : ''), defKnown: !!pristine || !!(old && old.defKnown) });
    return cur;
  }
  async _setEffort(sid, id, key) {
    const e = this.effortBy.get(key);
    if (!e || !e.cfg) throw new Error('它现在用的模型没有思考强度这一项');
    if (!e.vals.has(id)) throw new Error('它现在用的模型没有「' + id + '」这一档');
    const cur = this._learnEffort(await this.call('session/set_config_option', { sessionId: sid, configId: e.cfg, value: e.vals.get(id) }), key, false);
    if (DEBUG) console.log('[acp 调试] ' + this.spec.name + ' 设思考强度 ' + id + ' → 它回报现在是：' + (cur === undefined ? '（没报）' : cur || '（空）'));
  }
  // 某个模型有哪几档思考强度（没选模型就是它最近一次给新会话挑的那个）。known：问过它没有。
  // soft：没选定模型时，每条新会话用哪个模型是 agent 自己挑的（实测 OpenCode 前后两条会话挑的就可能不一样），这份清单只能当参考
  effortsFor(model) { const e = this.effortBy.get(model || this.defModel || ''); return { levels: e ? e.levels : [], def: e ? e.def : '', known: !!e && (!!model || this.defModelKnown), soft: !model }; }
  // 问清楚某个模型的档位和默认档：握手 + 一条专门用来问的空会话（整个进程只开这一条），在它上面换模型看回应。不调用模型
  async learnEffort(cwd, model) {
    await this._start();
    const ok = k => { const e = this.effortBy.get(k); return !!(e && e.defKnown); };
    if (this.models && this.defModelKnown && ok(model || this.defModel)) return;
    if (!this.probeSid) {
      const r = await this.call('session/new', { cwd, mcpServers: [] });
      this.probeSid = r.sessionId; this._learnModels(r, true); this._learnEffort(r, undefined, true);
    }
    if (model && !ok(model)) this._learnEffort(await this._setModel(this.probeSid, model), model, true);
  }
  async open(o) { const s = new AcpSession(this, o); this.all.add(s); return s; }
  // 查可用模型：握手 + 开一条空会话，不调用模型
  async listModels(cwd) { await this.learnEffort(cwd, ''); return this.models || []; }
  reap() {}
  shutdown() { if (this.proc) this.proc.kill(); }
  // 让常驻进程退出（比如它还占着一个要删掉的目录）。只在它手上没活时调用；下次用到会重新启动
  release() {
    const p = this.proc; if (!p) return;
    const msg = this.spec.name + ' 的进程已经停掉了，下次用到会重新启动';
    for (const w of this.pending.values()) w.rej(new Error(msg)); this.pending.clear();
    for (const s of this.all) s._dead(msg);
    this.sessions.clear(); this.live.clear(); this.probeSid = null; this.proc = null; this.starting = null;
    p.kill();
  }
}
