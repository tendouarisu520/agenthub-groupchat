// 界面外观：Hub 这边只在「agent 来改整套主题」「agent 给自己设计形象」时用到。
// 负责把 agent 给出的东西校验干净：只收认识的字段、颜色必须是 #rrggbb、换明暗时补齐没给的颜色、保证文字看得清。
// 预设主题本身放在网页那边（web/base.js），网页第一次打开时会存一份到 Hub。
export const TKEYS = ['dark', 'bg', 'panel', 'panel2', 'rail', 'text', 'muted', 'faint', 'border', 'codebg', 'accent', 'ok', 'warn', 'danger', 'radius', 'fs', 'font', 'msg', 'density'];
export const TLABEL = { accent: '主色', bg: '背景', panel: '面板', panel2: '次级面板', rail: '侧栏', text: '文字', muted: '次要文字', faint: '淡色文字', border: '描边', codebg: '代码底色', ok: '成功色', warn: '提醒色', danger: '危险色', radius: '圆角', fs: '字号', font: '字体', msg: '消息样式', density: '疏密', dark: '明暗' };
export const LIGHT = { dark: false, bg: '#f1f4f9', panel: '#ffffff', panel2: '#f6f8fb', rail: '#e8edf5', text: '#1a2233', muted: '#667085', faint: '#98a2b3', border: '#e1e6ef', codebg: '#111827' };
export const DARK = { dark: true, bg: '#0e1117', panel: '#151922', panel2: '#1a1f2a', rail: '#10141b', text: '#e7eaf1', muted: '#8a93a6', faint: '#5d6678', border: '#252b38', codebg: '#0a0d13' };
const COLORS = ['bg', 'panel', 'panel2', 'rail', 'text', 'muted', 'faint', 'border', 'codebg', 'accent', 'ok', 'warn', 'danger'];
const SURFACE = ['bg', 'panel', 'panel2', 'rail', 'text', 'muted', 'faint', 'border', 'codebg'];
const FONTNAME = { sans: '无衬线', serif: '衬线', mono: '等宽' };

export function hex(v) {
  v = String(v ?? '').trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(v)) v = '#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3];
  return /^#[0-9a-f]{6}$/.test(v) ? v : null;
}
const lum = h => { const c = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(x => x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
export const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const bool = v => v === true || v === 1 || v === '1' || v === 'true' || v === 'dark' ? true : v === false || v === 0 || v === '0' || v === 'false' || v === 'light' ? false : null;

// 把 agent 给的改动洗干净。cur 是现在的主题。返回 { patch: 真正要改的字段, notes: 给 agent 和用户看的说明 }
export function cleanPatch(raw, cur) {
  const p = {}, notes = [], bad = [];
  raw = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  for (const k of COLORS) if (raw[k] != null && raw[k] !== '') { const h = hex(raw[k]); if (h) p[k] = h; else bad.push(k); }
  if (raw.radius != null && isFinite(+raw.radius)) p.radius = Math.max(0, Math.min(28, Math.round(+raw.radius)));
  if (raw.fs != null && isFinite(+raw.fs)) p.fs = Math.max(12, Math.min(18, Math.round(+raw.fs * 2) / 2));
  if (raw.font != null) { if (['sans', 'serif', 'mono'].includes(raw.font)) p.font = raw.font; else bad.push('font'); }
  if (raw.msg != null) { if (['flow', 'bubble'].includes(raw.msg)) p.msg = raw.msg; else bad.push('msg'); }
  if (raw.density != null) { if (['cozy', 'compact'].includes(raw.density)) p.density = raw.density; else bad.push('density'); }
  if (raw.dark != null) { const d = bool(raw.dark); if (d != null) p.dark = d; else bad.push('dark'); }
  if (bad.length) notes.push('这几项的值不认识，没有采用：' + bad.join('、') + '。');
  // 只给了背景色、没说明暗：按背景的深浅来定
  if (p.dark == null && p.bg) { const d = lum(p.bg) < 0.2; if (d !== !!cur.dark) p.dark = d; }
  // 换了明暗：没给的底色、文字色，用对应那一套默认的补齐，不然会出现深底配深字
  if (p.dark != null && p.dark !== !!cur.dark) { const base = p.dark ? DARK : LIGHT; for (const k of SURFACE) if (p[k] == null) p[k] = base[k]; }
  // 文字要看得清：和背景、面板的对比度不够的话，换成看得清的颜色
  const t = { ...cur, ...p }, fix = (k, min, pool) => {
    if (!hex(t[k]) || !hex(t.bg) || !hex(t.panel)) return;
    if (Math.min(contrast(t[k], t.bg), contrast(t[k], t.panel)) >= min) return;
    const score = c => Math.min(contrast(c, t.bg), contrast(c, t.panel));
    const pick = pool.find(c => score(c) >= min) || pool.slice().sort((a, b) => score(b) - score(a))[0];   // 先用配套的默认色，都不行再挑对比最强的
    if (pick && pick !== t[k]) { p[k] = t[k] = pick; notes.push(TLABEL[k] + '的颜色和背景太接近，看不清，已经换成 ' + pick + '。'); }
  };
  fix('text', 4.5, [LIGHT.text, DARK.text, '#000000', '#ffffff']);
  fix('muted', 2.6, [LIGHT.muted, DARK.muted, '#4b5563', '#c5cad6']);
  for (const k of Object.keys(p)) if (p[k] === cur[k]) delete p[k];
  return { patch: p, notes };
}
export function themeDiff(a, b) { const out = []; for (const k in TLABEL) if (a[k] !== b[k]) out.push({ k, from: a[k], to: b[k] }); return out; }
export function tval(k, v) {
  if (k === 'radius' || k === 'fs') return v + ' px'; if (k === 'font') return FONTNAME[v] || v;
  if (k === 'msg') return v === 'bubble' ? '气泡' : '平铺'; if (k === 'density') return v === 'compact' ? '紧凑' : '宽松'; if (k === 'dark') return v ? '深色' : '浅色';
  return v;
}
export const snap = t => { const o = {}; for (const k of TKEYS) o[k] = t[k]; return o; };

// 从 agent 的回复里取出一段 JSON：优先找 ```theme / ```look / ```json 代码块，其次找第一个大括号对
export function jsonIn(text, tag) {
  const s = String(text || '');
  const blocks = [...s.matchAll(/```[ \t]*([\w-]*)[^\n]*\n([\s\S]*?)```/g)].map(m => ({ lang: m[1].toLowerCase(), body: m[2] }));
  const cands = [...blocks.filter(b => b.lang === tag), ...blocks.filter(b => b.lang === 'json'), ...blocks.filter(b => b.lang !== tag && b.lang !== 'json')].map(b => b.body);
  const i = s.indexOf('{'), j = s.lastIndexOf('}'); if (i >= 0 && j > i) cands.push(s.slice(i, j + 1));
  for (const c of cands) { try { const o = JSON.parse(c.trim()); if (o && typeof o === 'object' && !Array.isArray(o)) return o; } catch { /* 试下一个 */ } }
  return null;
}

// agent 给自己设计的形象：洗干净。cur 是它现在的形象
export function cleanLook(raw, cur) {
  const L = {}, notes = [];
  raw = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  if (typeof raw.glyph === 'string') { const g = [...raw.glyph.trim()].filter(c => !/\s/.test(c)).slice(0, 2).join(''); if (g) L.glyph = g; }
  const c = hex(raw.color);
  if (c) { if (contrast(c, '#ffffff') >= 2.2 && contrast(c, '#0e1117') >= 1.6) L.color = c; else notes.push('它选的颜色 ' + c + ' 太浅或太深，头像上的字会看不清，所以颜色没换。'); }
  if (['sq', 'round'].includes(raw.shape)) L.shape = raw.shape;
  if (['soft', 'outline', 'solid'].includes(raw.bubble)) L.bubble = raw.bubble;
  if (['concise', 'strict', 'lively'].includes(raw.tone)) L.tone = raw.tone;
  if (typeof raw.toneNote === 'string') L.toneNote = raw.toneNote.replace(/\s+/g, ' ').trim().slice(0, 60);
  for (const k of Object.keys(L)) if (L[k] === cur[k]) delete L[k];
  const say = typeof raw.say === 'string' ? raw.say.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  return { look: L, say, notes };
}
