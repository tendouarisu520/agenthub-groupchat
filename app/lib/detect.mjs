// 检查本机装了哪些 agent、各自的可执行文件在哪、是什么版本。只读，不改任何东西。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { baseEnv } from './env.mjs';
import { runShort } from './proc.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HUB_ROOT = path.resolve(APP_DIR, '..');
const ex = p => { try { return !!p && fs.statSync(p).isFile(); } catch { return false; } };
const firstLine = s => String(s || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean)[0] || '';
const verOf = s => { const m = /(\d+\.\d+\.\d+(?:[-.][0-9A-Za-z.]+)?)/.exec(firstLine(s)); return m ? m[1] : firstLine(s).slice(0, 40); };

async function psQuery(env) {
  // 一次查完：Codex 桌面版的安装位置（路径里带版本号，会随自动更新变化）、DeepSeek Harness 的安装位置
  const ps = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$r=@{};" +
    "try{$p=Get-AppxPackage OpenAI.Codex -ErrorAction Stop|Sort-Object Version -Descending|Select-Object -First 1;if($p){$r.codex=$p.InstallLocation}}catch{};" +
    "try{$k=@('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*');" +
    "$d=Get-ItemProperty $k -ErrorAction SilentlyContinue|Where-Object{$_.DisplayName -like 'DeepSeek Harness*'}|Select-Object -First 1;if($d){$r.deepseek=$d.InstallLocation;$r.deepseekIcon=$d.DisplayIcon;$r.deepseekUn=$d.UninstallString}}catch{};" +
    "$r|ConvertTo-Json -Compress";
  const r = await runShort('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { env, timeout: 25000 });
  try { return JSON.parse(r.out.slice(r.out.indexOf('{'))); } catch { return {}; }
}
async function whereAll(name, env) {
  const r = await runShort('where.exe', [name], { env, timeout: 8000 });
  return r.ok ? r.out.split(/\r?\n/).map(s => s.trim()).filter(Boolean) : [];
}
const strip = s => String(s || '').trim().replace(/^"|"$/g, '');

async function findClaude(env) {
  const c = [path.join(env.APPDATA || '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
    path.join(env.USERPROFILE || '', '.local', 'bin', 'claude.exe')];
  for (const w of await whereAll('claude', env)) {
    if (/\.exe$/i.test(w)) c.push(w);
    else c.push(path.join(path.dirname(w), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'));
  }
  const exe = c.find(ex);
  if (!exe) return { ok: false, found: '没有找到 claude 命令' };
  const v = await runShort(exe, ['--version'], { env });
  return { ok: v.ok, exe, pre: [], ver: verOf(v.out), found: 'claude 命令（' + exe + '）' };
}
async function findCodex(env, q) {
  const c = [];
  if (q.codex) c.push([path.join(q.codex, 'app', 'resources', 'codex.exe'), '桌面版自带的命令行']);
  c.push([path.join(env.LOCALAPPDATA || '', 'OpenAI', 'Codex', 'bin', 'codex.exe'), '本机的 codex 命令']);
  for (const w of await whereAll('codex', env)) if (/\.exe$/i.test(w)) c.push([w, 'PATH 上的 codex 命令']);
  // 取版本最新的一个
  let best = null;
  for (const [exe, what] of c) {
    if (!ex(exe)) continue;
    const v = await runShort(exe, ['--version'], { env });
    if (!v.ok) continue;
    const ver = verOf(v.out);
    if (!best || cmpVer(ver, best.ver) > 0) best = { ok: true, exe, pre: [], ver, found: what + '（不在 PATH 上，用完整路径调用）' };
    if (what.startsWith('桌面版')) break; // 桌面版自带的与桌面应用同版本，优先用它，避免两个版本同时写同一份数据
  }
  return best || { ok: false, found: '没有找到 Codex' };
}
function cmpVer(a, b) {
  const pa = String(a).split(/[.-]/), pb = String(b).split(/[.-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i], y = pb[i]; if (x === y) continue; if (x == null) return 1; if (y == null) return -1; // 1.2.3 比 1.2.3-alpha 新
    const nx = +x, ny = +y; if (!isNaN(nx) && !isNaN(ny)) return nx - ny; return x < y ? -1 : 1;
  }
  return 0;
}
async function findOpencode(env) {
  const nm = path.join(env.APPDATA || '', 'npm', 'node_modules', 'opencode-ai');
  const c = [path.join(nm, 'node_modules', 'opencode-windows-x64', 'bin', 'opencode.exe'),
    path.join(nm, 'node_modules', 'opencode-windows-x64-baseline', 'bin', 'opencode.exe'),
    path.join(env.USERPROFILE || '', '.opencode', 'bin', 'opencode.exe')];
  for (const w of await whereAll('opencode', env)) if (/\.exe$/i.test(w)) c.push(w);
  const exe = c.find(ex);
  if (!exe) return { ok: false, found: '没有找到 opencode 命令' };
  const v = await runShort(exe, ['--version'], { env });
  return { ok: v.ok, exe, pre: [], ver: verOf(v.out), found: 'opencode 命令（' + exe + '）' };
}
async function findDeepseek(env, q) {
  const dirs = [];
  if (q.deepseek) dirs.push(strip(q.deepseek));
  if (q.deepseekIcon) dirs.push(path.dirname(strip(q.deepseekIcon).replace(/,\d+$/, '')));
  if (q.deepseekUn) dirs.push(path.dirname(strip(q.deepseekUn).replace(/"\s.*$/, '').replace(/^"/, '')));
  dirs.push(path.join(env.LOCALAPPDATA || '', 'Programs', 'DeepSeek Harness'), path.join(env.LOCALAPPDATA || '', 'Programs', 'deepseek-harness'));
  for (const d of dirs) {
    if (!d) continue;
    const exe = path.join(d, 'DeepSeek Harness.exe');
    const cli = path.join(d, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
    if (!ex(exe)) continue;
    const e2 = { ...env, ELECTRON_RUN_AS_NODE: '1' };
    const v = await runShort(exe, ['--expose-internals', cli, '--version'], { env: e2, timeout: 20000 });
    if (!v.ok) continue;
    return { ok: true, exe, pre: ['--expose-internals', cli], env: { ELECTRON_RUN_AS_NODE: '1' }, ver: verOf(v.out), found: '桌面版自带的 dsh 命令行（' + d + '）' };
  }
  return { ok: false, found: '没有找到 DeepSeek Harness' };
}
async function findAgy(env) {
  const c = [path.join(HUB_ROOT, 'agents', 'agy', 'bin', 'agy.exe'), path.join(env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe')];
  for (const w of await whereAll('agy', env)) if (/\.exe$/i.test(w)) c.push(w);
  const exe = c.find(ex);
  if (!exe) return { ok: false, found: '没有找到 Antigravity 命令行（agy）' };
  const v = await runShort(exe, ['--version'], { env, timeout: 30000 });
  if (!v.ok) return { ok: false, exe, found: 'agy 无法运行' };
  const st = await runShort(exe, ['login', '--status'], { env, timeout: 30000 });
  return { ok: true, exe, pre: [], ver: verOf(v.out), login: st.code === 0 ? 'ok' : 'need', found: 'Antigravity 命令行（' + exe + '）', loginCmd: '& "' + exe + '" login' };
}

export async function detectAll() {
  const env = baseEnv();
  const q = await psQuery(env);
  const [claude, codex, opencode, deepseek, agy] = await Promise.all([
    findClaude(env).catch(e => ({ ok: false, found: String(e.message) })),
    findCodex(env, q).catch(e => ({ ok: false, found: String(e.message) })),
    findOpencode(env).catch(e => ({ ok: false, found: String(e.message) })),
    findDeepseek(env, q).catch(e => ({ ok: false, found: String(e.message) })),
    findAgy(env).catch(e => ({ ok: false, found: String(e.message) }))
  ]);
  return { claude, codex, opencode, deepseek, agy };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const t = Date.now();
  detectAll().then(r => { console.log(JSON.stringify(r, null, 1)); console.log('用时 ' + (Date.now() - t) + ' ms'); });
}
