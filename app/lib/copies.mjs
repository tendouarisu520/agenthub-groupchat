// AgentHub 的「各自独立副本」：每个 agent 在自己的一份项目副本里干活，改动由用户决定合并进主目录还是丢弃。
// 副本是 git 的工作副本（worktree），放在 Hub 自己的数据目录里，不占用户的任何分支。
// 对用户项目的影响只有两处：.git 里多一条工作副本的登记、多几个不属于任何分支的「起点」提交。
// 主目录的工作区只在用户点「合并」时才会被写；暂存区、分支、提交记录从头到尾不碰。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DATA, uid } from './store.mjs';
import { baseEnv } from './env.mjs';
import { MEDIA, isText, inside } from './files.mjs';
import { parseUnified, countLines } from './diff.mjs';

export const COPIES = path.join(DATA, 'copies');
const NOHOOKS = path.join(COPIES, '.nohooks');   // 一个空目录：Hub 自己跑的 git 命令不触发用户项目里的钩子
const TMP = path.join(COPIES, '.tmp');
const BIG = 50 * 1024 * 1024, BIGSUM = 500 * 1024 * 1024;   // 主目录里没纳入 git 的文件：单个超过 50 MB、或合计超过 500 MB 的部分不带进副本
const NOWHERE = path.join(TMP, 'nothing');   // 一个不存在的目录：从这里「搬」文件，等于把目标位置的文件删掉
const MSG_BASE = 'AgentHub 副本起点（不属于任何分支，可以无视）';
const short = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; };
const lastLine = s => (String(s || '').trim().split(/\r?\n/).filter(Boolean).pop() || '没有说明原因').replace(/^(fatal|error): /, '').slice(0, 300);
const isBin = b => b.subarray(0, 8000).includes(0);

// 跑一条 git 命令。不抛异常；out 是文本（buf=true 时是原始字节）。
function git(cwd, args, { input, timeout = 120000, env, buf = false } = {}) {
  return new Promise(resolve => {
    let child;
    try {
      fs.mkdirSync(NOHOOKS, { recursive: true });
      child = spawn('git', ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.hooksPath=' + NOHOOKS, '-c', 'core.longpaths=true', '-c', 'core.quotepath=false', '-c', 'core.safecrlf=false',
        '-c', 'core.fsmonitor=false', '-c', 'gc.auto=0', '-c', 'commit.gpgsign=false', '-c', 'user.name=AgentHub', '-c', 'user.email=agenthub@localhost', '-c', 'advice.detachedHead=false', ...args],
      { cwd, env: { ...baseEnv(), GIT_TERMINAL_PROMPT: '0', ...(env || {}) }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { return resolve({ ok: false, code: null, out: buf ? Buffer.alloc(0) : '', err: String((e && e.message) || e) }); }
    const out = [], err = []; let n = 0, done = false;
    const fin = (code, e) => { if (done) return; done = true; clearTimeout(t); const o = Buffer.concat(out); resolve({ ok: code === 0, code, out: buf ? o : o.toString('utf8'), err: (e || '') + Buffer.concat(err).toString('utf8') }); };
    const t = setTimeout(() => { try { child.kill(); } catch { /* 已经退出 */ } fin(null, '等太久了，已经中止。'); }, timeout);
    child.stdout.on('data', c => { n += c.length; if (n <= 256 * 1024 * 1024) out.push(c); });
    child.stderr.on('data', c => { if (err.length < 200) err.push(c); });
    child.on('error', e => fin(null, e.code === 'ENOENT' ? '没有找到 git。' : String(e.message || e)));
    child.on('close', code => fin(code));
    child.stdin.on('error', () => { /* 对方不读也没关系 */ });
    child.stdin.end(input == null ? undefined : input);
  });
}
// 「该删但当时被占着、还没删掉」的副本目录清单，存在一个小文件里：下次启动时照着它补删。只有明确要删的才会进这张清单
const TRASH = path.join(COPIES, '.trash.json');
function trashRead() { try { const a = JSON.parse(fs.readFileSync(TRASH, 'utf8')); return Array.isArray(a) ? a.filter(x => typeof x === 'string') : []; } catch { return []; } }
function trashSet(dir, on) {
  try {
    if (!on && !fs.existsSync(TRASH)) return;
    const a = trashRead().filter(x => x !== dir); if (on) a.push(dir);
    if (!a.length) { fs.rmSync(TRASH, { force: true }); return; }
    fs.mkdirSync(COPIES, { recursive: true }); fs.writeFileSync(TRASH + '.tmp', JSON.stringify(a)); fs.renameSync(TRASH + '.tmp', TRASH);
  } catch { /* 记不下来也只是少补删一次 */ }
}
const must = (r, what) => { if (!r.ok) throw new Error(what + '：' + lastLine(r.err)); return r; };

// 这个目录能不能用「各自独立副本」：要有 git、是 git 项目的最上层目录、至少提交过一次。返回最新提交号
export async function copyCheck(dir) {
  const v = await git(dir, ['rev-parse', '--show-prefix']);
  if (!v.ok) throw new Error(/没有找到 git/.test(v.err) ? '这台电脑上没有找到 git，用不了「各自独立副本」' : '「各自独立副本」要求这个目录是 git 项目。这个目录不是，请选「共享目录」');
  if (v.out.trim()) throw new Error('「各自独立副本」要填 git 项目最上层的那个目录。现在填的是它里面的一个子目录');
  const h = await git(dir, ['rev-parse', '--verify', '-q', 'HEAD']);
  if (!h.ok || !h.out.trim()) throw new Error('这个 git 项目还没有提交过任何东西，没法做副本。先提交一次，或者选「共享目录」');
  return h.out.trim();
}

// 主目录现在的样子：最新提交 + 还没提交的改动（包括没纳入 git、也没被忽略的新文件）。fp 是这个状态的指纹
async function mainState(dir) {
  const h = must(await git(dir, ['rev-parse', '--verify', '-q', 'HEAD']), '读不了主目录的 git 状态');
  const s = must(await git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']), '读不了主目录的 git 状态');
  const items = [], hash = crypto.createHash('sha1').update(h.out.trim());
  for (const rec of s.out.split('\0')) {
    if (rec.length < 4) continue;
    const xy = rec.slice(0, 2), p = rec.slice(3);
    if (p.endsWith('/')) continue;   // 嵌在里面的另一个 git 项目，不管
    let st = null; try { st = await fs.promises.lstat(path.join(dir, p)); } catch { /* 这个文件已经删了 */ }
    if (st && !st.isFile()) continue;
    items.push({ p, untracked: xy === '??', size: st ? st.size : -1 });
    hash.update('\0' + xy + p + '\0' + (st ? st.size + ':' + Math.round(st.mtimeMs) : 'x'));
  }
  return { head: h.out.trim(), items, fp: hash.digest('hex') };
}
// 把主目录里还没提交的改动原样带进副本。返回没带进去的文件数（太大的、读不了的）
async function overlay(dir, copy, items) {
  let sum = 0, skipped = 0;
  for (const it of items) {
    const src = path.join(dir, it.p), dst = inside(copy, it.p); if (!dst) continue;
    if (it.size < 0) { try { await fs.promises.rm(dst, { force: true }); } catch { /* 本来就没有 */ } continue; }
    if (it.untracked) { if (it.size > BIG || sum + it.size > BIGSUM) { skipped++; continue; } sum += it.size; }
    try { await fs.promises.mkdir(path.dirname(dst), { recursive: true }); await fs.promises.copyFile(src, dst); } catch { skipped++; }
  }
  return skipped;
}
// 副本刚建好、或者刚跟上主目录：把它现在的样子记成起点。返回起点的提交号
async function baseline(copy, head) {
  must(await git(copy, ['add', '-A'], { timeout: 900000 }), '记录副本起点没成功');
  const t = must(await git(copy, ['write-tree']), '记录副本起点没成功').out.trim();
  const ht = must(await git(copy, ['rev-parse', head + '^{tree}']), '记录副本起点没成功').out.trim();
  if (t === ht) return head;
  const c = must(await git(copy, ['commit-tree', t, '-p', head, '-m', MSG_BASE]), '记录副本起点没成功').out.trim();
  must(await git(copy, ['update-ref', '--no-deref', 'HEAD', c]), '记录副本起点没成功');
  return c;
}
// 这几个文件已经处理完了（合并了，或者换成了主目录的版本）：把它们现在的样子并进起点，之后不再算「待处理」
async function rebase(copy, base, paths) {
  if (paths.length) { const tree = await treeOf(copy, base, paths); paths = paths.filter(p => tree.has(p) || fs.existsSync(path.join(copy, p))); }
  if (!paths.length) return base;
  await fs.promises.mkdir(TMP, { recursive: true });
  const idx = path.join(TMP, 'idx-' + uid('i')), env = { GIT_INDEX_FILE: idx }, z = paths.join('\0') + '\0';
  try {
    must(await git(copy, ['read-tree', base], { env }), '更新副本起点没成功');
    must(await git(copy, ['add', '-A', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], { env, input: z }), '更新副本起点没成功');
    const t = must(await git(copy, ['write-tree'], { env }), '更新副本起点没成功').out.trim();
    const bt = must(await git(copy, ['rev-parse', base + '^{tree}']), '更新副本起点没成功').out.trim();
    if (t === bt) return base;
    const c = must(await git(copy, ['commit-tree', t, '-p', base, '-m', 'AgentHub：这几个文件已经和主目录对齐']), '更新副本起点没成功').out.trim();
    must(await git(copy, ['update-ref', '--no-deref', 'HEAD', c]), '更新副本起点没成功');
    await git(copy, ['reset', '-q', c, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: z });   // 让它自己看 git status 时也是干净的
    return c;
  } finally { for (const f of [idx, idx + '.lock']) { try { fs.rmSync(f, { force: true }); } catch { /* 留着也无妨 */ } } }
}
// 副本相对起点改了哪些文件：[{ path, st: add|mod|del, add, del, bin }]
async function pending(copy, base) {
  const ns = must(await git(copy, ['diff', '--no-renames', '--name-status', '-z', base]), '读不了副本里的改动');
  const nm = must(await git(copy, ['diff', '--no-renames', '--numstat', '-z', base]), '读不了副本里的改动');
  const ot = must(await git(copy, ['ls-files', '--others', '--exclude-standard', '-z']), '读不了副本里的改动');
  const files = new Map(), a = ns.out.split('\0');
  for (let i = 0; i + 1 < a.length; i += 2) files.set(a[i + 1], { path: a[i + 1], st: a[i][0] === 'A' ? 'add' : a[i][0] === 'D' ? 'del' : 'mod', add: 0, del: 0 });
  for (const rec of nm.out.split('\0')) {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(rec), f = m && files.get(m[3]); if (!f) continue;
    if (m[1] === '-') f.bin = true; else { f.add = +m[1]; f.del = +m[2]; }
  }
  let n = 0;
  for (const p of ot.out.split('\0')) {
    if (!p || files.has(p)) continue;
    if (p.endsWith('/')) { files.set(p, { path: p, st: 'add', add: 0, del: 0, bin: true, nested: true }); continue; }
    const f = { path: p, st: 'add', add: 0, del: 0 }; files.set(p, f);
    const abs = path.join(copy, p);
    if (++n <= 400 && isText(abs)) { try { f.add = countLines(await fs.promises.readFile(abs, 'utf8')); } catch { f.bin = true; } } else f.bin = true;
  }
  return [...files.values()];
}
// 这些文件按 git 的口径算出来的指纹（只是换行符不同不算改动）；文件不存在是 null
async function hashes(dir, paths) {
  const out = new Map(paths.map(p => [p, null])), have = [];
  for (const p of paths) { try { if ((await fs.promises.stat(path.join(dir, p))).isFile()) have.push(p); } catch { /* 不存在 */ } }
  for (let i = 0; i < have.length; i += 500) {
    const part = have.slice(i, i + 500), r = must(await git(dir, ['hash-object', '--stdin-paths'], { input: part.join('\n') + '\n' }), '比较文件没成功');
    const hs = r.out.trim().split(/\r?\n/); part.forEach((p, k) => out.set(p, hs[k] || null));
  }
  return out;
}
// 起点里这些文件的指纹（起点里没有的不在结果里）
async function treeOf(copy, base, paths) {
  const out = new Map();
  for (let i = 0; i < paths.length; i += 60) {
    const r = must(await git(copy, ['ls-tree', '-r', '-z', base, '--', ...paths.slice(i, i + 60)]), '读不了副本的起点');
    for (const rec of r.out.split('\0')) { const m = /^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]+)$/.exec(rec); if (m && m[2] === 'blob') out.set(m[4], m[3]); }
  }
  return out;
}
// 两边都改了同一个文件：以起点为准做三方合并。合得上返回 { ok, buf }；合不上什么都不写
async function merge3(oursFile, copy, base, rel, theirsFile) {
  const LIM = 2 * 1024 * 1024;
  if ((await fs.promises.stat(oursFile)).size > LIM || (await fs.promises.stat(theirsFile)).size > LIM) return { ok: false, bin: true };
  const sz = await git(copy, ['cat-file', '-s', base + ':' + rel]); if (!sz.ok || +sz.out.trim() > LIM) return { ok: false, bin: true };
  const ours = await fs.promises.readFile(oursFile), theirs = await fs.promises.readFile(theirsFile);
  const b = await git(copy, ['cat-file', 'blob', base + ':' + rel], { buf: true }); if (!b.ok) return { ok: false, bin: true };
  if ([ours, theirs, b.out].some(isBin)) return { ok: false, bin: true };
  // 换行符先统一成 \n 再合，合完按主目录那个文件原来的换行符写回去；按字节处理，不动编码
  const lf = x => x.toString('latin1').replace(/\r\n/g, '\n'), wide = crlf(ours.toString('latin1'));
  await fs.promises.mkdir(TMP, { recursive: true });
  const id = uid('m'), f = { ours: path.join(TMP, id + '-ours'), base: path.join(TMP, id + '-base'), theirs: path.join(TMP, id + '-theirs') };
  try {
    await fs.promises.writeFile(f.ours, lf(ours), 'latin1'); await fs.promises.writeFile(f.base, lf(b.out), 'latin1'); await fs.promises.writeFile(f.theirs, lf(theirs), 'latin1');
    const r = await git(TMP, ['merge-file', '-p', f.ours, f.base, f.theirs], { buf: true });
    if (r.code !== 0) return { ok: false, bin: false };
    const s = r.out.toString('latin1');
    return { ok: true, buf: Buffer.from(wide ? s.replace(/\r?\n/g, '\r\n') : s, 'latin1') };
  } finally { for (const x of Object.values(f)) { try { fs.rmSync(x, { force: true }); } catch { /* 留着也无妨 */ } } }
}
// 把一个文件从 from 目录搬到 to 目录的同一个位置；from 里没有就把 to 里的删掉
async function put(from, to, rel) {
  const src = path.join(from, rel), dst = inside(to, rel); if (!dst) throw new Error('路径不对');
  let has = false; try { has = (await fs.promises.stat(src)).isFile(); } catch { /* 没有 */ }
  if (has) { await fs.promises.mkdir(path.dirname(dst), { recursive: true }); await fs.promises.copyFile(src, dst); return; }
  await fs.promises.rm(dst, { force: true });
  for (let d = path.dirname(dst); inside(to, d); d = path.dirname(d)) { try { await fs.promises.rmdir(d); } catch { break; } }   // 删空了的目录顺手收掉
}
const crlf = s => (s.match(/\r\n/g) || []).length * 2 > (s.match(/\n/g) || []).length;   // 这段文本的换行是不是以 \r\n 为主
// 把副本里的这个文件放进主目录。文本文件沿用主目录那个文件原来的换行符，免得整份文件的换行被悄悄换掉
async function give(copy, main, rel) {
  const src = path.join(copy, rel), dst = inside(main, rel); if (!dst) throw new Error('路径不对');
  let ts = null, ob = null;
  try { const s = await fs.promises.stat(src); if (s.isFile() && s.size <= 2 * 1024 * 1024) ts = await fs.promises.readFile(src); } catch { /* 副本里没有：是删除 */ }
  if (ts && !isBin(ts)) { try { if ((await fs.promises.stat(dst)).size <= 2 * 1024 * 1024) ob = await fs.promises.readFile(dst); } catch { /* 主目录里还没有这个文件 */ } }
  if (ob && !isBin(ob)) {
    const o = ob.toString('latin1'), t = ts.toString('latin1'), oc = crlf(o);
    if (/\n/.test(o) && /\n/.test(t) && oc !== crlf(t)) { await fs.promises.writeFile(dst, Buffer.from(oc ? t.replace(/\r?\n/g, '\r\n') : t.replace(/\r\n/g, '\n'), 'latin1')); return; }
  }
  return put(copy, main, rel);
}
async function linesOf(copy, base, f, inBase) {   // 给「看改动」弹窗用的逐行内容
  const abs = path.join(copy, f.path);
  if (inBase) {
    const r = await git(copy, ['diff', '--no-renames', '--no-color', '--no-ext-diff', base, '--', f.path]);
    if (!r.ok || !r.out.trim()) return null;
    return /^Binary files /m.test(r.out) ? ['h@@ 不是文本，无法逐行显示 @@'] : parseUnified(r.out).lines;
  }
  if (!fs.existsSync(abs)) return null;
  if (!isText(abs)) return ['h@@ 新文件（不是文本，无法逐行显示）@@'];
  return ['h@@ 新文件 @@'].concat(fs.readFileSync(abs, 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').slice(0, 300).map(l => 'a+' + l));
}

export function makeCopies() {
  return {
    copyDir(room, aid) { return path.join(COPIES, room.id, aid); },
    _cp(room, aid) { room.copies = room.copies || {}; return room.copies[aid] || null; },
    // 给 agent 的提示：这些成员的改动还在各自的副本里（互审、汇总时用）
    copyNote(room, ids) {
      if (room.iso !== 'copy') return '';
      const A = this.st.agents, L = ids.filter(id => A[id]).map(id => '- ' + A[id].name + '：' + this.copyDir(room, id));
      return L.length ? '\n注意：这个房间是「各自独立副本」模式。下面这些成员的改动还在它们各自的副本里，没有合并进主目录，你自己的目录里看不到。请直接到这些目录里去读（只读不改）：\n' + L.join('\n') : '';
    },
    copyChain(room, fn) { return this.enqueue('copy:' + room.id, fn); },   // 同一个房间里动副本、动主目录的操作排队做
    // 干活前：没有副本就建一份；副本里没有待处理的改动时，让它跟上主目录现在的样子
    copyEnsure(room, aid) {
      return this.copyChain(room, async () => {
        const dir = this.copyDir(room, aid), name = this.agent(aid).name; let c = this._cp(room, aid);
        if (!fs.existsSync(room.dir)) throw new Error('工作目录不存在：' + room.dir);
        trashSet(dir, false);   // 这个位置又要用了：就算之前排着要删，也不删了
        let alive = fs.existsSync(path.join(dir, '.git')) && (await git(dir, ['rev-parse', '--verify', '-q', 'HEAD'])).ok;
        if (alive && (!c || !c.base)) c = room.copies[aid] = { dir, base: (await git(dir, ['rev-parse', 'HEAD'])).out.trim(), fp: '', files: [], n: 0, ts: Date.now() };   // 记录丢了：以副本现在的提交为起点
        if (alive && !(await git(dir, ['cat-file', '-e', c.base + '^{commit}'])).ok) alive = false;
        if (alive) {
          const files = await pending(dir, c.base);
          if (!files.length) {
            const st = await mainState(room.dir);
            if (st.fp !== c.fp) {
              must(await git(dir, ['reset', '-q', '--hard', c.base]), '让副本跟上主目录没成功');
              must(await git(dir, ['checkout', '-q', '-f', '--detach', st.head], { timeout: 900000 }), '让副本跟上主目录没成功');
              c.skipped = await overlay(room.dir, dir, st.items);
              c.base = await baseline(dir, st.head); c.fp = st.fp; c.ts = Date.now();
              this.roomPatch(room, ['copies']);
            }
          }
          return dir;
        }
        let leftover = false; try { leftover = fs.readdirSync(dir).length === 0; } catch { /* 目录不存在 */ }
        if (leftover) { try { fs.rmdirSync(dir); } catch { /* 还被占着：git 可以直接往空目录里建 */ } }
        else if (fs.existsSync(dir)) {   // 目录还在，但已经不是一份能用的副本：挪到一边，不删里面的东西
          const old = dir + '.old-' + Date.now().toString(36); fs.renameSync(dir, old);
          this.sys(room, name + ' 原来的副本用不了了（它和主目录的 git 对不上）。原来的文件挪到了 `' + old + '`，现在给它重新建一份', 'alert', false);
        }
        await copyCheck(room.dir);
        const st = await mainState(room.dir);
        fs.mkdirSync(path.dirname(dir), { recursive: true });
        must(await git(room.dir, ['worktree', 'add', '-f', '--detach', dir, st.head], { timeout: 900000 }), '给 ' + name + ' 建副本没成功');
        const skipped = await overlay(room.dir, dir, st.items);
        room.copies[aid] = { dir, base: await baseline(dir, st.head), fp: st.fp, files: [], n: 0, ts: Date.now(), skipped };
        this.roomPatch(room, ['copies']);
        this.sys(room, name + ' 的副本建好了，它的改动会先留在副本里' + (skipped ? '（主目录里有 ' + skipped + ' 个没纳入 git 的大文件没有带进副本）' : ''), 'branch', false);
        return dir;
      });
    },
    // 重新数一遍副本里待处理的改动；新出的图片、视频顺便登记到「产出物」
    copyScan(room, aid) { return this.copyChain(room, () => this._copyScan(room, aid)); },
    async _copyScan(room, aid) {
      const c = this._cp(room, aid), dir = this.copyDir(room, aid); if (!c || !c.base || !fs.existsSync(dir) || !this.st.rooms[room.id]) return [];
      const files = await pending(dir, c.base);
      room.cpx = room.cpx || {}; const seen = room.cpx[aid] = room.cpx[aid] || {};
      for (const f of files) {
        if (f.st === 'del' || !MEDIA[path.extname(f.path).toLowerCase()]) continue;
        let sig; try { const s = fs.statSync(path.join(dir, f.path)); sig = s.size + ':' + Math.round(s.mtimeMs); } catch { continue; }
        if (seen[f.path] !== sig) { seen[f.path] = sig; this.mediaOut(room, f.path, aid, dir); }
      }
      for (const k of Object.keys(seen)) if (!files.some(f => f.path === k)) delete seen[k];
      c.files = files.slice(0, 500); c.n = files.length; c.ts = Date.now();
      this.roomPatch(room, ['copies']);
      return files;
    },
    copyScanSoon(room, aid) {   // agent 正在改文件：过一小会儿刷新一次列表
      const key = room.id + ':' + aid; if (this.copyTimers.has(key)) return;
      this.copyTimers.set(key, setTimeout(() => { this.copyTimers.delete(key); if (this.st.rooms[room.id] && room.iso === 'copy') this.copyScan(room, aid).catch(() => { /* 下次再数 */ }); }, 900));
    },
    async copyDiffOf(room, aid, rel) {
      const c = this._cp(room, aid), dir = this.copyDir(room, aid); if (!c || !fs.existsSync(dir)) throw new Error('这份副本已经不在了');
      if (!inside(dir, rel)) throw new Error('路径不对');
      const f = (c.files || []).find(x => x.path === rel) || { path: rel, st: 'mod', add: 0, del: 0 };
      if (f.nested) return { path: rel, copy: aid, file: f, parts: [{ by: aid, time: '', lines: ['h@@ 这是嵌在里面的另一个 git 项目，没法逐行显示 @@'] }], iso: 'copy', mainChanged: false, dir };
      const tree = await treeOf(dir, c.base, [rel]), lines = await linesOf(dir, c.base, f, tree.has(rel));
      const mh = fs.existsSync(room.dir) ? await hashes(room.dir, [rel]) : new Map();
      return { path: rel, copy: aid, file: f, parts: lines ? [{ by: aid, time: '', lines }] : [], iso: 'copy', mainChanged: (mh.get(rel) || null) !== (tree.get(rel) || null), dir };
    },
    _copyGuard(room, aid) {
      if (room.iso !== 'copy') throw new Error('这个房间不是「各自独立副本」模式');
      const a = this.agent(aid), run = this.running.get(room.id);
      if (!this._cp(room, aid)) throw new Error(a.name + ' 在这个房间里还没有副本');
      if ((run && run.has(aid)) || room.busy[aid]) throw new Error(a.name + ' 正在干活，等它停下再处理它的副本');
      if (!fs.existsSync(room.dir)) throw new Error('工作目录不存在：' + room.dir);
      return a;
    },
    // 合并进主目录。主目录没动过的文件直接换成它的版本；两边都改过的试着合在一起；合不上的原样留着，列出来让用户选
    async a_copyMerge({ r, a, paths }) {
      const room = this.room(r), ag = this._copyGuard(room, a);
      return this.copyChain(room, async () => {
        const dir = this.copyDir(room, a), c = this._cp(room, a), all = await pending(dir, c.base);
        const want = Array.isArray(paths) && paths.length ? all.filter(f => paths.includes(f.path)) : all;
        if (!want.length) { await this._copyScan(room, a); throw new Error('没有要合并的改动'); }
        const names = want.map(f => f.path), tree = await treeOf(dir, c.base, names), th = await hashes(dir, names), oh = await hashes(room.dir, names);
        const done = [], conflicts = [], hit = (p, kind, why) => conflicts.push({ path: p, kind, why });
        for (const f of want) {
          const p = f.path, b = tree.get(p) || null, t = th.get(p) || null, o = oh.get(p) || null;
          try {
            if (f.nested) { hit(p, 'nested', '这是嵌在里面的另一个 git 项目，Hub 不替你搬。需要的话请自己复制到主目录'); continue; }
            if (t === b) continue;
            const lines = done.length < 40 ? await linesOf(dir, c.base, f, b !== null) : null;
            if (o === t) { done.push({ f, how: 'same', lines }); continue; }
            if (o === b) { await give(dir, room.dir, p); done.push({ f, how: 'give', lines }); continue; }
            if (t === null) { hit(p, 'del', '它把这个文件删了，可主目录里这个文件后来又改过'); continue; }
            if (o === null) { hit(p, 'gone', '主目录里这个文件已经被删掉了，它这边却改了'); continue; }
            if (b === null) { hit(p, 'both', '主目录里也新建了一个同名文件，内容不一样'); continue; }
            const m = await merge3(path.join(room.dir, p), dir, c.base, p, path.join(dir, p));
            if (!m.ok) { hit(p, m.bin ? 'bin' : 'overlap', m.bin ? '两边都改了，这种文件（不是文本，或者太大）没法自动合在一起' : '主目录里这个文件的同一处也改过，自动合不上'); continue; }
            await fs.promises.writeFile(path.join(room.dir, p), m.buf); await fs.promises.writeFile(path.join(dir, p), m.buf);
            done.push({ f, how: 'merge', lines });
          } catch (e) { hit(p, 'err', '没处理成：' + short(e.message, 120)); }
        }
        if (done.length) c.base = await rebase(dir, c.base, done.map(d => d.f.path));
        for (const d of done) if (d.how !== 'same') { this.fileChange(room, d.f.path, d.f.add, d.f.del, a, d.lines, 'merge'); if (d.f.st === 'del') { const x = room.files.find(q => q.path === d.f.path); if (x) x.gone = true; } }
        await this._copyScan(room, a);
        const both = done.filter(d => d.how === 'merge').length;
        if (done.length || conflicts.length) this.sys(room, (done.length ? '已把 ' + ag.name + ' 副本里 ' + done.length + ' 个文件的改动合并进主目录' + (both ? '（其中 ' + both + ' 个主目录里也改过，两边的改动合在了一起）' : '') : ag.name + ' 副本里的改动没有合并成') + (conflicts.length ? '；还有 ' + conflicts.length + ' 个文件合不上，留在副本里等你处理' : ''), 'branch', false);
        return { done: done.length, both, conflicts, left: c.n };
      });
    },
    // 丢弃：把副本里这些文件恢复成起点的样子（新建的文件删掉）
    async a_copyDrop({ r, a, paths }) {
      const room = this.room(r), ag = this._copyGuard(room, a);
      return this.copyChain(room, async () => {
        const dir = this.copyDir(room, a), c = this._cp(room, a), all = await pending(dir, c.base);
        const want = Array.isArray(paths) && paths.length ? all.filter(f => paths.includes(f.path)) : all;
        if (!want.length) { await this._copyScan(room, a); return { done: 0 }; }
        const names = want.map(f => f.path), tree = await treeOf(dir, c.base, names), old = names.filter(p => tree.has(p)), fresh = names.filter(p => !tree.has(p));
        if (old.length) must(await git(dir, ['checkout', '-q', '-f', c.base, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: old.join('\0') + '\0' }), '丢弃没成功');
        for (const p of fresh) {
          if (!p.endsWith('/')) { await put(NOWHERE, dir, p); continue; }
          const d = inside(dir, p); if (!d) continue;   // 嵌在里面的另一个 git 项目：整个目录删掉
          await fs.promises.rm(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
          for (let u = path.dirname(d); inside(dir, u); u = path.dirname(u)) { try { await fs.promises.rmdir(u); } catch { break; } }
        }
        if (fresh.length) await git(dir, ['reset', '-q', c.base, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: fresh.join('\0') + '\0' });
        await this._copyScan(room, a);
        this.sys(room, '已丢弃 ' + ag.name + ' 副本里 ' + want.length + ' 个文件的改动', 'branch', false);
        return { done: want.length, left: c.n };
      });
    },
    // 合不上时选「用它的版本」：主目录的这个文件整个换成副本里的。主目录原来的那一版先留一份备份
    async a_copyGive({ r, a, path: p }) {
      const room = this.room(r), ag = this._copyGuard(room, a); p = String(p || '');
      return this.copyChain(room, async () => {
        const dir = this.copyDir(room, a), c = this._cp(room, a), f = (await pending(dir, c.base)).find(x => x.path === p);
        if (!f) throw new Error('这个文件已经没有待处理的改动了');
        if (f.nested) throw new Error('嵌在里面的另一个 git 项目，Hub 不替你搬');
        const dst = inside(room.dir, p); if (!dst) throw new Error('路径不对');
        const tree = await treeOf(dir, c.base, [p]), lines = await linesOf(dir, c.base, f, tree.has(p));
        let backup = null;
        try { const s = fs.statSync(dst); if (s.isFile() && s.size <= BIG) { const bd = path.join(DATA, 'backup', room.id); fs.mkdirSync(bd, { recursive: true }); backup = path.join(bd, Date.now().toString(36) + '-' + path.basename(p)); fs.copyFileSync(dst, backup); } } catch { /* 主目录里本来就没有这个文件 */ }
        await give(dir, room.dir, p);
        c.base = await rebase(dir, c.base, [p]);
        this.fileChange(room, p, f.add, f.del, a, lines, 'merge'); if (f.st === 'del') { const x = room.files.find(q => q.path === p); if (x) x.gone = true; }
        await this._copyScan(room, a);
        this.sys(room, '主目录里的 `' + p + '` 换成了 ' + ag.name + ' 的版本' + (backup ? '。主目录原来的那一版留了备份：`' + backup + '`' : ''), 'branch', false);
        return { backup, left: c.n };
      });
    },
    // 合不上时选「留主目录的」：副本里的这个文件换成主目录现在的版本，它对这个文件的改动作废
    async a_copyTake({ r, a, path: p }) {
      const room = this.room(r), ag = this._copyGuard(room, a); p = String(p || '');
      return this.copyChain(room, async () => {
        const dir = this.copyDir(room, a), c = this._cp(room, a);
        const f = (await pending(dir, c.base)).find(x => x.path === p);
        if (!f) throw new Error('这个文件已经没有待处理的改动了');
        if (f.nested) throw new Error('嵌在里面的另一个 git 项目：不要的话请用「丢弃」');
        await put(room.dir, dir, p);
        c.base = await rebase(dir, c.base, [p]);
        await this._copyScan(room, a);
        this.sys(room, '`' + p + '` 保留主目录的版本，' + ag.name + ' 副本里对它的改动作废了', 'branch', false);
        return { left: c.n };
      });
    },
    // 副本里现在还有多少没处理的改动（现数，不用上次的记录）
    async copyLeft(room, aid) {
      const c = this._cp(room, aid), dir = this.copyDir(room, aid); if (!c || !c.base || !fs.existsSync(path.join(dir, '.git'))) return 0;
      try { return (await pending(dir, c.base)).length; } catch { return c.n || 0; }
    },
    // 删掉一份副本：副本目录，加上它在用户项目 .git 里的那条登记。调用前已经确认里面没有要留的东西
    // 把一份副本的目录删掉，连同它在项目 .git 里的那条登记。删掉了返回 true；目录还被占着返回 false（什么都没删，可以稍后再来）
    _copyWipe(dir, quiet) {
      let adm = null;
      try { const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(dir, '.git'), 'utf8')); if (m) adm = path.resolve(m[1].trim()); } catch { /* 目录已经不在了，或者不是一份副本 */ }
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch (e) { if (!quiet) console.error('[copies] 副本目录还被占着，稍后再删：', dir, e.code || e.message); }
      if (fs.existsSync(dir)) return false;
      // 只删确实指向这份副本的那条登记，别的工作副本（包括用户自己建的）不碰
      try {
        if (adm && path.basename(path.dirname(adm)) === 'worktrees' && fs.existsSync(adm)) {
          const back = path.resolve(fs.readFileSync(path.join(adm, 'gitdir'), 'utf8').trim());
          if (back.toLowerCase() === path.join(dir, '.git').toLowerCase()) fs.rmSync(adm, { recursive: true, force: true });
        }
      } catch { /* 登记留着也无妨，git 以后会自己清 */ }
      return true;
    },
    async copyRemove(room, aid) {
      const dir = this.copyDir(room, aid);
      if (room.copies) delete room.copies[aid]; if (room.cpx) delete room.cpx[aid];
      if (this._copyWipe(dir)) return;
      trashSet(dir, true);
      // 目录还被占着：多半是这个 agent 的进程还没退干净，或者它的常驻进程还盯着这个目录。过几秒再来，排在这个房间的副本操作队列里做；
      // 这期间要是又给它建了新副本（移出后马上又请回来），就不能再删了
      const again = left => this.copyChain(room, async () => {
        if (this.st.rooms[room.id] === room && room.copies && room.copies[aid]) { trashSet(dir, false); return; }
        let ok = this._copyWipe(dir, true);
        if (!ok && this.releaseAgent(aid)) { await new Promise(r => setTimeout(r, 2500)); ok = this._copyWipe(dir, true); }   // 它手上没活：让它的常驻进程退出再删（下次用到会自己重新启动）
        if (ok) { trashSet(dir, false); try { fs.rmdirSync(path.dirname(dir)); } catch { /* 里面还有别的副本 */ } }
        else if (left > 0) setTimeout(() => again(left - 1), 20000).unref();
        else console.error('[copies] 这份副本一直被占着，没删掉。下次启动 AgentHub 时会再清一次：', dir);
      }).catch(() => { /* 清不掉就留着，下次启动再清 */ });
      setTimeout(() => again(6), 5000).unref();
    },
    // 启动时：上次该删、但当时被占着没删掉的副本，现在补删。只照那张清单办，别的目录（包括挪到一边的旧副本）一概不动
    copySweep() {
      for (const dir of trashRead()) {
        const rel = inside(COPIES, dir) ? path.relative(COPIES, dir).split(path.sep) : [];
        if (rel.length !== 2 || rel.some(x => !x || x.startsWith('.'))) { trashSet(dir, false); continue; }
        const room = this.st.rooms[rel[0]];
        if (room && room.iso === 'copy' && room.copies && room.copies[rel[1]]) { trashSet(dir, false); continue; }   // 后来又用上了
        if (!this._copyWipe(dir, true)) continue;   // 还被占着：留在清单里，下次再来
        trashSet(dir, false); try { fs.rmdirSync(path.dirname(dir)); } catch { /* 里面还有别的 */ }
        console.log('清掉了上次没删干净的副本：' + dir);
      }
    },
    async copyRemoveAll(room) {
      for (const aid of Object.keys(room.copies || {})) await this.copyRemove(room, aid);
      try { fs.rmdirSync(path.join(COPIES, path.basename(String(room.id)))); } catch { /* 里面还有东西（比如挪到一边的旧副本）就留着 */ }
    }
  };
}
