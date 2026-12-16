// 启动一个子进程，按「一行一个 JSON」收发。Claude Code、Codex、ACP 三类接口都是这种形式。
import { spawn, execFile } from 'node:child_process';

export function killTree(child) {
  if (!child || child.exitCode != null || child.killed && process.platform !== 'win32') return;
  try {
    if (process.platform === 'win32' && child.pid) {
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    } else child.kill('SIGTERM');
  } catch (_) { /* 进程已经没了 */ }
}

// onLine(text) 收到的是 stdout 的一整行；onErr(text) 是 stderr 的一段
export function spawnLines(cmd, args, { cwd, env, onLine, onErr, onExit, shell }) {
  // shell=true 只用于用户自己在名册里填的启动命令（多半是 .cmd 垫片，Windows 上不经 shell 起不来）
  const child = shell
    ? spawn([cmd, ...args].map(x => /[\s"&|<>^]/.test(x) ? '"' + String(x).replace(/"/g, '\\"') + '"' : x).join(' '), { cwd, env, windowsHide: true, shell: true, stdio: ['pipe', 'pipe', 'pipe'] })
    : spawn(cmd, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '', done = false;
  const exited = new Promise(resolve => {
    child.on('error', err => { if (done) return; done = true; if (onExit) onExit({ code: null, error: err }); resolve({ code: null, error: err }); });
    child.on('close', (code, signal) => { if (done) return; done = true; if (buf.trim() && onLine) { try { onLine(buf); } catch (_) {} } if (onExit) onExit({ code, signal }); resolve({ code, signal }); });
  });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
      if (line.trim() && onLine) { try { onLine(line); } catch (e) { if (onErr) onErr('[hub] 处理一行输出时出错: ' + (e && e.stack || e) + '\n'); } }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { if (onErr) { try { onErr(chunk); } catch (_) {} } });
  child.stdin.on('error', () => {}); // 对方先退出时写入会报 EPIPE，忽略
  return {
    child, exited,
    get alive() { return !done; },
    send(obj) { if (done) return false; try { child.stdin.write((typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n'); return true; } catch (_) { return false; } },
    end() { try { child.stdin.end(); } catch (_) {} },
    kill() { killTree(child); }
  };
}

// 跑一条短命令拿输出（查版本用）。不抛异常，失败返回 null。
export function runShort(cmd, args, { env, timeout = 15000, cwd } = {}) {
  return new Promise(resolve => {
    try {
      execFile(cmd, args, { env, timeout, cwd, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        resolve({ ok: !err, code: err ? (err.code ?? null) : 0, out: String(stdout || ''), err: String(stderr || '') });
      });
    } catch (e) { resolve({ ok: false, code: null, out: '', err: String(e && e.message || e) }); }
  });
}
