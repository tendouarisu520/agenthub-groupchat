// AgentHub 的「协作工具」转接头。各家 agent 把它当成一个 MCP 服务器来启动（标准输入输出，一行一条 JSON）。
// 它自己不做事，只把 agent 的工具调用转给本机的 Hub；是哪个房间的哪个 agent，由启动时带的口令决定。
// 没有第三方依赖。
const URL_ = process.env.AGENTHUB_URL || '', KEY = process.env.AGENTHUB_KEY || '';
const VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];

async function hub(body) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 30000);
  try {
    const r = await fetch(URL_ + '/api/tool', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY }, body: JSON.stringify(body), signal: ctl.signal });
    const j = await r.json().catch(() => null);
    if (!j) throw new Error('Hub 的回应看不懂（HTTP ' + r.status + '）');
    return j;
  } finally { clearTimeout(t); }
}
const send = o => process.stdout.write(JSON.stringify(o) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(m) {
  if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return;
  const { id, method, params } = m;
  if (method === undefined) return;                       // 对方对我们的回应：我们不主动发请求，忽略
  if (id === undefined || id === null) return;            // 通知（initialized、cancelled 等）：不用回
  try {
    if (method === 'initialize') {
      const want = params && params.protocolVersion;
      return reply(id, { protocolVersion: VERSIONS.includes(want) ? want : '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'agenthub', title: 'AgentHub 协作工具', version: '0.1.0' },
        instructions: '这些工具用来和同一个群聊房间里的其他 AI agent、以及用户协作：发消息、把子任务交给子代理、认领文件、写留言板、向用户提问。' });
    }
    if (method === 'ping') return reply(id, {});
    if (method === 'tools/list') {
      const j = await hub({ op: 'list' });
      return reply(id, { tools: j.ok ? j.tools : [] });
    }
    if (method === 'tools/call') {
      const j = await hub({ op: 'call', name: params && params.name, args: (params && params.arguments) || {} });
      return reply(id, { content: [{ type: 'text', text: String(j.ok ? j.text : (j.error || '调用失败')) }], isError: !j.ok || !!j.isError });
    }
    if (method === 'resources/list') return reply(id, { resources: [] });
    if (method === 'resources/templates/list') return reply(id, { resourceTemplates: [] });
    if (method === 'prompts/list') return reply(id, { prompts: [] });
    return fail(id, -32601, 'Method not found: ' + method);
  } catch (e) {
    if (method === 'tools/call') return reply(id, { content: [{ type: 'text', text: '连不上 AgentHub：' + String((e && e.message) || e) }], isError: true });
    if (method === 'tools/list') return reply(id, { tools: [] });
    return fail(id, -32603, String((e && e.message) || e));
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buf += chunk; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (Array.isArray(m)) m.forEach(x => handle(x)); else handle(m);
  }
});
process.stdin.on('end', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));
process.stdout.on('error', () => process.exit(0));
