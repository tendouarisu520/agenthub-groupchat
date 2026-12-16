'use strict';
/* AgentHub 界面 · 第 3 部分：和 Hub 的连接、弹窗、各种操作。 */
const CID=Math.random().toString(36).slice(2);

/* ═══════════ 和 Hub 的连接 ═══════════ */
async function api(a,p){
  let res;
  try{ res=await fetch('/api/act',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({a,p:p||{}})}); }
  catch(e){ toast('连不上 Hub。启动它的那个窗口是不是被关掉了？',5200); const er=new Error('连不上 Hub'); er.shown=true; throw er; }
  let j=null; try{ j=await res.json(); }catch(e){}
  if(!res.ok||!j||!j.ok){ const msg=(j&&j.error)||('请求失败（'+res.status+'）'); toast(msg,5200); const er=new Error(msg); er.shown=true; throw er; }
  return j;
}
const go=p=>{ if(p&&p.catch) p.catch(e=>{ if(!(e&&e.shown)){ console.error(e); toast('出错了：'+((e&&e.message)||e)); } }); };

function setOnline(on){
  st.online=on; const c=$('#conn'); if(!c) return;
  c.hidden=on; if(!on) c.textContent='和 Hub 的连接断了，正在重连…如果你关掉了启动它的那个窗口，请重新双击「启动 AgentHub.cmd」。';
}
function install(s){
  const old={}; Object.keys(R).forEach(id=>{ old[id]=R[id].unread||0; delete R[id]; });
  Object.keys(A).forEach(k=>delete A[k]); Object.assign(A,s.agents||{});
  ORDER=(s.order||[]).slice();
  ORDER.forEach(id=>{ const r=s.rooms[id]; r.unread=old[id]||0; r.busy=r.busy||{}; recount(r); R[id]=r; });
  st.feat=s.features||{}; st.env=s.env||{};
  if(s.themes&&s.themes.length&&!st.loaded){ st.themes=s.themes.map(t=>Object.assign({hist:[],last:null},t)); st.ti=Math.max(0,Math.min(s.ti||0,st.themes.length-1)); }
  else if(!st.loaded&&!(s.themes&&s.themes.length)) setTimeout(saveThemes,0);   // Hub 那边还没有主题数据（第一次打开）：把预设存过去，agent 才有东西可改
  if(!st.loaded){
    let saved={}; try{ saved=JSON.parse(localStorage.getItem('agenthub.ui')||'{}')||{}; }catch(e){}
    if(saved.roomId&&R[saved.roomId]) st.roomId=saved.roomId;
    if(saved.tab&&PANES[saved.tab]) st.tab=saved.tab;
    st.showOff=!!saved.showOff;
    const q=Q.get('theme'); if(q){ const i=st.themes.findIndex(t=>t.id===q); if(i>=0) st.ti=i; }
  }
  if(!R[st.roomId]) st.roomId=ORDER[0]||null;
  st.loaded=true;
  if(cur()) cur().unread=0;
  renderAll();
  if(st.dlg) redraw();
}
let loadTok=0, loading=false, queue=[];
async function resync(){
  const tok=++loadTok; loading=true; queue=[];
  try{
    const res=await fetch('/api/state');
    if(res.status===403){ $('#stream').innerHTML='<div class="boot"><b>请从启动脚本打开这个页面。</b><br>双击 <code>启动 AgentHub.cmd</code>，它会打开带通行口令的正确链接。</div>'; return; }
    const s=await res.json(); if(tok!==loadTok) return;
    install(s);
    const q=queue; queue=[]; loading=false;
    q.forEach(op=>{ if(!op.n||op.n>s.seq) safeApply(op); });
  }catch(e){ console.error(e); if(tok===loadTok) setTimeout(()=>{ if(tok===loadTok) resync(); },1500); }
  finally{ if(tok===loadTok) loading=false; }
}
function safeApply(op){ try{ apply(op); }catch(e){ console.error('处理推送出错',op,e); } }
function connect(){
  const es=new EventSource('/api/events');
  es.onopen=()=>setOnline(true);
  es.onerror=()=>setOnline(false);
  es.onmessage=e=>{ let op; try{ op=JSON.parse(e.data); }catch(_){ return; }
    if(op.o==='hello'){ setOnline(true); resync(); return; }
    if(loading||!st.loaded){ queue.push(op); return; }
    safeApply(op); };
}
/* 流式文字：同一条消息的多次增量合并成一次重画 */
const dirtyBody=new Set(), dirtyCol=new Map(); let bodyT=null;
function bodySoon(){ if(!bodyT) bodyT=setTimeout(flushBody,70); }
function flushBody(){
  bodyT=null; const r=cur(); if(!r){ dirtyBody.clear(); dirtyCol.clear(); return; }
  const s=$('#stream'), stick=nearBottom(s);
  dirtyBody.forEach(id=>{ const m=findMsg(r,id); if(!m) return; const el=document.getElementById(id); const bd=el&&el.querySelector('.bd'); if(bd) bd.innerHTML=md(m.text); else if(el) el.outerHTML=msgHTML(m,r); });
  dirtyCol.forEach((set,id)=>{ const m=findMsg(r,id), el=document.getElementById(id), x=m&&m.ex&&m.ex[0]; if(!el||!x||!x.cols) return; set.forEach(ci=>{ const ct=el.querySelector('.ct[data-col="'+ci+'"]'); if(ct&&x.cols[ci]) ct.innerHTML=md(x.cols[ci].text); }); });
  dirtyBody.clear(); dirtyCol.clear(); if(stick) toBottom(s);
}
const TABOF={copies:'outs',members:'members',hier:'members',lead:'members',perm:'members',dir:'members',iso:'members',fallback:'members',disc:'members',tasks:'tasks',files:'outs',outs:'outs',docs:'outs',notes:'mail',mails:'mail',claims:'mail',cost:'cost',costx:'cost',budget:'cost'};
function roomChanged(r,keys){
  later('left'); if(r.id!==st.roomId) return;
  if(keys.some(k=>['name','dir','iso','lead','members','color','icon'].indexOf(k)>=0)) later('head');
  if(keys.some(k=>['lead','fallback','members','disc'].indexOf(k)>=0)) later('modes');
  const tabs=new Set(keys.map(k=>TABOF[k]).filter(Boolean));
  if(tabs.has(st.tab)&&st.rp) later('right');
  tabs.forEach(t=>{ if((t!==st.tab||!st.rp)&&t!=='members'&&t!=='cost'){ st.dots[t]=true; later('tabs'); } });
  if(keys.indexOf('outs')>=0||keys.indexOf('docs')>=0||keys.indexOf('ups')>=0) later('stream');
  if(st.dlg&&st.dlg.kind==='kanban'&&keys.indexOf('tasks')>=0) redraw();
  if(st.dlg&&st.dlg.kind==='agent'&&(keys.indexOf('hier')>=0||keys.indexOf('members')>=0)) redraw();
}
function apply(op){
  const r=op.r?R[op.r]:null;
  switch(op.o){
  case 'push': {
    if(!r) return; r.msgs.push(op.m); if((op.m.ex||[]).some(x=>x.pending)) recount(r);
    if(r.id===st.roomId){ const s=$('#stream'); const stick=nearBottom(s)||op.m.from==='me'; s.insertAdjacentHTML('beforeend',msgHTML(op.m,r)); if(stick) toBottom(s); }
    else if(op.m.t!=='day') r.unread=(r.unread||0)+1;
    later('left'); if(st.tab==='members'&&(op.m.ex||[]).some(x=>x.pending)) later('right');
    break; }
  case 'patch': {
    if(!r) return; const i=r.msgs.findIndex(m=>m.id===op.m.id); if(i<0) return; r.msgs[i]=op.m; recount(r); dirtyBody.delete(op.m.id); dirtyCol.delete(op.m.id);
    if(r.id===st.roomId){ const el=document.getElementById(op.m.id); if(el){ const s=$('#stream'), stick=nearBottom(s); const inp=el.querySelector('input[data-askfree]'); const v=inp?inp.value:'', foc=inp&&document.activeElement===inp;
      el.outerHTML=msgHTML(op.m,r); if(v||foc){ const n=document.getElementById(op.m.id), ni=n&&n.querySelector('input[data-askfree]'); if(ni){ ni.value=v; if(foc) ni.focus(); } } if(stick) toBottom(s); } }
    later('left'); if(st.tab==='members') later('right'); later('modes');
    break; }
  case 'del': { if(!r) return; const i=r.msgs.findIndex(m=>m.id===op.id); if(i<0) return; r.msgs.splice(i,1); recount(r); dirtyBody.delete(op.id);
    if(r.id===st.roomId){ const el=document.getElementById(op.id); if(el) el.remove(); } later('left'); break; }
  case 'delta': { if(!r) return; const m=findMsg(r,op.id); if(!m) return; m.text=(m.text||'')+op.d; if(r.id===st.roomId){ dirtyBody.add(op.id); bodySoon(); } break; }
  case 'col': { if(!r) return; const m=findMsg(r,op.id), x=m&&m.ex&&m.ex[0], c=x&&x.cols&&x.cols[op.ci]; if(!c) return; c.text+=op.d;
    if(r.id===st.roomId){ if(!dirtyCol.has(op.id)) dirtyCol.set(op.id,new Set()); dirtyCol.get(op.id).add(op.ci); bodySoon(); } break; }
  case 'room': if(!r) return; Object.assign(r,op.p); roomChanged(r,Object.keys(op.p)); break;
  case 'busy': if(!r) return; if(op.l) r.busy[op.a]=op.l; else delete r.busy[op.a]; later('left'); if(r.id===st.roomId){ later('typing'); if(st.tab==='members'||(st.tab==='outs'&&r.iso==='copy')) later('right'); } break;
  case 'agents': Object.keys(A).forEach(k=>delete A[k]); Object.assign(A,op.a); later('all'); if(st.dlg) redraw(); break;
  case 'env': Object.assign(st.env,op.p); later('left'); if(st.dlg&&st.dlg.kind==='addagent') redraw(); break;
  case 'agent': { const a=A[op.id]; if(!a) return; Object.assign(a,op.p); const keys=Object.keys(op.p);
    if(keys.some(k=>['glyph','color','shape','bubble','state','name'].indexOf(k)>=0)) later('all'); else { later('left'); if(st.tab==='members'||st.tab==='cost') later('right'); }
    if(st.dlg&&(st.dlg.kind==='addagent'||(st.dlg.kind==='agent'&&st.dlg.id===op.id&&keys.some(k=>['state','models','ver','found','model','prevLook','loginCmd','efforts','effort','effortDef','effortKnown','effortSoft'].indexOf(k)>=0)))) redraw();
    break; }
  case 'newroom': { const nr=op.room; nr.unread=0; nr.busy=nr.busy||{}; recount(nr); R[nr.id]=nr; ORDER=op.order.slice(); if(st.want===nr.id){ st.want=null; switchRoom(nr.id); } else later('left'); break; }
  case 'delroom': { delete R[op.r]; ORDER=op.order.slice(); if(st.roomId===op.r){ if(st.dlg) closeLayer(); st.roomId=null; switchRoom(ORDER[0]); } else later('left'); break; }
  case 'hub': if(op.by===CID) return; if(op.themes&&op.themes.length){
      const old={}; if(op.patch) st.themes.forEach(t=>{ old[t.id]=t; });   // agent 改的：本机攒着的撤销记录要留着，再记上这一步
      st.themes=op.themes.map(t=>Object.assign({hist:(old[t.id]&&old[t.id].hist)||[],last:null},t)); st.ti=Math.max(0,Math.min(op.ti||0,st.themes.length-1));
      if(op.patch){ const t=st.themes.find(x=>x.id===op.patch.id); if(t){ t.hist.push(op.patch.before); t.last=op.patch.last; } }
      applyTheme(theme()); if(st.dlg&&st.dlg.kind==='theme') redraw();
    } break;
  case 'toast': toast(op.text,op.ms); break;
  }
}

/* ═══════════ 弹窗、抽屉、菜单 ═══════════ */
const field=(label,html)=>'<div class="field"><label>'+label+'</label>'+html+'</div>';
const DLG={};
function closeLayer(){ $('#layer').innerHTML=''; st.dlg=null; document.body.classList.remove('drw'); }
function closeMenu(){ $('#menuLayer').innerHTML=''; }
function modal(title,body,foot,o){
  o=o||{}; document.body.classList.remove('drw');
  $('#layer').innerHTML='<div class="mask" data-act="maskClose"><div class="modal '+(o.wide?'wide':'')+'"><div class="mh">'+(o.icon?ic(o.icon):'')+'<span>'+esc(title)+'</span><span class="sp"></span><button class="ib" data-act="closeLayer" title="关闭（Esc）">'+ic('x')+'</button></div><div class="mb" id="mb">'+body+'</div>'+(foot?'<div class="mf">'+foot+'</div>':'')+'</div></div>';
}
function drawer(title,body,foot,o){
  o=o||{}; document.body.classList.add('drw');
  $('#layer').innerHTML='<div class="drawer"><div class="mh">'+(o.icon?ic(o.icon):'')+'<span>'+esc(title)+'</span><span class="sp"></span><button class="ib" data-act="closeLayer" title="关闭（Esc）">'+ic('x')+'</button></div><div class="mb" id="mb" style="flex:1">'+body+'</div>'+(foot?'<div class="mf">'+foot+'</div>':'')+'</div>';
}
function openMenu(anchor,html){
  const L=$('#menuLayer'); L.innerHTML='<div class="menu">'+html+'</div>';
  const m=L.firstChild, r=anchor.getBoundingClientRect();
  let x=Math.min(r.left,innerWidth-m.offsetWidth-8), y=r.bottom+4;
  if(y+m.offsetHeight>innerHeight-8) y=Math.max(8,r.top-m.offsetHeight-4);
  m.style.left=Math.max(8,x)+'px'; m.style.top=y+'px';
}
// 重画当前弹窗，保住滚动位置和正在输入的那个框
function redraw(){
  if(!st.dlg||!DLG[st.dlg.kind]) return;
  const b=$('#mb'); const top=b?b.scrollTop:0; const ae=document.activeElement;
  const keep=(ae&&ae.dataset&&$('#layer').contains(ae)&&(ae.dataset.k||ae.dataset.inp||ae.id))?{sel:ae.id?'#'+ae.id:(ae.dataset.inp?'[data-inp="'+ae.dataset.inp+'"]'+(ae.dataset.k?'[data-k="'+ae.dataset.k+'"]':''):null),s:ae.selectionStart}:null;
  DLG[st.dlg.kind]();
  const n=$('#mb'); if(n) n.scrollTop=top;
  if(keep&&keep.sel){ const el=$('#layer '+keep.sel); if(el){ el.focus(); try{ el.setSelectionRange(keep.s,keep.s); }catch(e){} } }
}
function clearInp(){ const ta=$('#inp'); if(ta){ ta.value=''; autoGrow(ta); } if(st.roomId){ st.drafts[st.roomId]=''; st.atts[st.roomId]=[]; renderAtts(); } st.pop=null; const p=$('#atpop'); if(p) p.hidden=true; st.mode='chat'; renderModes(); }
function fillInp(text){ if($('#layer').firstChild) closeLayer(); const ta=$('#inp'); if(!ta) return; ta.value=(ta.value&&!/\s$/.test(ta.value)?ta.value+' ':ta.value)+text; ta.focus(); autoGrow(ta); addrHint(); }
function findEx(el){ const r=cur(); const m=r&&findMsg(r,el.dataset.m); return (m&&m.ex&&m.ex[+el.dataset.i])?{r,m,x:m.ex[+el.dataset.i]}:null; }
const exArg=el=>({r:st.roomId,m:el.dataset.m,i:+el.dataset.i});

/* ── 外观：整套主题（改动立刻生效，并存到 Hub 里，下次打开还在） ── */
const TKEYS=['dark','bg','panel','panel2','rail','text','muted','faint','border','codebg','accent','ok','warn','danger','radius','fs','font','msg','density'];
const snap=t=>{ const o={}; TKEYS.forEach(k=>{ o[k]=t[k]; }); return o; };
let themeT=null;
function saveThemes(){ clearTimeout(themeT); themeT=setTimeout(()=>{ go(api('themes',{themes:st.themes.map(t=>{ const o=Object.assign({},t); delete o.hist; delete o.last; return o; }),ti:st.ti,by:CID})); },500); }
function setTheme(i){
  const n=st.themes.length; st.ti=((i%n)+n)%n; applyTheme(theme()); saveThemes();
  if(st.dlg&&st.dlg.kind==='theme') redraw();
}
function editable(){
  let t=theme();
  if(t.locked){ const c=Object.assign({},t,{id:uid('th')+Date.now().toString(36),name:t.name+' · 改',note:'还没保存的修改',locked:false,tmp:true,hist:[],last:null,from:t.name}); st.themes.push(c); st.ti=st.themes.length-1; t=c; }
  if(!t.hist) t.hist=[];
  return t;
}
function themeChange(p,who){
  const c0=theme(); if(!Object.keys(p).some(k=>c0[k]!==p[k])) return [];
  const t=editable(), before=snap(t); Object.assign(t,p);
  const diff=themeDiff(before,t); t.hist.push(before); t.last={who:who||null,diff};
  applyTheme(t); saveThemes(); return diff;
}
function themeDrop(){ const t=theme(); if(t.locked) return; st.themes.splice(st.ti,1); const b=st.themes.findIndex(x=>x.name===t.from); st.ti=b>=0?b:0; applyTheme(theme()); saveThemes(); }
function themeUndo(){
  const t=theme(); if(!t.hist||!t.hist.length) return false;
  Object.assign(t,t.hist.pop()); t.last=null;
  if(t.tmp&&!t.hist.length) themeDrop(); else { applyTheme(t); saveThemes(); }
  return true;
}
// 让 agent 按一句话来改整套外观：改动由 Hub 落到当前主题上，再推回来（所以这里不用自己改）
async function flushThemes(){ clearTimeout(themeT); themeT=null; await api('themes',{themes:st.themes.map(t=>{ const o=Object.assign({},t); delete o.hist; delete o.last; return o; }),ti:st.ti,by:CID}); }
const usedTxt=u=>{ const n=u?(u.in||0)+(u.out||0):0; return n?'这次用了约 '+(n>=1000?(n/1000).toFixed(1)+'k':n)+' tokens。':''; };
async function themeByAgent(aid,text){
  const d=(st.dlg&&st.dlg.kind==='theme')?st.dlg:null;
  if(d){ d.busy=true; d.note=''; redraw(); }
  try{
    await flushThemes();
    const res=await api('themeAsk',{agent:aid,text,r:st.roomId});
    if(d){ if(res.diff&&res.diff.length) d.text=''; d.note=[res.note||'',usedTxt(res.used)].filter(Boolean).join(' '); }
  }catch(e){ if(d) d.note=e.message||String(e); else throw e; }
  finally{ if(d){ d.busy=false; if(st.dlg===d) redraw(); } }
}
// 让 agent 给自己设计形象
async function selfDesign(id){
  const a=A[id]; if(!a||!ready(a)){ toast('它还没接入，没法自己设计'); return; }
  const mine=()=>st.dlg&&st.dlg.kind==='agent'&&st.dlg.id===id;
  if(mine()){ st.dlg.busy=true; redraw(); }
  try{
    clearTimeout(lookT);
    const res=await api('agSelf',{id,r:st.roomId});
    toast(res.changed?(a.name+' 换好了。'+(res.note?res.note+' ':'')+'不喜欢可以点「撤销」'):(res.note||'没有改动'),5200);
  }catch(e){ toast(e.message||String(e),5200); }
  finally{ if(mine()){ st.dlg.busy=false; redraw(); } }
}
function themeSave(name){ const t=theme(); if(t.locked) return; t.tmp=false; t.name=name||((t.from||'我的')+' 改'); t.note='自己存的主题'; saveThemes(); }
const QUICK=['改成粉蓝配色，圆角大一点，消息用气泡','深色，紧凑一点','薄荷绿，平铺不要气泡','书卷气，用衬线字体','极客终端风','暖橙色，大字'];
const ACCENTS=['#3667f6','#7c5cff','#f0638a','#f2792b','#17a673','#0fa9a0','#e5484d','#d4a72c','#374151'];
function chgRow(x){
  const v=q=>(typeof q==='string'&&q[0]==='#')?'<i style="background:'+esc(q)+'"></i><code>'+esc(q)+'</code>':'<b>'+esc(tval(x.k,q))+'</b>';
  return '<div class="chg"><span style="width:60px;color:var(--muted);flex:none">'+TLABEL[x.k]+'</span>'+v(x.from)+ic('arrow')+v(x.to)+'</div>';
}
function dlgTheme(){
  if(!(st.dlg&&st.dlg.kind==='theme')) st.dlg={kind:'theme',agent:null,text:'',busy:false,note:''};
  const d=st.dlg, t=theme(), ags=agl().filter(ready);
  if(!A[d.agent]||!ready(A[d.agent])) d.agent=ags.length?ags[0].id:null;
  const seg=(k,opts)=>'<div class="seg">'+opts.map(o=>'<button class="'+(t[k]===o[0]?'on':'')+'" data-act="thSet" data-k="'+k+'" data-v="'+o[0]+'">'+o[1]+'</button>').join('')+'</div>';
  let h='';
  if(st.feat.themeAgent){
    h+='<div class="field"><label>让 agent 来改：一句话说出你想要的样子</label>'
      +'<div class="seg" style="margin-bottom:8px;flex-wrap:wrap">'+ags.map(a=>'<button class="'+(d.agent===a.id?'on':'')+'" data-act="dlgSet" data-k="agent" data-v="'+esc(a.id)+'">'+esc(a.name)+'</button>').join('')+'</div>'
      +'<textarea class="inp" id="thText" data-inp="dlg" data-k="text" placeholder="比如：改成粉蓝配色，圆角大一点，消息用气泡">'+esc(d.text)+'</textarea>'
      +'<div class="quick" style="margin:8px 0">'+QUICK.map((q,i)=>'<span class="chip" data-act="thQuick" data-i="'+i+'">'+esc(q)+'</span>').join('')+'</div>'
      +'<button class="btn pri" data-act="thGo" '+(d.busy||!d.agent?'disabled':'')+'>'+ic('drop')+(d.busy?esc(ag(d.agent).name)+' 正在改…':'让它改')+'</button></div>';
  } else h+='<div class="note" style="margin-bottom:14px">「一句话让 agent 来改整套风格」在第三期开放。现在可以用下面的开关自己调，或者选一套现成的。</div>';
  if(d.note) h+='<div class="note" style="margin-bottom:14px;color:var(--warn)">'+esc(d.note)+'</div>';
  if(t.last) h+='<div class="note" style="margin-bottom:14px"><b style="color:var(--text)">'+(t.last.who?esc(ag(t.last.who).name)+' 刚才改了这些':'刚才改了这些')+'</b>'+t.last.diff.map(chgRow).join('')+'<div style="margin-top:8px"><button class="btn sm" data-act="thUndo">'+ic('undo')+'撤销这次修改</button></div></div>';
  else if(t.hist&&t.hist.length) h+='<div style="margin-bottom:14px"><button class="btn sm" data-act="thUndo">'+ic('undo')+'再撤销一步（还有 '+t.hist.length+' 步）</button></div>';
  if(!t.locked) h+='<div class="field"><label>'+(t.tmp?'满意的话，存成主题':'这是你存的主题')+'</label><div style="display:flex;gap:8px"><input class="inp" id="thName" placeholder="起个名字，比如：粉蓝气泡" value="'+(t.tmp?'':esc(t.name))+'"><button class="btn pri" data-act="thSave">'+(t.tmp?'保存':'改名')+'</button>'+(t.tmp?'<button class="btn" data-act="thDrop">丢弃</button>':'')+'</div></div>';
  h+='<div class="field"><label>自己动手微调</label>'
    +'<div class="sws" style="margin-bottom:10px">'+ACCENTS.map(c=>'<button class="sw '+(t.accent===c?'on':'')+'" style="--c:'+c+'" data-act="thSet" data-k="accent" data-v="'+c+'" title="主色 '+c+'"></button>').join('')+'<input type="color" value="'+esc(t.accent)+'" data-chg="thAccent" title="自选主色" style="width:30px;height:28px;padding:0;border:0;background:none"></div>'
    +'<div style="display:flex;gap:8px;flex-wrap:wrap">'
    +'<div class="seg"><button class="'+(t.dark?'':'on')+'" data-act="thSet" data-k="dark" data-v="0">浅色</button><button class="'+(t.dark?'on':'')+'" data-act="thSet" data-k="dark" data-v="1">深色</button></div>'
    +seg('msg',[['flow','平铺'],['bubble','气泡']])+seg('density',[['cozy','宽松'],['compact','紧凑']])
    +seg('radius',[[5,'方'],[12,'适中'],[22,'圆']])+seg('font',[['sans','无衬线'],['serif','衬线'],['mono','等宽']])+seg('fs',[[13,'小字'],[14,'中'],[15.5,'大字']])
    +'</div></div>';
  h+='<div class="field"><label>已有的风格（键盘 ← → 也能切）</label><div class="optl">'+st.themes.map((x,i)=>'<div class="opt '+(i===st.ti?'on':'')+'" data-act="thPick" data-i="'+i+'"><span style="display:flex;gap:3px;padding-top:3px">'+[x.bg,x.panel,x.accent].map(c=>'<i style="width:14px;height:14px;border-radius:4px;background:'+esc(c)+';border:1px solid var(--border);display:block"></i>').join('')+'</span><div style="flex:1;min-width:0"><b>'+esc(x.name)+(x.tmp?'（未保存）':'')+'</b><small>'+esc(x.note||'')+'</small></div>'+(x.locked?'<span class="chip">预设</span>':'<button class="ib sm" data-act="thDel" data-i="'+i+'" title="删除">'+ic('x')+'</button>')+'</div>').join('')+'</div></div>';
  drawer('改风格',h,'<span class="hint">改动立刻生效。预设不会被改，改的是它的副本</span><span class="sp"></span><button class="btn pri" data-act="closeLayer">完成</button>',{icon:'drop'});
}
DLG.theme=dlgTheme;

/* ── 外观：单个 agent 的形象、口吻、模型 ── */
const BUB={soft:'柔和',outline:'描边',solid:'实心'};
function agPrev(a){
  const sample={concise:'结论先说：可以做，今天能给第一版。',strict:'先说依据：我对照了三处实现。结论是可以做，但有一个前提要先确认。',lively:'收到，马上办！今天就能给你第一版。'}[a.tone]||'';
  return '<div class="m b-'+esc(a.bubble)+'" style="--ac:'+esc(a.color)+';--ai:'+ink(a.color)+'">'+av(a,'')+'<div class="main"><div class="hd"><span class="who">'+esc(a.name)+'</span><span class="tm">14:30</span></div><div class="bd"><p>'+esc(sample)+'</p></div></div></div>';
}
let lookT=null;
function lookSave(a){ clearTimeout(lookT); lookT=setTimeout(()=>{ go(api('agLook',{id:a.id,look:{glyph:a.glyph,color:a.color,shape:a.shape,bubble:a.bubble,tone:a.tone,toneNote:a.toneNote,permOv:a.permOv}})); },350); }
function lookLive(a){ lookAll(); const p=$('#agprev'); if(p) p.innerHTML=agPrev(a); const b=$('#agbig'); if(b) b.innerHTML=av(a,'s64'); lookSave(a); }
function dlgAgent(id){
  if(id){ st.dlg={kind:'agent',id,busy:false}; const a0=A[id]; if(a0&&ready(a0)&&!a0.models) api('agModels',{id}).catch(()=>{ if(st.dlg&&st.dlg.kind==='agent'&&st.dlg.id===id){ st.dlg.noModels=true; redraw(); } }); }
  const d=st.dlg, a=A[d.id]; if(!a){ closeLayer(); return; }
  const r=cur(), inRoom=r.members.includes(a.id), ok=ready(a);
  const seg=(k,opts)=>'<div class="seg">'+opts.map(o=>'<button class="'+(a[k]===o[0]?'on':'')+'" data-act="agSet" data-k="'+k+'" data-v="'+o[0]+'">'+o[1]+'</button>').join('')+'</div>';
  let h='<div class="agcard"><span id="agbig">'+av(a,'s64')+'</span><div><h3>'+esc(a.name)+'</h3><small>'+esc(a.vendor||'')+' · @'+esc(a.handle)+'</small><div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap"><span class="chip '+(ok?'ok':'warn')+'">'+(ok?'可以调起':esc(STATE_TXT[a.state]||'未安装'))+'</span>'+(a.ver?'<span class="chip">版本 '+esc(a.ver)+'</span>':'')+'</div></div></div>';
  h+='<div class="prev" id="agprev">'+agPrev(a)+'</div>';
  h+=field('头像上的字（最多两个字）','<input class="inp" style="width:110px" maxlength="2" value="'+esc(a.glyph)+'" data-inp="agGlyph">');
  h+=field('颜色','<div class="sws">'+SWATCH.map(c=>'<button class="sw '+(a.color===c?'on':'')+'" style="--c:'+c+'" data-act="agSet" data-k="color" data-v="'+c+'" title="'+c+'"></button>').join('')+'<input type="color" value="'+esc(a.color)+'" data-inp="agColor" title="自选颜色" style="width:30px;height:28px;padding:0;border:0;background:none"></div>');
  h+=field('头像形状',seg('shape',[['sq','方'],['round','圆']]));
  h+=field('消息样式',seg('bubble',[['soft','柔和'],['outline','描边'],['solid','实心']]));
  h+=field('说话口吻（会写进给它的说明里）',seg('tone',[['concise','简洁直接'],['strict','严谨审稿'],['lively','活泼']])+'<input class="inp" style="margin-top:8px" placeholder="补充口吻要求，比如：少用术语" value="'+esc(a.toneNote)+'" data-inp="agTone">');
  h+=field('放行策略','<select class="inp" data-chg="agPerm">'+[['room','跟随房间设置'],['ask',PERM.ask],['edit',PERM.edit],['all',PERM.all]].map(o=>'<option value="'+o[0]+'" '+(a.permOv===o[0]?'selected':'')+'>'+o[1]+'</option>').join('')+'</select>'
    +(a.caps&&a.caps.asksEdit===false?'<div class="note" style="margin-top:8px;color:var(--warn)">'+esc(a.name)+' 改工作目录里的文件时不会事先询问（它自己的设计，Hub 拦不住），所以「改文件先问」对它不起作用；跑命令仍然会问。</div>':''));
  if(ok){
    const ms=a.models||[], cur0=a.model||'';
    const opts='<option value="">跟随它自己的默认设置</option>'+ms.map(m=>'<option value="'+esc(m.id)+'" '+(m.id===cur0?'selected':'')+'>'+esc(m.name||m.id)+'</option>').join('')+((cur0&&!ms.some(m=>m.id===cur0))?'<option value="'+esc(cur0)+'" selected>'+esc(cur0)+'</option>':'');
    h+=field('用哪个模型','<select class="inp" data-chg="agModel">'+opts+'</select>'+(!a.models&&!d.noModels?'<div class="empty">正在向它要可选的模型列表…</div>':'')+(d.noModels&&!a.models?'<div class="empty">没能拿到模型列表，先按现在的设置用。</div>':'')+(a.modelNote&&cur0?'<div class="note" style="margin-top:8px">'+esc(a.modelNote)+'</div>':''));
    const es=a.efforts||[], e0=a.effort||'';
    if(es.length||e0){
      const nm=v=>{ const x=es.find(y=>y.id===v); return x?(x.name||x.id):v; };
      const eopts='<option value="">跟随它自己的默认设置'+(a.effortDef?'（现在是 '+esc(nm(a.effortDef))+'）':'')+'</option>'+es.map(x=>'<option value="'+esc(x.id)+'" '+(x.id===e0?'selected':'')+'>'+esc(x.name||x.id)+'</option>').join('')+((e0&&!es.some(x=>x.id===e0))?'<option value="'+esc(e0)+'" selected>'+esc(e0)+'</option>':'');
      h+=field('思考强度','<select class="inp" data-chg="agEffort">'+eopts+'</select><div class="note" style="margin-top:8px">有哪几档是 '+esc(a.name)+' 自己报的，换了模型可能不一样。档位越高想得越久，也越费额度。'+(a.effortSoft&&!cur0?'<br>上面没选定模型时，每条新会话用哪个模型由 '+esc(a.name)+' 自己挑，这里列的是它最近一次挑的那个模型的档位；碰上没有这一档的模型，会在房间里说一声。想固定下来，先在上面选定一个模型。':'')+'</div>');
    } else if(a.effortKnown){
      h+=field('思考强度','<div class="note" data-noeffort="1">'+esc(a.name)+' 现在用的这个模型没有可调的思考强度（档位是它自己报的）。换一个模型可能就有。</div>');
    }
  }
  if(inRoom&&st.feat.deleg){
    const p0=r.hier[a.id]||'', kids=r.members.filter(x=>r.hier[x]===a.id);
    h+=field('在「'+esc(r.name)+'」里，它是谁的子代理','<select class="inp" data-chg="agParent"><option value="">不隶属于谁（顶层）</option>'+r.members.filter(x=>x!==a.id).map(x=>{ const bad=isUnder(r,x,a.id); return '<option value="'+esc(x)+'" '+(p0===x?'selected':'')+(bad?' disabled':'')+'>'+esc(ag(x).name)+(bad?'（是它的下级，不能反过来）':'')+'</option>'; }).join('')+'</select>'
      +'<div class="note" style="margin-top:8px">'+(kids.length?'它自己的子代理：'+kids.map(x=>esc(ag(x).name)).join('、')+'。':'')+'上级干活时可以把子任务交给子代理，子代理做完把结果交回上级。只对这个房间有效；整个编组在右侧面板的「编组」里。</div>');
  }
  h+=field('接入信息（只读）','<div class="note"><div class="kv"><span>本机情况</span><span style="overflow-wrap:anywhere">'+esc(a.found||'')+'</span><span>接入方式</span><span style="overflow-wrap:anywhere">'+esc(a.link||'')+'</span></div>'
    +(a.state==='login'?'<div style="margin-top:8px;color:var(--warn)">它还没登录。请你自己在终端里运行下面这条命令，用你的账号登录，然后点「重新检测」：<br><code>'+esc(a.loginCmd||'')+'</code></div><div style="margin-top:8px"><button class="btn sm" data-act="redetect">'+ic('refresh')+'重新检测</button></div>':'')+'</div>');
  const foot=(st.feat.selfLook?'<button class="btn" data-act="agSelf" '+(ok&&!d.busy?'':'disabled')+'>'+ic('zap')+(d.busy?'它正在设计…':'让它自己设计')+'</button>':'')+(a.prevLook?'<button class="btn ghost" data-act="agUndo">'+ic('undo')+'撤销</button>':'')
    +(a.custom?'<button class="btn ghost bad" data-act="agDel" data-id="'+esc(a.id)+'">'+ic('trash')+(d.del?'再点一次确认删除':'从名册删除')+'</button>':'')+'<span class="sp"></span>'
    +(ok?(inRoom?'<button class="btn" data-act="mention" data-id="'+esc(a.id)+'">'+ic('at')+'@它</button>':'<button class="btn pri" data-act="inviteDo" data-id="'+esc(a.id)+'">'+ic('plus')+'邀请进房间</button>'):'');
  drawer('agent 形象',h,foot,{icon:'edit'});
}
DLG.agent=()=>dlgAgent();

/* ── 房间 ── */
function isoField(d,sg){
  const copyOff=!st.feat.iso;
  return '<div class="optl"><div class="opt '+(d.iso==='shared'?'on':'')+'" data-act="dlgSet" data-k="iso" data-v="shared"><div><b>共享目录'+(st.feat.mail?' + 文件认领':'')+'</b><small>大家改同一份文件'+(st.feat.mail?'。改之前先认领，别人看到就绕开':'')+'。不依赖 git，适合带大资源的项目。</small></div></div>'
    +'<div class="opt '+(d.iso==='copy'?'on':'')+'" '+(copyOff?'style="opacity:.5;cursor:default"':'data-act="dlgSet" data-k="iso" data-v="copy"')+'><div><b>每个 agent 一份独立副本</b><small>'+(copyOff?'下一期开放。':'')+'各改各的，改完由你决定合并还是丢弃。要求是 git 项目，会多占磁盘。</small></div></div></div>';
}
const dirField=d=>'<div class="dirrow"><input class="inp" style="font-family:var(--mono)" value="'+esc(d.dir)+'" data-inp="dlg" data-k="dir" placeholder="完整路径，比如 D:\\Projects\\demo"><button class="btn" data-act="pickDir">'+ic('folder')+'浏览…</button></div>';
function dlgRoom(){
  const r=cur();
  if(!(st.dlg&&st.dlg.kind==='room')) st.dlg={kind:'room',name:r.name,dir:r.dir,iso:r.iso,perm:r.perm,fallback:r.fallback,lead:r.lead||''};
  const d=st.dlg;
  const opt=(k,v,t,s)=>'<div class="opt '+(d[k]===v?'on':'')+'" data-act="dlgSet" data-k="'+k+'" data-v="'+v+'"><div><b>'+t+'</b><small>'+s+'</small></div></div>';
  const h=field('房间名','<input class="inp" value="'+esc(d.name)+'" data-inp="dlg" data-k="name">')
    +field('工作目录（agent 在这里读写文件、跑命令）',dirField(d))
    +field('几个 agent 同时改文件时，怎么隔离',isoField(d))
    +field('默认放行策略','<div class="optl">'+opt('perm','ask',PERM.ask,'最稳，也最慢')+opt('perm','edit',PERM.edit,'建议用这个')+opt('perm','all',PERM.all,'最快；它想做什么都直接放行，只建议用在不怕弄坏的目录')+'</div>')
    +field('总指挥','<select class="inp" data-chg="dlg" data-k="lead" data-re="1"><option value="">不设总指挥</option>'+members(r).map(id=>'<option value="'+esc(id)+'" '+(d.lead===id?'selected':'')+'>'+esc(ag(id).name)+'</option>').join('')+'</select>')
    +field('你说话没点名时','<div class="optl">'+opt('fallback','none','没人回答，只记在房间里','不会有 agent 抢答，也不白费额度')+(d.lead?opt('fallback','lead','由总指挥来接','总指挥自己回答，或者说明该交给谁'):'<div class="opt" style="opacity:.5;cursor:default"><div><b>由总指挥来接</b><small>先在上面选一个总指挥</small></div></div>')+'</div>');
  modal('房间设置',h,(ORDER.length>1?'<button class="btn bad" data-act="roomDel">'+ic('trash')+(d.del?(r.iso==='copy'&&Object.keys(r.copies||{}).length?'再点一次确认：各 agent 的副本会一起删掉'+(copyLeft(r)?'，里面 '+copyLeft(r)+' 个没合并的改动找不回来':'')+'；主目录不动':'再点一次确认：只删 Hub 里的记录，不动文件'):'删除这个房间')+'</button>':'')+'<button class="btn" data-act="roomClone" '+(d.busy?'disabled':'')+' title="同样的工作目录、成员、编组和放行策略，另开一间空房间">'+ic('copy')+'照样再开一间</button><span class="sp"></span><button class="btn" data-act="closeLayer">取消</button><button class="btn pri" data-act="roomSave">保存</button>',{icon:'sliders'});
}
DLG.room=dlgRoom;
function dlgNewRoom(){
  if(!(st.dlg&&st.dlg.kind==='newroom')){ const m={}; agl().filter(ready).slice(0,3).forEach(a=>{ m[a.id]=true; }); st.dlg={kind:'newroom',name:'',use:'code',dir:'',iso:'shared',mem:m}; }
  const d=st.dlg;
  const sg=(k,opts)=>'<div class="seg">'+opts.map(o=>'<button class="'+(d[k]===o[0]?'on':'')+'" data-act="dlgSet" data-k="'+k+'" data-v="'+o[0]+'">'+o[1]+'</button>').join('')+'</div>';
  const r0=cur();
  const h=(r0?'<div class="note" style="display:flex;align-items:center;gap:10px;margin-bottom:14px"><span style="flex:1">想要和「'+esc(r0.name)+'」一样的工作目录、成员、编组和放行策略？</span><button class="btn sm" data-act="roomClone" '+(d.busy?'disabled':'')+'>'+ic('copy')+'照样再开一间</button></div>':'')
    +field('房间名','<input class="inp" placeholder="比如：登录页改版" value="'+esc(d.name)+'" data-inp="dlg" data-k="name">')
    +field('用来做什么',sg('use',[['code','写代码'],['research','调研讨论'],['creative','创作']]))
    +field('工作目录（agent 在这里读写文件、跑命令；要选一个已有的文件夹）',dirField(d))
    +field('拉哪些 agent 进来','<div>'+(agl().filter(ready).map(a=>'<label class="prow" style="cursor:pointer"><input type="checkbox" data-chg="nrMem" data-id="'+esc(a.id)+'" '+(d.mem[a.id]?'checked':'')+'>'+av(a,'s22')+'<span class="nm">'+esc(a.name)+'</span></label>').join('')||'<div class="empty">现在没有可用的 agent。点左下角「加 agent」看看原因。</div>')+'</div>')
    +field('隔离方式',isoField(d));
  modal('新建房间',h,'<span class="hint">一个房间对应一个项目或一件事</span><span class="sp"></span><button class="btn" data-act="closeLayer">取消</button><button class="btn pri" data-act="nrCreate" '+(d.busy?'disabled':'')+'>创建</button>',{icon:'plus'});
}
DLG.newroom=dlgNewRoom;
function dlgAddAgent(){
  if(!(st.dlg&&st.dlg.kind==='addagent')) st.dlg={kind:'addagent',name:'',cmd:'',busy:false,scan:false};
  const d=st.dlg, off=agl().filter(a=>!ready(a)), mine=agl().filter(a=>a.custom&&ready(a));
  const why=a=>a.state==='login'?'已经装好，只差登录。请你自己在终端里运行：<br><code>'+esc(a.loginCmd||'')+'</code><br>登录完点上面的「重新检测」。':esc(a.found||'')+(a.link?'。'+esc(a.link):'');
  let h='<div class="note" style="margin-bottom:14px">Hub 每次启动都会检查本机装了哪些 agent：找到并且能用的直接进名册；下面是暂时用不了的，以及原因。Hub 不会替你安装或登录任何东西。<div style="margin-top:8px"><button class="btn sm" data-act="redetect" '+(d.scan?'disabled':'')+'>'+ic('refresh')+(d.scan?'正在检测…':'重新检测')+'</button></div></div>';
  h+='<div class="field"><label>名册里暂时用不了的（'+off.length+' 个）</label>'+(off.map(a=>'<div class="agrow">'+av(a,'s28')+'<div class="tx"><b>'+esc(a.name)+'</b> <span class="chip '+(a.state==='none'?'':'warn')+'">'+esc(STATE_TXT[a.state]||'')+'</span><div>'+why(a)+'</div></div>'+(a.custom?'<button class="btn sm ghost bad" data-act="agDel" data-id="'+esc(a.id)+'" title="从名册删除">'+ic('trash')+'</button>':'')+'</div>').join('')||'<div class="empty">名册里的都能用。</div>')+'</div>';
  if(mine.length) h+='<div class="field"><label>你自己加的</label>'+mine.map(a=>'<div class="agrow">'+av(a,'s28')+'<div class="tx"><b>'+esc(a.name)+'</b> <span class="chip ok">可以调起</span><div>'+esc(a.found||'')+'</div></div><button class="btn sm ghost bad" data-act="agDel" data-id="'+esc(a.id)+'" title="从名册删除">'+ic('trash')+'</button></div>').join('')+'</div>';
  h+='<div class="field"><label>名册里没有的：自己加一个（目前只支持会说 ACP 协议的 agent）</label><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><input class="inp" placeholder="名字，比如 Gemini CLI" value="'+esc(d.name)+'" data-inp="dlg" data-k="name"><input class="inp" style="font-family:var(--mono)" placeholder="启动命令，比如 gemini --acp" value="'+esc(d.cmd)+'" data-inp="dlg" data-k="cmd"></div>'
    +'<div style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap"><span class="hint" style="flex:1;font-size:12px;color:var(--faint)">点「加入名册」后，Hub 会用这条命令启动它并握手一次；握手成功才算接入。命令要你自己确认可信。</span><button class="btn pri" data-act="aaAdd" '+(d.busy?'disabled':'')+'>'+ic('plus')+(d.busy?'正在握手…':'加入名册')+'</button></div></div>';
  modal('添加 / 接入 agent',h,'<span class="sp"></span><button class="btn" data-act="closeLayer">关闭</button>',{icon:'users'});
}
DLG.addagent=dlgAddAgent;
function dlgDisc(topic){
  const r=cur();
  if(!(st.dlg&&st.dlg.kind==='disc')){
    const ms=members(r); if(ms.length<2){ toast('讨论至少要两个可用的 agent'); return; }
    st.dlg={kind:'disc',topic:topic||'',rounds:2,parts:ms.map(id=>({a:id,on:true,stance:'none',custom:''}))};
  }
  const d=st.dlg;
  const rows=d.parts.map((p,i)=>{ const a=ag(p.a);
    return '<div class="prow"><input type="checkbox" data-chg="dPart" data-i="'+i+'" '+(p.on?'checked':'')+'>'+av(a,'s22')+'<span class="nm">'+esc(a.name)+'</span>'
      +'<select data-chg="dStance" data-i="'+i+'">'+Object.keys(STANCE).map(k=>'<option value="'+k+'" '+(p.stance===k?'selected':'')+'>'+STANCE[k].l+'</option>').join('')+'</select>'
      +(p.stance==='custom'?'<input type="text" id="dCustom'+i+'" data-inp="dCustom" data-i="'+i+'" value="'+esc(p.custom)+'" placeholder="比如：站在玩家一边" style="width:150px">':'')
      +'<button class="ib sm" data-act="dMove" data-i="'+i+'" data-d="-1" title="往前挪">'+ic('up')+'</button><button class="ib sm" data-act="dMove" data-i="'+i+'" data-d="1" title="往后挪">'+ic('down')+'</button></div>'; }).join('');
  const h=field('议题','<textarea class="inp" data-inp="dlg" data-k="topic" placeholder="要讨论的问题">'+esc(d.topic)+'</textarea>')
    +field('谁参加、各自立场、发言顺序（从上到下轮流说）',rows)
    +field('轮数','<div class="seg">'+[1,2,3,4].map(n=>'<button class="'+(d.rounds===n?'on':'')+'" data-act="dlgSet" data-k="rounds" data-v="'+n+'" data-num="1">'+n+' 轮</button>').join('')+'</div>')
    +'<div class="note">轮流发言：每一轮按上面的顺序，一人说一次，只说不改文件。<b>你随时可以在输入框里插话</b>，不会打断正在说的人，下一位发言的会先回应你。立场可以预设，也可以选「不预设立场」，让它自己判断。讨论中途可以暂停、加一轮或提前结束。</div>';
  modal('发起讨论',h,'<span class="hint">每人每轮说一次，都算各自的用量</span><span class="sp"></span><button class="btn" data-act="closeLayer">取消</button><button class="btn pri" data-act="dStart">'+ic('flag')+'开始讨论</button>',{icon:'flag'});
}
DLG.disc=t=>dlgDisc(t);
function dlgReview(task){
  const r=cur(), ms=members(r);
  if(!(st.dlg&&st.dlg.kind==='review')){ if(ms.length<2){ toast('接力互审至少要两个可用的 agent'); return; } st.dlg={kind:'review',task:task||'',author:ms[0],reviewer:ms[1],max:2}; }
  const d=st.dlg;
  const sel=k=>'<div class="seg" style="flex-wrap:wrap">'+ms.map(id=>'<button class="'+(d[k]===id?'on':'')+'" data-act="dlgSet" data-k="'+k+'" data-v="'+esc(id)+'">'+esc(ag(id).name)+'</button>').join('')+'</div>';
  const soft=d.reviewer&&ag(d.reviewer).caps&&ag(d.reviewer).caps.asksEdit===false;
  const h=field('任务','<textarea class="inp" data-inp="dlg" data-k="task" placeholder="要做并互审的任务">'+esc(d.task)+'</textarea>')+field('谁来写',sel('author'))+field('谁来审（只看不改）',sel('reviewer'))
    +field('最多几轮','<div class="seg">'+[1,2,3].map(n=>'<button class="'+(d.max===n?'on':'')+'" data-act="dlgSet" data-k="max" data-v="'+n+'" data-num="1">'+n+' 轮</button>').join('')+'</div>')
    +(d.author===d.reviewer?'<div class="note" style="color:var(--warn)">写和审选了同一个 agent。互审的意义在于换一家来看，请选不同的。</div>':'<div class="note">审稿的一方只看不改，把意见交回作者；到了轮数上限还没通过，就停下来交给你定。'+(soft?'<br><span style="color:var(--warn)">提醒：'+esc(ag(d.reviewer).name)+' 改文件时不会先问，Hub 拦不住它，「只看不改」只能靠它自觉。想要硬性保证，换一家来审。</span>':'')+'</div>');
  modal('接力互审',h,'<span class="hint">写的人和审的人各算各的用量</span><span class="sp"></span><button class="btn" data-act="closeLayer">取消</button><button class="btn pri" data-act="rvStart">'+ic('repeat')+'开始</button>',{icon:'repeat'});
}
DLG.review=t=>dlgReview(t);
function dlgLead(task){
  const r=cur(), ms=members(r);
  if(!(st.dlg&&st.dlg.kind==='lead')){
    if(ms.length<2){ toast('至少要两个可用的 agent：一个指挥，一个干活'); return; }
    const w={}; ms.forEach(id=>{ w[id]=true; });
    st.dlg={kind:'lead',task:task||'',lead:(r.lead&&ms.includes(r.lead))?r.lead:ms[0],review:true,workers:w};
  }
  const d=st.dlg;
  const h=field('大任务','<textarea class="inp" data-inp="dlg" data-k="task" placeholder="要交给总指挥的大任务">'+esc(d.task)+'</textarea>')
    +field('谁当总指挥','<div class="seg" style="flex-wrap:wrap">'+ms.map(id=>'<button class="'+(d.lead===id?'on':'')+'" data-act="dlgSet" data-k="lead" data-v="'+esc(id)+'">'+esc(ag(id).name)+'</button>').join('')+'</div>')
    +field('可以派给谁（总指挥自己也可以领一部分）','<div>'+ms.filter(id=>id!==d.lead).map(id=>'<label class="prow" style="cursor:pointer"><input type="checkbox" data-chg="ldW" data-id="'+esc(id)+'" '+(d.workers[id]?'checked':'')+'>'+av(ag(id),'s22')+'<span class="nm">'+esc(ag(id).name)+'</span></label>').join('')+'</div>')
    +'<label class="opt '+(d.review?'on':'')+'" style="cursor:pointer"><input type="checkbox" data-chg="dlg" data-k="review" data-re="1" '+(d.review?'checked':'')+'><div><b>拆完先给我过目</b><small>总指挥先把拆解方案贴出来，你同意后才开工，也可以让它重新拆</small></div></label>'
    +'<div class="note" style="margin-top:14px">总指挥负责拆活、派活和最后汇总。互不依赖的任务会同时开工；拆出来的任务同时出现在右侧「任务」面板里。</div>';
  modal('交给总指挥',h,'<span class="hint">拆解、每个小任务、汇总，都算各自的用量</span><span class="sp"></span><button class="btn" data-act="closeLayer">取消</button><button class="btn pri" data-act="ldStart">'+ic('award')+'交给它</button>',{icon:'award'});
}
DLG.lead=t=>dlgLead(t);
function dlgKanban(){
  st.dlg={kind:'kanban'}; const r=cur();
  modal('任务看板 · '+r.name,'<div class="kb">'+[['todo','待办'],['doing','进行中'],['wait','等你'],['done','完成']].map(c=>{ const l=r.tasks.filter(t=>t.state===c[0]); return '<div class="kcol"><h4><span>'+c[1]+'</span><span>'+l.length+'</span></h4>'+(l.map(t=>taskHTML(r,t)).join('')||'<div class="empty">空</div>')+'</div>'; }).join('')+'</div>','<span class="sp"></span><button class="btn" data-act="closeLayer">关闭</button>',{wide:true,icon:'columns'});
}
DLG.kanban=dlgKanban;
/* ── 独立副本：丢弃前确认、合不上时让用户选 ── */
function dlgDrop(){
  const d=st.dlg, r=cur(), a=ag(d.a), c=(r.copies||{})[d.a]||{};
  modal('丢弃改动','<div class="note">要丢弃 '+esc(a.name)+' 副本里'+(d.p?' <b style="font-family:var(--mono)">'+esc(d.p)+'</b> 的改动':'全部 '+(c.n||0)+' 个文件的改动')+'吗？<br>丢弃以后，'+(d.p?'这个文件':'这些文件')+'在它的副本里会变回改动之前的样子，它新建的文件会被删掉。<b>丢弃后找不回来。</b>主目录不受影响。</div>',
    '<span class="sp"></span><button class="btn" data-act="closeLayer">取消</button><button class="btn bad" data-act="copyDrop">'+ic('trash')+'丢弃</button>',{icon:'trash'});
}
DLG.drop=dlgDrop;
function dlgConf(){
  const d=st.dlg, a=ag(d.a);
  let h='<div class="note">'+(d.done?'已经合并了 '+d.done+' 个文件。':'')+'下面 '+d.list.length+' 个文件没有合并：主目录和 '+esc(a.name)+' 的副本都改了、而且撞在了一起，或者 Hub 处理不了。每个文件的原因写在下面，用哪一边由你定；先放着也行，它们会原样留在副本里。</div>';
  h+=d.list.map(c=>'<div class="cfr"><div class="t"><b>'+esc(c.path)+'</b><small>'+esc(c.why)+'</small></div><div class="b"><button class="btn sm ghost" data-act="diff" data-p="'+esc(c.path)+'" data-a="'+esc(d.a)+'">看它的改动</button>'
    +((c.kind==='nested'||c.kind==='err')?'':'<button class="btn sm" data-act="copyTake" data-p="'+esc(c.path)+'">'+(d.arm==='take:'+c.path?'再点一次确认：它对这个文件的改动作废':'留主目录的')+'</button>'
    +'<button class="btn sm pri" data-act="copyGive" data-p="'+esc(c.path)+'">'+(d.arm==='give:'+c.path?'再点一次确认：主目录的这个文件会被换掉':'用它的版本')+'</button>')+'</div></div>').join('');
  modal(d.list.length+' 个文件合不上',h,'<span class="hint">选「用它的版本」时，主目录原来的那一版会留一份备份</span><span class="sp"></span><button class="btn" data-act="closeLayer">先放着</button>',{wide:true,icon:'branch'});
}
DLG.conf=dlgConf;
async function dlgDiff(p,aid){
  const r=cur();
  if(aid){   // 某个 agent 副本里还没合并的改动
    const res=await api('diff',{r:r.id,path:p,a:aid}); const dd=res.diff||{parts:[]}, cf=dd.file||{}, who=ag(aid), back=st.dlg&&st.dlg.kind==='conf'?st.dlg:null;
    if(cur()!==r) return; st.dlg=null;
    const dis=r.busy[aid]?' disabled title="它正在干活，等它停下再处理"':'';
    let body='<div class="diffh">'+av(who,'s22')+'<span>'+esc(who.name)+' 副本里的改动，还没合并</span>'+(cf.st==='add'?'<span class="chip ok">新文件</span>':cf.st==='del'?'<span class="chip bad">删除</span>':'')+((cf.add||cf.del)?'<span class="plus">+'+cf.add+'</span><span class="minus">−'+cf.del+'</span>':'')+'<span style="font-family:var(--mono);font-size:12px;overflow-wrap:anywhere">'+esc(p)+'</span></div>';
    body+=(dd.parts&&dd.parts.length)?dd.parts.map(x=>diffHTML(x.lines||[])).join(''):'<div class="note">这个文件没有可以逐行显示的内容。</div>';
    body+='<div class="note" style="margin-top:10px">独立副本模式：改动还在这个 agent 自己的副本里，由你决定去留。'+(dd.mainChanged?'<br>主目录里的这个文件在副本建好之后也改过。合并时会试着把两边的改动合在一起；合不上会告诉你，不会直接盖掉。':'')+'</div>';
    st.confBack=back;
    modal(fileName(p)[1],body,'<button class="btn bad" data-act="copyDropAsk" data-a="'+esc(aid)+'" data-p="'+esc(p)+'"'+dis+'>丢弃</button><span class="sp"></span>'+(back?'<button class="btn" data-act="confBack">返回</button>':'<button class="btn" data-act="closeLayer">关闭</button>')+'<button class="btn pri" data-act="copyMerge" data-a="'+esc(aid)+'" data-p="'+esc(p)+'"'+dis+'>合并进主目录</button>',{wide:true,icon:'file'});
    return;
  }
  const f=r.files.find(x=>x.path===p); if(!f) return;
  const res=await api('diff',{r:r.id,path:p}); const dd=res.diff||{parts:[]};
  if(cur()!==r) return; st.dlg=null;
  const c=r.claims.find(q=>q.path===p), by=ag(f.by);
  let body='<div class="diffh">'+av(by,'s22')+'<span>最后由 '+esc(by.name)+' 修改</span>'+((f.add||f.del)?'<span class="plus">+'+f.add+'</span><span class="minus">−'+f.del+'</span>':'')+(c?'<span class="chip ag" style="--ac:'+esc(ag(c.by).color)+'">'+ic('lock')+esc(ag(c.by).name)+' 认领中</span>':'')+'<span style="font-family:var(--mono);font-size:12px;overflow-wrap:anywhere">'+esc(p)+'</span></div>';
  if(dd.parts&&dd.parts.length) body+=dd.parts.slice().reverse().map(x=>'<div class="diffh">'+(x.git?ic('branch')+'<span>来自 git：这个文件相对上次提交的全部改动</span>':(x.by?av(ag(x.by),'s22')+'<span>'+esc(ag(x.by).name)+' 的改动</span>':'')+(x.time?'<span>'+esc(x.time)+'</span>':''))+'</div>'+diffHTML(x.lines||[])).join('');
  else body+='<div class="note">这个文件是 agent 通过命令改的，Hub 只知道它变了，没有逐行记录。'+(f.gone?'':'想看具体改了什么，可以直接问它，或者在 git 项目里用 git diff。')+'</div>';
  body+='<div class="note" style="margin-top:10px">'+(r.iso==='shared'?'共享目录模式：改动已经直接落在工作目录里。':'独立副本模式：这个文件的改动已经合并进主目录了。')+'</div>';
  modal(fileName(p)[1],body,'<button class="btn" data-act="askRevert" data-p="'+esc(p)+'" data-by="'+esc(f.by)+'" title="在输入框里替你写好一句话，由你决定发不发">'+ic('undo')+'让它撤回</button><button class="btn ghost" data-act="fileForget" data-p="'+esc(p)+'" title="只是不在列表里显示，不动文件">不再列出</button><span class="sp"></span><button class="btn" data-act="closeLayer">关闭</button>',{wide:true,icon:'file'});
}
function confDone(d,p,msg){ d.list=d.list.filter(c=>c.path!==p); d.arm=''; toast(msg); if(st.dlg!==d) return; if(d.list.length) redraw(); else closeLayer(); }
function dlgDoc(id){
  st.dlg=null; const r=cur(); const d=r.docs.find(x=>x.id===id); if(!d) return;
  modal(d.title,'<div style="display:flex;gap:8px;align-items:center;margin-bottom:6px;color:var(--muted);font-size:12.5px">'+av(ag(d.by),'s22')+esc(ag(d.by).name)+' 写的'+(d.time?' · '+esc(d.time):'')+'</div><div class="mdx">'+md(d.md)+'</div>','<span class="sp"></span><button class="btn" data-act="closeLayer">关闭</button>',{icon:'file'});
}
function dlgLightbox(oid,ver){
  const r=cur(); const o=r.outs.find(x=>x.id===oid); if(!o) return;
  st.dlg={kind:'lightbox',oid,ver:+ver||o.ver};
  const vers=o.hist.map(x=>x.ver).concat([o.ver]); const v=vers.indexOf(st.dlg.ver)>=0?st.dlg.ver:o.ver; const src=mediaUrl(r,o,v);
  modal(o.title,'<div class="lbimg">'+(o.kind==='vid'?'<video src="'+src+'" controls></video>':'<img src="'+src+'" alt="">')+'</div><div style="display:flex;gap:10px;align-items:center;margin-top:12px;flex-wrap:wrap">'+av(ag(o.by),'s22')+'<span>'+esc(ag(o.by).name)+' 出的</span>'
    +(vers.length>1?'<div class="seg">'+vers.map(x=>'<button class="'+(x===v?'on':'')+'" data-act="dlgSet" data-k="ver" data-v="'+x+'" data-num="1">第 '+x+' 版</button>').join('')+'</div>':'<span class="chip">第 1 版</span>')
    +'<span style="flex:1"></span><button class="btn sm" data-act="outRedo" title="在输入框里替你写好一句话，由你决定发不发">'+ic('repeat')+'让它再出一版</button></div><div class="note" style="margin-top:10px;font-family:var(--mono);font-size:12px;overflow-wrap:anywhere">'+esc(o.path)+'</div>','',{wide:true,icon:o.kind==='vid'?'film':'image'});
}
DLG.lightbox=()=>dlgLightbox(st.dlg.oid,st.dlg.ver);

/* ── 输入框里的 @ 弹出层 ── */
const ALLP={id:'all',handle:'all',name:'所有人',glyph:'全',color:'#475069',shape:'round'};
function renderAtPop(){
  const p=$('#atpop'), ta=$('#inp'); if(!p||!ta) return;
  const m=/@([a-zA-Z0-9_-]*)$/.exec(ta.value.slice(0,ta.selectionStart));
  if(!m){ p.hidden=true; st.pop=null; return; }
  const q=m[1].toLowerCase(), r=cur();
  const items=r.members.map(id=>A[id]).filter(a=>a&&(a.handle.indexOf(q)===0||a.name.toLowerCase().indexOf(q)===0));
  if('all'.indexOf(q)===0&&items.length>1) items.push(ALLP);
  if(!items.length){ p.hidden=true; st.pop=null; return; }
  const sel=Math.min(st.pop?st.pop.sel:0,items.length-1);
  st.pop={items,sel,start:ta.selectionStart-m[0].length,end:ta.selectionStart};
  p.hidden=false;
  p.innerHTML=items.map((a,i)=>'<div class="it '+(i===sel?'on':'')+'" data-act="atPick" data-i="'+i+'">'+av(a,'s22')+'<b>'+esc(a.name)+'</b><small>@'+esc(a.handle)+(a.id!=='all'&&!ready(a)?' · 用不了':'')+'</small></div>').join('');
}
function atPick(i){
  const p=st.pop; if(!p||!p.items[i]) return; const a=p.items[i], ta=$('#inp'), v=ta.value;
  ta.value=v.slice(0,p.start)+'@'+a.handle+' '+v.slice(p.end);
  const pos=p.start+a.handle.length+2; ta.focus(); ta.setSelectionRange(pos,pos);
  st.pop=null; $('#atpop').hidden=true; addrHint(); if(st.roomId) st.drafts[st.roomId]=ta.value;
}

/* ═══════════ 点击后的操作 ═══════════ */
const ACT={
  closeLayer(){ closeLayer(); },
  dlgSet(el){ if(!st.dlg) return; st.dlg[el.dataset.k]=el.dataset.num?+el.dataset.v:el.dataset.v; st.dlg.del=false; redraw(); },
  // 左栏
  room(el){ switchRoom(el.dataset.id); },
  agent(el){ dlgAgent(el.dataset.id); },
  newRoom(){ st.dlg=null; dlgNewRoom(); },
  addAgent(){ st.dlg=null; dlgAddAgent(); },
  toggleOff(){ st.showOff=!st.showOff; saveUi(); renderLeft(); },
  theme(){ st.dlg=null; dlgTheme(); },
  // 房间头部
  roomSet(){ st.dlg=null; dlgRoom(); },
  tab(el){ st.tab=el.dataset.tab; st.rp=true; saveUi(); renderRight(); renderHead(); },
  rp(){ st.rp=!st.rp; renderRight(); renderHead(); },
  invite(el){
    const r=cur(), cands=agl().filter(a=>r.members.indexOf(a.id)<0), on=cands.filter(ready), off=cands.filter(a=>!ready(a));
    let h='<div class="mt">邀请进「'+esc(r.name)+'」</div>'+(on.map(a=>'<div class="mi" data-act="inviteDo" data-id="'+esc(a.id)+'">'+av(a,'s22')+esc(a.name)+'</div>').join('')||'<div class="mi dis">可用的 agent 都已经在房间里了</div>');
    if(off.length) h+='<div class="sep"></div><div class="mt">暂时用不了的</div>'+off.slice(0,5).map(a=>'<div class="mi dis">'+av(a,'s22')+esc(a.name)+'<small>'+esc(STATE_TXT[a.state]||'')+'</small></div>').join('')+'<div class="mi" data-act="addAgent">'+ic('plus')+'添加 / 接入 agent…</div>';
    openMenu(el,h);
  },
  inviteDo(el){ go(api('invite',{r:st.roomId,id:el.dataset.id}).then(()=>{ if(st.dlg&&st.dlg.kind==='agent') redraw(); })); },
  older(){ const r=cur(); st.shown[r.id]=(st.shown[r.id]||PAGE)+PAGE; const s=$('#stream'), h0=s.scrollHeight, t0=s.scrollTop; s.innerHTML=streamHTML(r); s.scrollTop=t0+(s.scrollHeight-h0); },
  stop(){ go(api('stop',{r:st.roomId})); },
  // 聊天流里的卡片
  lightbox(el){ dlgLightbox(el.dataset.o,el.dataset.v); },
  toolToggle(el){ const f=findEx(el); if(!f) return; f.x.open=!f.x.open; const box=el.closest('.toolc'); if(box){ box.classList.toggle('open',f.x.open); } api('toolToggle',exArg(el)).catch(()=>{}); },
  apv(el){ go(api('apv',Object.assign(exArg(el),{d:el.dataset.d}))); },
  askPick(el){ go(api('ask',Object.assign(exArg(el),{k:+el.dataset.k}))); },
  askFree(el){ const row=el.closest('.askfree'), inp=row&&row.querySelector('input'), v=inp&&inp.value.trim(); if(!v){ toast('先写下你的回答'); if(inp) inp.focus(); return; } go(api('ask',Object.assign(exArg(el),{text:v}))); },
  cmpPick(el){ go(api('cmpPick',Object.assign(exArg(el),{a:el.dataset.a}))); },
  cmpCross(el){ go(api('cmpCross',exArg(el))); },
  planOk(el){ go(api('planDecide',Object.assign(exArg(el),{d:'ok'}))); },
  planRedo(el){ go(api('planDecide',Object.assign(exArg(el),{d:'redo'}))); },
  discPause(el){ go(api('discCtl',Object.assign(exArg(el),{c:'pause'}))); },
  discMore(el){ go(api('discCtl',Object.assign(exArg(el),{c:'more'}))); },
  discEnd(el){ go(api('discCtl',Object.assign(exArg(el),{c:'end'}))); },
  discMinutes(el){ const f=findEx(el); if(!f) return; openMenu(el,'<div class="mt">让谁来写纪要</div>'+members(f.r).map(id=>'<div class="mi" data-act="discMinDo" data-id="'+esc(id)+'" data-m="'+esc(f.m.id)+'" data-i="'+el.dataset.i+'">'+av(ag(id),'s22')+esc(ag(id).name)+'</div>').join('')); },
  discMinDo(el){ go(api('discCtl',Object.assign(exArg(el),{c:'minutes',by:el.dataset.id}))); },
  doc(el){ dlgDoc(el.dataset.id); },
  // 输入区
  mode(el){ if(el.classList.contains('dis')){ toast('这种协作方式还没做好，下一期开放'); return; } st.mode=el.dataset.mode; renderModes(); $('#inp').focus(); },
  atBtn(){ const ta=$('#inp'), c=ta.selectionStart; ta.value=ta.value.slice(0,c)+'@'+ta.value.slice(c); ta.focus(); ta.setSelectionRange(c+1,c+1); renderAtPop(); },
  atPick(el){ atPick(+el.dataset.i); },
  attach(){ const rid=st.roomId; toast('正在打开选文件的窗口…（如果没看到，它可能在浏览器后面）',3200); go(api('pickFile',{r:rid}).then(res=>{ addAtts(rid,res.ups||[]); })); },
  attDel(el){ const rid=st.roomId, id=el.dataset.u; st.atts[rid]=(st.atts[rid]||[]).filter(u=>u.id!==id); renderAtts(); go(api('upDel',{r:rid,id})); },
  upView(el){ const r=cur(), u=(r.ups||[]).find(x=>x.id===el.dataset.u); if(!u) return; st.dlg=null;
    modal(u.name,'<div class="lbimg">'+(u.kind==='vid'?'<video src="'+upUrl(r,u)+'" controls autoplay></video>':'<img src="'+upUrl(r,u)+'" alt="">')+'</div><div class="note" style="margin-top:10px;font-family:var(--mono);overflow-wrap:anywhere">'+esc(u.path)+'</div>','',{wide:true,icon:'image'}); },
  mention(el){ const a=A[el.dataset.id]; if(!a) return; fillInp('@'+a.handle+' '); },
  send(){
    const ta=$('#inp'), r=cur(), ats=(st.atts[r.id]||[]).slice();
    if((st.upBusy[r.id]||0)>0){ toast('附件还在传，稍等一下'); return; }
    let text=ta.value.trim(); if(!text){ toast(ats.length?'附件带上了，再写一句要它做什么':'先写点内容'); ta.focus(); return; }
    if(ats.length) text+='\n'+ats.map(u=>'（附件：'+u.path+'）').join('\n');
    const dOn=r.disc&&r.disc.state!=='done';
    if(!dOn){
      if(st.mode==='review'&&DLG.review){ st.dlg=null; DLG.review(text); return; }
      if(st.mode==='disc'&&DLG.disc){ st.dlg=null; DLG.disc(text); return; }
      if(st.mode==='lead'&&DLG.lead){ st.dlg=null; DLG.lead(text); return; }
    }
    const mode=st.mode==='all'?'all':'chat', rid=r.id; clearInp();
    go(api('send',{r:rid,text,mode}).catch(e=>{ if(st.roomId===rid){ const t=$('#inp'); if(t&&!t.value){ t.value=splitAtt(text).t; autoGrow(t); st.atts[rid]=ats; renderAtts(); } } throw e; }));
  },
  // 右侧面板
  memMenu(el){
    const r=cur(), id=el.dataset.id, p=r.hier[id], head=el.dataset.from==='head';
    let h=(head?'<div class="mt">'+esc(ag(id).name)+(p&&st.feat.deleg?'（'+esc(ag(p).name)+' 的子代理）':'')+'</div>':'')+'<div class="mi" data-act="leadToggle" data-id="'+esc(id)+'">'+ic('award')+(r.lead===id?'取消总指挥':'设为总指挥')+'</div>';
    if(st.feat.deleg){
      h+='<div class="sep"></div><div class="mt">设为谁的子代理</div>';
      r.members.filter(x=>x!==id).forEach(x=>{ const bad=isUnder(r,x,id); h+='<div class="mi '+(bad||p===x?'dis':'')+'" data-act="setParent" data-id="'+esc(id)+'" data-p="'+esc(x)+'">'+av(ag(x),'s22')+esc(ag(x).name)+(p===x?'<small>现在的上级</small>':bad?'<small>是它的下级</small>':'')+'</div>'; });
      if(p) h+='<div class="mi" data-act="setParent" data-id="'+esc(id)+'" data-p="">'+ic('corner')+'放回顶层</div>';
    }
    h+='<div class="sep"></div><div class="mi" data-act="agent" data-id="'+esc(id)+'">'+ic('edit')+'形象、模型与接入信息</div><div class="mi" data-act="mention" data-id="'+esc(id)+'">'+ic('at')+'在输入框里 @它</div>'
      +(r.busy&&r.busy[id]?'<div class="mi" data-act="stopOne" data-id="'+esc(id)+'">'+ic('stop')+'让它停下</div>':'')+'<div class="mi" data-act="kick" data-id="'+esc(id)+'" style="color:var(--danger)">'+ic('x')+'移出房间</div>';
    if(head) h+='<div class="sep"></div><div class="mi" data-act="tab" data-tab="members">'+ic('users')+'打开编组面板</div>';
    openMenu(el,h);
  },
  stopOne(el){ go(api('stop',{r:st.roomId,a:el.dataset.id})); },
  leadToggle(el){ go(api('leadToggle',{r:st.roomId,id:el.dataset.id})); },
  setParent(el){ go(api('setParent',{r:st.roomId,id:el.dataset.id,p:el.dataset.p||null})); },
  kick(el){ go(api('kick',{r:st.roomId,id:el.dataset.id})); },
  kanban(){ dlgKanban(); },
  taskAdd(){ const el=$('#newTask'), v=el&&el.value.trim(); if(!v) return; el.value=''; go(api('taskAdd',{r:st.roomId,title:v})); },
  taskStart(el){ go(api('taskStart',{r:st.roomId,id:el.dataset.id})); },
  taskDel(el){ go(api('taskDel',{r:st.roomId,id:el.dataset.id})); },
  diff(el){ go(dlgDiff(el.dataset.p,el.dataset.a)); },
  confBack(){ if(st.confBack){ st.dlg=st.confBack; st.confBack=null; redraw(); } else closeLayer(); },
  copyMerge(el){ const a=el.dataset.a, p=el.dataset.p, rid=st.roomId; if(el.disabled) return;
    go(api('copyMerge',{r:rid,a,paths:p?[p]:null}).then(res=>{ if(st.roomId!==rid) return;
      if(res.conflicts&&res.conflicts.length){ st.dlg={kind:'conf',a,list:res.conflicts,done:res.done||0,arm:''}; redraw(); }
      else { closeLayer(); toast('已合并进主目录：'+res.done+' 个文件'+(res.both?'（其中 '+res.both+' 个和主目录里的改动合在了一起）':'')); } })); },
  copyDropAsk(el){ if(el.disabled) return; st.dlg={kind:'drop',a:el.dataset.a,p:el.dataset.p||''}; redraw(); },
  copyDrop(){ const d=st.dlg; if(!d||d.kind!=='drop') return; go(api('copyDrop',{r:st.roomId,a:d.a,paths:d.p?[d.p]:null}).then(res=>{ closeLayer(); toast('已丢弃 '+(res.done||0)+' 个文件的改动'); })); },
  copyGive(el){ const d=st.dlg, p=el.dataset.p; if(!d||d.kind!=='conf') return; if(d.arm!=='give:'+p){ d.arm='give:'+p; redraw(); return; }
    go(api('copyGive',{r:st.roomId,a:d.a,path:p}).then(res=>{ confDone(d,p,'主目录的这个文件已经换成它的版本'+(res.backup?'，原来的那一版留了备份':'')); })); },
  copyTake(el){ const d=st.dlg, p=el.dataset.p; if(!d||d.kind!=='conf') return; if(d.arm!=='take:'+p){ d.arm='take:'+p; redraw(); return; }
    go(api('copyTake',{r:st.roomId,a:d.a,path:p}).then(()=>{ confDone(d,p,'保留了主目录的版本'); })); },
  askRevert(el){ const a=A[el.dataset.by]; closeLayer(); fillInp((a?'@'+a.handle+' ':'')+'请撤回你对 `'+el.dataset.p+'` 的改动，把这个文件恢复成你改之前的样子。'); },
  fileForget(el){ go(api('fileForget',{r:st.roomId,path:el.dataset.p}).then(closeLayer)); },
  outRedo(){ const d=st.dlg; if(!d||d.kind!=='lightbox') return; const r=cur(), o=r.outs.find(x=>x.id===d.oid); if(!o) return; const a=A[o.by]; closeLayer(); fillInp((a?'@'+a.handle+' ':'')+'「'+o.title+'」请再出一版，保存到同一个文件：`'+o.path+'`。这一版要改的地方：'); },
  noteAdd(){ const el=$('#newNote'), v=el&&el.value.trim(); if(!v) return; el.value=''; go(api('noteAdd',{r:st.roomId,text:v})); },
  noteDel(el){ go(api('noteDel',{r:st.roomId,i:+el.dataset.i})); },
  claimDel(el){ go(api('claimDel',{r:st.roomId,i:+el.dataset.i})); },
  // 改风格抽屉
  thQuick(el){ st.dlg.text=QUICK[+el.dataset.i]; redraw(); },
  thGo(){ const d=st.dlg, t=(d.text||'').trim(); if(!t){ toast('先写一句你想要的样子，或者点下面的例子'); return; } if(typeof themeByAgent==='function') go(themeByAgent(d.agent,t)); },
  thUndo(){ if(themeUndo()) toast('已撤销'); redraw(); },
  thSet(el){ const k=el.dataset.k, v=el.dataset.v; const p=k==='dark'?Object.assign({},v==='1'?DARK:LIGHT):(k==='radius'||k==='fs')?{[k]:+v}:{[k]:v}; themeChange(p,null); redraw(); },
  thPick(el){ setTheme(+el.dataset.i); },
  thDel(el){ const i=+el.dataset.i; if(!st.themes[i]||st.themes[i].locked) return; st.themes.splice(i,1); if(st.ti>=i) st.ti--; setTheme(st.ti); },
  thSave(){ const n=$('#thName'); themeSave(n?n.value.trim():''); redraw(); toast('已存为主题「'+theme().name+'」'); },
  thDrop(){ themeDrop(); redraw(); },
  // agent 形象抽屉
  agSet(el){ const a=A[st.dlg.id]; a[el.dataset.k]=el.dataset.v; lookAll(); redraw(); lookSave(a); },
  agSelf(){ if(typeof selfDesign==='function') go(selfDesign(st.dlg.id)); },
  agUndo(){ const a=A[st.dlg.id]; if(!a.prevLook) return; Object.assign(a,a.prevLook); a.prevLook=null; lookAll(); redraw(); clearTimeout(lookT); go(api('agLook',{id:a.id,look:{glyph:a.glyph,color:a.color,shape:a.shape,bubble:a.bubble,tone:a.tone,toneNote:a.toneNote,prevLook:null}})); },
  agDel(el){ const d=st.dlg, id=el.dataset.id; if(d&&d.del!==id){ d.del=id; if(d.kind==='agent') redraw(); else toast('再点一次确认：把它从名册删除'); return; } go(api('agDel',{id}).then(()=>{ if(st.dlg&&st.dlg.kind==='agent') closeLayer(); else if(st.dlg){ st.dlg.del=null; redraw(); } })); },
  redetect(){ const d=st.dlg; if(d&&d.kind==='addagent'){ d.scan=true; redraw(); } toast('正在重新检查本机的 agent…'); go(api('redetect').then(()=>{ toast('检测完了'); }).finally(()=>{ if(st.dlg&&st.dlg.kind==='addagent'){ st.dlg.scan=false; redraw(); } else if(st.dlg) redraw(); })); },
  aaAdd(){
    const d=st.dlg, name=(d.name||'').trim(), cmd=(d.cmd||'').trim(); if(!name){ toast('先填名字'); return; } if(!cmd){ toast('要填它的启动命令'); return; }
    d.busy=true; redraw();
    go(api('agAdd',{name,cmd}).then(res=>{ if(st.dlg===d){ d.name=''; d.cmd=''; } toast(res.state==='ready'?name+' 握手成功，已加入名册':name+' 已加入名册，但握手没成功：'+(res.found||''),6000); }).finally(()=>{ if(st.dlg===d){ d.busy=false; redraw(); } }));
  },
  // 房间弹窗
  pickDir(){ const d=st.dlg; if(!d) return; toast('正在打开选文件夹的窗口…（如果没看到，它可能在浏览器后面）',3200); go(api('pickDir').then(res=>{ if(res.dir&&st.dlg===d){ d.dir=res.dir; redraw(); } })); },
  dMove(el){ const d=st.dlg, i=+el.dataset.i, j=i+(+el.dataset.d); if(j<0||j>=d.parts.length) return; const t=d.parts[i]; d.parts[i]=d.parts[j]; d.parts[j]=t; redraw(); },
  dStart(){
    const d=st.dlg, r=cur(), topic=(d.topic||'').trim(); if(!topic){ toast('先写下要讨论的问题'); return; }
    const parts=d.parts.filter(p=>p.on).map(p=>({a:p.a,stance:p.stance,custom:(p.custom||'').trim()})); if(parts.length<2){ toast('至少勾两个参与者'); return; }
    go(api('flowDisc',{r:r.id,topic,parts,rounds:d.rounds}).then(()=>{ closeLayer(); clearInp(); }));
  },
  rvStart(){
    const d=st.dlg, r=cur(), task=(d.task||'').trim(); if(!task){ toast('先写下任务'); return; }
    if(d.author===d.reviewer){ toast('写和审不能是同一个 agent'); return; }
    go(api('flowReview',{r:r.id,task,author:d.author,reviewer:d.reviewer,max:d.max}).then(()=>{ closeLayer(); clearInp(); }));
  },
  ldStart(){
    const d=st.dlg, r=cur(), task=(d.task||'').trim(); if(!task){ toast('先写下要做的大任务'); return; }
    const workers=Object.keys(d.workers).filter(k=>d.workers[k]&&k!==d.lead&&r.members.indexOf(k)>=0); if(!workers.length){ toast('至少勾一个干活的 agent'); return; }
    go(api('flowLead',{r:r.id,task,lead:d.lead,review:!!d.review,workers}).then(()=>{ closeLayer(); clearInp(); }));
  },
  roomSave(){ const d=st.dlg; if(!d) return; go(api('roomSave',{r:st.roomId,name:d.name,dir:d.dir,iso:d.iso,perm:d.perm,fallback:d.fallback,lead:d.lead||null}).then(closeLayer)); },
  roomDel(){ const d=st.dlg; if(!d) return; if(!d.del){ d.del=true; redraw(); return; } go(api('delRoom',{r:st.roomId})); },
  roomClone(){
    const rid=st.roomId, d=st.dlg; if(!rid||(d&&d.busy)) return; if(d){ d.busy=true; redraw(); }
    go(api('roomClone',{r:rid}).then(res=>{ closeLayer(); if(R[res.id]) switchRoom(res.id); else st.want=res.id; toast('照样开好了一间：工作目录、成员、编组和放行策略都带过来了',4200); }).finally(()=>{ if(d&&st.dlg===d){ d.busy=false; redraw(); } }));
  },
  nrCreate(){
    const d=st.dlg, name=(d.name||'').trim(); if(!name){ toast('先给房间起个名字'); return; }
    if(!(d.dir||'').trim()){ toast('要选一个工作目录'); return; }
    const mem=Object.keys(d.mem).filter(k=>d.mem[k]); if(!mem.length){ toast('至少拉一个 agent 进来'); return; }
    d.busy=true; redraw();
    go(api('newRoom',{name,use:d.use,dir:d.dir.trim(),iso:d.iso,mem}).then(res=>{ closeLayer(); if(R[res.id]) switchRoom(res.id); else st.want=res.id; }).finally(()=>{ if(st.dlg===d){ d.busy=false; redraw(); } }));
  }
};
const CHG={
  dlg(el){ if(!st.dlg) return; st.dlg[el.dataset.k]=el.type==='checkbox'?el.checked:el.value; if(el.dataset.re) redraw(); },
  taskAssign(el){ go(api('taskAssign',{r:st.roomId,id:el.dataset.id,to:el.value||null})); },
  budget(el){ go(api('budget',{r:st.roomId,v:el.value})); },
  agPerm(el){ const a=A[st.dlg.id]; a.permOv=el.value; lookSave(a); },
  agModel(el){ const id=st.dlg.id, v=el.value; go(api('agModel',{id,model:v}).then(()=>{ toast(v?'已换模型，下一轮起生效':'已改回它自己的默认设置，下一轮起生效'); }).catch(e=>{ redraw(); throw e; })); },
  agEffort(el){ const id=st.dlg.id, v=el.value; go(api('agEffort',{id,effort:v}).then(()=>{ toast(v?'思考强度已改，下一轮起生效':'已改回它自己的默认档，下一轮起生效'); }).catch(e=>{ redraw(); throw e; })); },
  agParent(el){ go(api('setParent',{r:st.roomId,id:st.dlg.id,p:el.value||null}).catch(e=>{ redraw(); throw e; })); },
  thAccent(el){ themeChange({accent:el.value},null); redraw(); },
  nrMem(el){ st.dlg.mem[el.dataset.id]=el.checked; },
  dPart(el){ st.dlg.parts[+el.dataset.i].on=el.checked; },
  dStance(el){ st.dlg.parts[+el.dataset.i].stance=el.value; redraw(); },
  ldW(el){ st.dlg.workers[el.dataset.id]=el.checked; }
};
const INP={
  dlg(el){ if(st.dlg){ st.dlg[el.dataset.k]=el.value; } },
  agGlyph(el){ const a=A[st.dlg.id]; a.glyph=el.value||a.name.slice(0,2); lookLive(a); },
  agColor(el){ const a=A[st.dlg.id]; a.color=el.value; lookLive(a); },
  agTone(el){ const a=A[st.dlg.id]; a.toneNote=el.value; lookSave(a); },
  dCustom(el){ st.dlg.parts[+el.dataset.i].custom=el.value; }
};
document.addEventListener('click',e=>{
  const t=e.target; if(!t||!t.closest) return;
  const inMenu=t.closest('.menu'), el=t.closest('[data-act]');
  if(!inMenu) closeMenu();
  if(st.pop&&!t.closest('#atpop')&&t.id!=='inp'){ st.pop=null; const p=$('#atpop'); if(p) p.hidden=true; }
  if(!el) return;
  const act=el.dataset.act;
  if(act==='maskClose'){ if(t===el) closeLayer(); return; }
  if((el.classList.contains('dis')&&act!=='mode')||el.disabled) return;
  if(inMenu) closeMenu();
  const f=ACT[act]; if(f&&st.loaded) f(el,e);
});
document.addEventListener('input',e=>{
  const el=e.target; if(!el||!el.dataset) return;
  if(el.id==='inp'){ autoGrow(el); renderAtPop(); addrHint(); if(st.roomId) st.drafts[st.roomId]=el.value; return; }
  const k=el.dataset.inp; if(k&&INP[k]) INP[k](el,e);
});
document.addEventListener('change',e=>{ const el=e.target; if(!el||!el.dataset) return; const k=el.dataset.chg; if(k&&CHG[k]) CHG[k](el,e); });
document.addEventListener('keydown',e=>{
  if(e.isComposing||e.keyCode===229) return;
  const el=e.target, typing=/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName||'');
  if(e.key==='Escape'){
    if($('#menuLayer').firstChild){ closeMenu(); return; }
    if(st.pop){ st.pop=null; $('#atpop').hidden=true; return; }
    if($('#layer').firstChild){ closeLayer(); return; }
    if(innerWidth<1180&&st.rp) ACT.rp();
    return;
  }
  if(el.id==='inp'){
    if(st.pop){
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){ e.preventDefault(); const n=st.pop.items.length; st.pop.sel=(st.pop.sel+(e.key==='ArrowDown'?1:n-1))%n; renderAtPop(); return; }
      if(e.key==='Enter'||e.key==='Tab'){ e.preventDefault(); atPick(st.pop.sel); return; }
    }
    if(e.key==='Enter'&&!e.shiftKey){ e.preventDefault(); ACT.send(); }
    return;
  }
  if(e.key==='Enter'&&el.id==='newTask'){ ACT.taskAdd(); return; }
  if(e.key==='Enter'&&el.id==='newNote'){ ACT.noteAdd(); return; }
  if(e.key==='Enter'&&el.dataset&&el.dataset.askfree){ const b=el.parentNode.querySelector('[data-act="askFree"]'); if(b) ACT.askFree(b); return; }
  if(typing||e.ctrlKey||e.metaKey||e.altKey) return;
  if($('#layer .mask')) return;
  if(e.key==='ArrowLeft') setTheme(st.ti-1); else if(e.key==='ArrowRight') setTheme(st.ti+1);
});
document.addEventListener('dragstart',e=>{ const el=e.target&&e.target.closest&&e.target.closest('[data-drag]'); if(!el) return; st.drag=el.dataset.drag; el.classList.add('dragging'); try{ e.dataTransfer.setData('text/plain',st.drag); e.dataTransfer.effectAllowed='move'; }catch(_){} });
document.addEventListener('dragend',()=>{ st.drag=null; $$('.dragging,.over').forEach(x=>x.classList.remove('dragging','over')); });
/* ── 附件：拖进来、粘贴 ── */
function addAtts(rid,ups){ if(!ups.length) return; const l=st.atts[rid]=st.atts[rid]||[]; ups.forEach(u=>{ if(!l.some(x=>x.id===u.id)) l.push(u); }); if(l.length>12){ l.length=12; toast('一句话最多带 12 个附件'); } if(st.roomId===rid){ renderAtts(); const ta=$('#inp'); if(ta) ta.focus(); } }
async function uploadFiles(files){
  const rid=st.roomId; if(!rid||!files.length) return;
  const list=[...files].slice(0,12); st.upBusy[rid]=(st.upBusy[rid]||0)+list.length; renderAtts();
  for(const f of list){
    try{
      if(!f.size) throw new Error('「'+f.name+'」是空的（文件夹不能直接拖进来）');
      if(f.size>200*1048576) throw new Error('「'+f.name+'」太大了（上限 200 MB）。大文件请点回形针从本机选，那样只把路径交给 agent，不复制');
      const res=await fetch('/api/upload?r='+encodeURIComponent(rid)+'&name='+encodeURIComponent(f.name||'file'),{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:f});
      let j=null; try{ j=await res.json(); }catch(e){}
      if(!res.ok||!j||!j.ok) throw new Error((j&&j.error)||('上传失败（'+res.status+'）'));
      const l=R[rid]; if(l){ l.ups=l.ups||[]; if(!l.ups.some(x=>x.id===j.up.id)) l.ups.push(j.up); }
      addAtts(rid,[j.up]);
    }catch(e){ toast((e&&e.message)||String(e),5200); }
    finally{ st.upBusy[rid]=Math.max(0,(st.upBusy[rid]||1)-1); if(st.roomId===rid) renderAtts(); }
  }
}
const hasFiles=e=>{ const t=e.dataTransfer&&e.dataTransfer.types; return !!t&&[...t].indexOf('Files')>=0; };
let dropT=null;
document.addEventListener('dragover',e=>{ if(st.drag||!hasFiles(e)||!st.loaded) return; e.preventDefault(); e.dataTransfer.dropEffect='copy'; document.body.classList.add('dropping'); clearTimeout(dropT); dropT=setTimeout(()=>document.body.classList.remove('dropping'),180); });
document.addEventListener('drop',e=>{ if(st.drag||!hasFiles(e)||!st.loaded) return; e.preventDefault(); document.body.classList.remove('dropping'); if($('#layer .mask')){ toast('先关掉弹窗，再把文件拖到聊天区'); return; } go(uploadFiles(e.dataTransfer.files)); });
document.addEventListener('paste',e=>{ const el=e.target; if(!el||el.id!=='inp') return; const fl=e.clipboardData&&e.clipboardData.files; if(!fl||!fl.length) return; e.preventDefault();
  const stamp=new Date().toTimeString().slice(0,8).replace(/:/g,''); go(uploadFiles([...fl].map((f,i)=>(/^image\.\w+$/.test(f.name)||!f.name)?new File([f],'粘贴的图片-'+stamp+(i?'-'+i:'')+'.'+((f.type.split('/')[1]||'png').replace('jpeg','jpg').replace(/[^a-z0-9]/g,'')||'png'),{type:f.type}):f))); });
document.addEventListener('dragover',e=>{ if(!st.drag) return; const el=e.target&&e.target.closest&&e.target.closest('[data-drop]'); if(!el||el.dataset.drop===st.drag) return; e.preventDefault(); $$('.over').forEach(x=>{ if(x!==el) x.classList.remove('over'); }); el.classList.add('over'); });
document.addEventListener('drop',e=>{ if(!st.drag) return; const el=e.target&&e.target.closest&&e.target.closest('[data-drop]'); if(!el) return; e.preventDefault(); const id=st.drag; st.drag=null; go(api('setParent',{r:st.roomId,id,p:el.dataset.drop||null})); });
window.addEventListener('beforeunload',()=>{ const ta=$('#inp'); if(ta&&st.roomId) st.drafts[st.roomId]=ta.value; });

/* ═══════════ 启动 ═══════════ */
applyTheme(theme());
connect();
