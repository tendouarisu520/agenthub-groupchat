// Claude Code 驱动：调用本机已安装的 claude 命令行的无界面接口（stream-json 双向流）。
// 每个「房间 × agent」一条会话、一个进程；进程常驻，多轮对话复用。
// 审批走 claude 自己的控制通道（can_use_tool），由 Hub 决定放行还是问人。
import { spawnLines } from '../lib/proc.mjs';
import { withEnv } from '../lib/env.mjs';
import { diffTexts, countLines } from '../lib/diff.mjs';

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const CMD_TOOLS = new Set(['Bash', 'PowerShell', 'BashOutput', 'KillShell', 'Monitor']);
const short = (s, n = 160) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

export function describeTool(name, input) {
  input = input || {};
  if (EDIT_TOOLS.has(name)) return { kind: 'edit', title: '修改 ' + (input.file_path || input.notebook_path || ''), detail: input.file_path || input.notebook_path || '' };
  if (name === 'Bash' || name === 'PowerShell') return { kind: 'cmd', title: '运行 ' + short(input.command, 120), detail: String(input.command || '') };
  if (CMD_TOOLS.has(name)) return { kind: 'cmd', title: name, detail: short(JSON.stringify(input), 300) };
  if (name === 'Read') return { kind: 'read', title: '读取 ' + (input.file_path || ''), detail: input.file_path || '' };
  if (name === 'Glob' || name === 'Grep') return { kind: 'search', title: '搜索 ' + short(input.pattern, 80), detail: short(JSON.stringify(input), 300) };
  if (name === 'WebFetch') return { kind: 'fetch', title: '访问 ' + short(input.url, 100), detail: String(input.url || '') };
  if (name === 'WebSearch') return { kind: 'fetch', title: '联网搜索 ' + short(input.query, 80), detail: String(input.query || '') };
  if (name === 'Task' || name === 'Agent') return { kind: 'other', title: '启动子任务：' + short(input.description || input.prompt, 60), detail: short(input.prompt, 300) };
  if (/^mcp__/.test(name)) { const p = name.split('__'); return { kind: p[1] === 'agenthub' ? 'hub' : 'mcp', title: '调用工具 ' + p.slice(1).join(' · '), detail: short(JSON.stringify(input), 300), mcp: p[1], tool: p.slice(2).join('__') }; }
  return { kind: 'other', title: name, detail: short(JSON.stringify(input), 300) };
}

function filesFromResult(r) {
  // tool_use_result: { type:'create'|'update', filePath, content, structuredPatch:[{lines:[]}] , originalFile }
  if (!r || typeof r !== 'object' || !r.filePath) return null;
  let add = 0, del = 0, lines = [];
  if (Array.isArray(r.structuredPatch) && r.structuredPatch.length) {
    for (const h of r.structuredPatch) {
      lines.push('h@@ 第 ' + (h.oldStart || h.newStart || 1) + ' 行附近 @@');
      for (const l of h.lines || []) { if (l[0] === '+') { add++; lines.push('a' + l); } else if (l[0] === '-') { del++; lines.push('d' + l); } else lines.push('c' + l); }
    }
  } else if (r.type === 'create' || r.originalFile == null) {
    add = countLines(r.content); lines = ['h@@ 新文件 @@'].concat(String(r.content || '').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').slice(0, 300).map(l => 'a+' + l));
  } else { const d = diffTexts(r.originalFile, r.content); add = d.add; del = d.del; lines = d.lines; }
  return [{ path: r.filePath, add, del, lines: lines.slice(0, 400), created: r.type === 'create' }];
}

class ClaudeSession {
  constructor(drv, o) {
    this.drv = drv; this.o = o; this.sid = o.resume || null; this.proc = null; this.turn = null;
    this.ctl = new Map(); this.ctlId = 0; this.tools = new Map(); this.models = null; this.closed = false; this.lastUse = Date.now();
  }
  _spawn() {
    const d = this.drv.det, o = this.o;
    const args = [...(d.pre || []), '-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose',
      '--include-partial-messages', '--permission-mode', 'default', '--permission-prompt-tool', 'stdio'];
    if (this.sid) args.push('--resume', this.sid);
    if (o.model) args.push('--model', o.model);
    if (o.effort) args.push('--effort', o.effort);
    if (process.env.AGENTHUB_DEBUG_PROTO) console.log('[claude 调试] 启动参数里的思考强度：' + (o.effort || '（没带）'));
    if (o.mcp && o.mcp.length) args.push('--mcp-config', JSON.stringify({ mcpServers: Object.fromEntries(o.mcp.map(m => [m.name, { type: 'stdio', command: m.command, args: m.args, env: m.env || {} }])) }));
    this.stderr = '';
    this.proc = spawnLines(d.exe, args, {
      cwd: o.cwd, env: withEnv(d.env || {}),
      onLine: l => this._line(l),
      onErr: s => { this.stderr = (this.stderr + s).slice(-4000); },
      onExit: r => this._exit(r)
    });
    this._ctl({ subtype: 'initialize', hooks: null }).then(r => { if (r && r.models) this.models = r.models; }).catch(() => {});
  }
  _ctl(request, ms = 15000) {
    return new Promise((res, rej) => {
      const id = 'hub_' + (++this.ctlId);
      const t = setTimeout(() => { this.ctl.delete(id); rej(new Error('控制请求超时')); }, ms);
      this.ctl.set(id, { res: v => { clearTimeout(t); res(v); }, rej: e => { clearTimeout(t); rej(e); } });
      if (!this.proc.send({ type: 'control_request', request_id: id, request })) { clearTimeout(t); this.ctl.delete(id); rej(new Error('进程已退出')); }
    });
  }
  _emit(ev) { const t = this.turn; if (t && t.onEvent) { try { t.onEvent(ev); } catch (e) { console.error('[claude] 事件处理出错', e); } } }
  _line(line) {
    let m; try { m = JSON.parse(line); } catch { return; }
    this.lastUse = Date.now();
    if (m.type === 'control_response') {
      const r = m.response || {}, w = this.ctl.get(r.request_id); if (!w) return; this.ctl.delete(r.request_id);
      if (r.subtype === 'success') w.res(r.response); else w.rej(new Error(r.error || '控制请求失败'));
      return;
    }
    if (m.type === 'control_request') { this._request(m); return; }
    if (m.type === 'system') {
      if (m.subtype === 'init') { this.sid = m.session_id; this.model = m.model; if (process.env.AGENTHUB_DEBUG_PROTO) console.log('[claude 调试] 这条会话实际用的模型：' + m.model); this._emit({ t: 'sid', id: m.session_id, model: m.model }); }
      else if (m.subtype === 'informational' && m.level === 'warning') this._emit({ t: 'note', text: String(m.content || '') });
      else if (m.subtype === 'thinking_tokens') this._emit({ t: 'think' });
      return;
    }
    if (m.parent_tool_use_id) return; // 它自己的子代理的过程，不进群聊
    if (m.type === 'stream_event') {
      const e = m.event || {};
      if (e.type === 'content_block_start' && e.content_block && e.content_block.type === 'text') this._emit({ t: 'text', text: '', brk: true });
      else if (e.type === 'content_block_delta' && e.delta) {
        if (e.delta.type === 'text_delta') { if (this.turn) this.turn.streamed = true; this._emit({ t: 'text', text: e.delta.text }); }
        else if (e.delta.type === 'thinking_delta') this._emit({ t: 'think' });
      }
      return;
    }
    if (m.type === 'assistant') {
      for (const b of (m.message && m.message.content) || []) {
        if (b.type === 'tool_use') { const d = describeTool(b.name, b.input); this.tools.set(b.id, { name: b.name, ...d }); this._emit({ t: 'tool', id: b.id, status: 'run', name: b.name, ...d }); }
        else if (b.type === 'text' && this.turn && !this.turn.streamed) this._emit({ t: 'text', text: b.text, brk: true }); // 没有逐字流时的兜底
      }
      if (this.turn) this.turn.streamed = false;
      return;
    }
    if (m.type === 'user') {
      const c = m.message && m.message.content;
      if (Array.isArray(c)) for (const b of c) {
        if (b.type !== 'tool_result') continue;
        const info = this.tools.get(b.tool_use_id) || {};
        const out = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map(x => x.text || '').join('\n') : '';
        this._emit({ t: 'tool', id: b.tool_use_id, status: b.is_error ? 'fail' : 'ok', name: info.name, kind: info.kind, title: info.title, output: short(out, 600), files: b.is_error ? null : filesFromResult(m.tool_use_result) });
      }
      return;
    }
    if (m.type === 'result') {
      const u = m.usage || {};
      this._emit({ t: 'usage', in: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0), out: u.output_tokens || 0, cached: u.cache_read_input_tokens || 0, usd: m.total_cost_usd });
      const t = this.turn; this.turn = null;
      // 被叫停时它报的也是「出错」，以用户点了停止为准
      if (t) { const bad = m.is_error && !t.cancelled; t.res({ stop: t.cancelled ? 'cancelled' : bad ? 'error' : 'end', error: bad ? String(m.result || m.subtype || '出错了') : null, text: typeof m.result === 'string' ? m.result : '' }); }
    }
  }
  _request(m) {
    const r = m.request || {};
    const reply = response => this.proc.send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } });
    if (r.subtype !== 'can_use_tool') { this.proc.send({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'unsupported by AgentHub' } }); return; }
    if (!this.turn) { reply({ behavior: 'deny', message: '当前没有进行中的任务' }); return; }
    if (r.tool_name === 'AskUserQuestion') {
      const qs = (r.input && r.input.questions) || [];
      this._emit({ t: 'question', id: m.request_id, questions: qs.map(q => ({ q: q.question, header: q.header || '', multi: !!q.multiSelect, opts: (q.options || []).map(o => ({ label: o.label, desc: o.description || '' })) })),
        respond: answers => { // answers: 每个问题一条文字；null 表示用户没回答
          if (!answers) return reply({ behavior: 'deny', message: '用户没有回答这个问题，请直接在回复里把问题写出来。' });
          const map = {}; qs.forEach((q, i) => { map[q.question] = answers[i] ?? ''; });
          reply({ behavior: 'allow', updatedInput: { ...r.input, answers: map } });
        } });
      return;
    }
    const d = describeTool(r.tool_name, r.input);
    let preview = null;
    if (d.kind === 'edit' && r.input) {
      if (typeof r.input.content === 'string') preview = { path: r.input.file_path, text: r.input.content };
      else if (typeof r.input.new_string === 'string') preview = { path: r.input.file_path, oldText: r.input.old_string || '', text: r.input.new_string };
    }
    this._emit({ t: 'ask', id: m.request_id, kind: d.kind, title: d.title, detail: d.detail, tool: r.tool_name, preview,
      respond: (dec, why) => {
        if (dec === 'allow') reply({ behavior: 'allow', updatedInput: r.input || {} });
        else reply({ behavior: 'deny', message: why || '用户拒绝了这次操作。不要用别的办法绕过，先说明情况。' });
      } });
  }
  _exit(r) {
    for (const w of this.ctl.values()) w.rej(new Error('进程已退出')); this.ctl.clear();
    const t = this.turn; this.turn = null; this.proc = null;
    if (t) t.res({ stop: t.cancelled ? 'cancelled' : 'error', error: t.cancelled ? null : ('Claude Code 进程意外退出' + (r.error ? '：' + r.error.message : '（退出码 ' + r.code + '）') + (this.stderr ? '\n' + this.stderr.trim().split('\n').slice(-3).join('\n') : '')) });
  }
  prompt(text, onEvent) {
    if (this.closed) return Promise.resolve({ stop: 'error', error: '会话已关闭' });
    if (this.turn) return Promise.resolve({ stop: 'error', error: '上一轮还没结束' });
    if (!this.proc || !this.proc.alive) this._spawn();
    this.lastUse = Date.now();
    return new Promise(res => {
      this.turn = { res, onEvent, streamed: false, cancelled: false };
      if (this.sid) this._emit({ t: 'sid', id: this.sid });
      this.proc.send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: this.sid || 'default' });
    });
  }
  cancel() {
    const t = this.turn; if (!t || !this.proc) return;
    t.cancelled = true;
    this._ctl({ subtype: 'interrupt' }, 6000).catch(() => {});
    setTimeout(() => { if (this.turn === t && this.proc) this.proc.kill(); }, 8000); // 8 秒还没停下就直接结束进程
  }
  get busy() { return !!this.turn; }
  close() { this.closed = true; this.drv.sessions.delete(this); if (this.proc) { this.proc.end(); const p = this.proc; setTimeout(() => p.kill(), 1500); } }
}

export class ClaudeDriver {
  constructor(det) { this.det = det; this.sessions = new Set(); this.kind = 'claude'; this.caps = { asksEdit: true, asksCmd: true, question: true, resume: true }; }
  async open(o) { const s = new ClaudeSession(this, o); this.sessions.add(s); return s; }
  // 查可用模型：只做握手，不调用模型
  async listModels(cwd) {
    const s = new ClaudeSession(this, { cwd });
    try {
      s._spawn(); const r = await s._ctl({ subtype: 'initialize', hooks: null }, 20000);
      return this.modelInfo = (r.models || []).map(m => ({ id: m.value, name: m.displayName + (m.description ? ' — ' + short(m.description, 60) : ''),
        efforts: m.supportsEffort === false ? [] : (m.supportedEffortLevels || []).map(x => ({ id: String(x), name: String(x) })) }));
    } finally { s.close(); }
  }
  // 思考强度有哪几档：按模型取。Claude Code 不报它自己默认用哪一档，所以 def 是空的
  effortsFor(model) { const L = this.modelInfo || [], m = L.find(x => x.id === (model || 'default')) || L.find(x => x.id === 'default') || L[0]; return { levels: m ? m.efforts : [], def: '', known: !!this.modelInfo }; }
  // 空闲太久的进程先关掉，下次用 --resume 接上
  reap(maxIdleMs) { for (const s of this.sessions) if (s.proc && !s.turn && Date.now() - s.lastUse > maxIdleMs) { s.proc.end(); const p = s.proc; setTimeout(() => p.kill(), 1500); } }
  shutdown() { for (const s of [...this.sessions]) { s.closed = true; if (s.proc) s.proc.kill(); } this.sessions.clear(); }   // Hub 退出时不等了，直接结束进程
}
