// 工作目录的快照与对比：用来发现 agent 通过命令（而不是编辑工具）改动的文件，以及新产出的图片、视频。
import fs from 'node:fs';
import path from 'node:path';

const SKIP = new Set(['.git', 'node_modules', 'Library', 'Temp', 'Logs', 'obj', 'bin', '.venv', 'venv', '__pycache__', '.cache', 'dist', 'build', '.next', '.idea', '.vs', 'target', '.gradle', 'Pods', '.agenthub']);
export const MEDIA = { '.png': 'img', '.jpg': 'img', '.jpeg': 'img', '.webp': 'img', '.gif': 'img', '.bmp': 'img', '.svg': 'img', '.mp4': 'vid', '.webm': 'vid', '.mov': 'vid', '.mkv': 'vid' };
export const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska' };

// 返回 { map: Map<相对路径, "mtime:size">, full: 是否扫全了 }。目录太大时只扫到上限，full=false。
// 用异步接口，扫大目录时不会卡住别的房间的流式输出。
export async function snapshot(dir, { maxFiles = 30000, maxMs = 4000 } = {}) {
  const map = new Map(), t0 = Date.now(); let full = true;
  const walk = async (abs, rel, depth) => {
    if (!full) return;
    let ents; try { ents = await fs.promises.readdir(abs, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (map.size >= maxFiles || Date.now() - t0 > maxMs) { full = false; return; }
      if (e.isSymbolicLink()) continue;
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) { if (!SKIP.has(e.name) && depth < 14) await walk(path.join(abs, e.name), r, depth + 1); }
      else if (e.isFile()) { try { const s = await fs.promises.stat(path.join(abs, e.name)); map.set(r, Math.round(s.mtimeMs) + ":" + s.size); } catch { /* 刚被删掉 */ } }
    }
  };
  await walk(dir, "", 0);
  return { map, full };
}
// 对比两次快照：新增、修改、删除
export function changes(before, after) {
  const out = [];
  for (const [p, v] of after.map) { const o = before.map.get(p); if (o == null) out.push({ path: p, kind: 'add' }); else if (o !== v) out.push({ path: p, kind: 'mod' }); }
  if (before.full && after.full) for (const p of before.map.keys()) if (!after.map.has(p)) out.push({ path: p, kind: 'del' });
  return out;
}
export function isText(file, maxBytes = 400000) {
  try {
    const s = fs.statSync(file); if (s.size > maxBytes) return false;
    const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(Math.min(4096, s.size)); fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd);
    return !b.includes(0);
  } catch { return false; }
}
// 把 agent 报上来的路径（可能是绝对路径）变成相对工作目录的写法；不在目录里的原样返回
export function relTo(dir, p) {
  if (!p) return '';
  const abs = path.isAbsolute(p) ? p : path.join(dir, p);
  const rel = path.relative(dir, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return abs;
  return rel.split(path.sep).join('/');
}
// 这条命令是不是「只把一个文件读出来」，而且读的正是 paths 里的某一个。只认最简单的几种写法（整条命令从头到尾都要对得上）；
// 有一点拿不准就返回 false，照常去问用户。
const READ_Q = '(?:\'([^\'\\r\\n]+)\'|"([^"\'`$\\r\\n]+)"|([^\\s\'"`$;|&<>(){}]+))';
const READ_RE = new RegExp('^(?:Get-Content|gc|cat|type)(?:\\s+-(?:LiteralPath|Path))?\\s+' + READ_Q + '(?:\\s+-(?:Raw|Encoding\\s+[\\w-]+|TotalCount\\s+\\d+|Tail\\s+\\d+|First\\s+\\d+))*$', 'i');
export function plainRead(cmd, paths) {
  const s = String(cmd || '').trim(); if (!s || s.length > 800 || !paths || !paths.length) return false;
  const m = READ_RE.exec(s); if (!m) return false;
  const p = (m[1] || m[2] || m[3]).replace(/\\\\/g, '\\');   // 有的 agent 把反斜杠写成两个
  if (!path.isAbsolute(p)) return false;
  const want = path.resolve(p).toLowerCase();
  return paths.some(x => path.resolve(x).toLowerCase() === want);
}
export function inside(dir, p) {
  const abs = path.resolve(path.isAbsolute(p) ? p : path.join(dir, p));
  const rel = path.relative(path.resolve(dir), abs);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? abs : null;
}
