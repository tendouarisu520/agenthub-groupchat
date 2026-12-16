// ACP 驱动自查：对着一个假的 ACP agent（fake-acp.mjs）跑，不调用任何模型。
// 查的是「思考强度按模型记」「换档位、换模型后接着用还开着的会话」「进程重启后接上旧会话」这几条线。
// 用法：node acp-check.mjs [-v]      （AGENTHUB_APP 指向要查的那份程序，默认 ../app）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = process.env.AGENTHUB_APP || path.join(HERE, '..', 'app');
const V = process.argv.includes('-v');
const { AcpDriver } = await import(pathToFileURL(path.join(APP, 'drivers', 'acp.mjs')).href);
const TMP = fs.mkdtempSync(path.join(process.env.AGENTHUB_TMP || os.tmpdir(), 'agenthub-acp-'));
const CWD = TMP, STORE = path.join(TMP, 'sessions.json');
const checks = [];
const ok = (name, cond, info) => { checks.push({ name, ok: !!cond }); console.log((cond ? '  通过 ' : '  失败 ') + name + (cond && !V || info === undefined ? '' : '  → ' + (typeof info === 'string' ? info : JSON.stringify(info)))); return !!cond; };
const drv = new AcpDriver({ exe: process.execPath, pre: [path.join(HERE, 'fake-acp.mjs')] }, { args: ['--store=' + STORE], name: '假 ACP', env: {} });
const stats = async () => (await drv.call('fake/stats', {})).stats;
// 跑一轮，返回 { text, notes, sid, stop }
async function run(session) {
  const ev = []; const r = await session.prompt('随便说点什么', e => ev.push(e));
  const text = ev.filter(e => e.t === 'text').map(e => e.text).join('');
  const kv = Object.fromEntries(text.split(';').map(x => x.split('=')));
  return { text, kv, notes: ev.filter(e => e.t === 'note'), sid: (ev.find(e => e.t === 'sid') || {}).id, stop: r.stop, error: r.error };
}
const ids = e => e.levels.map(x => x.id).join('/');
let fatal = null;
try {
  console.log('一、有哪些模型、每个模型有哪几档');
  const models = await drv.listModels(CWD);
  ok('拿到 3 个模型', models.length === 3 && models.map(m => m.id).join() === 'm-plain,m-three,m-four', models);
  let e = drv.effortsFor('');
  ok('默认模型：问过了，没有思考强度这一项', e.known === true && e.levels.length === 0 && e.def === '', e);
  ok('没选定模型时标明「清单只当参考」，选定了就不是', e.soft === true && drv.effortsFor('m-four').soft === false, e);
  ok('别的模型还没问过时，不会假装知道', drv.effortsFor('m-three').known === false && drv.effortsFor('m-three').levels.length === 0, drv.effortsFor('m-three'));
  await drv.learnEffort(CWD, 'm-three'); e = drv.effortsFor('m-three');
  ok('问了以后：三档，默认 low', e.known && ids(e) === 'low/medium/high' && e.def === 'low', e);
  await drv.learnEffort(CWD, 'm-four'); e = drv.effortsFor('m-four');
  ok('另一个模型：四档，默认 high', e.known && ids(e) === 'off/low/high/max' && e.def === 'high', e);
  await drv.learnEffort(CWD, 'm-four'); await drv.learnEffort(CWD, ''); await drv.listModels(CWD);
  let st = await stats();
  ok('整个过程只开了一条专门用来问的空会话，没有跑任何一轮', st['session/new'] === 1 && !st['session/prompt'] && st['session/set_config_option'] === 2, st);

  console.log('二、选了档位的新会话');
  let s = await drv.open({ cwd: CWD, model: 'm-four', effort: 'low' });
  let r = await run(s); const SID = r.sid;
  ok('按选的模型和档位跑', r.stop === 'end' && r.kv.model === 'm-four' && r.kv.effort === 'low' && r.kv.n === '1' && !r.notes.length, r);

  console.log('三、换档位：接着用还开着的那条会话');
  s.close(); s = await drv.open({ cwd: CWD, resume: SID, model: 'm-four', effort: 'max' });
  r = await run(s); st = await stats();
  ok('档位换成 max，还是原来那条对话（第 2 轮），没有再「接上」一遍', r.kv.effort === 'max' && r.kv.n === '2' && r.sid === SID && !r.notes.length && !st['session/resume'], { r, st });
  s.close(); s = await drv.open({ cwd: CWD, resume: SID, model: 'm-four', effortReset: true });
  r = await run(s);
  ok('改回「跟随默认」：设回这个模型自己的默认档 high，对话没断（第 3 轮）', r.kv.effort === 'high' && r.kv.n === '3' && r.sid === SID && !r.notes.length, r);

  console.log('四、换模型：接着用还开着的那条会话');
  s.close(); s = await drv.open({ cwd: CWD, resume: SID, model: 'm-three', effort: 'medium' });
  r = await run(s);
  ok('换到三档的模型并选 medium（第 4 轮）', r.kv.model === 'm-three' && r.kv.effort === 'medium' && r.kv.n === '4' && r.sid === SID && !r.notes.length, r);
  s.close(); s = await drv.open({ cwd: CWD, resume: SID, model: 'm-three', effort: 'max' });
  r = await run(s);
  ok('选了这个模型没有的档位：不算出错，按它现在的档位跑，并且说一声（第 5 轮）', r.stop === 'end' && r.kv.model === 'm-three' && r.kv.effort === 'medium' && r.kv.n === '5' && r.notes.length === 1 && /思考强度没有设上/.test(r.notes[0].text) && !r.notes[0].fresh, r);
  s.close(); s = await drv.open({ cwd: CWD, resume: SID });
  r = await run(s);
  ok('模型改回「跟随默认」：换回它默认的模型（第 6 轮）', r.kv.model === 'm-plain' && r.kv.effort === '' && r.kv.n === '6' && r.sid === SID && !r.notes.length, r);
  s.close(); s = await drv.open({ cwd: CWD, resume: SID });
  r = await run(s); st = await stats();
  ok('什么都没改再打开一次：不多发任何设置（第 7 轮）', r.kv.model === 'm-plain' && r.kv.n === '7' && !r.notes.length && !st['session/resume'], { r, st });
  const setsBefore = st['session/set_config_option'];
  s.close(); s = await drv.open({ cwd: CWD, resume: SID }); r = await run(s); st = await stats();
  ok('再来一次：设置请求数没有变', st['session/set_config_option'] === setsBefore && r.kv.n === '8', { before: setsBefore, st });

  console.log('五、同时开着两条会话，互不影响');
  const s2 = await drv.open({ cwd: CWD, model: 'm-three', effort: 'high' });
  const r2 = await run(s2); r = await run(s);
  ok('第二条会话用自己的模型和档位；第一条照旧', r2.kv.model === 'm-three' && r2.kv.effort === 'high' && r2.kv.n === '1' && r2.sid !== SID && r.kv.model === 'm-plain' && r.kv.n === '9', { r2, r });

  console.log('六、进程重启以后');
  s.close(); s2.close(); drv.release();
  s = await drv.open({ cwd: CWD, resume: SID, model: 'm-four', effort: 'low' });
  r = await run(s); st = await stats();
  ok('接上旧会话（第 10 轮），模型和档位重新设上', r.kv.model === 'm-four' && r.kv.effort === 'low' && r.kv.n === '10' && r.sid === SID && !r.notes.length && st['session/resume'] === 1 && !st['session/new'], { r, st });
  s.close(); s = await drv.open({ cwd: CWD, resume: SID, model: 'm-four', effortReset: true });
  r = await run(s); st = await stats();
  ok('重启后改回「跟随默认」：还开着的会话设回 high（第 11 轮）', r.kv.effort === 'high' && r.kv.n === '11' && r.sid === SID && !r.notes.length && st['session/resume'] === 1, { r, st });
  drv.release();
  s = await drv.open({ cwd: CWD, resume: SID, model: 'm-three', effortReset: true });
  r = await run(s); st = await stats();
  ok('重启后直接接上并改回默认：这个模型的默认档 low（第 12 轮）', r.kv.model === 'm-three' && r.kv.effort === 'low' && r.kv.n === '12' && r.sid === SID && !r.notes.length, { r, st });
  s.close(); s = await drv.open({ cwd: CWD, resume: 'fs-does-not-exist', model: 'm-four', effort: 'max' });
  r = await run(s);
  ok('接不上的旧会话：新开一条并说明，模型和档位照设', r.kv.model === 'm-four' && r.kv.effort === 'max' && r.kv.n === '1' && r.sid !== SID && r.notes.length === 1 && r.notes[0].fresh === true, r);
} catch (e) { fatal = e; console.log('\n中途出错：' + (e && e.stack || e)); }
try { drv.shutdown(); } catch { /* 已经停了 */ }
await new Promise(z => setTimeout(z, 400));
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 留着也无妨 */ }
const bad = checks.filter(c => !c.ok).length;
console.log('\n共 ' + checks.length + ' 项，失败 ' + bad + ' 项' + (fatal ? '（中途出错，后面的没跑）' : ''));
process.exit(bad || fatal ? 1 : 0);
