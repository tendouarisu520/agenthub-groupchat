// 状态与存盘。服务器是唯一的数据来源；浏览器里的是副本，靠 SSE 推送的小改动保持一致。
// 存盘位置：项目文件夹里的 data\hub.json（名册、主题、房间顺序）和 data\rooms\<id>.json（每个房间一份）。
import fs from 'node:fs';
import path from 'node:path';
import { HUB_ROOT } from './detect.mjs';

export const DATA = process.env.AGENTHUB_DATA || path.join(HUB_ROOT, 'data');
const ROOMS = path.join(DATA, 'rooms');
let seq = 0;
export const uid = p => (p || 'x') + Date.now().toString(36) + (++seq).toString(36);
export const hhmm = (d = new Date()) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');

function writeAtomic(file, text) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }

export class Store {
  constructor() {
    fs.mkdirSync(ROOMS, { recursive: true });
    this.clients = new Set(); this.dirty = new Set(); this.timer = null; this.seq = 0;
    const hub = readJson(path.join(DATA, 'hub.json')) || {};
    this.state = { agents: hub.agents || {}, order: hub.order || [], rooms: {}, themes: hub.themes || null, ti: hub.ti || 0, firstRun: !hub.order };
    for (const f of fs.existsSync(ROOMS) ? fs.readdirSync(ROOMS) : []) {
      if (!f.endsWith('.json')) continue;
      const r = readJson(path.join(ROOMS, f)); if (r && r.id) this.state.rooms[r.id] = r;
    }
    this.state.order = this.state.order.filter(id => this.state.rooms[id]);
    for (const id of Object.keys(this.state.rooms)) if (!this.state.order.includes(id)) this.state.order.push(id);
  }
  // ── 存盘：攒一下再写，避免流式输出时每个字都落盘 ──
  touch(what) { this.dirty.add(what); if (!this.timer) this.timer = setTimeout(() => this.flush(), 700); }
  flush() {
    clearTimeout(this.timer); this.timer = null;
    const d = [...this.dirty]; this.dirty.clear();
    for (const w of d) {
      try {
        if (w === 'hub') {
          // 名册里只存用户能改的部分；检测结果（版本、路径、状态）每次启动重新查
          const agents = {};
          for (const [id, a] of Object.entries(this.state.agents)) agents[id] = { id, handle: a.handle, name: a.name, vendor: a.vendor, glyph: a.glyph, color: a.color, shape: a.shape, bubble: a.bubble, tone: a.tone, toneNote: a.toneNote, permOv: a.permOv, model: a.model || '', effort: a.effort || '', custom: a.custom || null, prevLook: a.prevLook || null };
          writeAtomic(path.join(DATA, 'hub.json'), JSON.stringify({ agents, order: this.state.order, themes: this.state.themes, ti: this.state.ti }, null, 1));
        } else {
          const r = this.state.rooms[w]; const file = path.join(ROOMS, w + '.json');
          if (r) writeAtomic(file, JSON.stringify(r)); else { try { fs.unlinkSync(file); } catch { /* 本来就没有 */ } }
        }
      } catch (e) { console.error('[store] 存盘失败', w, e.message); }
    }
  }
  // ── 推送 ──
  addClient(res) { this.clients.add(res); res.on('close', () => this.clients.delete(res)); }
  send(op) { op.n = ++this.seq; const line = 'data: ' + JSON.stringify(op) + '\n\n'; for (const c of this.clients) { try { c.write(line); } catch { /* 连接已断 */ } } }
  toast(text, ms) { this.send({ o: 'toast', text, ms }); }
}
