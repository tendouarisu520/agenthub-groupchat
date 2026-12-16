// 逐行对比：给「产出」面板算 +N −M，给「看改动」弹窗生成可显示的行。
// 显示行的格式：首字符 h=位置行 a=新增 d=删除 c=上下文，后面是内容。
const split = s => { const a = String(s ?? '').replace(/\r\n/g, '\n').split('\n'); if (a.length && a[a.length - 1] === '') a.pop(); return a; };

function lcsOps(a, b) {
  // 先去掉相同的头尾，中间用动态规划；太大就退化成「全删全加」
  let s = 0; while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length; while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const A = a.slice(s, ea), B = b.slice(s, eb), ops = [];
  for (let i = 0; i < s; i++) ops.push([' ', a[i]]);
  if (A.length * B.length > 4_000_000) { A.forEach(x => ops.push(['-', x])); B.forEach(x => ops.push(['+', x])); }
  else {
    const n = A.length, m = B.length, W = m + 1, t = new Uint32Array((n + 1) * W);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i * W + j] = A[i] === B[j] ? t[(i + 1) * W + j + 1] + 1 : Math.max(t[(i + 1) * W + j], t[i * W + j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) { if (A[i] === B[j]) { ops.push([' ', A[i]]); i++; j++; } else if (t[(i + 1) * W + j] >= t[i * W + j + 1]) ops.push(['-', A[i++]]); else ops.push(['+', B[j++]]); }
    while (i < n) ops.push(['-', A[i++]]); while (j < m) ops.push(['+', B[j++]]);
  }
  for (let i = ea; i < a.length; i++) ops.push([' ', a[i]]);
  return ops;
}

// 返回 { add, del, lines }；lines 最多 maxLines 行
export function diffTexts(oldText, newText, { ctx = 3, maxLines = 400 } = {}) {
  const ops = lcsOps(split(oldText), split(newText));
  let add = 0, del = 0; for (const o of ops) { if (o[0] === '+') add++; else if (o[0] === '-') del++; }
  const keep = new Uint8Array(ops.length);
  ops.forEach((o, i) => { if (o[0] !== ' ') for (let k = Math.max(0, i - ctx); k <= Math.min(ops.length - 1, i + ctx); k++) keep[k] = 1; });
  const lines = []; let oa = 1, ob = 1, gap = true;
  for (let i = 0; i < ops.length; i++) {
    const [t, s] = ops[i];
    if (keep[i]) {
      if (gap) { lines.push('h@@ 第 ' + oa + ' 行附近 @@'); gap = false; }
      lines.push((t === '+' ? 'a+' : t === '-' ? 'd-' : 'c ') + s);
    } else gap = true;
    if (t !== '+') oa++; if (t !== '-') ob++;
    if (lines.length >= maxLines) { lines.push('h…… 改动太长，后面的省略 ……'); break; }
  }
  return { add, del, lines };
}

// 解析现成的 unified diff 文本（Codex、OpenCode 会直接给）
export function parseUnified(text, { maxLines = 400 } = {}) {
  let add = 0, del = 0; const lines = [];
  for (const l of String(text || '').replace(/\r\n/g, '\n').split('\n')) {
    if (/^(diff --git|index |Index: |={10,}|--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename (from|to) )/.test(l)) continue;
    let out = null;
    if (l.startsWith('@@')) out = 'h' + l;
    else if (l.startsWith('+')) { add++; out = 'a' + l; }
    else if (l.startsWith('-')) { del++; out = 'd' + l; }
    else if (l.startsWith('\\')) continue;
    else if (l.length || lines.length) out = 'c' + (l.startsWith(' ') ? l : ' ' + l);
    if (out != null && lines.length < maxLines) lines.push(out);
  }
  while (lines.length && lines[lines.length - 1] === 'c ') lines.pop();
  return { add, del, lines };
}
export const countLines = s => split(s).length;
