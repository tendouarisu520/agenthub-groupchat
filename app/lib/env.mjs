// 给各家 agent 子进程准备环境变量。
// 正常情况（双击启动脚本）直接沿用当前环境。
// 如果 Hub 是从某个 agent 的会话里被启动的（比如在 Claude Code 的终端里），
// 当前环境里会混着那个会话专用的变量（临时令牌、会话号等），不能传给别的 agent。
// 这时改用系统里长期保存的环境变量（注册表里的「系统 + 用户」两级）重新拼一份。
import { execFileSync } from 'node:child_process';

const NESTED_MARKERS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_SANDBOX', 'OPENCODE', 'AGY_SESSION_ID'];
// 这些只存在于当前登录会话里、注册表里没有，重拼时要从当前进程带过去
const VOLATILE = ['SystemRoot', 'SystemDrive', 'windir', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'USERNAME', 'USERDOMAIN', 'USERDOMAIN_ROAMINGPROFILE', 'COMPUTERNAME', 'LOGONSERVER', 'SESSIONNAME', 'ProgramData',
  'ALLUSERSPROFILE', 'PUBLIC', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles',
  'CommonProgramFiles(x86)', 'CommonProgramW6432'];

let cached = null;
let info = { nested: false, rebuilt: false };

function readPersistent() {
  const ps = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
    "$m=[Environment]::GetEnvironmentVariables('Machine');$u=[Environment]::GetEnvironmentVariables('User');" +
    "@{m=$m;u=$u}|ConvertTo-Json -Compress -Depth 3";
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
    { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  return JSON.parse(out.slice(out.indexOf('{')));
}

function setCI(env, k, v) { // Windows 的变量名不分大小写：同名只留一个
  const up = k.toUpperCase();
  for (const e of Object.keys(env)) if (e.toUpperCase() === up && e !== k) delete env[e];
  env[k] = v;
}
function getCI(env, k) {
  const up = k.toUpperCase();
  for (const e of Object.keys(env)) if (e.toUpperCase() === up) return env[e];
  return undefined;
}

export function baseEnv() {
  if (cached) return { ...cached };
  const cur = process.env;
  const nested = NESTED_MARKERS.some(k => cur[k] != null);
  info = { nested, rebuilt: false };
  if (!nested || process.platform !== 'win32') { cached = { ...cur }; return { ...cached }; }
  try {
    const p = readPersistent();
    const env = {};
    for (const k of VOLATILE) if (cur[k] != null) env[k] = cur[k];
    for (const k of Object.keys(p.m || {})) setCI(env, k, String(p.m[k]));
    const mPath = getCI(p.m || {}, 'PATH') || '', uPath = getCI(p.u || {}, 'PATH') || '';
    for (const k of Object.keys(p.u || {})) if (k.toUpperCase() !== 'PATH') setCI(env, k, String(p.u[k]));
    setCI(env, 'Path', [mPath, uPath].filter(Boolean).join(';'));
    if (!getCI(env, 'TEMP') && cur.LOCALAPPDATA) { env.TEMP = cur.LOCALAPPDATA + '\\Temp'; env.TMP = env.TEMP; }
    cached = env; info.rebuilt = true;
  } catch (e) {
    // 读不到就退回：至少把明显属于别的会话的变量去掉
    const env = { ...cur };
    for (const k of Object.keys(env)) {
      if (/^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_AGENT_SDK_|CLAUDE_PID$|CLAUDE_PREVIEW_|ANTHROPIC_|MCP_CONNECTION_|MCP_SERVER_CONNECTION_)/.test(k)) delete env[k];
    }
    cached = env; info.error = String(e && e.message || e);
  }
  return { ...cached };
}
export function envInfo() { baseEnv(); return { ...info }; }
export function withEnv(extra) { const e = baseEnv(); for (const k of Object.keys(extra || {})) { if (extra[k] == null) { for (const x of Object.keys(e)) if (x.toUpperCase() === k.toUpperCase()) delete e[x]; } else setCI(e, k, String(extra[k])); } return e; }
