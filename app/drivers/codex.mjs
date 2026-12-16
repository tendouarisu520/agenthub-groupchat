// Codex 驱动：调用本机已安装的 codex 的 app-server 接口（JSON-RPC，一行一条）。
// 整个 Hub 只起一个 app-server 进程，每个「房间 × agent」对应其中一条线程（thread）。
import { spawnLines } from '../lib/proc.mjs';
import { withEnv } from '../lib/env.mjs';
import { parseUnified } from '../lib/diff.mjs';

const short = (s, n = 160) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
// Codex 在 Windows 上会把命令包一层："...pwsh.exe" -Command "真正的命令"
export function prettyCmd(c) {
  c = String(c || '');
  const m = /^"?[^"]*?(?:pwsh|powershell)(?:\.exe)?"?\s+(?:-NoProfile\s+|-NoLogo\s+|-NonInteractive\s+)*-Command\s+([\s\S]*)$/i.exec(c);
  if (m) { let s = m[1].trim(); if (/^".*"$/s.test(s)) s = s.slice(1, -1).replace(/\\"/g, '"'); else if (/^'.*'$/s.test(s)) s = s.slice(1, -1); return s; }
  const b = /^"?[^"]*?(?:bash|sh|zsh)(?:\.exe)?"?\s+-l?c\s+([\s\S]*)$/i.exec(c);
  if (b) { let s = b[1].trim(); if (/^".*"$/s.test(s) || /^'.*'$/s.test(s)) s = s.slice(1, -1); return s; }
  return c;
}

// 一处文件改动 → { add, del, lines }。新建和删除时 Codex 给的不是 diff，而是整个文件的内容（实测）
function changeOf(c) {
  const kind = c.kind && (c.kind.type || c.kind), d = String(c.diff || '');
  if ((kind === 'add' || kind === 'delete') && !/^@@ /m.test(d)) {
    const L = d.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'), add = kind === 'add';
    return { add: add ? L.length : 0, del: add ? 0 : L.length, lines: [add ? 'h@@ 新文件 @@' : 'h@@ 删除这个文件 @@'].concat(L.slice(0, 300).map(l => (add ? 'a+' : 'd-') + l)), created: add, deleted: !add };
  }
  return { ...parseUnified(d), created: kind === 'add', deleted: kind === 'delete' };
}
class CodexThread {
  constructor(drv, o) { this.drv = drv; this.o = o; this.sid = o.resume || null; this.turn = null; this.items = new Map(); this.total = null; this.closed = false; }
  _emit(ev) { const t = this.turn; if (t && t.onEvent) { try { t.onEvent(ev); } catch (e) { console.error('[codex] 事件处理出错', e); } } }
  async _ensure() {
    await this.drv._start();
    if (this.ready) return;
    const o = this.o, base = { cwd: o.cwd, approvalPolicy: 'untrusted', sandbox: 'workspace-write' };
    if (o.model) base.model = o.model;
    if (o.mcp && o.mcp.length) base.config = { mcp_servers: Object.fromEntries(o.mcp.map(m => [m.name, { command: m.command, args: m.args, env: m.env || {} }])) };
    let r = null;
    if (this.sid) { try { r = await this.drv.call('thread/resume', { ...base, threadId: this.sid }); } catch (e) { this.resumeError = e.message; this.sid = null; } }
    let fresh = false;
    if (!r) { r = await this.drv.call('thread/start', base); fresh = true; }
    this.sid = r.thread.id; this.model = r.model; this.ready = true;
    this.effortNow = r.reasoningEffort || '';                                               // 这条会话现在的思考强度
    if (process.env.AGENTHUB_DEBUG_PROTO) console.log('[codex 调试] ' + (fresh ? '新会话' : '接上旧会话') + '，它报的思考强度：' + (r.reasoningEffort || '（没报）'));
    if (fresh && r.reasoningEffort) this.drv.effortSeen[o.model || ''] = r.reasoningEffort;   // 新会话报的就是它自己的默认档（你在 Codex 配置里设过的也算在内）
    this.drv.threads.set(this.sid, this);
  }
  async prompt(text, onEvent, opt = {}) {
    if (this.closed) return { stop: 'error', error: '会话已关闭' };
    if (this.turn) return { stop: 'error', error: '上一轮还没结束' };
    let done; const p = new Promise(res => { done = res; });
    this.turn = { res: done, onEvent, id: null, cancelled: false, before: this.total, lastItem: null, hadText: false };
    try {
      await this._ensure();
      this._emit({ t: 'sid', id: this.sid, model: this.model });
      if (this.resumeError) { this._emit({ t: 'note', text: '没能接上之前的 Codex 会话，已经新开了一条（' + short(this.resumeError, 120) + '）', fresh: true }); this.resumeError = null; }
      const params = { threadId: this.sid, input: [{ type: 'text', text }] };
      if (opt.readOnly) params.sandboxPolicy = { type: 'readOnly' };
      else params.sandboxPolicy = { type: 'workspaceWrite' };
      // 思考强度：选了就带上；改回「跟随默认」的旧会话，把它自己的默认档交回去（Codex 会一直沿用上一次带的档位）
      const want = this.o.effort || (this.o.effortReset ? await this.drv.defEffort(this.o.model || '') : '');
      if (want && want !== this.effortNow) params.effort = want;
      if (process.env.AGENTHUB_DEBUG_PROTO) console.log('[codex 调试] 这一轮带上的思考强度：' + (params.effort || '（没带）'));
      const r = await this.drv.call('turn/start', params);
      if (params.effort) this.effortNow = params.effort;
      if (this.turn) this.turn.id = r.turn.id;
    } catch (e) {
      const t = this.turn; this.turn = null;
      if (t) t.res({ stop: 'error', error: 'Codex 没能开始这一轮：' + short(e.message, 300) });
    }
    return p;
  }
  _notif(method, pr) {
    const t = this.turn;
    if (method === 'thread/tokenUsage/updated') { this.total = pr.tokenUsage && pr.tokenUsage.total; return; }
    if (!t) return;
    if (method === 'item/agentMessage/delta') {
      if (t.lastItem !== pr.itemId) { t.lastItem = pr.itemId; this._emit({ t: 'text', text: '', brk: true }); }
      this._emit({ t: 'text', text: pr.delta }); return;
    }
    if (/^item\/reasoning/.test(method)) { this._emit({ t: 'think' }); return; }
    if (method === 'item/started' || method === 'item/completed') {
      const it = pr.item || {}, end = method === 'item/completed'; this.items.set(it.id, it);
      if (it.type === 'commandExecution') {
        const cmd = prettyCmd(it.command);
        this._emit({ t: 'tool', id: it.id, kind: 'cmd', title: '运行 ' + short(cmd, 120), detail: cmd, status: !end ? 'run' : (it.status === 'completed' && (it.exitCode == null || it.exitCode === 0) ? 'ok' : it.status === 'declined' ? 'fail' : (it.exitCode ? 'fail' : 'ok')), output: end ? short(it.aggregatedOutput, 600) : undefined });
      } else if (it.type === 'fileChange') {
        const files = (it.changes || []).map(c => ({ path: c.path, ...changeOf(c) }));
        this._emit({ t: 'tool', id: it.id, kind: 'edit', title: '修改 ' + (files.length === 1 ? files[0].path : files.length + ' 个文件'), detail: files.map(f => f.path).join('\n'), status: !end ? 'run' : (it.status === 'completed' ? 'ok' : 'fail'), files: end && it.status === 'completed' ? files : null });
      } else if (it.type === 'mcpToolCall') {
        this._emit({ t: 'tool', id: it.id, kind: it.server === 'agenthub' ? 'hub' : 'mcp', title: '调用工具 ' + it.server + ' · ' + it.tool, detail: short(JSON.stringify(it.arguments), 300), status: !end ? 'run' : (it.status === 'completed' && !it.error ? 'ok' : 'fail') });
      } else if (it.type === 'webSearch') { if (!end) this._emit({ t: 'tool', id: it.id, kind: 'fetch', title: '联网搜索 ' + short(it.query, 80), detail: it.query, status: 'run' }); else this._emit({ t: 'tool', id: it.id, kind: 'fetch', status: 'ok' }); }
      else if (it.type === 'reasoning') this._emit({ t: 'think' });
      else if (it.type === 'agentMessage' && end && it.text && t.lastItem !== it.id) { t.lastItem = it.id; this._emit({ t: 'text', text: it.text, brk: true }); } // 没有逐字流时的兜底
      return;
    }
    if (method === 'error') { if (pr.error && !pr.willRetry) t.err = pr.error.message; else if (pr.error) this._emit({ t: 'note', text: 'Codex 报错，正在重试：' + short(pr.error.message, 200) }); return; }
    if (method === 'turn/completed') {
      const turn = pr.turn || {}, a = t.before || {}, b = this.total || {};
      const din = (b.inputTokens || 0) - (a.inputTokens || 0), dc = (b.cachedInputTokens || 0) - (a.cachedInputTokens || 0), dout = (b.outputTokens || 0) - (a.outputTokens || 0);
      if (din || dout) this._emit({ t: 'usage', in: Math.max(0, din - dc), out: Math.max(0, dout), cached: Math.max(0, dc) });
      this.turn = null;
      const st = turn.status;
      t.res({ stop: st === 'completed' ? 'end' : st === 'interrupted' ? 'cancelled' : 'error', error: st === 'failed' ? ((turn.error && turn.error.message) || t.err || 'Codex 这一轮失败了') : null });
    }
  }
  _request(id, method, pr) {
    if (process.env.AGENTHUB_DEBUG_PROTO) console.log('[codex 调试] 请求 ' + method + ' ' + short(JSON.stringify(pr), 900));
    const ok = result => this.drv.proc && this.drv.proc.send({ id, result });
    if (!this.turn) { this.drv.proc.send({ id, error: { code: -32000, message: 'no active turn' } }); return; }
    if (method === 'item/commandExecution/requestApproval') {
      const cmd = prettyCmd(pr.command || (this.items.get(pr.itemId) || {}).command || '');
      this._emit({ t: 'ask', id: 'cx' + id, kind: 'cmd', title: '运行 ' + short(cmd, 120), detail: cmd, why: pr.reason || '', respond: dec => ok({ decision: dec === 'allow' ? 'accept' : 'decline' }) });
    } else if (method === 'item/fileChange/requestApproval') {
      const it = this.items.get(pr.itemId) || {}, paths = (it.changes || []).map(c => c.path);
      const lines = (it.changes || []).flatMap(c => (paths.length > 1 ? ['h── ' + c.path + ' ──'] : []).concat(changeOf(c).lines));
      this._emit({ t: 'ask', id: 'cx' + id, kind: 'edit', title: '修改 ' + (paths.length === 1 ? paths[0] : paths.length + ' 个文件'), detail: paths.join('\n'), why: pr.reason || '', preview: lines.length ? { lines } : null, respond: dec => ok({ decision: dec === 'allow' ? 'accept' : 'decline' }) });
    } else if (method === 'item/permissions/requestApproval') {
      this._emit({ t: 'ask', id: 'cx' + id, kind: 'other', title: '申请额外权限', detail: short(JSON.stringify(pr.permissions), 400), why: pr.reason || '', respond: dec => ok(dec === 'allow' ? { permissions: pr.permissions, scope: 'turn' } : { permissions: {}, scope: 'turn' }) });
    } else if (method === 'item/tool/requestUserInput') {
      const qs = pr.questions || [];
      this._emit({ t: 'question', id: 'cx' + id, questions: qs.map(q => ({ q: q.question, header: q.header || '', multi: false, opts: (q.options || []).map(o => ({ label: o.label, desc: o.description || '' })) })),
        respond: answers => { const map = {}; qs.forEach((q, i) => { map[q.id] = { answers: answers && answers[i] != null ? [String(answers[i])] : [] }; }); ok({ answers: map }); } });
    } else if (method === 'mcpServer/elicitation/request') {
      // Codex 调 MCP 工具之前的确认走这里（一张没有字段的表单）。Hub 自己的协作工具直接放行；别的 MCP 工具问用户；真要填表的（要用户输入内容、打开网址）这里不支持，回绝。
      const fields = Object.keys((pr.requestedSchema && pr.requestedSchema.properties) || {});
      if (pr.serverName === 'agenthub' && !fields.length && pr.mode !== 'url') return void ok({ action: 'accept', content: {} });
      if (fields.length || pr.mode === 'url') return void ok({ action: 'decline' });
      this._emit({ t: 'ask', id: 'cx' + id, kind: 'mcp', title: '调用工具 ' + pr.serverName, detail: short(pr.message || '', 400), respond: dec => ok(dec === 'allow' ? { action: 'accept', content: {} } : { action: 'decline' }) });
    }
    else this.drv.proc.send({ id, error: { code: -32601, message: 'not supported by AgentHub' } });
  }
  cancel() {
    const t = this.turn; if (!t) return; t.cancelled = true;
    if (t.id) this.drv.call('turn/interrupt', { threadId: this.sid, turnId: t.id }).catch(() => {});
    setTimeout(() => { if (this.turn === t) { this.turn = null; t.res({ stop: 'cancelled' }); } }, 8000);
  }
  get busy() { return !!this.turn; }
  close() { this.closed = true; if (this.sid) this.drv.threads.delete(this.sid); this.drv.all.delete(this); }
  _dead(msg) { const t = this.turn; this.turn = null; this.ready = false; if (t) t.res({ stop: t.cancelled ? 'cancelled' : 'error', error: t.cancelled ? null : msg }); }
}

export class CodexDriver {
  constructor(det) { this.det = det; this.kind = 'codex'; this.effortSeen = {}; this.modelInfo = null; this.proc = null; this.threads = new Map(); this.all = new Set(); this.pending = new Map(); this.nextId = 1; this.starting = null; this.rate = null;
    this.caps = { asksEdit: true, asksCmd: true, question: true, resume: true, readOnlyTurn: true }; }
  _start() {
    if (this.proc && this.proc.alive) return this.starting || Promise.resolve();
    this.stderr = '';
    const me = this.proc = spawnLines(this.det.exe, [...(this.det.pre || []), 'app-server'], {
      env: withEnv(this.det.env || {}),
      onLine: l => this._line(l),
      onErr: s => { this.stderr = (this.stderr + s).slice(-4000); },
      onExit: r => {
        if (this.proc !== me) return;   // 这个进程是被 release() 主动停掉的，状态已经收拾过了
        const msg = 'Codex 进程意外退出' + (r.error ? '：' + r.error.message : '（退出码 ' + r.code + '）');
        for (const w of this.pending.values()) w.rej(new Error(msg)); this.pending.clear();
        for (const t of this.all) t._dead(msg);
        this.threads.clear(); this.proc = null; this.starting = null;
      }
    });
    this.starting = this.call('initialize', { clientInfo: { name: 'agenthub', title: 'AgentHub', version: '0.1.0' }, capabilities: { experimentalApi: false } })
      .then(r => { this.info = r; this.proc.send({ method: 'initialized' }); });
    return this.starting;
  }
  call(method, params, ms = 60000) {
    return new Promise((res, rej) => {
      if (!this.proc || !this.proc.alive) return rej(new Error('Codex 进程没有在运行'));
      const id = this.nextId++;
      const t = setTimeout(() => { this.pending.delete(id); rej(new Error(method + ' 超时')); }, ms);
      this.pending.set(id, { res: v => { clearTimeout(t); res(v); }, rej: e => { clearTimeout(t); rej(e); } });
      this.proc.send({ method, id, params });
    });
  }
  _line(line) {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.id != null && m.method) { const th = this.threads.get((m.params || {}).threadId); if (th) th._request(m.id, m.method, m.params || {}); else this.proc.send({ id: m.id, error: { code: -32601, message: 'no such thread in AgentHub' } }); return; }
    if (m.id != null) { const w = this.pending.get(m.id); if (!w) return; this.pending.delete(m.id); if (m.error) w.rej(new Error(m.error.message || JSON.stringify(m.error))); else w.res(m.result); return; }
    const pr = m.params || {};
    if (m.method === 'account/rateLimits/updated') { const p = pr.rateLimits && pr.rateLimits.primary; if (p) { this.rate = { usedPercent: p.usedPercent, windowMins: p.windowDurationMins, resetsAt: p.resetsAt }; if (this.onRate) this.onRate(this.rate); } return; }
    const th = this.threads.get(pr.threadId); if (th) th._notif(m.method, pr);
  }
  async open(o) { const t = new CodexThread(this, o); this.all.add(t); return t; }
  async listModels() {
    await this._start();
    const r = await this.call('model/list', {});
    const arr = r.data || r.models || r.items || [];
    // 它自己的配置里可能定了默认模型和默认思考强度（比模型清单里标的更准）：只读这两项，别的不碰
    try { const c = (await this.call('config/read', { includeLayers: false }, 15000) || {}).config || {}; this.cfgModel = typeof c.model === 'string' ? c.model : ''; this.cfgEffort = typeof c.model_reasoning_effort === 'string' ? c.model_reasoning_effort : ''; } catch { /* 老版本没有这个接口：按模型清单里标的来 */ }
    return this.modelInfo = arr.map(m => ({ id: m.id || m.model || m.slug, name: (m.displayName || m.id || m.model) + (m.description ? ' — ' + short(m.description, 60) : ''),
      efforts: (m.supportedReasoningEfforts || []).map(x => String((x && x.reasoningEffort) || x || '')).filter(x => x && x !== '[object Object]').map(x => ({ id: x, name: x })),
      effortDef: String(m.defaultReasoningEffort || ''), def: !!m.isDefault })).filter(m => m.id);
  }
  // 思考强度有哪几档：按模型取（没选模型就取它标成默认的那个）
  _modelOf(model) { const L = this.modelInfo || []; return L.find(x => x.id === model) || (this.cfgModel && L.find(x => x.id === this.cfgModel)) || L.find(x => x.def) || L[0] || null; }
  // 默认档：先看它在新会话上实际报过的，再看它配置里定的（这个模型得有这一档），最后才是模型清单里标的
  _defOf(model) { const m = this._modelOf(model || ''), lv = m ? m.efforts : []; return this.effortSeen[model || ''] || (this.cfgEffort && lv.some(x => x.id === this.cfgEffort) ? this.cfgEffort : '') || (m ? m.effortDef : ''); }
  effortsFor(model) { const m = this._modelOf(model || ''); return { levels: m ? m.efforts : [], def: this._defOf(model), known: !!this.modelInfo }; }
  async defEffort(model) {
    if (this.effortSeen[model]) return this.effortSeen[model];
    if (!this.modelInfo) { try { await this.listModels(); } catch { return ''; } }
    return this._defOf(model);
  }
  reap() {}
  shutdown() { if (this.proc) this.proc.kill(); }
  // 让常驻进程退出（比如它还占着一个要删掉的目录）。只在它手上没活时调用；下次用到会重新启动
  release() {
    const p = this.proc; if (!p) return;
    const msg = 'Codex 的进程已经停掉了，下次用到会重新启动';
    for (const w of this.pending.values()) w.rej(new Error(msg)); this.pending.clear();
    for (const t of this.all) t._dead(msg);
    this.threads.clear(); this.proc = null; this.starting = null;
    p.kill();
  }
}
