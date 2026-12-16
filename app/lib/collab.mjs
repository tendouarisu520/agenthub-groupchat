// 协作：agent 之间传话、子代理、文件认领、留言板、向用户提问（这些通过「协作工具」给到各家 agent），
// 以及三种由 Hub 来主持的流程：接力互审、轮流讨论、总指挥拆活。
// 这里的方法都挂在 Hub 上（见 hub.mjs 末尾）。
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { uid, hhmm } from './store.mjs';
import { relTo } from './files.mjs';
import { P, verdictOf, parsePlan, cutPlan, STANCE } from './prompts.mjs';
import { TLABEL, tval } from './theme.mjs';

const SHIM = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mcp-shim.mjs');
export const MAXHOPS = 8;   // 用户说一句话之后，agent 之间最多自己接力传几次（发消息、派子任务都算），到了就停下等用户
const short = (s, n = 160) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const brief = (t, n = 30) => { t = String(t).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const same = (a, b) => String(a).replace(/\\/g, '/').toLowerCase() === String(b).replace(/\\/g, '/').toLowerCase();
const str = { type: 'string' };
const HINT = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

// 给 agent 的工具清单（MCP 的 tools/list）
export const TOOLS = [
  { name: 'room_info', description: '查看这个群聊房间的现状：有哪些成员、谁是总指挥、谁是谁的子代理、各自在忙什么，留言板上的约定，哪些文件被认领了。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { ...HINT, readOnlyHint: true, title: '查看房间现状' } },
  { name: 'send_message', description: '给房间里的另一个成员发一条消息，让它做事或回答问题。消息会显示在群聊里。对方处理完，它的回复会作为一条新消息送回给你，所以发完以后你可以先结束这一轮，不用等。',
    inputSchema: { type: 'object', properties: { to: { ...str, description: '对方的点名，比如 codex（带不带 @ 都行）' }, text: { ...str, description: '要说的话。写完整：对方看不到你现在的上下文' } }, required: ['to', 'text'], additionalProperties: false }, annotations: { ...HINT, title: '给成员发消息' } },
  { name: 'delegate', description: '把一个能单独完成的子任务交给你的子代理（如果你是总指挥，可以交给房间里任何成员）。它做完后，结果会作为一条新消息交回给你，所以交出去以后你可以先结束这一轮，或者先做别的部分。',
    inputSchema: { type: 'object', properties: { to: { ...str, description: '子代理的点名' }, task: { ...str, description: '子任务的完整说明：要做什么、交付什么、有什么限制' } }, required: ['to', 'task'], additionalProperties: false }, annotations: { ...HINT, title: '把子任务交给子代理' } },
  { name: 'claim_file', description: '认领一个文件，告诉别的成员「这个文件我正在改」。认领期间，别的 agent 改它会被拦下。改完记得用 release_file 释放。',
    inputSchema: { type: 'object', properties: { path: { ...str, description: '文件路径，相对工作目录' }, note: { ...str, description: '可选：一句话说明你要改什么' } }, required: ['path'], additionalProperties: false }, annotations: { ...HINT, idempotentHint: true, title: '认领文件' } },
  { name: 'release_file', description: '释放你认领的文件。path 填 all 表示把你认领的全部释放。',
    inputSchema: { type: 'object', properties: { path: { ...str, description: '文件路径，或者 all' } }, required: ['path'], additionalProperties: false }, annotations: { ...HINT, idempotentHint: true, title: '释放文件' } },
  { name: 'add_note', description: '往房间的留言板写一条长期有效的约定或结论，所有成员之后都会看到。只写值得长期保留的内容，不要拿它当聊天用。',
    inputSchema: { type: 'object', properties: { text: { ...str, description: '一条约定或结论，一两句话' } }, required: ['text'], additionalProperties: false }, annotations: { ...HINT, title: '写留言板' } },
  { name: 'ask_user', description: '有事拿不准、需要用户拿主意时，向用户提问。问题会以卡片的形式出现在群聊里。用户回答后，答案会作为一条新消息发给你，所以问完以后先结束这一轮，不要自己猜答案。',
    inputSchema: { type: 'object', properties: { question: { ...str, description: '要问的问题，写清楚背景和各个选择的后果' }, options: { type: 'array', items: str, description: '可选：给用户的 2 到 4 个选项' } }, required: ['question'], additionalProperties: false }, annotations: { ...HINT, title: '向用户提问' } }
];
// 第三期：让 agent 改整套界面外观
const col = d => ({ ...str, description: d + '，#rrggbb' });
const THEME_TOOL = { name: 'set_theme', description: '改 AgentHub 这个聊天界面的外观（整套主题）。只在用户明确让你改界面的配色、明暗、圆角、字号、字体、消息样式或疏密时才用。只写要改的字段；改动立刻生效，用户可以撤销，也可以存成主题。要整体协调、文字和背景对比清楚；换明暗时把 bg、panel、panel2、rail、text、muted、faint、border 一起给出。',
  inputSchema: { type: 'object', properties: { dark: { type: 'boolean', description: '是否深色' }, accent: col('主色'), bg: col('背景'), panel: col('面板'), panel2: col('次级面板'), rail: col('侧栏'), text: col('文字'), muted: col('次要文字'), faint: col('淡色文字'), border: col('描边'), codebg: col('代码块底色'), ok: col('成功色'), warn: col('提醒色'), danger: col('危险色'),
    radius: { type: 'number', description: '圆角，0 到 28' }, fs: { type: 'number', description: '字号，12 到 18' }, font: { ...str, enum: ['sans', 'serif', 'mono'], description: '字体：无衬线 / 衬线 / 等宽' }, msg: { ...str, enum: ['flow', 'bubble'], description: '消息样式：平铺 / 气泡' }, density: { ...str, enum: ['cozy', 'compact'], description: '疏密：宽松 / 紧凑' } }, additionalProperties: false },
  annotations: { ...HINT, idempotentHint: true, title: '改界面外观' } };
const okT = text => ({ text, isError: false }), errT = text => ({ text, isError: true });

export function makeCollab({ FEATURES, CANCEL }) {
  return {
    initCollab() { this.toolKeys = new Map(); this.keyOf = new Map(); this.flows = new Map(); this.hops = new Map(); this.asks = new Map(); this.url = ''; },
    // agent 说到一半调了工具、要往群里插一条消息：先把它正在写的那段收住，保证从上到下就是发生的先后
    _toolPush(room, aid, msg) {
      const run = this.running.get(room.id), cur = run && run.get(aid);
      if (cur) this._split(cur.ctx);
      const m = this.push(room, msg);
      if (cur) cur.ctx.ids.push(m.id);
      return m;
    },
    // 房间没了：还挂着的「向用户提问」一起作废
    dropAsks(room) { for (const [key, rid] of [...this.asks]) if (rid === room.id) { this.asks.delete(key); this.settle(key, CANCEL); } },
    // ───────────── 协作工具 ─────────────
    // 每个「房间 × agent」一把口令，只在这次运行里有效；agent 启动转接头时带上它，Hub 就知道是谁在调用
    mcpFor(room, aid) {
      if (!FEATURES.mail || !this.url) return [];
      const drv = this.drivers[aid]; if (!drv || (drv.caps && drv.caps.mcp === false)) return [];
      const k = room.id + ':' + aid; let key = this.keyOf.get(k);
      if (!key) { key = crypto.randomBytes(24).toString('hex'); this.keyOf.set(k, key); this.toolKeys.set(key, { rid: room.id, aid }); }
      return [{ name: 'agenthub', command: process.execPath, args: [SHIM], env: { AGENTHUB_URL: this.url, AGENTHUB_KEY: key } }];
    },
    toolList(key) { return this.toolKeys.has(key) ? (FEATURES.themeAgent ? TOOLS.concat([THEME_TOOL]) : TOOLS) : null; },
    _hop(room) {
      const n = (this.hops.get(room.id) || 0) + 1; this.hops.set(room.id, n);
      if (n === MAXHOPS + 1) this.sys(room, 'agent 之间已经连续接力了 ' + MAXHOPS + ' 次，按规则先停下。你发一句话，它们就可以继续', 'info', false);
      return n <= MAXHOPS;
    },
    _member(room, name) {
      const h = String(name || '').trim().replace(/^@/, '').toLowerCase(); if (!h) return null;
      return room.members.map(id => this.st.agents[id]).filter(Boolean).find(a => a.handle === h || a.id === h || a.name.toLowerCase() === h) || null;
    },
    async toolCall(key, name, args) {
      const who = this.toolKeys.get(key); if (!who) return errT('这个连接已经失效了。');
      const room = this.st.rooms[who.rid]; if (!room || !room.members.includes(who.aid)) return errT('你已经不在这个房间里了。');
      const aid = who.aid, A = this.st.agents, me = A[aid];
      args = args && typeof args === 'object' ? args : {};
      const names = () => room.members.filter(id => id !== aid && A[id]).map(id => A[id].name + '（@' + A[id].handle + '）').join('、') || '没有别的成员';
      const HOPS = '这一轮里 agent 之间已经连续接力了 ' + MAXHOPS + ' 次，按规则要先停下，等用户发话。请把目前的进展直接写在回复里。';
      const live = id => !!this.st.rooms[room.id] && room.members.includes(id) && this.ready(id);
      if (name === 'set_theme') {
        if (!FEATURES.themeAgent) return errT('这个功能还没开放。');
        let out; try { out = this.themeBy(aid, args); } catch (e) { return errT(e.message); }
        if (!out.diff.length) return okT('界面没有变化：你给的值和现在的一样，或者没有能用的字段。' + out.notes.join(' '));
        const run = this.running.get(room.id), cur = run && run.get(aid), tag = { l: '改了界面外观', c: 'acc', i: 'drop' };
        if (cur && !(cur.ctx.o.tags || []).some(t => t.l === tag.l)) {   // 这一轮的回复带上标记
          cur.ctx.o.tags = (cur.ctx.o.tags || []).concat([tag]);
          if (cur.ctx.m) { (cur.ctx.m.tags = cur.ctx.m.tags || []).push({ ...tag }); this.patch(room, cur.ctx.m); }
        }
        this.sys(room, me.name + ' 改了界面外观：' + out.diff.map(x => TLABEL[x.k]).join('、') + '。左下角「改风格」里可以撤销或存成主题', 'drop', false);
        return okT('改好了，已经生效：\n' + out.diff.map(x => '- ' + TLABEL[x.k] + '：' + tval(x.k, x.from) + ' → ' + tval(x.k, x.to)).join('\n') + (out.notes.length ? '\n' + out.notes.join('\n') : '') + '\n请用一两句话告诉用户改了哪些。不满意可以在左下角「改风格」里撤销，满意可以存成主题。');
      }
      if (name === 'room_info') {
        const cp = room.iso === 'copy';
        const L = ['房间「' + room.name + '」，' + (cp ? '「各自独立副本」模式。你的副本（你的工作目录）：' + this.cwdFor(room, aid) + '；用户的主目录：' + room.dir : '工作目录：' + this.cwdFor(room, aid)), '成员：'];
        for (const id of room.members) { const a = A[id]; if (!a) continue;
          L.push('- ' + a.name + '（@' + a.handle + '）' + (id === aid ? '【你自己】' : '') + (room.lead === id ? '，总指挥' : '') + (room.hier[id] && A[room.hier[id]] ? '，是 ' + A[room.hier[id]].name + ' 的子代理' : '') + (this.ready(id) ? '' : '，现在用不了') + '：' + (room.busy[id] || '空闲') + (cp && id !== aid ? '；它的副本（只读）：' + this.copyDir(room, id) + (((room.copies || {})[id] || {}).n ? '，里面有 ' + room.copies[id].n + ' 个文件的改动还没合并' : '') : '')); }
        L.push('留言板：' + (room.notes.length ? '' : '（空）')); room.notes.slice(-20).forEach(n => L.push('- ' + short(n.text, 300)));
        if (!cp) L.push('文件认领：' + (room.claims.length ? '' : '（没有）')); room.claims.forEach(c => L.push('- ' + c.path + ' ← ' + (A[c.by] ? A[c.by].name : c.by) + (c.note ? '（' + c.note + '）' : '')));
        const tk = room.tasks.filter(t => t.state !== 'done'); if (tk.length) { L.push('没做完的任务：'); tk.slice(0, 20).forEach(t => L.push('- ' + t.title + '（' + (t.to && A[t.to] ? A[t.to].name : '未分配') + '，' + ({ todo: '待办', doing: '进行中', wait: '等用户' }[t.state] || t.state) + '）')); }
        return okT(L.join('\n'));
      }
      if (name === 'send_message') {
        const t = this._member(room, args.to), text = String(args.text || '').trim();
        if (!t) return errT('房间里没有「' + short(args.to, 40) + '」这个成员。成员有：' + names());
        if (t.id === aid) return errT('不能发给自己。');
        if (!this.ready(t.id)) return errT(t.name + ' 现在用不了。');
        if (!text) return errT('消息是空的。');
        const rl = this._relayed(room, aid, t.id, t.name); if (rl) return errT(rl);
        if (!this._hop(room)) return errT(HOPS);
        const m = this._toolPush(room, aid, { from: aid, to: t.id, text: text.slice(0, 20000), tags: [{ l: '发消息', i: 'mail' }] });
        room.mails.push({ from: aid, to: t.id, text: short(text, 400), time: hhmm() }); if (room.mails.length > 300) room.mails.shift(); this.roomPatch(room, ['mails']);
        this.bg(room, (async () => {
          const r = await this.runTurn(room, t.id, P.mail(me.name, text), { to: aid, skip: [m.id], label: '正在回 ' + me.name + ' 的消息' });
          if (r.stop === 'end' && r.text && live(aid)) await this.runTurn(room, aid, P.mailBack(t.name, r.text), { skip: r.ids || [], label: '正在看 ' + t.name + ' 的回复' });
        })());
        return okT('已送达 ' + t.name + '。它处理完，回复会作为一条新消息发给你；现在可以先结束这一轮。');
      }
      if (name === 'delegate') {
        const t = this._member(room, args.to), task = String(args.task || '').trim();
        const kids = room.members.filter(id => room.hier[id] === aid && A[id]).map(id => A[id].name + '（@' + A[id].handle + '）');
        if (!t) return errT('房间里没有「' + short(args.to, 40) + '」这个成员。' + (kids.length ? '你的子代理：' + kids.join('、') : '你现在没有子代理。'));
        if (t.id === aid) return errT('不能交给自己。');
        const rl = this._relayed(room, aid, t.id, t.name); if (rl) return errT(rl);
        if (room.hier[t.id] !== aid && room.lead !== aid) return errT(t.name + ' 不是你的子代理，不能直接给它派活。可以用 send_message 跟它商量，或者请用户把它设成你的子代理。' + (kids.length ? '你的子代理：' + kids.join('、') : '你现在没有子代理。'));
        if (!this.ready(t.id)) return errT(t.name + ' 现在用不了。');
        if (!task) return errT('子任务的说明是空的。');
        if (!this._hop(room)) return errT(HOPS);
        const x = { type: 'deleg', to: t.id, task: short(task, 200), done: false };
        const m = this._toolPush(room, aid, { from: aid, text: '', ex: [x] });
        this.bg(room, (async () => {
          const r = await this.runTurn(room, t.id, P.deleg(me.name, task), { sub: aid, to: aid, skip: [m.id], label: '在做 ' + me.name + ' 交代的事' });
          x.done = true; x.fail = r.stop !== 'end'; if (this.st.rooms[room.id]) this.patch(room, m);
          if (r.stop !== 'cancelled' && live(aid)) await this.runTurn(room, aid, P.delegBack(t.name, task, r.text, r.stop === 'end'), { skip: r.ids || [], label: '正在看子代理交回的结果' });
        })());
        return okT('已交给 ' + t.name + '。它做完后，结果会作为一条新消息交回给你；现在可以先结束这一轮，或者先做你自己那部分。');
      }
      if (name === 'claim_file') {
        const raw = String(args.path || '').trim(); if (!raw) return errT('要写文件路径。');
        if (room.iso !== 'shared') return okT('这个房间是「各自独立副本」模式，每个 agent 改的是自己那一份，不需要认领。');
        const rel = relTo(this.cwdFor(room, aid), raw), note = short(args.note || '', 80);
        const c = room.claims.find(c => same(c.path, rel));
        if (c && c.by !== aid) return errT('`' + rel + '` 已经被 ' + (A[c.by] ? A[c.by].name : c.by) + ' 认领了' + (c.note ? '（' + c.note + '）' : '') + '。先不要改它；需要的话用 send_message 跟它商量。');
        if (c) { c.auto = false; if (note) c.note = note; } else room.claims.push({ path: rel, by: aid, time: hhmm(), note });
        this.roomPatch(room, ['claims']);
        if (!c) this.sys(room, me.name + ' 认领了 `' + rel + '`' + (note ? '（' + note + '）' : '') + '，别的 agent 改这个文件会被拦下', 'lock', false);
        return okT('已认领 ' + rel + '。改完后请用 release_file 释放。');
      }
      if (name === 'release_file') {
        const raw = String(args.path || '').trim(); if (!raw) return errT('要写文件路径，或者 all。');
        const mine = room.claims.filter(c => c.by === aid), rel = relTo(this.cwdFor(room, aid), raw);
        const gone = /^(all|全部|\*)$/i.test(raw) ? mine : mine.filter(c => same(c.path, rel));
        if (!gone.length) return okT('你没有认领这个文件，不用释放。');
        room.claims = room.claims.filter(c => !gone.includes(c)); this.roomPatch(room, ['claims']);
        this.sys(room, me.name + ' 释放了 ' + (gone.length === 1 ? '`' + gone[0].path + '`' : gone.length + ' 个文件') + ' 的认领', 'lock', false);
        return okT('已释放 ' + gone.length + ' 个文件。');
      }
      if (name === 'add_note') {
        const text = String(args.text || '').trim(); if (!text) return errT('内容是空的。');
        room.notes.push({ by: aid, text: text.slice(0, 1000) }); if (room.notes.length > 100) room.notes.shift(); this.roomPatch(room, ['notes']);
        this.sys(room, me.name + ' 在留言板加了一条：' + short(text, 200), 'mail');
        return okT('已写到留言板。');
      }
      if (name === 'ask_user') {
        const q = String(args.question || '').trim(); if (!q) return errT('问题是空的。');
        const opts = (Array.isArray(args.options) ? args.options : []).map(o => short(o, 80)).filter(Boolean).slice(0, 6);
        const x = { type: 'ask', q: q.slice(0, 4000), opts, descs: [], free: true, pending: true };
        const run = this.running.get(room.id), cur = run && run.get(aid), tk = (cur && cur.ctx.o.task) || null;   // 它是在做某个任务时问的：任务先挂到「等你」
        if (cur && tk) cur.ctx.asked = (cur.ctx.asked || 0) + 1;
        const m = this._toolPush(room, aid, { from: aid, text: '', ex: [x] });
        me.wait = (me.wait || 0) + 1; this.agentPatch(aid, ['wait']);
        this.bg(room, (async () => {
          const key = m.id + ':0'; this.asks.set(key, room.id);
          const k = await this.wait(key); this.asks.delete(key);
          me.wait = Math.max(0, (me.wait || 1) - 1); this.agentPatch(aid, ['wait']);
          x.pending = false;
          const gone = k === CANCEL || !this.st.rooms[room.id];
          if (gone) { x.answer = '（没有回答，已失效）'; if (this.st.rooms[room.id]) { this.patch(room, m); if (tk && room.tasks.includes(tk) && tk.state === 'wait') { tk.state = 'todo'; tk.why = '它的问题作废了，没做完'; this.roomPatch(room, ['tasks']); } } return; }
          x.answer = typeof k === 'number' ? x.opts[k] : String(k); this.patch(room, m);
          if (!live(aid)) return;
          if (tk && room.tasks.includes(tk) && tk.state === 'wait') { tk.state = 'doing'; tk.why = ''; this.roomPatch(room, ['tasks']); }
          const r2 = await this.runTurn(room, aid, P.answer(q, x.answer), { skip: [m.id], task: tk || undefined });
          if (tk && tk.state === 'doing') this.taskAfter(room, tk, r2);
        })());
        return okT('问题已经发给用户。用户回答后，答案会作为一条新消息发给你；现在先结束这一轮，不要自己猜答案。');
      }
      return errT('没有「' + short(name, 40) + '」这个工具。');
    },
    // 改文件之前：被别人认领着的文件，拦下
    claimBlock(room, aid, detail) {
      if (room.iso !== 'shared' || !room.claims.length) return null;
      const paths = String(detail || '').split('\n').map(p => p.trim()).filter(Boolean).map(p => relTo(this.cwdFor(room, aid), p));
      return room.claims.find(c => c.by !== aid && paths.some(p => same(p, c.path))) || null;
    },
    // 改了文件：在这一轮结束前替它占着，免得两个同时在干活的 agent 互相覆盖
    autoClaim(room, aid, rel) {
      if (!FEATURES.mail || room.iso !== 'shared' || path.isAbsolute(rel) || room.claims.some(c => same(c.path, rel))) return;
      room.claims.push({ path: rel, by: aid, time: hhmm(), auto: true }); this.roomPatch(room, ['claims']);
    },
    autoRelease(room, aid) {
      if (!room.claims.some(c => c.auto && c.by === aid)) return;
      room.claims = room.claims.filter(c => !(c.auto && c.by === aid)); this.roomPatch(room, ['claims']);
    },
    // ───────────── 编组：谁是谁的子代理 ─────────────
    isUnder(room, node, anc) { let p = room.hier[node], g = 0; while (p && g++ < 20) { if (p === anc) return true; p = room.hier[p]; } return false; },
    a_setParent({ r, id, p }) {
      const room = this.room(r), a = this.agent(id); p = p || null;
      if (!FEATURES.deleg) throw new Error('这个功能还没开放');
      if (!room.members.includes(id)) throw new Error(a.name + ' 不在这个房间里');
      if (p && !room.members.includes(p)) throw new Error('上级不在这个房间里');
      if (p === id) throw new Error('不能当自己的下级');
      if ((room.hier[id] || null) === p) return;
      if (p && this.isUnder(room, p, id)) throw new Error('不行：' + this.agent(p).name + ' 现在是 ' + a.name + ' 的下级，反过来指定会成环');
      const old = room.hier[id];
      if (p) room.hier[id] = p; else delete room.hier[id];
      for (const k of [id, p, old]) if (k && room.sess[k]) room.sess[k].intro = false;   // 下一轮把新的上下级关系告诉它们
      this.roomPatch(room, ['hier']);
      this.sys(room, p ? a.name + ' 现在是 ' + this.agent(p).name + ' 的子代理' : a.name + ' 回到顶层，不再隶属于谁', 'branch');
      const depth = n => { let d = 1, q = room.hier[n], g = 0; while (q && g++ < 20) { d++; q = room.hier[q]; } return d; };
      if (p && Math.max(...room.members.map(depth)) > 2) this.s.toast('提醒：层级已经超过两层。每多一层，等待时间和花费都会明显增加', 4800);
    },
    // ───────────── 流程的公共部分 ─────────────
    _flow(room, kind, agents) { const f = { kind, stopped: false, agents: new Set(agents), key: null }; let s = this.flows.get(room.id); if (!s) this.flows.set(room.id, s = new Set()); s.add(f); return f; },
    // 正在走「互审」或「讨论」的两个人之间，不用再互相发消息、派活：流程自己会把话带到，另发一遍只会把对方多叫起来一次
    _relayed(room, a, b, name) {
      for (const f of this.flows.get(room.id) || []) {
        if (f.stopped || !f.agents.has(a) || !f.agents.has(b)) continue;
        if (f.kind === 'review') return '你和 ' + name + ' 正在走「接力互审」：你这一轮的回复会由 AgentHub 原样转给它，不用另外找它。把要说的直接写在回复里。';
        if (f.kind === 'disc') return '你和 ' + name + ' 正在同一场讨论里：轮到它发言时会看到你说的话，不用另外找它。把要说的直接写在这一轮的发言里。';
      }
      return null;
    },
    _flowEnd(room, f) { const s = this.flows.get(room.id); if (s) { s.delete(f); if (!s.size) this.flows.delete(room.id); } },
    // 用户点了「停止」：正在走的流程一起停
    onStop(room, aid) {
      let n = 0;
      for (const f of this.flows.get(room.id) || []) if (!aid || f.agents.has(aid)) { if (!f.stopped) n++; f.stopped = true; if (f.key) this.settle(f.key, 'stop'); }
      const d = room.disc;
      if (d && d.state !== 'done' && (!aid || d.parts.some(p => p.a === aid))) { d.state = 'done'; d.speaking = null; n++; }
      return n;
    },
    _need(room, ids) { for (const id of ids) { if (!room.members.includes(id)) throw new Error(this.agent(id).name + ' 不在这个房间里'); if (!this.ready(id)) throw new Error(this.agent(id).name + ' 现在用不了'); } },
    // ───────────── 接力互审 ─────────────
    a_flowReview({ r, task, author, reviewer, max }) {
      const room = this.room(r); task = String(task || '').trim();
      if (!FEATURES.review) throw new Error('这个功能还没开放');
      if (!task) throw new Error('先写下任务'); if (task.length > 60000) throw new Error('任务说明太长了');
      if (!author || !reviewer || author === reviewer) throw new Error('写和审要选两个不同的 agent');
      this._need(room, [author, reviewer]);
      this.hops.set(room.id, 0);
      this.bg(room, this.flowReview(room, { task, author, reviewer, max: Math.max(1, Math.min(3, parseInt(max, 10) || 2)) }));
    },
    async flowReview(room, { task, author, reviewer, max }) {
      const A = this.st.agents, an = A[author].name, rn = A[reviewer].name;
      const um = this.push(room, { from: 'me', text: task, tags: [{ l: '接力互审', c: 'acc', i: 'repeat' }, { l: an + ' 写 · ' + rn + ' 审 · 最多 ' + max + ' 轮' }] });
      if (!(await this.budgetGate(room))) { this.sys(room, '按你的选择先停下了：这次互审没有开始', 'info', false); return; }
      const steps = [{ l: '实现', s: 'now' }, { l: '第 1 轮审稿', s: '' }];
      for (let k = 2; k <= max; k++) { steps.push({ l: '修改', s: '' }); steps.push({ l: '第 ' + k + ' 轮审稿', s: '' }); }
      steps.push({ l: '结论', s: '' });
      const x = { type: 'flow', task, author, reviewer, steps, round: 1, max, verdict: null, sum: '' };
      const m = this.push(room, { t: 'card', ex: [x] });
      const f = this._flow(room, 'review', [author, reviewer]);
      const set = (i, s) => { steps[i].s = s; this.patch(room, m); };
      const halt = (i, why) => { if (steps[i]) steps[i].s = 'bad'; x.verdict = 'stop'; x.sum = why; this.patch(room, m); this.sys(room, '接力互审中止了：' + why, 'repeat', false); };
      try {
        let r = await this.runTurn(room, author, P.rvImpl(task, rn, max), { skip: [um.id], to: reviewer, label: '正在实现' });
        if (f.stopped || r.stop !== 'end') return halt(0, r.stop === 'error' ? an + ' 出错了' : '被叫停了');
        set(0, 'done');
        let round = 1, pass = false, back = 0, si = 1, said = r.text, files = r.files || [], ids = r.ids || [], unclear = false;
        for (;;) {
          si = 1 + (round - 1) * 2; x.round = round; set(si, 'now');
          if (!(await this.budgetGate(room))) return halt(si, '用量到了上限，按你的选择停下');
          const rv = await this.runTurn(room, reviewer, P.rvReview(task, an, said, files, round, max, this.copyNote(room, [author])), { to: author, readOnly: true, skip: [um.id].concat(ids), label: '正在审稿（只看不改）', tags: [{ l: '审稿 · 只看不改', i: 'lock' }, { l: '第 ' + round + ' 轮' }] });
          if (f.stopped || rv.stop !== 'end') return halt(si, rv.stop === 'error' ? rn + ' 出错了' : '被叫停了');
          const v = verdictOf(rv.text); unclear = v === 'unknown';
          if (v === 'pass') { set(si, 'done'); pass = true; break; }
          back++; set(si, 'bad');
          if (round >= max) break;
          set(si + 1, 'now');
          if (!(await this.budgetGate(room))) return halt(si + 1, '用量到了上限，按你的选择停下');
          const fx = await this.runTurn(room, author, P.rvFix(rn, rv.text, round), { to: reviewer, skip: rv.ids || [], label: '正在按意见修改' });
          if (f.stopped || fx.stop !== 'end') return halt(si + 1, fx.stop === 'error' ? an + ' 出错了' : '被叫停了');
          said = fx.text; ids = fx.ids || []; files = [...new Set(files.concat(fx.files || []))];
          set(si + 1, 'done'); round++;
        }
        steps.splice(si + 1, steps.length - si - 2);
        steps[steps.length - 1].s = pass ? 'done' : 'bad';
        x.verdict = pass ? 'pass' : 'limit';
        x.sum = (pass ? (back ? '退回 ' + back + ' 次后通过' : '一次通过') : (unclear ? '审稿人没有给出明确结论' : '还有必须改的问题没解决')) + ' · 共 ' + round + ' 轮';
        this.patch(room, m);
        this.sys(room, pass ? '接力互审结束：' + round + ' 轮通过。改动在右侧「产出」里可以点开看' : '到了轮数上限还没通过，交给你定：可以再发起一轮，或者自己看改动', 'repeat');
      } finally { this._flowEnd(room, f); }
    },
    // ───────────── 轮流讨论 ─────────────
    a_flowDisc({ r, topic, parts, rounds }) {
      const room = this.room(r); topic = String(topic || '').trim();
      if (!FEATURES.disc) throw new Error('这个功能还没开放');
      if (!topic) throw new Error('先写下要讨论的问题'); if (topic.length > 20000) throw new Error('议题太长了');
      if (room.disc && room.disc.state !== 'done') throw new Error('这个房间里已经有一场讨论在进行');
      const seen = new Set();
      parts = (Array.isArray(parts) ? parts : []).filter(p => p && p.a && !seen.has(p.a) && seen.add(p.a)).map(p => ({ a: p.a, stance: STANCE[p.stance] ? p.stance : 'none', custom: String(p.custom || '').trim().slice(0, 60) }));
      for (const p of parts) if (p.stance === 'custom' && !p.custom) p.stance = 'none';
      if (parts.length < 2) throw new Error('至少勾两个参与者');
      this._need(room, parts.map(p => p.a));
      this.hops.set(room.id, 0);
      this.bg(room, this.flowDisc(room, { topic, parts, rounds: Math.max(1, Math.min(4, parseInt(rounds, 10) || 2)) }));
    },
    interject(room, text) {
      const d = room.disc; if (!d || d.state === 'done') return false;
      this.push(room, { from: 'me', text, tags: [{ l: '插话', c: 'warn', i: 'corner' }] });
      d.interject.push(text); d.nInt++; this.hops.set(room.id, 0);
      return true;
    },
    async flowDisc(room, cfg) {
      const A = this.st.agents;
      const d = { topic: cfg.topic, parts: cfg.parts, rounds: cfg.rounds, round: 0, state: 'run', speaking: null, interject: [], nInt: 0, minutes: false };
      const um = this.push(room, { from: 'me', text: cfg.topic, tags: [{ l: '发起讨论', c: 'acc', i: 'flag' }, { l: d.parts.length + ' 人 · ' + d.rounds + ' 轮 · 轮流发言' }] });
      const m = this.push(room, { t: 'card', ex: [{ type: 'disc', d }] });
      room.disc = d;
      const upd = () => { if (!this.st.rooms[room.id]) return; this.patch(room, m); this.roomPatch(room, ['disc']); };
      upd();
      const f = this._flow(room, 'disc', d.parts.map(p => p.a));
      const stanceTag = p => ({ l: p.stance === 'custom' && p.custom ? p.custom : STANCE[p.stance] || STANCE.none, c: { pro: 'ok', con: 'bad', custom: 'acc' }[p.stance] || '', i: 'flag' });
      try {
        for (let k = 1; k <= d.rounds && d.state !== 'done'; k++) {   // 轮数中途可以加（discCtl），所以每次都重新看 d.rounds
          d.round = k; upd();
          for (const p of d.parts.slice()) {
            while (d.state === 'paused' && !f.stopped) await sleep(200);
            if (d.state === 'done' || f.stopped) break;
            if (!room.members.includes(p.a) || !this.ready(p.a)) continue;
            if (!(await this.budgetGate(room))) { d.state = 'done'; break; }
            d.speaking = p.a; upd();
            const pend = d.interject.splice(0);
            const r = await this.runTurn(room, p.a, P.discSpeak(d, p, k, pend, A), { skip: [um.id], readOnly: true, label: '正在发言',
              tags: [stanceTag(p), { l: '第 ' + k + ' 轮' }].concat(pend.length ? [{ l: '回应插话', c: 'warn', i: 'corner' }] : []) });
            if (r.stop === 'cancelled') { d.state = 'done'; break; }
          }
        }
        const was = d.round; d.state = 'done'; d.speaking = null; upd();
        this.sys(room, '讨论结束：' + was + ' 轮' + (d.nInt ? '，你插话 ' + d.nInt + ' 次' : '') + '。可以在讨论卡片上让其中一个 agent 出纪要', 'flag');
      } finally { d.state = 'done'; d.speaking = null; this._flowEnd(room, f); upd(); }
    },
    a_discCtl({ r, m, i, c, by }) {
      const f = this._ex(r, m, i); if (f.x.type !== 'disc') return;
      const d = f.x.d, room = f.room, live = room.disc === d && d.state !== 'done';
      if (c === 'minutes') { if (d.state !== 'done') throw new Error('讨论还没结束'); if (d.minutes) return; this._need(room, [by]); this.bg(room, this.writeMinutes(room, f.m, d, by)); return; }
      if (!live) throw new Error('这场讨论已经结束了');
      if (c === 'pause') d.state = d.state === 'paused' ? 'run' : 'paused';
      else if (c === 'more') { if (d.rounds >= 8) throw new Error('最多 8 轮'); d.rounds++; }
      else if (c === 'end') { d.state = 'done'; }   // 正在说的那位说完，就不再往下轮了
      else return;
      this.patch(room, f.m); this.roomPatch(room, ['disc']);
    },
    async writeMinutes(room, m, d, aid) {
      d.minutes = true; this.patch(room, m);
      const r = await this.runTurn(room, aid, P.discMinutes(d, this.st.agents), { quiet: true, readOnly: true, label: '正在写纪要' });
      if (r.stop !== 'end' || !r.text.trim()) { d.minutes = false; this.patch(room, m); this.sys(room, this.agent(aid).name + ' 没能写出纪要' + (r.stop === 'cancelled' ? '（被叫停了）' : ''), 'alert', false); return; }
      const doc = this.addDoc(room, { title: '讨论纪要：' + brief(d.topic, 18), by: aid, md: r.text.trim() });
      // 「待办」一节里的每一条，顺手放进任务面板
      const sec = /(^|\n)#{1,4}\s*待办[^\n]*\n([\s\S]*?)(\n#{1,4}\s|$)/.exec(r.text);
      let n = 0;
      if (sec) for (const ln of sec[2].split('\n')) { const t = /^\s*(?:[-*•]|\d+[.、)])\s*(?:\[[ xX]?\]\s*)?(.+)$/.exec(ln); if (!t) continue; const title = t[1].replace(/[*`]/g, '').trim(); if (!title || /^(无|没有|暂无)[。.]?$/.test(title)) continue; room.tasks.push({ id: uid('t'), title: title.slice(0, 300), to: null, state: 'todo', why: '', src: '讨论纪要' }); if (++n >= 12) break; }
      if (n) this.roomPatch(room, ['tasks']);
      this.push(room, { from: aid, text: '纪要写好了，收在右侧「产出」里。' + (n ? '里面的 ' + n + ' 条待办已经放进「任务」面板。' : ''), ex: [{ type: 'doc', did: doc.id }] });
    },
    addDoc(room, o) { const d = Object.assign({ id: uid('d'), title: '', by: null, md: '', time: hhmm() }, o); room.docs.push(d); if (room.docs.length > 200) room.docs.shift(); this.roomPatch(room, ['docs']); return d; },
    // ───────────── 总指挥拆活 ─────────────
    a_flowLead({ r, task, lead, review, workers }) {
      const room = this.room(r); task = String(task || '').trim();
      if (!FEATURES.lead) throw new Error('这个功能还没开放');
      if (!task) throw new Error('先写下要做的大任务'); if (task.length > 60000) throw new Error('任务说明太长了');
      if (!lead) throw new Error('先选一个总指挥');
      workers = [...new Set(Array.isArray(workers) ? workers : [])].filter(id => id !== lead && room.members.includes(id) && this.ready(id));
      if (!workers.length) throw new Error('至少勾一个干活的 agent');
      this._need(room, [lead]);
      if ([...(this.flows.get(room.id) || [])].some(f => f.kind === 'lead')) throw new Error('总指挥手上还有一个大任务没做完');
      this.hops.set(room.id, 0);
      this.bg(room, this.flowLead(room, { task, lead, review: !!review, workers }));
    },
    a_planDecide({ r, m, i, d }) { const f = this._ex(r, m, i); if (f.x.type !== 'plan' || f.x.state !== 'review' || !['ok', 'redo'].includes(d)) return; if (!this.settle(m + ':plan', d)) { f.x.state = 'stop'; f.x.pending = false; this.patch(f.room, f.m); } },
    async flowLead(room, cfg) {
      const A = this.st.agents, lead = cfg.lead, ln = A[lead].name, allowed = [lead].concat(cfg.workers);
      const um = this.push(room, { from: 'me', text: cfg.task, tags: [{ l: '交给总指挥', c: 'acc', i: 'award' }].concat(cfg.review ? [{ l: '拆完先给我过目' }] : []) });
      if (room.lead !== lead) { room.lead = lead; this.roomPatch(room, ['lead']); this.sys(room, ln + ' 成为本房间的总指挥', 'award'); }
      if (!(await this.budgetGate(room))) { this.sys(room, '按你的选择先停下了：这个任务没有交出去', 'info', false); return; }
      const f = this._flow(room, 'lead', allowed);
      const x = { type: 'plan', title: cfg.task, items: [], state: 'plan', pending: false };
      let m = null;
      const tasksOf = new Map();
      const unlink = () => { const gone = new Set(tasksOf.values()); room.tasks = room.tasks.filter(t => !gone.has(t)); tasksOf.clear(); this.roomPatch(room, ['tasks']); };
      const halt = why => { x.state = 'stop'; x.pending = false; for (const it of x.items) if (it.state === 'doing') it.state = 'fail'; for (const t of tasksOf.values()) if (t.state === 'doing' || t.state === 'wait') { t.state = 'todo'; t.why = why; } if (m) this.patch(room, m); this.roomPatch(room, ['tasks']); this.sys(room, '总指挥的任务中止了：' + why + (x.items.length ? '。拆好的任务留在右侧「任务」里，可以手动分派' : ''), 'award', false); };
      try {
        let prompt = P.leadPlan(cfg.task, lead, cfg.workers, A), skip = [um.id];
        for (let tries = 0; ; tries++) {
          const r = await this.runTurn(room, lead, prompt, { skip, readOnly: true, label: tries ? '正在重新拆解' : '正在拆解任务' });
          if (f.stopped || r.stop !== 'end') return halt(r.stop === 'error' ? ln + ' 出错了' : '被叫停了');
          const pl = parsePlan(r.text, A, allowed);
          if (!pl.items.length) { this.sys(room, ln + ' 的回复里没有能用的拆解（没有按「@点名 | 任务 | 交付 | 第几批」的格式写）。可以换一个 agent 当总指挥，或者把任务说得再具体一点', 'alert', false); x.state = 'stop'; if (m) this.patch(room, m); return; }
          x.items = pl.items;
          for (const it of x.items) { const t = { id: uid('t'), title: it.title, to: it.to, state: 'todo', why: '', src: '总指挥' }; room.tasks.push(t); tasksOf.set(it, t); }
          this.roomPatch(room, ['tasks']);
          // 把计划从它的回复里拿出来，换成一张卡片
          if (m) { const k = (m.ex || []).indexOf(x); if (k >= 0) m.ex.splice(k, 1); if (m.ex && !m.ex.length) delete m.ex; this.patch(room, m); }
          for (const id of r.ids || []) { const s = room.msgs.find(q => q.id === id); if (!s || s === r.m || !s.text) continue; const t = cutPlan(s.text); if (t !== s.text) { s.text = t || '（计划见下面的卡片）'; this.patch(room, s); } }
          m = r.m && room.msgs.includes(r.m) ? r.m : this.push(room, { from: lead, text: '' });
          m.text = cutPlan(m.text) || '我把它拆成了 ' + x.items.length + ' 块。'; m.ex = (m.ex || []).concat([x]);
          x.state = cfg.review ? 'review' : 'run'; x.pending = !!cfg.review; this.patch(room, m);
          if (!cfg.review) break;
          f.key = m.id + ':plan'; this.setBusy(room, lead, null);
          const v = await this.wait(f.key); f.key = null; x.pending = false;
          if (v === 'ok') break;
          if (v !== 'redo' || f.stopped) return halt('被叫停了');
          if (tries >= 4) return halt('已经重拆了很多次，先停下。可以把要求说具体一点再来');
          unlink(); x.items = []; x.state = 'plan'; this.patch(room, m);
          this.sys(room, '你让 ' + ln + ' 重新拆一遍', 'award', false);
          if (!(await this.budgetGate(room))) return halt('用量到了上限，按你的选择停下');
          prompt = P.leadRedo(); skip = [];
        }
        x.state = 'run'; this.patch(room, m);
        this.sys(room, cfg.review ? '计划已确认，开工' : ln + ' 拆好了，直接开工', 'check');
        const res = new Map();
        const work = async it => {
          if (f.stopped) return;
          const t = tasksOf.get(it);
          if (!room.members.includes(it.to) || !this.ready(it.to)) { it.state = 'fail'; t.why = '它现在用不了'; this.patch(room, m); this.roomPatch(room, ['tasks']); return; }
          it.state = 'doing'; t.state = 'doing'; t.why = ''; this.patch(room, m); this.roomPatch(room, ['tasks']);
          const r = await this.runTurn(room, it.to, P.leadTask(cfg.task, it, ln, x.items, A), { to: it.to === lead ? undefined : lead, skip: [um.id], label: '在做：' + brief(it.title, 12), task: t });
          const ok = r.stop === 'end'; res.set(it, r.text);
          it.state = ok ? 'done' : 'fail'; t.nw = 0; t.state = ok ? 'done' : 'todo'; t.why = ok ? '' : r.stop === 'cancelled' ? '被叫停了' : '出错了，没做完';
          this.patch(room, m); this.roomPatch(room, ['tasks']);
        };
        for (const stage of [...new Set(x.items.map(it => it.stage))].sort((a, b) => a - b)) {
          if (f.stopped) break;
          if (!(await this.budgetGate(room))) return halt('用量到了上限，按你的选择停下');
          const by = {}; for (const it of x.items.filter(i => i.stage === stage)) (by[it.to] = by[it.to] || []).push(it);
          await Promise.all(Object.values(by).map(async list => { for (const it of list) await work(it); }));   // 同一批：不同的人同时做，同一个人手上的按顺序做
        }
        if (f.stopped) return halt('被叫停了');
        if (!(await this.budgetGate(room))) return halt('用量到了上限，按你的选择停下');
        const sum = await this.runTurn(room, lead, P.leadSum(cfg.task, x.items, res, A, this.copyNote(room, [...new Set(x.items.map(it => it.to))].filter(id => id !== lead))), { readOnly: true, label: '正在汇总', tags: [{ l: '汇总', c: 'acc', i: 'award' }] });
        if (f.stopped || sum.stop === 'cancelled') return halt('被叫停了');
        x.state = 'done'; this.patch(room, m);
      } finally { this._flowEnd(room, f); }
    }
  };
}
