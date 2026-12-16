'use strict';
/* AgentHub 界面 · 第 1 部分：工具函数、图标、主题、头像、文字排版。*/
const $=(s,r)=>(r||document).querySelector(s);
const $$=(s,r)=>Array.from((r||document).querySelectorAll(s));
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let _uid=0; const uid=p=>(p||'x')+(++_uid);
const Q=new URLSearchParams(location.search);
function ink(hex){
  const h=String(hex||'#667085').replace('#','');
  const n=parseInt(h.length===3?h.split('').map(c=>c+c).join(''):h,16);
  const r=n>>16&255,g=n>>8&255,b=n&255;
  return (r*299+g*587+b*114)/1000>155?'#1c2330':'#ffffff';
}

// 图标来自 Feather Icons（https://feathericons.com，MIT 许可），其中几个略有改动。版权声明见 THIRD_PARTY_NOTICES.md
const IC={
  hash:'<line x1="4" y1="9" x2="20" y2="9"/><line x1="4" y1="15" x2="20" y2="15"/><line x1="10" y1="3" x2="8" y2="21"/><line x1="16" y1="3" x2="14" y2="21"/>',
  plus:'<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  send:'<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
  at:'<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94"/>',
  users:'<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  check:'<polyline points="20 6 9 17 4 12"/>',
  x:'<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  play:'<polygon points="6 3 20 12 6 21 6 3"/>',
  pause:'<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>',
  chevl:'<polyline points="15 18 9 12 15 6"/>',
  chevr:'<polyline points="9 18 15 12 9 6"/>',
  chevd:'<polyline points="6 9 12 15 18 9"/>',
  mail:'<path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/>',
  file:'<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
  image:'<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  film:'<rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="2" y1="7" x2="7" y2="7"/><line x1="2" y1="17" x2="7" y2="17"/><line x1="17" y1="17" x2="22" y2="17"/><line x1="17" y1="7" x2="22" y2="7"/>',
  sliders:'<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
  shield:'<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  terminal:'<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
  branch:'<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  columns:'<path d="M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7m0-18H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7m0-18v18"/>',
  box:'<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/>',
  bars:'<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>',
  msg:'<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>',
  repeat:'<polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
  layers:'<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  flag:'<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/>',
  award:'<circle cx="12" cy="8" r="7"/><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"/>',
  drop:'<path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>',
  lock:'<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  info:'<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
  book:'<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
  clip:'<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  folder:'<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  corner:'<polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/>',
  alert:'<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
  skip:'<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/>',
  undo:'<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>',
  edit:'<path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/>',
  panel:'<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><line x1="15" y1="3" x2="15" y2="21"/>',
  arrow:'<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>',
  more:'<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  grip:'<circle cx="9" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="18" r="1"/>',
  zap:'<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  clock:'<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  up:'<polyline points="18 15 12 9 6 15"/>',
  down:'<polyline points="6 9 12 15 18 9"/>',
  stop:'<rect x="5" y="5" width="14" height="14" rx="2"/>',
  refresh:'<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
  copy:'<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  trash:'<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>'
};
const ic=(n,c)=>'<svg class="i '+(c||'')+'" viewBox="0 0 24 24">'+(IC[n]||'')+'</svg>';

/* ── 主题：三套预设；自己调的、agent 改出来的主题会追加在后面 ── */
const FONTS={
  sans:'"Segoe UI","Microsoft YaHei UI","PingFang SC",system-ui,sans-serif',
  serif:'"Noto Serif SC","Source Han Serif SC","Songti SC","SimSun",serif',
  mono:'"Cascadia Code",Consolas,"Microsoft YaHei UI",monospace'
};
const FONTNAME={sans:'无衬线',serif:'衬线',mono:'等宽'};
const LIGHT={dark:false,bg:'#f1f4f9',panel:'#ffffff',panel2:'#f6f8fb',rail:'#e8edf5',text:'#1a2233',muted:'#667085',faint:'#98a2b3',border:'#e1e6ef',codebg:'#111827'};
const DARK={dark:true,bg:'#0e1117',panel:'#151922',panel2:'#1a1f2a',rail:'#10141b',text:'#e7eaf1',muted:'#8a93a6',faint:'#5d6678',border:'#252b38',codebg:'#0a0d13'};
const THEMES=[
  Object.assign({id:'a',name:'晴空',note:'浅色 · 平铺消息',accent:'#3667f6',ok:'#12a05a',warn:'#d98200',danger:'#e0444a',radius:12,fs:14,font:'sans',msg:'flow',density:'cozy',locked:true},LIGHT),
  Object.assign({id:'b',name:'夜航',note:'深色 · 平铺消息 · 紧凑',accent:'#8b9bff',ok:'#3ecf8e',warn:'#f0b23e',danger:'#ff6b6f',radius:10,fs:13.5,font:'sans',msg:'flow',density:'compact',locked:true},DARK),
  {id:'c',name:'奶油气泡',note:'浅色 · 气泡消息 · 大圆角',dark:false,bg:'#fbf4ee',panel:'#fffdfb',panel2:'#fdf6f0',rail:'#f6e9df',text:'#3b2f2b',muted:'#8f7a72',faint:'#bba79e',border:'#f0ddd0',codebg:'#33272a',
   accent:'#f0638a',ok:'#2fa66a',warn:'#d98200',danger:'#de4f4f',radius:20,fs:15,font:'sans',msg:'bubble',density:'cozy',locked:true}
];
const TLABEL={accent:'主色',bg:'背景',panel:'面板',panel2:'次级面板',rail:'侧栏',text:'文字',muted:'次要文字',faint:'淡色文字',border:'描边',codebg:'代码底色',ok:'成功色',warn:'提醒色',danger:'危险色',radius:'圆角',fs:'字号',font:'字体',msg:'消息样式',density:'疏密',dark:'明暗'};
function applyTheme(t){
  const r=document.documentElement.style;
  const map={bg:'--bg',panel:'--panel',panel2:'--panel2',rail:'--rail',text:'--text',muted:'--muted',faint:'--faint',border:'--border',accent:'--accent',ok:'--ok',warn:'--warn',danger:'--danger',codebg:'--codebg'};
  for(const k in map) r.setProperty(map[k],t[k]);
  r.setProperty('--accent-ink',ink(t.accent));
  r.setProperty('--radius',t.radius+'px');
  r.setProperty('--radius-sm',Math.max(4,Math.round(t.radius*.66))+'px');
  r.setProperty('--fs',t.fs+'px');
  r.setProperty('--font',FONTS[t.font]||FONTS.sans);
  document.body.dataset.msg=t.msg;
  document.body.dataset.density=t.density;
}
function themeDiff(a,b){
  const out=[];
  for(const k in TLABEL){ if(a[k]!==b[k]) out.push({k,from:a[k],to:b[k]}); }
  return out;
}
function tval(k,v){
  if(k==='radius') return v+' px'; if(k==='fs') return v+' px'; if(k==='font') return FONTNAME[v]||v;
  if(k==='msg') return v==='bubble'?'气泡':'平铺'; if(k==='density') return v==='compact'?'紧凑':'宽松'; if(k==='dark') return v?'深色':'浅色';
  return v;
}

/* ── agent 名册：数据由 Hub 检测本机后给出，这里只管显示 ── */
const A={};
const ME={id:'me',name:'你',glyph:'你',color:'#475069',shape:'round'};
const GONE={id:'',handle:'',name:'已移除的 agent',glyph:'?',color:'#98a2b3',shape:'sq',bubble:'soft',state:'none'};
const agl=()=>Object.values(A);
const ag=id=>id==='me'?ME:(A[id]||GONE);
const ready=a=>!!a&&a.state==='ready';
const STATE_TXT={login:'需要登录',none:'未安装',err:'启动失败',checking:'检查中…'};
const TONES={concise:{n:'简洁直接'},strict:{n:'严谨审稿'},lively:{n:'活泼'}};
const SWATCH=['#d2703c','#12a37f','#6d5efc','#4d6bfe','#1a9bd7','#f0638a','#e5484d','#b8860b','#0f8f8f','#374151'];
const byHandle=h=>{ h=String(h).toLowerCase(); return agl().find(a=>a.handle===h)||null; };
function av(a,cls,dot){
  a=a||GONE;
  return '<span class="av '+(a.shape==='round'?'round ':'')+(cls||'')+'" style="--ac:'+esc(a.color)+';--ai:'+ink(a.color)+'" title="'+esc(a.name)+'">'+esc(a.glyph)+(dot?'<i class="dot '+dot+'"></i>':'')+'</span>';
}
const atHTML=a=>'<span class="at" style="--ac:'+esc(a.color)+'">@'+esc(a.name)+'</span>';
const STANCE={none:{l:'不预设立场',c:'dash'},pro:{l:'正方',c:'ok'},con:{l:'反方',c:'bad'},neutral:{l:'中立',c:''},custom:{l:'自定义',c:'acc'}};
function stanceChip(s,txt){ const d=STANCE[s]||STANCE.none; return '<span class="chip '+d.c+'">'+ic('flag')+esc(s==='custom'&&txt?txt:d.l)+'</span>'; }

/* ── 文字排版（markdown 的常用部分）：段落、列表、表格、代码、引用、加粗、链接、@点名 ──
   agent 的输出一律先转义再排版，只会生成这里写死的几种标签；链接只认 http / https。 */
function inl(s){
  const keep=[];
  s=esc(s);
  s=s.replace(/`([^`\n]+)`/g,(m,c)=>{ keep.push('<code>'+c+'</code>'); return '\u0001'+(keep.length-1)+'\u0002'; });
  s=s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,(m,t,u)=>{ keep.push('<a href="'+u+'" target="_blank" rel="noopener noreferrer">'+t+'</a>'); return '\u0001'+(keep.length-1)+'\u0002'; });
  s=s.replace(/(^|[\s(（:：])(https?:\/\/[^\s<)）]+[^\s<)）.,，。;；!?！？])/g,(m,p,u)=>{ keep.push('<a href="'+u+'" target="_blank" rel="noopener noreferrer">'+u+'</a>'); return p+'\u0001'+(keep.length-1)+'\u0002'; });
  s=s.replace(/\*\*([^*\n]+)\*\*/g,'<b>$1</b>');
  s=s.replace(/(^|[^*\w])\*([^*\s][^*\n]*?)\*(?![*\w])/g,'$1<i>$2</i>');
  s=s.replace(/~~([^~\n]+)~~/g,'<s>$1</s>');
  s=s.replace(/@([a-zA-Z][a-zA-Z0-9_-]*)/g,(m,h)=>{ if(h.toLowerCase()==='all') return '<span class="at">@所有人</span>'; const a=byHandle(h); return a?atHTML(a):m; });
  return s.replace(/\u0001(\d+)\u0002/g,(m,i)=>keep[+i]);
}
function mdTable(rows){
  const cells=r=>r.replace(/^\||\|\s*$/g,'').split('|').map(c=>c.trim());
  const body=rows.filter(r=>!/^\|[\s:|-]+\|?\s*$/.test(r));
  if(!body.length) return '';
  let h='<table><tr>'+cells(body[0]).map(c=>'<th>'+inl(c)+'</th>').join('')+'</tr>';
  for(let i=1;i<body.length;i++) h+='<tr>'+cells(body[i]).map(c=>'<td>'+inl(c)+'</td>').join('')+'</tr>';
  return h+'</table>';
}
function mdBlock(s){
  const L=s.split('\n'); let h='',i=0;
  const isUl=x=>/^\s*[-*•]\s+/.test(x), isOl=x=>/^\s*\d+[.、)]\s+/.test(x), isTb=x=>/^\s*\|/.test(x), isH=x=>/^#{1,6}\s+/.test(x), blank=x=>/^\s*$/.test(x),
    isQ=x=>/^\s*>\s?/.test(x), isHr=x=>/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(x);
  const indent=x=>Math.min(3,Math.floor((/^\s*/.exec(x)[0].replace(/\t/g,'  ').length)/2));
  const list=(tag,test,strip)=>{ const r=[]; while(i<L.length&&(test(L[i])||(r.length&&/^\s{2,}\S/.test(L[i])&&!isUl(L[i])&&!isOl(L[i])))){ if(test(L[i])) r.push({d:indent(L[i]),t:L[i].replace(strip,'')}); else r[r.length-1].t+='\n'+L[i].trim(); i++; }
    return '<'+tag+'>'+r.map(x=>'<li'+(x.d?' style="margin-left:'+(x.d*18)+'px"':'')+'>'+x.t.split('\n').map(inl).join('<br>')+'</li>').join('')+'</'+tag+'>'; };
  while(i<L.length){
    if(blank(L[i])){ i++; continue; }
    if(isHr(L[i])){ h+='<hr>'; i++; continue; }
    if(isTb(L[i])){ const r=[]; while(i<L.length&&isTb(L[i])) r.push(L[i++].trim()); h+=mdTable(r); continue; }
    if(isUl(L[i])){ h+=list('ul',isUl,/^\s*[-*•]\s+/); continue; }
    if(isOl(L[i])){ const m=/^\s*(\d+)/.exec(L[i]); const html=list('ol',isOl,/^\s*\d+[.、)]\s+/); h+=(m&&+m[1]>1)?html.replace('<ol>','<ol start="'+(+m[1])+'">'):html; continue; }
    if(isH(L[i])){ h+='<h4>'+inl(L[i++].replace(/^#{1,6}\s+/,''))+'</h4>'; continue; }
    if(isQ(L[i])){ const r=[]; while(i<L.length&&isQ(L[i])) r.push(L[i++].replace(/^\s*>\s?/,'')); h+='<blockquote>'+r.map(inl).join('<br>')+'</blockquote>'; continue; }
    const r=[]; while(i<L.length&&!blank(L[i])&&!isTb(L[i])&&!isUl(L[i])&&!isOl(L[i])&&!isH(L[i])&&!isQ(L[i])&&!isHr(L[i])) r.push(L[i++]);
    h+='<p>'+r.map(inl).join('<br>')+'</p>';
  }
  return h;
}
function md(s){
  const parts=String(s||'').replace(/\r\n/g,'\n').split(/^[ \t]*```/m); let h='';
  parts.forEach((p,i)=>{
    if(i%2){ const nl=p.indexOf('\n'); const code=nl>=0?p.slice(nl+1):''; h+='<pre><code>'+esc(code.replace(/\n$/,''))+'</code></pre>'; }
    else h+=mdBlock(p);
  });
  return h;
}
