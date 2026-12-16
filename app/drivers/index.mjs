// 名册里每个 agent 用哪种方式对接。内置五家；用户自己加的走 ACP。
import { ClaudeDriver } from './claude.mjs';
import { CodexDriver } from './codex.mjs';
import { AcpDriver } from './acp.mjs';

export const BUILTIN = {
  claude: { type: 'claude', link: '无界面接口：claude -p，双向 stream-json，审批走它自带的控制通道' },
  codex: { type: 'codex', link: 'codex app-server（JSON-RPC），线程、审批、用量都从这里拿' },
  // OpenCode 默认不问就改文件、跑命令；这里只对 Hub 启动的这个进程生效，让它改之前先问，不动你的配置文件
  opencode: { type: 'acp', args: ['acp'], env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: { edit: 'ask', bash: 'ask', webfetch: 'ask' } }) }, link: 'ACP 协议：opencode acp' },
  deepseek: { type: 'acp', args: ['--profile', 'acp'], asksEdit: false, link: 'ACP 协议：dsh --profile acp' },
  agy: { type: 'acp', args: ['acp'], link: 'ACP 协议：agy acp' }
};

// 把一行命令拆成 [程序, 参数…]，认引号
export function splitCmd(s) {
  const out = []; let cur = '', q = null, has = false;
  for (const ch of String(s || '').trim()) {
    if (q) { if (ch === q) q = null; else cur += ch; }
    else if (ch === '"' || ch === "'") { q = ch; has = true; }
    else if (/\s/.test(ch)) { if (cur || has) { out.push(cur); cur = ''; has = false; } }
    else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

export function makeDriver(id, det, name, custom) {
  const spec = BUILTIN[id];
  if (spec) {
    if (!det || !det.ok || !det.exe) return null;
    if (spec.type === 'claude') return new ClaudeDriver(det);
    if (spec.type === 'codex') return new CodexDriver(det);
    return new AcpDriver(det, { ...spec, name });
  }
  if (custom && custom.cmd) {
    const parts = splitCmd(custom.cmd); if (!parts.length) return null;
    return new AcpDriver({ exe: parts[0], pre: [], env: {}, shell: !/\.exe$/i.test(parts[0]) }, { args: parts.slice(1), name, env: {} });
  }
  return null;
}
