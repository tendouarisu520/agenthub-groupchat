// 一个假的 ACP agent（只给自查用，不调用任何模型）。照着实测到的两家的脾气做：
//   · 思考强度是跟着模型走的：默认模型没有这一项，另外两个模型各有各的档位和默认档
//   · 一换模型，思考强度就退回那个模型的默认档
//   · 还开着的会话不让再「接上」一遍（会报 session is already active）
//   · 关掉再接上以后，模型和思考强度都回到默认
// 每条会话记着自己跑过几轮（n），用来确认「还是原来那条对话」。会话存在 --store= 指的文件里，进程重启后还能接上。
import fs from 'node:fs';
import readline from 'node:readline';

const ARG = k => { const a = process.argv.find(x => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : ''; };
const STORE = ARG('store');
const FLIP = process.argv.includes('--flip');   // 学 OpenCode：进程里第一条新会话挑一个模型，之后的新会话挑另一个
const MODELS = { 'm-plain': { levels: [], def: '' }, 'm-three': { levels: ['low', 'medium', 'high'], def: 'low' }, 'm-four': { levels: ['off', 'low', 'high', 'max'], def: 'high' } };
const DEF = 'm-plain';
const saved = (() => { try { return JSON.parse(fs.readFileSync(STORE, 'utf8')); } catch { return {}; } })();   // 会话号 → { n }
const active = new Map();   // 会话号 → { model, effort, n }
const stats = {};
let seq = 0;
const send = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const save = () => { if (STORE) fs.writeFileSync(STORE, JSON.stringify(saved)); };
const options = s => {
  const out = [{ id: 'model', category: 'model', name: 'Model', currentValue: s.model, options: Object.keys(MODELS).map(m => ({ value: m, name: m })) }];
  const L = MODELS[s.model].levels;
  if (L.length) out.push({ id: 'effort', category: 'thought_level', name: 'Effort', currentValue: s.effort, options: L.map(v => ({ value: v, name: v[0].toUpperCase() + v.slice(1) })) });
  return out;
};
const fail = (id, message) => send({ id, error: { code: -32602, message } });

readline.createInterface({ input: process.stdin }).on('line', line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  const p = m.params || {}; stats[m.method] = (stats[m.method] || 0) + 1;
  if (m.method === 'initialize') return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } }, agentInfo: { name: 'fake-acp', version: '0' }, authMethods: [] } });
  if (m.method === 'fake/stats') return send({ id: m.id, result: { stats, active: [...active.keys()] } });
  if (m.method === 'session/new') {
    const first = FLIP && seq === 0 ? 'm-three' : DEF;
    const sid = 'fs-' + process.pid + '-' + (++seq), s = { model: first, effort: MODELS[first].def, n: 0 };
    active.set(sid, s); saved[sid] = { n: 0 }; save();
    return send({ id: m.id, result: { sessionId: sid, configOptions: options(s) } });
  }
  if (m.method === 'session/resume') {
    if (active.has(p.sessionId)) return fail(m.id, 'Invalid params: session is already active: ' + p.sessionId);
    if (!saved[p.sessionId]) return fail(m.id, 'Invalid params: session not found: ' + p.sessionId);
    const s = { model: DEF, effort: MODELS[DEF].def, n: saved[p.sessionId].n };
    active.set(p.sessionId, s);
    return send({ id: m.id, result: { configOptions: options(s) } });
  }
  if (m.method === 'session/close') { active.delete(p.sessionId); return send({ id: m.id, result: {} }); }
  const s = active.get(p.sessionId);
  if (m.method === 'session/set_config_option') {
    if (!s) return fail(m.id, 'Invalid params: no such session');
    if (p.configId === 'model') { if (!MODELS[p.value]) return fail(m.id, 'Invalid params: unknown model'); s.model = p.value; s.effort = MODELS[p.value].def; }
    else if (p.configId === 'effort') { if (!MODELS[s.model].levels.includes(p.value)) return fail(m.id, 'Invalid params'); s.effort = p.value; }
    else return fail(m.id, 'Invalid params: unknown option');
    return send({ id: m.id, result: { configOptions: options(s) } });
  }
  if (m.method === 'session/prompt') {
    if (!s) return fail(m.id, 'Invalid params: no such session');
    s.n++; saved[p.sessionId] = { n: s.n }; save();
    send({ method: 'session/update', params: { sessionId: p.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'model=' + s.model + ';effort=' + s.effort + ';n=' + s.n } } } });
    return send({ id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } } });
  }
  if (m.id != null) send({ id: m.id, error: { code: -32601, message: 'Method not found' } });
});
