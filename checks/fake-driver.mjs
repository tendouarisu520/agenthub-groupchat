// 自查用的假 agent：不调用任何模型、不花钱。只有设置了环境变量 AGENTHUB_FAKE 指向这个文件时 Hub 才会加载它。
// 根据收到的话里的记号表演：
//   #读附件（申请读用户给的附件） #读外面（申请读工作目录外的别的文件）
//   #改文件（先申请） #跑命令（先说一句再申请） #提问 #慢（慢慢说） #出错 #抛错 #出图 #大用量
//   协作工具（真的通过 Hub 给的转接头去调）：#工具清单 #房间信息 #发消息(beta: 内容) #派活(beta: 内容) #认领(路径) #释放(路径) #留言(内容) #问用户(问题|选项|选项) #乒乓
//   三种流程的提示词（接力互审、轮流讨论、总指挥）按各自的格式回答，记号见下面各段。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const sleep = ms => new Promise(r => setTimeout(r, ms));
// 1×1 的 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
let nSess = 0;

// 起一个转接头进程，走完整的 MCP 握手，调一次，然后关掉
function mcp(conf, method, params) {
  return new Promise(resolve => {
    const p = spawn(conf.command, conf.args, { env: { ...process.env, ...conf.env }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let buf = '', done = false; const got = {};
    const fin = v => { if (done) return; done = true; clearTimeout(tm); try { p.stdin.end(); } catch { /* 已经关了 */ } setTimeout(() => { try { p.kill(); } catch { /* 已经退了 */ } }, 300); resolve(v); };
    const tm = setTimeout(() => fin({ err: { message: '转接头没有回应' } }), 10000);
    const send = o => p.stdin.write(JSON.stringify(o) + '\n');
    p.on('error', e => fin({ err: { message: '转接头起不来：' + e.message } }));
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', d => {
      buf += d; let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        const ln = buf.slice(0, k).trim(); buf = buf.slice(k + 1); if (!ln) continue;
        let m; try { m = JSON.parse(ln); } catch { continue; }
        if (m.id === 1) { got.init = m.result; send({ jsonrpc: '2.0', method: 'notifications/initialized' }); send({ jsonrpc: '2.0', id: 2, method, params }); }
        else if (m.id === 2) fin({ init: got.init, res: m.result, err: m.error });
      }
    });
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-agent', version: '0' } } });
  });
}

class FakeSession {
  constructor(drv, o) { this.drv = drv; this.o = o; this.sid = o.resume || ('fake-' + drv.id + '-' + (++nSess)); this.resumed = !!o.resume; this.turn = null; this.closed = false; this.n = 0; this.tn = 0; this.handles = null; }
  get busy() { return !!this.turn; }
  async prompt(text, onEvent, opt = {}) {
    if (this.closed) return { stop: 'error', error: '会话已关闭' };
    if (this.turn) return { stop: 'error', error: '上一轮还没结束' };
    const t = this.turn = { cancelled: false }; this.n++;
    const log = { agent: this.drv.id, sid: this.sid, cwd: this.o.cwd, model: this.o.model || '', effort: this.o.effort || '', effortReset: !!this.o.effortReset, resumed: this.resumed, turn: this.n, text, readOnly: !!opt.readOnly, mcp: (this.o.mcp || []).map(m => m.name) };
    this.drv.log.push(log);
    const ask = (kind, title, detail, preview) => new Promise(res => onEvent({ t: 'ask', id: 'a' + Math.random(), kind, title, detail, preview, respond: (d, why) => res({ d, why }) }));
    const say = async (s, step = 6, gap = 8) => { for (let i = 0; i < s.length && !t.cancelled; i += step) { onEvent({ t: 'text', text: s.slice(i, i + step) }); await sleep(gap); } };
    const conf = (this.o.mcp || [])[0];
    // 调一次协作工具：和真的 agent 一样，先报「要调工具」，再走一次审批（Hub 对自己的工具直接放行），然后真的去调
    const tool = async (name, args) => {
      const id = 'h' + (++this.tn), title = '调用工具 agenthub · ' + name;
      onEvent({ t: 'tool', id, kind: 'hub', title, detail: JSON.stringify(args), status: 'run' });
      if (!conf) { onEvent({ t: 'tool', id, kind: 'hub', status: 'fail', output: '没有协作工具' }); return { text: '没有协作工具', isError: true }; }
      const a = await ask('hub', title, JSON.stringify(args));
      if (a.d !== 'allow') { onEvent({ t: 'tool', id, kind: 'hub', status: 'fail', output: a.why || '被拒绝' }); return { text: a.why || '被拒绝', isError: true }; }
      const r = await mcp(conf, 'tools/call', { name, arguments: args });
      const out = r.res && r.res.content ? r.res.content.map(c => c.text).join('\n') : (r.err ? r.err.message : '没有结果'), isError = !r.res || !!r.res.isError;
      onEvent({ t: 'tool', id, kind: 'hub', status: isError ? 'fail' : 'ok', output: out });
      return { text: out, isError };
    };
    const edit = async () => {
      const file = path.join(this.o.cwd, 'fake_' + this.drv.id + '.txt'), old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, neu = (old || '') + '第 ' + this.n + ' 轮写的一行\n';
      const id = 'e' + (++this.tn);
      onEvent({ t: 'tool', id, kind: 'edit', title: '修改 ' + file, detail: file, status: 'run' });
      const r = await ask('edit', '修改 ' + file, file, { path: file, text: neu });
      if (r.d === 'allow') { fs.writeFileSync(file, neu); onEvent({ t: 'tool', id, kind: 'edit', status: 'ok', files: [{ path: file, add: 1, del: 0, lines: ['h@@ 第 1 行附近 @@', 'a+第 ' + this.n + ' 轮写的一行'], created: old == null }] }); return { ok: true }; }
      onEvent({ t: 'tool', id, kind: 'edit', status: 'fail', output: r.why || '被拒绝' }); return { ok: false, why: r.why || '' };
    };
    try {
      onEvent({ t: 'sid', id: this.sid });
      const body = text.slice(Math.max(text.lastIndexOf('【说明结束】'), text.lastIndexOf('【新消息到此为止】'), 0));
      const has = s => body.includes(s);
      const bare = body.replace(/#(发消息|派活|留言|问用户|认领|释放)\([^)]*\)/g, '');   // 要转交给别人的内容里的记号，不算自己的
      onEvent({ t: 'think' }); await sleep(20);
      let m;
      if (/【互相点评】/.test(body)) {
        await say('说得对的是结论先行；漏洞是没有验证边界情况。');
      }
      // ── 交回来的结果、回信、用户的回答：只确认收到，不再理会里面引用的记号 ──
      else if ((m = /【你的子代理 (.+?) 交回了结果】/.exec(body))) await say('收到 ' + m[1] + ' 交回的结果' + (has('它没有做完') ? '（它没做完）' : '') + '，我接着做。');
      else if ((m = /【(.+?) 回复了你刚才发的消息】/.exec(body))) await say('看到 ' + m[1] + ' 的回复了。');
      else if (has('【用户回答了你的提问】')) await say('明白，按「' + ((/用户的回答：(.*)/.exec(body) || [])[1] || '') + '」办。');
      // ── 界面外观 ──
      else if (has('【请帮用户改 AgentHub 聊天界面的外观】')) {
        const want = (/用户的要求：「(.*?)」/.exec(body) || [])[1] || '';
        if (/不给代码块/.test(want)) await say('我觉得现在这样就挺好。');
        else if (/主题出错/.test(want)) { this.turn = null; return { stop: 'error', error: '假的错误：改不了' }; }
        else {
          const p = {};
          if (/慢慢改/.test(want)) await sleep(500);
          if (/想动手/.test(want)) { const r = await edit(); await say(r.ok ? '我改了文件。' : '（想改文件，被拦下了）'); p.accent = '#17a673'; }
          if (/粉/.test(want)) p.accent = '#f0638a'; if (/圆角大/.test(want)) p.radius = 22; if (/气泡/.test(want)) p.msg = 'bubble';
          if (/深色/.test(want)) p.dark = true; if (/看不清/.test(want)) p.text = '#f4f4f4';
          if (/乱写/.test(want)) { p.font = 'comic'; p.accent = 'red'; p.radius = 999; p.evil = '<script>'; }
          await say('按你说的改：\n```theme\n' + JSON.stringify(p) + '\n```');
        }
      } else if (has('【请给你自己在 AgentHub 里设计一个形象】')) {
        const cur = JSON.parse((/你现在的形象：\n(\{.*\})/.exec(body) || [])[1] || '{}');
        if (this.drv.id === 'fake3') await say('我不太会设计。');
        else if (this.drv.id === 'fake2') await say('```look\n' + JSON.stringify(cur) + '\n```');   // 和现在一样
        else await say('想好了：\n```look\n' + JSON.stringify({ glyph: cur.glyph === '新' ? '再' : '新', color: '#0e8f6f', shape: 'round', bubble: 'outline', tone: 'strict', toneNote: '每个结论都带依据', say: '我负责把关，所以选了沉稳的绿色。', junk: 1 }) + '\n```');
      }
      // ── 接力互审 ──
      else if ((m = /【接力互审 · 你是审稿人（第 (\d+) \/ (\d+) 轮）】/.exec(body))) {
        const round = +m[1];
        if (has('#审稿想改')) { const r = await edit(); await say(r.ok ? '我顺手改了文件。' : '（想改文件，被拦下了：' + r.why + '）'); }
        await say('审稿意见（第 ' + round + ' 轮）：\n必须改：' + (round === 1 && !has('#一次过') ? '1. 没有处理空输入。' : '无。') + '\n建议：变量名可以再清楚一点。\n');
        if (has('#不给结论')) await say('大体可以。');
        else await say((has('#总退回') || (round === 1 && !has('#一次过'))) ? '【结论】退回修改' : '【结论】通过');
      } else if (has('【接力互审 · 你是作者】')) {
        if (has('#慢')) await say('我慢慢实现。'.repeat(120), 4, 25);
        else if (has('#作者出错')) { this.turn = null; return { stop: 'error', error: '假的错误：作者挂了' }; }
        else {
          if (has('#改文件')) await edit();
          if (has('#找审稿人')) { const r = await tool('send_message', { to: (/之后 (.+?) 会来审/.exec(body) || [])[1] || '', text: '帮我看看' }); await say((r.isError ? '工具报错：' : '工具结果：') + r.text + '\n'); }
          if (has('#派给审稿人')) { const r = await tool('delegate', { to: (/之后 (.+?) 会来审/.exec(body) || [])[1] || '', task: '你来改' }); await say((r.isError ? '工具报错：' : '工具结果：') + r.text + '\n'); }
          await say('实现好了：加了一行。验证：手动读了一遍。');
        }
      } else if (has('【接力互审 · 第 ')) {
        if (has('#改文件')) await edit();
        await say('按意见改好了：1. 已处理空输入。');
      }
      // ── 轮流讨论 ──
      else if ((m = /【轮流讨论 · 第 (\d+) \/ (\d+) 轮 · 轮到你发言】/.exec(body))) {
        const st = (/你的立场是「(.+?)」|你的立场是：(.+?)。/.exec(body) || []), stance = st[1] || st[2] || '没有预设立场';
        const it = /用户刚才插话了，请先正面回应用户：\n· (.*)/.exec(body);
        const s = (it ? '先回应你的插话「' + it[1].slice(0, 20) + '」。' : '') + this.drv.name + ' 第 ' + m[1] + ' 轮发言（' + stance + '）：我的看法是先做小的。';
        if (has('#讨论想改')) { const r = await edit(); await say(r.ok ? '我改了文件。' : '（想改文件，被拦下了）'); }
        if (has('#讨论里发消息')) { const other = [...body.matchAll(/(假 agent [甲乙丙])（/g)].map(x => x[1]).find(n => n !== this.drv.name); const r = await tool('send_message', { to: other || '', text: '私下说一句' }); await say((r.isError ? '工具报错：' : '工具结果：') + r.text + '\n'); }
        if (has('#慢讨论')) await say(s, 2, 30); else await say(s);
      } else if (has('【请为刚才的讨论写一份纪要】')) {
        if (has('#纪要出错')) { this.turn = null; return { stop: 'error', error: '假的错误：纪要写不出来' }; }
        await say('## 结论\n先做一个小原型。\n\n## 各方观点\n- 甲：先做小的\n- 乙：先做小的\n\n## 还没解决的分歧\n- 无\n\n## 待办\n- 写一页原型说明\n- **约下次评审时间**\n- 无\n');
      }
      // ── 总指挥 ──
      else if (has('【用户把一个大任务交给你这个总指挥】')) {
        this.handles = [...body.matchAll(/^- .*（@([a-z][\w-]*)）\s*$/gm)].map(x => x[1]);   // 第一个是自己
        const [me, ...ws] = this.handles, w1 = ws[0], w2 = ws[ws.length - 1];
        if (has('#不按格式')) await say('我觉得可以分三步走，先数据后界面最后验收。');
        else {
          if (has('#计划前改文件')) await edit();
          await say('思路：先把数据和界面分开做，最后统一验收。\n\n```plan\n@' + w1 + ' | 写数据层' + (has('#一项出错') ? ' #出错' : '') + (has('#慢任务') ? ' #慢' : '') + ' | data.js | 第1批\n@' + me + ' | 写界面 | 面板 | 第1批\n@' + w2 + ' | 验收 | 测试记录 | 第2批\n@nobody | 不存在的人 | x | 第1批\n```\n');
        }
      } else if (has('【用户不满意上面的拆法，请换一种思路重新拆】')) {
        const [me, ...ws] = this.handles || [];
        await say('这次改成先出原型再定方案。\n```plan\n@' + ws[0] + ' | 重拆：先做原型 | 原型 | 第1批\n@' + me + ' | 重拆：再定方案 | 方案 | 第2批\n```');
      } else if (/【总指挥 .+? 派给你的任务】/.test(body)) {
        const mine = (/你的任务：(.*)/.exec(body) || [])[1] || '';
        if (/#出错/.test(mine)) { this.turn = null; return { stop: 'error', error: '假的错误：这一项做不了' }; }
        if (/#慢/.test(mine)) await say('我慢慢做这一项。'.repeat(120), 4, 25);
        else await say('做完了：' + mine.replace(/#\S+/g, '').trim() + '。结果在工作目录里，自己读过一遍。');
      } else if (has('【各成员都交回了结果，请你汇总】')) {
        await say('汇总：' + (body.match(/：完成\n/g) || []).length + ' 项完成，' + (body.match(/：没做完\n/g) || []).length + ' 项没做完。');
      }
      else if (/#出错/.test(bare)) { this.turn = null; return { stop: 'error', error: '假的错误：模型不可用' }; }
      else if (/#抛错/.test(bare)) { this.turn = null; throw new Error('假的异常：驱动崩了'); }
      else {
        // ── 协作工具 ──
        let used = 0;
        const show = async r => { used++; await say((r.isError ? '工具报错：' : '工具结果：') + r.text + '\n'); };
        if (has('#工具清单')) { used++; const r = conf ? await mcp(conf, 'tools/list', {}) : null; await say('工具清单：' + (r && r.res ? r.res.tools.map(x => x.name).join('、') + '；服务器：' + (r.init && r.init.serverInfo && r.init.serverInfo.name) : '没有') + '\n'); }
        if (has('#房间信息')) await show(await tool('room_info', {}));
        if ((m = /#改主题\((\{.*?\})\)/.exec(body))) { await say('我来改界面。'); await show(await tool('set_theme', JSON.parse(m[1]))); }
        if ((m = /#认领\(([^)]*)\)/.exec(body))) await show(await tool('claim_file', { path: m[1].trim(), note: '假 agent 要改它' }));
        if ((m = /#发消息\(([\w@-]+)[:：]\s*([^)]*)\)/.exec(body))) { await say('我先问问它。'); await show(await tool('send_message', { to: m[1], text: m[2] })); }
        if ((m = /#派活\(([\w@-]+)[:：]\s*([^)]*)\)/.exec(body))) await show(await tool('delegate', { to: m[1], task: m[2] }));
        if ((m = /#留言\(([^)]*)\)/.exec(body))) await show(await tool('add_note', { text: m[1] }));
        if ((m = /#问用户\(([^)]*)\)/.exec(body))) { const p = m[1].split('|').map(s => s.trim()); await show(await tool('ask_user', { question: p[0], options: p.slice(1) })); }
        if (has('#乒乓')) await show(await tool('send_message', { to: this.drv.id === 'fake1' ? 'beta' : 'alpha', text: '接着打 #乒乓' }));
        if ((m = /#释放\(([^)]*)\)/.exec(body))) await show(await tool('release_file', { path: m[1].trim() }));
        // 直接动工作目录里的文件（像跑了一条命令那样，不走改文件工具）：#写(路径|内容) #换(路径|原文|新文) #删(路径)
        const fileOps = [...body.matchAll(/#(写|换|删)\(([^)]*)\)/g)];
        for (const fo of fileOps) {
          const p = fo[2].split('|'), abs = path.join(this.o.cwd, p[0].trim()), un = s => String(s || '').replace(/\\r/g, '\r').replace(/\\n/g, '\n');
          if (fo[1] === '写') { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, un(p.slice(1).join('|'))); }
          else if (fo[1] === '换') fs.writeFileSync(abs, fs.readFileSync(abs, 'latin1').split(Buffer.from(un(p[1]), 'utf8').toString('latin1')).join(Buffer.from(un(p[2]), 'utf8').toString('latin1')), 'latin1');
          else fs.rmSync(abs, { force: true });
        }
        if (fileOps.length) { used++; onEvent({ t: 'tool', id: 'tf' + this.n, kind: 'cmd', title: '运行 改文件的脚本', detail: 'ops', status: 'ok' }); await say('动了 ' + fileOps.length + ' 个文件。'); }
        if (/#改文件/.test(bare)) { const r = await edit(); await say(r.ok ? '文件改好了。' : (r.why && /认领/.test(r.why) ? '改不了：' + r.why : '你拒绝了修改，我没有动文件。')); }
        else if (/#跑命令/.test(bare)) {
          await say('我先跑一条命令。');
          onEvent({ t: 'tool', id: 't2', kind: 'cmd', title: '运行 echo hi > by_cmd.txt', detail: 'echo hi > by_cmd.txt', status: 'run' });
          const r = await ask('cmd', '运行 echo hi > by_cmd.txt', 'echo hi > by_cmd.txt');
          if (r.d === 'allow') { fs.writeFileSync(path.join(this.o.cwd, 'by_cmd_' + this.drv.id + '.txt'), 'hi\n'); onEvent({ t: 'tool', id: 't2', kind: 'cmd', status: 'ok', output: '' }); await say('命令跑完了。'); }
          else { onEvent({ t: 'tool', id: 't2', kind: 'cmd', status: 'fail', output: '被拒绝' }); await say('你拒绝了这条命令。'); }
        } else if (/#外部读附件/.test(bare)) {   // 像 OpenCode 那样先申请「访问工作目录以外的这个文件」
          const all = [...body.matchAll(/（附件：([^）\n]+)）/g)], target = all.length ? all[all.length - 1][1].trim() : '';
          const r = await ask('other', 'external_directory', JSON.stringify(/#外部读附件别处/.test(bare) ? { filepath: path.join(this.o.cwd, '..', 'outside.txt'), parentDir: path.join(this.o.cwd, '..') } : { filepath: target, parentDir: path.dirname(target) }));
          await say(r.d === 'allow' ? '可以访问了。' : '你没让我访问。');
        } else if (/#命令读附件/.test(bare)) {   // 像 Codex 那样用一条命令把附件读出来（路径里的反斜杠写成两个）
          const all = [...body.matchAll(/（附件：([^）\n]+)）/g)], target = all.length ? all[all.length - 1][1].trim() : '';
          const cmd = "Get-Content -LiteralPath '" + target.replace(/\\/g, '\\\\') + "' -Raw -Encoding UTF8" + (/#命令读附件并删/.test(bare) ? '; Remove-Item x' : '');
          const r = await ask('cmd', '运行 ' + cmd, cmd);
          let got = ''; if (r.d === 'allow') { try { got = fs.readFileSync(target, 'utf8').split(/\r?\n/)[0]; } catch { got = '（读不到）'; } }
          await say(r.d === 'allow' ? '读到了：' + got : '你没让我跑这条命令。');
        } else if (/#读附件|#读外面/.test(bare)) {   // 读一个工作目录以外的文件：先申请
          const all = [...body.matchAll(/（附件：([^）\n]+)）/g)], target = /#读外面/.test(bare) ? path.join(this.o.cwd, '..', 'outside.txt') : (all.length ? all[all.length - 1][1].trim() : '');
          onEvent({ t: 'tool', id: 't5', kind: 'read', title: '读取 ' + target, detail: target, status: 'run' });
          const r = await ask('read', '读取 ' + target, target);
          let got = ''; if (r.d === 'allow') { try { got = fs.readFileSync(target, 'utf8').split(/\r?\n/)[0]; } catch { got = '（读不到）'; } }
          onEvent({ t: 'tool', id: 't5', kind: 'read', status: r.d === 'allow' ? 'ok' : 'fail' });
          await say(r.d === 'allow' ? '读到了：' + got : '你没让我读。');
        } else if (/#提问/.test(bare)) {
          const ans = await new Promise(res => onEvent({ t: 'question', id: 'q1', questions: [{ q: '用哪种存档格式？', header: '格式', multi: false, opts: [{ label: 'JSON', desc: '好读好改' }, { label: '二进制', desc: '体积小' }] }], respond: res }));
          await say(ans ? '好，按你选的「' + ans[0] + '」来。' : '你没有回答，我先不动。');
        } else if (/#出图/.test(bare)) {
          fs.writeFileSync(path.join(this.o.cwd, 'shot_' + this.drv.id + '.png'), PNG);
          onEvent({ t: 'tool', id: 't3', kind: 'cmd', title: '运行 画图脚本', detail: 'draw', status: 'ok' });
          await say('图出好了，放在工作目录里。');
        } else if (/#慢/.test(bare)) {
          await say('我会说很久很久。'.repeat(200), 4, 25);
        } else if (!used) {
          const last = body.replace(/\s+/g, ' ').trim().slice(-40);
          await say('**' + this.drv.name + '** 收到（第 ' + this.n + ' 轮）。\n\n- 你说的是：' + last + '\n- 工作目录：`' + this.o.cwd + '`' + (this.o.model ? '\n- 模型：' + this.o.model : '') + (this.o.effort ? '\n- 思考强度：' + this.o.effort : ''));
        }
      }
      onEvent({ t: 'usage', in: (/#大用量/.test(body) ? 90000 : 1200) + text.length, out: 300, cached: 5000 });
      this.turn = null;
      return { stop: t.cancelled ? 'cancelled' : 'end' };
    } catch (e) { this.turn = null; return { stop: 'error', error: String(e.message || e) }; }
  }
  cancel() { if (this.turn) this.turn.cancelled = true; }
  close() { this.closed = true; }
}
class FakeDriver {
  constructor(id, name, log) { this.id = id; this.name = name; this.log = log; this.det = { exe: 'fake' }; this.kind = 'fake'; this.caps = { asksEdit: true, asksCmd: true, question: true, resume: true, readOnlyTurn: false }; }
  async open(o) { return new FakeSession(this, o); }
  async listModels() { return [{ id: 'fake-small', name: '假模型 · 小' }, { id: 'fake-big', name: '假模型 · 大' }]; }
  // 小模型（也是默认的）只有 低/高 两档，大模型有四档
  effortsFor(model) { return model === 'fake-big' ? { levels: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }], def: 'medium' } : { levels: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], def: 'low' }; }
  reap() {} shutdown() {}
}
export function install(hub, { LOOK }) {
  hub.fakeLog = hub.fakeLog || [];
  const defs = [['fake1', 'alpha', '甲', '#d2703c'], ['fake2', 'beta', '乙', '#12a37f'], ['fake3', 'gamma', '丙', '#6d5efc']];
  for (const [id, handle, glyph, color] of defs) {
    const saved = hub.st.agents[id] || (hub.orphans || {})[id] || {};
    hub.st.agents[id] = { ...LOOK, id, handle, name: '假 agent ' + glyph, vendor: '自查用', glyph, color, ...Object.fromEntries(Object.entries(saved).filter(([k]) => ['glyph', 'color', 'shape', 'bubble', 'tone', 'toneNote', 'permOv', 'model', 'effort', 'prevLook'].includes(k))), state: 'ready', ver: '0.0', busy: null, wait: 0, found: '自查用的假 agent', link: '不调用任何模型', custom: null };
    if (!hub.drivers[id]) hub.drivers[id] = new FakeDriver(id, hub.st.agents[id].name, hub.fakeLog);
    hub.st.agents[id].caps = hub.drivers[id].caps;
  }
  // 自查时不要真的去调本机的 agent：把它们标成没接入
  if (process.env.AGENTHUB_FAKE_ONLY) for (const id of ['claude', 'codex', 'opencode', 'deepseek', 'agy']) { if (hub.drivers[id]) { hub.drivers[id].shutdown(); delete hub.drivers[id]; } if (hub.st.agents[id]) hub.st.agents[id].state = 'none'; }
  hub.a_fakeLog = () => ({ log: hub.fakeLog });
}
