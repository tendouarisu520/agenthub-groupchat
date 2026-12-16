'use strict';
/* AgentHub 界面 · 第 2 部分：状态副本与渲染。数据都来自 Hub（本机服务），这里只负责画出来。 */
const st={atts:{},upBusy:{},ti:0,themes:THEMES.map(t=>Object.assign({},t)),roomId:null,tab:'members',rp:innerWidth>=1180,mode:'chat',showOff:false,dots:{},drag:null,pop:null,dlg:null,
  feat:{},env:{},drafts:{},shown:{},online:false,loaded:false,want:null};
const R={}; let ORDER=[];
const PAGE=300;
const cur=()=>R[st.roomId]||null;
const theme=()=>st.themes[st.ti]||st.themes[0];
const PERM={ask:'每一步都先问你',edit:'改文件自动放行，跑命令先问',all:'全部自动放行'};

function toast(t,ms){ const el=document.createElement('div'); el.className='toast'; el.textContent=t; $('#toasts').appendChild(el); setTimeout(()=>el.remove(),ms||2800); }
function brief(t,n){ t=String(t).replace(/@[a-zA-Z][\w-]*\s*/g,'').replace(/^\/\w+\s*/,'').replace(/\s+/g,' ').trim(); n=n||30; return t.length>n?t.slice(0,n)+'…':t; }
function recount(r){ const out=[]; r.msgs.forEach(m=>(m.ex||[]).forEach(x=>{ if(x.pending) out.push({m,x}); })); r.pend=out; }
function pendingList(r){ return r.pend||[]; }
function pendingOf(aid){ let n=0; ORDER.forEach(id=>{ pendingList(R[id]).forEach(p=>{ if(p.m.from===aid) n++; }); }); return n; }
function busyOf(a,room){
  if(room&&room.busy&&room.busy[a.id]) return {room:room.id,label:room.busy[a.id]};
  for(const id of ORDER){ const r=R[id]; if(r.busy&&r.busy[a.id]) return {room:id,label:r.busy[a.id]}; }
  return null;
}
function statusOf(a,room){
  if(!ready(a)) return {cls:'off',text:STATE_TXT[a.state]||'未安装'};
  if(pendingOf(a.id)) return {cls:'wait',text:'等你处理'};
  const b=busyOf(a,room);
  if(b){ const other=b.room!==st.roomId&&R[b.room]; return {cls:'work',text:(other?'在「'+other.name+'」':'')+b.label}; }
  return {cls:'idle',text:'空闲'};
}
const childrenOf=(room,aid)=>room.members.filter(id=>room.hier[id]===aid);
function isUnder(room,node,anc){ let p=room.hier[node]; let guard=0; while(p&&guard++<20){ if(p===anc) return true; p=room.hier[p]; } return false; }
const members=room=>room.members.filter(id=>ready(A[id]));
const nearBottom=s=>s.scrollHeight-s.scrollTop-s.clientHeight<160;
const toBottom=s=>{ s.scrollTop=s.scrollHeight; };
const findMsg=(r,id)=>{ for(let i=r.msgs.length-1;i>=0;i--) if(r.msgs[i].id===id) return r.msgs[i]; return null; };
const fmtK=n=>{ n=+n||0; return n>=1000?(n/1000).toFixed(n>=100000?0:1)+'k':String(n); };

/* ── 左栏 ── */
function lastSnippet(r){
  for(let i=r.msgs.length-1;i>=0;i--){ const m=r.msgs[i]; if(m.t||!m.text) continue;
    return (m.from==='me'?'你':ag(m.from).name)+'：'+m.text.replace(/[`*#|]/g,'').replace(/\s+/g,' ').slice(0,40); }
  return '还没有消息';
}
function renderLeft(){
  const el=$('#left'); const sc=$('.lscroll',el); const top=sc?sc.scrollTop:0; let waitAll=0;
  const rooms=ORDER.map(id=>{ const r=R[id]; const pend=pendingList(r).length; const busy=Object.keys(r.busy||{}).length>0; waitAll+=pend;
    return '<div class="room '+(id===st.roomId?'on':'')+'" data-act="room" data-id="'+esc(id)+'" style="--rc:'+esc(r.color)+'" title="'+esc(r.name)+'"><span class="ico">'+ic(r.icon)+'</span><div class="tx hide-n"><div class="nm">'+esc(r.name)+'</div><div class="sn">'+esc(lastSnippet(r))+'</div></div>'
      +(pend?'<span class="badge" title="有 '+pend+' 件事等你处理">'+pend+'</span>':(busy?'<span class="live" title="有 agent 在工作"></span>':((r.unread&&id!==st.roomId)?'<span class="badge un" title="有 '+r.unread+' 条新消息">'+(r.unread>99?'99+':r.unread)+'</span>':'')))+'</div>'; }).join('');
  const on=agl().filter(ready), off=agl().filter(a=>!ready(a));
  const row=a=>{ const s=statusOf(a,null); return '<div class="ag '+(ready(a)?'':'off')+'" data-act="agent" data-id="'+esc(a.id)+'" title="'+esc(a.name)+'">'+av(a,'s28',s.cls)+'<div class="tx hide-n"><div class="nm">'+esc(a.name)+'</div><div class="sn">'+esc(s.text)+'</div></div></div>'; };
  el.innerHTML='<div class="brand"><span class="logo">'+ic('layers')+'</span><b class="hide-n">AgentHub</b></div>'
    +'<div class="lscroll"><div class="sect hide-n"><span>房间</span><button class="ib sm" data-act="newRoom" title="新建房间">'+ic('plus')+'</button></div>'+rooms
    +'<button class="ib show-n nrn" data-act="newRoom" title="新建房间">'+ic('plus')+'</button>'
    +'<div class="sect hide-n"><span>agent 名册 · 可用 '+on.length+'</span><button class="ib sm" data-act="addAgent" title="添加 / 接入 agent">'+ic('plus')+'</button></div>'+on.map(row).join('')
    +(st.env.detecting?'<div class="more hide-n" style="cursor:default">'+ic('refresh')+'正在检查本机装了哪些 agent…</div>':'')
    +(off.length?'<div class="more hide-n" data-act="toggleOff">'+ic(st.showOff?'down':'chevr')+'还没接入的 '+off.length+' 个</div>'+(st.showOff?off.map(row).join(''):''):'')
    +'</div><div class="lfoot"><button class="btn sm" data-act="theme" title="改风格">'+ic('drop')+'<span class="hide-n">改风格</span></button><button class="btn sm" data-act="addAgent" title="添加 / 接入 agent"><span class="hide-n ihold">'+ic('plus')+'</span><span class="show-n">'+ic('users')+'</span><span class="hide-n">加 agent</span></button></div>';
  $('.lscroll',el).scrollTop=top;
  document.title=(waitAll?'('+waitAll+' 件事等你) ':'')+'AgentHub';
}

/* ── 房间头部 ── */
function renderHead(){
  const r=cur(); if(!r) return;
  const iso=r.iso==='shared'?'共享目录'+(st.feat.mail?' · 文件认领':''):'各自独立副本';
  $('#rhead').innerHTML='<span class="av s28" style="--ac:'+esc(r.color)+';--ai:#fff">'+ic(r.icon)+'</span><h1>'+esc(r.name)+'</h1>'
    +'<div class="meta hide-s"><span class="chip" title="工作目录：'+esc(r.dir)+'">'+ic('folder')+esc(r.dir)+'</span><span class="chip" data-act="roomSet" style="cursor:pointer" title="隔离方式：'+iso+'（点击修改）">'+ic('lock')+iso+'</span>'
    +(r.lead?'<span class="chip acc" title="总指挥：'+esc(ag(r.lead).name)+'">'+ic('award')+'总指挥：'+esc(ag(r.lead).name)+'</span>':'')+'</div><span class="sp"></span>'
    +'<div class="stack">'+r.members.map(id=>'<span class="sm1" data-act="memMenu" data-id="'+esc(id)+'" data-from="head">'+av(ag(id),'s28')+'</span>').join('')+'</div>'
    +'<button class="ib" data-act="invite" title="邀请 agent 进房间">'+ic('plus')+'</button><button class="ib" data-act="roomSet" title="房间设置">'+ic('sliders')+'</button><button class="ib '+(st.rp?'on':'')+'" data-act="rp" title="右侧面板">'+ic('panel')+'</button>';
}

/* ── 消息流 ── */
function streamHTML(r){
  const n=st.shown[r.id]||PAGE, from=Math.max(0,r.msgs.length-n);
  return (from>0?'<div class="older"><button class="btn sm" data-act="older">显示更早的消息（还有 '+from+' 条）</button></div>':'')+r.msgs.slice(from).map(m=>msgHTML(m,r)).join('');
}
function renderStream(){ const r=cur(); if(!r) return; const s=$('#stream'); s.innerHTML=streamHTML(r); toBottom(s); }
// 重画整个消息流但保持滚动位置，并保住正在写的回答
function refreshStream(){
  const r=cur(); if(!r) return; const s=$('#stream'), top=s.scrollTop, keep={};
  $$('input[data-askfree]',s).forEach(i=>{ if(i.value) keep[i.dataset.m]=i.value; });
  const fid=document.activeElement&&document.activeElement.dataset&&document.activeElement.dataset.askfree?document.activeElement.dataset.m:null;
  s.innerHTML=streamHTML(r); s.scrollTop=top;
  $$('input[data-askfree]',s).forEach(i=>{ if(keep[i.dataset.m]) i.value=keep[i.dataset.m]; if(fid&&i.dataset.m===fid) i.focus(); });
}
function renderTyping(){
  const r=cur(); if(!r) return; const ids=Object.keys(r.busy||{});
  $('#typing').innerHTML=ids.length?'<span class="dots"><i></i><i></i><i></i></span><span>'+ids.map(id=>'<b style="color:'+esc(ag(id).color)+'">'+esc(ag(id).name)+'</b> '+esc(r.busy[id])).join('，')+'</span><span class="sp"></span><button class="btn sm bad" data-act="stop" title="让这个房间里正在干活的 agent 都停下">'+ic('stop')+'停止</button>':'';
}
function tagHTML(t){ return '<span class="chip '+esc(t.c||'')+'"'+(t.ac?' style="--ac:'+esc(t.ac)+'"':'')+'>'+(t.i?ic(t.i):'')+esc(t.l)+'</span>'; }
const mediaUrl=(r,o,v)=>'/api/media?r='+encodeURIComponent(r.id)+'&o='+encodeURIComponent(o.id)+'&v='+(v||o.ver);
function thumbHTML(r,o){
  return '<div class="thumb" data-act="lightbox" data-o="'+esc(o.id)+'" data-v="'+o.ver+'" title="'+esc(o.path||o.title)+'">'
    +(o.kind==='vid'?'<video src="'+mediaUrl(r,o)+'#t=0.1" preload="metadata" muted></video><div class="playb"><i>'+ic('play')+'</i></div>':'<img src="'+mediaUrl(r,o)+'" loading="lazy" alt="">')
    +'<span class="ver">v'+o.ver+'</span><div class="cap"><span>'+esc(o.title)+'</span></div></div>';
}
const diffHTML=(lines,cls)=>'<div class="diff '+(cls||'')+'">'+lines.map(l=>'<div class="'+(/[hadc]/.test(l[0])?l[0]:'c')+'">'+esc(l.slice(1))+'</div>').join('')+'</div>';
function exHTML(x,m,room,i){
  const d=' data-m="'+esc(m.id)+'" data-i="'+i+'"';
  switch(x.type){
  case 'tool':
    return '<div class="toolc '+(x.open?'open':'')+'"><div class="th" data-act="toolToggle"'+d+'>'+ic('terminal')+'<span>'+esc(x.title)+'</span>'+ic(x.open?'up':'chevd')+'</div><div class="tl">'+x.items.map(s=>'<div>'+esc(s)+'</div>').join('')+'</div></div>';
  case 'apv': {
    const s=x.state; let foot;
    if(s==='pending') foot='<button class="btn pri sm" data-act="apv" data-d="ok"'+d+'>'+ic('check')+'允许这一次</button><button class="btn sm" data-act="apv" data-d="always"'+d+' title="之后在这个房间里，它的同类操作（'+(x.bucket==='edit'?'改文件':'运行命令这一类')+'）不再问你">本房间内总是允许</button><button class="btn sm bad" data-act="apv" data-d="no"'+d+'>拒绝</button>';
    else foot='<span class="chip '+(s==='no'?'bad':'ok')+'">'+ic(s==='no'?'x':'check')+(s==='ok'?'已允许这一次':s==='always'?'已设为本房间内总是允许':'已拒绝')+'</span>';
    return '<div class="card apv '+(s==='pending'?'':(s==='no'?'no':'ok'))+'"><div class="ch">'+ic('shield')+esc(x.title)+'<span class="sp"></span><small>'+esc(x.why||'')+'</small></div><div class="cb"><div class="cmd">'+esc(x.cmd)+'</div>'+(x.pv&&x.pv.length?diffHTML(x.pv,'pv'):'')+'</div><div class="cf">'+foot+'</div></div>'; }
  case 'ask': {
    let foot;
    if(x.pending){
      foot=x.opts.map((o,k)=>'<button class="btn sm '+(k===0?'pri':'')+'" data-act="askPick" data-k="'+k+'"'+d+'>'+esc(o)+'</button>').join('');
      if(x.free) foot+='<div class="askfree"><input class="inp" data-askfree="1"'+d+' placeholder="'+(x.opts.length?'或者直接写你的回答，回车发送':'写下你的回答，回车发送')+'"><button class="btn sm" data-act="askFree"'+d+'>发送</button></div>';
    } else foot='<span class="chip ok" style="height:auto;white-space:normal;padding:2px 8px">'+ic('check')+'你的回答：'+esc(x.answer)+'</span>';
    const descs=(x.descs||[]).map((t,k)=>t?'<div class="askdesc"><b>'+esc(x.opts[k])+'</b>：'+esc(t)+'</div>':'').join('');
    return '<div class="card apv '+(x.pending?'':'ok')+'"><div class="ch">'+ic('alert')+'需要你拿主意</div><div class="cb">'+inl(x.q)+(x.pending?descs:'')+'</div><div class="cf">'+foot+'</div></div>'; }
  case 'cmp': {
    const cols=x.cols.map((c,ci)=>{ const a=ag(c.a);
      return '<div class="col '+(x.picked===c.a?'pick':'')+'" style="--ac:'+esc(a.color)+'"><div class="colh">'+av(a,'s22')+esc(a.name)+(x.picked===c.a?'<span class="chip ok">'+ic('check')+'已采纳</span>':'')+'</div><div class="ct'+(c.streaming?' cur':'')+'" data-col="'+ci+'">'+md(c.text)+'</div>'
        +(c.cmt?'<div class="cmt">'+inl(c.cmt)+'</div>':'')+(x.done&&!x.picked?'<div><button class="btn sm" data-act="cmpPick" data-a="'+esc(c.a)+'"'+d+'>采纳这个</button></div>':'')+'</div>'; }).join('');
    return '<div class="card cmp"><div class="ch">'+ic('layers')+'群发对比<small>'+esc(brief(x.q,40))+'</small><span class="sp"></span><small>'+x.cols.length+' 个回答</small></div><div class="cols">'+cols+'</div>'
      +(x.done?'<div class="cf">'+(x.picked?'<span class="chip ok">'+ic('check')+'已采纳 '+esc(ag(x.picked).name)+' 的方案</span>':'')+(x.cmted?'':'<button class="btn sm" data-act="cmpCross"'+d+'>'+ic('repeat')+'让他们互相点评</button>')+'<span class="sp"></span><small style="color:var(--faint)">采纳后会记到「信箱」的留言板里</small></div>':'')+'</div>'; }
  case 'flow': {
    const steps=x.steps.map(s=>'<div class="step '+esc(s.s||'')+'">'+esc(s.l)+'</div>').join('');
    return '<div class="card"><div class="ch">'+ic('repeat')+'接力互审<small>'+esc(brief(x.task,34))+'</small><span class="sp"></span>'+av(ag(x.author),'s22')+'<small>写</small>'+ic('arrow')+av(ag(x.reviewer),'s22')+'<small>审</small></div><div class="cb"><div class="steps">'+steps+'</div></div><div class="cf"><span class="chip">第 '+x.round+' / '+x.max+' 轮</span>'
      +(x.verdict?'<span class="chip '+(x.verdict==='pass'?'ok':'warn')+'">'+(x.verdict==='pass'?'审稿通过':x.verdict==='stop'?'已中止':'到轮数上限，交给你定')+'</span>':'<span class="chip acc">进行中</span>')+'<span class="sp"></span>'+(x.sum?'<small style="color:var(--muted)">'+esc(x.sum)+'</small>':'')+'</div></div>'; }
  case 'plan': {
    const SC={todo:['待办',''],doing:['进行中','acc'],wait:['等你','warn'],done:['完成','ok'],fail:['没做完','bad']};
    const rows=x.items.map(it=>{ const c=SC[it.state||'todo']||SC.todo; return '<div class="row">'+av(ag(it.to),'s22')+'<div class="tt">'+esc(it.title)+'</div><span class="chip '+c[1]+'">'+c[0]+'</span></div>'; }).join('');
    let foot;
    if(x.state==='review') foot='<button class="btn pri sm" data-act="planOk"'+d+'>'+ic('check')+'同意，开工</button><button class="btn sm" data-act="planRedo"'+d+'>让它重新拆</button><span class="sp"></span><small style="color:var(--faint)">拆完先给你过目</small>';
    else foot='<span class="chip '+(x.state==='done'?'ok':x.state==='stop'?'warn':'acc')+'">'+(x.state==='done'?'全部完成':x.state==='stop'?'已中止':x.state==='plan'?'正在重新拆':'执行中')+'</span><span class="sp"></span><button class="btn sm ghost" data-act="tab" data-tab="tasks">'+ic('columns')+'在任务面板里看</button>';
    return '<div class="card plan"><div class="ch">'+ic('award')+'总指挥的拆解<small>'+esc(brief(x.title,34))+'</small></div><div class="cb">'+(rows||'<div class="empty">正在拆解…</div>')+'</div><div class="cf">'+foot+'</div></div>'; }
  case 'disc': {
    const dd=x.d; const run=dd.state!=='done';
    const ppl=dd.parts.map(p=>{ const a=ag(p.a); return '<span class="pp '+(run&&dd.speaking===p.a?'now':'')+'" style="--ac:'+esc(a.color)+'">'+av(a,'s22')+esc(a.name)+stanceChip(p.stance,p.custom)+'</span>'; }).join('');
    let rd=''; for(let k=1;k<=dd.rounds;k++) rd+='<i class="'+(k<=dd.round?'on':'')+'"></i>';
    let foot;
    if(!run) foot='<span class="chip ok">'+ic('check')+'讨论结束</span>'+(dd.minutes?'':'<button class="btn sm" data-act="discMinutes"'+d+'>'+ic('file')+'让谁出一份纪要</button>');
    else foot='<span class="chip acc">'+(dd.state==='paused'?'已暂停':'进行中')+'</span><button class="btn sm" data-act="discPause"'+d+'>'+ic(dd.state==='paused'?'play':'pause')+(dd.state==='paused'?'继续':'暂停')+'</button>'
      +'<button class="btn sm" data-act="discMore"'+d+'>'+ic('plus')+'加一轮</button><button class="btn sm bad" data-act="discEnd"'+d+'>结束讨论</button><span class="sp"></span><small style="color:var(--warn)">你随时可以在下面插话</small>';
    return '<div class="card"><div class="ch">'+ic('flag')+'讨论<span class="sp"></span><span class="rounds">'+rd+'</span><small>第 '+Math.max(1,Math.min(dd.round,dd.rounds))+' / '+dd.rounds+' 轮</small></div><div class="cb"><div style="font-weight:600;margin-bottom:8px">'+inl(dd.topic)+'</div><div class="ppl">'+ppl+'</div></div><div class="cf">'+foot+'</div></div>'; }
  case 'gal': { const items=(x.items||[]).map(id=>room.outs.find(o=>o.id===id)).filter(Boolean); return items.length?'<div class="gal">'+items.map(o=>thumbHTML(room,o)).join('')+'</div>':''; }
  case 'doc': { const dc=room.docs.find(q=>q.id===x.did); return dc?'<div class="filechip" data-act="doc" data-id="'+esc(dc.id)+'">'+ic('file')+'<div><b>'+esc(dc.title)+'</b><br><small>点开查看，也收在右侧「产出」里</small></div></div>':''; }
  case 'deleg': { const a=ag(x.to); return '<div class="deleg" style="--ac:'+esc(a.color)+'">'+ic('corner')+'交给子代理 '+av(a,'s22')+'<b>'+esc(a.name)+'</b><span>'+esc(x.task)+'</span><span class="chip '+(x.done?(x.fail?'warn':'ok'):'acc')+'">'+(x.done?(x.fail?'没做完':'结果已交回'):'进行中')+'</span></div>'; }
  }
  return '';
}
/* ── 附件：发出去的话里用「（附件：路径）」带着；显示时把它们收成一排小卡片 ── */
const ATT_RE=/（附件：([^（）\n]+)）/g;
const upUrl=(r,u)=>'/api/upload?r='+encodeURIComponent(r.id)+'&u='+encodeURIComponent(u.id);
const sizeTxt=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?Math.round(n/1024)+' KB':(n||0)+' B';
function splitAtt(text){ const paths=[]; const t=String(text||'').replace(ATT_RE,(m,p)=>{ paths.push(p.trim()); return ''; }).replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim(); return {t,paths}; }
function attHTML(room,paths){
  return '<div class="attrow">'+paths.map(p=>{
    const u=(room.ups||[]).find(x=>x.path===p), name=u?u.name:fileName(p)[1];
    if(u&&u.kind==='img') return '<div class="attimg" data-act="upView" data-u="'+esc(u.id)+'" title="'+esc(name)+'"><img src="'+upUrl(room,u)+'" loading="lazy" alt=""></div>';
    if(u&&u.kind==='vid') return '<div class="attimg" data-act="upView" data-u="'+esc(u.id)+'" title="'+esc(name)+'"><video src="'+upUrl(room,u)+'#t=0.1" preload="metadata" muted></video><div class="playb"><i>'+ic('play')+'</i></div></div>';
    return '<span class="att" title="'+esc(p)+'">'+ic('clip')+'<b>'+esc(name)+'</b>'+(u?'<small>'+sizeTxt(u.size)+'</small>':'')+'</span>';
  }).join('')+'</div>';
}
function renderAtts(){
  const el=$('#atts'), r=cur(); if(!el||!r) return;
  const list=(st.atts[r.id]||[]), busy=st.upBusy[r.id]||0;
  el.hidden=!list.length&&!busy;
  el.innerHTML=list.map(u=>'<span class="att">'+(u.kind==='img'?'<img src="'+upUrl(r,u)+'" alt="">':ic(u.kind==='vid'?'play':'clip'))+'<b>'+esc(u.name)+'</b><small>'+sizeTxt(u.size)+'</small><button class="ib sm" data-act="attDel" data-u="'+esc(u.id)+'" title="不带这个附件">'+ic('x')+'</button></span>').join('')
    +(busy?'<span class="att dash">'+ic('refresh')+'<b>正在传 '+busy+' 个文件…</b></span>':'');
}
function msgHTML(m,room){
  if(m.t==='day') return '<div class="day" id="'+esc(m.id)+'">'+esc(m.text)+'</div>';
  if(m.t==='sys') return '<div class="sys" id="'+esc(m.id)+'"><span>'+(m.icon?ic(m.icon):'')+'<span>'+inl(m.text)+'</span></span></div>';
  const exs=m.ex||[];
  if(m.t==='card') return '<div class="crow" id="'+esc(m.id)+'">'+exs.map((x,i)=>exHTML(x,m,room,i)).join('')+'</div>';
  const me=m.from==='me', a=ag(m.from);
  const cls=['m']; if(me) cls.push('me'); else cls.push('b-'+(a.bubble||'soft')); if(m.sub) cls.push('sub');
  let style=me?'':'--ac:'+esc(a.color)+';--ai:'+ink(a.color)+';'; if(m.sub&&A[m.sub]) style+='--pc:'+esc(A[m.sub].color)+';';
  let pre='',post='';
  exs.forEach((x,i)=>{ const h=exHTML(x,m,room,i); if(!h) return; if(x.pos==='pre') pre+='<div class="ex pre">'+h+'</div>'; else post+='<div class="ex">'+h+'</div>'; });
  const sa=me?splitAtt(m.text):null;
  const body=(sa&&sa.paths.length)?((sa.t?'<div class="bd">'+md(sa.t)+'</div>':'')+attHTML(room,sa.paths)):((m.text||m.streaming)?'<div class="bd'+(m.streaming?' cur':'')+'">'+md(m.text)+'</div>':'');
  const to=m.to&&A[m.to]?'<span class="to">'+ic('arrow')+atHTML(A[m.to])+'</span>':'';
  return '<div class="'+cls.join(' ')+'" id="'+esc(m.id)+'" style="'+style+'">'+av(a,'')+'<div class="main"><div class="hd"><span class="who">'+esc(a.name)+'</span>'+to+(m.tags||[]).map(tagHTML).join('')+'<span class="tm">'+esc(m.time||'')+'</span></div>'+pre+body+post+'</div></div>';
}

/* ── 输入区 ── */
const MODES=[['chat','对话','msg',null],['all','群发对比','layers',null],['review','接力互审','repeat','review'],['disc','讨论','flag','disc'],['lead','交给总指挥','award','lead']];
function autoGrow(ta){ ta.style.height='auto'; ta.style.height=Math.min(150,ta.scrollHeight)+'px'; }
function renderComposer(){
  const r=cur(); if(!r) return;
  $('#composer').innerHTML='<div class="modes" id="modes"></div><div class="boxwrap"><div class="atpop" id="atpop" hidden></div><div class="box"><div class="atts" id="atts" hidden></div><textarea id="inp" rows="1"></textarea><div class="row"><button class="ib" data-act="atBtn" title="点名">'+ic('at')+'</button><button class="ib" data-act="attach" title="附件：从本机选文件。也可以直接把文件拖进来，或者粘贴截图">'+ic('clip')+'</button><span class="hint" id="hint"></span><button class="btn pri sm" data-act="send">'+ic('send')+'发送</button></div></div></div>';
  const ta=$('#inp'); ta.value=st.drafts[r.id]||''; autoGrow(ta);
  renderAtts();
  renderModes();
}
function renderModes(){
  const r=cur(), box=$('#modes'); if(!r||!box) return; const dOn=r.disc&&r.disc.state!=='done';
  if(MODES.some(m=>m[0]===st.mode&&m[3]&&!st.feat[m[3]])) st.mode='chat';
  box.innerHTML=MODES.map(m=>{ const off=m[3]&&!st.feat[m[3]]; return '<button class="mode '+(st.mode===m[0]?'on':'')+(off?' dis':'')+'" data-act="mode" data-mode="'+m[0]+'"'+(off?' title="这种协作方式还没做好，下一期开放"':'')+'>'+ic(m[2])+m[1]+'</button>'; }).join('');
  let t='',warn=false,ph='';
  if(dOn){ t='讨论进行中：你现在发的话算插话，下一位发言的 agent 会先回应它'; warn=true; ph='插一句…'; }
  else if(st.mode==='chat'){ t=(r.lead&&r.fallback==='lead')?'不点名的话，由总指挥 '+ag(r.lead).name+' 来接':'@谁，谁才回答；不点名只记在房间里'; ph='说点什么。输入 @ 点名，/all 群发'; }
  else if(st.mode==='all'){ t='同一个问题发给房间里所有 agent，回答并排对比'; ph='要群发的问题'; }
  else if(st.mode==='review'){ t='写下任务，发送后选谁写、谁审、最多几轮'; ph='要做并互审的任务'; }
  else if(st.mode==='disc'){ t='写下议题，发送后选参与者、各自立场和轮数'; ph='要讨论的议题'; }
  else { t='写下大任务，发送后选总指挥，由它拆开派给其他 agent'; ph='要交给总指挥的大任务'; }
  const hint=$('#hint'); hint.dataset.base=t; hint.dataset.warn=warn?'1':''; $('#inp').placeholder=ph;
  addrHint();
}
// 「对话」模式下，一边写一边提示这句话会交给谁：开头 @ 的才算点名，句子中间再 @ 到的只是提到
function addressedBy(text,r){
  const byH=h=>{ const id=r.members.find(x=>A[x]&&A[x].handle===h.toLowerCase()); return id||null; };
  const pick=s=>{ const ids=[]; let all=false; s.replace(/@([a-zA-Z][a-zA-Z0-9_-]*)/g,(m,h)=>{ if(h.toLowerCase()==='all'){ all=true; return m; } const id=byH(h); if(id&&ids.indexOf(id)<0) ids.push(id); return m; }); return {ids,all}; };
  const all=pick(text), lead=/^\s*((?:@[a-zA-Z][a-zA-Z0-9_-]*[\s,，、和跟与]*)+)/.exec(text), first=lead?pick(lead[1]):null;
  if(!first||(!first.ids.length&&!first.all)) return {ids:all.ids,all:all.all,refs:[]};
  return {ids:first.ids,all:first.all,refs:all.ids.filter(id=>first.ids.indexOf(id)<0)};
}
function addrHint(){
  const hint=$('#hint'), ta=$('#inp'), r=cur(); if(!hint||!ta||!r) return;
  let t=hint.dataset.base||'', warn=!!hint.dataset.warn;
  if(st.mode==='chat'&&!(r.disc&&r.disc.state!=='done')){
    const a=addressedBy(ta.value,r);
    if(a.refs.length&&!a.all) t='这句话只交给 '+a.ids.map(id=>ag(id).name).join('、')+'；句中提到的 '+a.refs.map(id=>ag(id).name).join('、')+' 不会被叫起来（想让它也回答，把 @ 写在开头）';
  }
  hint.textContent=t; hint.className='hint'+(warn?' warn':'');
}

/* ── 右侧面板 ── */
const TABS=[['members','成员','branch'],['tasks','任务','columns'],['outs','产出','box'],['mail','信箱','mail'],['cost','花费','bars']];
const PANES={};
function renderTabs(){ const el=$('#tabs'); if(!el) return; el.innerHTML=TABS.map(t=>'<button class="tab '+(st.tab===t[0]?'on':'')+'" data-act="tab" data-tab="'+t[0]+'">'+ic(t[2])+t[1]+(st.dots[t[0]]?'<i class="nd"></i>':'')+'</button>').join(''); }
function renderRight(){
  document.body.classList.toggle('rp-closed',!st.rp);
  const el=$('#right'), r=cur(); if(!st.rp||!r){ el.innerHTML=''; return; }
  st.dots[st.tab]=false;
  const ae=document.activeElement; const keep=(ae&&el.contains(ae)&&ae.id)?{id:ae.id,v:ae.value,s:ae.selectionStart}:null;
  const sc=$('.pane',el); const top=sc?sc.scrollTop:0;
  el.innerHTML='<div class="rtop"><div class="tabs" id="tabs"></div><button class="ib rpx" data-act="rp" title="收起面板（Esc）">'+ic('x')+'</button></div><div class="pane">'+PANES[st.tab](r)+'</div>';
  renderTabs(); $('.pane',el).scrollTop=top;
  if(keep){ const n=document.getElementById(keep.id); if(n){ n.value=keep.v; n.focus(); try{ n.setSelectionRange(keep.s,keep.s); }catch(e){} } }
}
function treeHTML(r,pid){
  return r.members.filter(id=>(r.hier[id]||null)===pid).map(id=>{
    const a=ag(id), s=statusOf(a,r), kids=treeHTML(r,id);
    const dp=(r.disc&&r.disc.state!=='done')?r.disc.parts.find(p=>p.a===id):null;
    return '<div class="tr"'+(st.feat.deleg?' draggable="true" data-drag="'+esc(id)+'" data-drop="'+esc(id)+'"':' style="cursor:default"')+'>'+(st.feat.deleg?ic('grip','gr'):'')+av(a,'s28',s.cls)+'<div class="tx"><div class="nm">'+esc(a.name)
      +(r.lead===id?'<span class="chip acc">'+ic('award')+'总指挥</span>':'')+(pid?'<span class="chip ag" style="--ac:'+esc(ag(pid).color)+'">子代理</span>':'')+(dp?stanceChip(dp.stance,dp.custom):'')
      +'</div><div class="sn">'+esc(s.text)+'</div></div><button class="ib sm" data-act="memMenu" data-id="'+esc(id)+'" title="更多">'+ic('more')+'</button></div>'+(kids?'<div class="kids">'+kids+'</div>':'');
  }).join('');
}
PANES.members=r=>'<div class="ph"><span>'+(st.feat.deleg?'编组（拖动来指定上下级）':'成员')+'</span><button class="btn sm" data-act="invite">'+ic('plus')+'邀请</button></div>'
  +(st.feat.deleg?'<div class="dropzone" data-drop="">拖到这里 = 放回顶层，不隶属于谁</div>':'')+(treeHTML(r,null)||'<div class="empty">房间里还没有 agent，点「邀请」拉一个进来。</div>')
  +(st.feat.deleg?'<div class="note" style="margin-top:10px">把任意一个 agent 拖到另一个 agent 身上，它就成了对方的<b>子代理</b>：上级干活时可以把子任务交给它，它做完把结果交回上级。不分厂商，谁都可以当谁的下级。也可以点右边的「…」来指定。<br>层级超过两层会明显变慢、变贵，这里不拦，只提醒。</div>':'')
  +'<div class="ph"><span>房间设置</span><button class="btn sm ghost" data-act="roomSet">'+ic('sliders')+'修改</button></div>'
  +'<div class="note"><div class="kv"><span>工作目录</span><span style="font-family:var(--mono);font-size:12px;overflow-wrap:anywhere">'+esc(r.dir)+'</span><span>隔离方式</span><span>'+(r.iso==='shared'?'共享目录'+(st.feat.mail?'，靠文件认领防冲突':''):'每个 agent 一份独立副本')+'</span><span>放行策略</span><span>'+PERM[r.perm]+'</span><span>不点名时</span><span>'+((r.fallback==='lead'&&r.lead)?'由总指挥来接':'没人回答，只记录')+'</span></div></div>';
const TSTATE=[['wait','等你'],['doing','进行中'],['todo','待办'],['done','完成']];
function taskHTML(r,t){
  const a=t.to&&A[t.to];
  const opts='<option value="">未分配</option>'+members(r).map(id=>'<option value="'+esc(id)+'" '+(t.to===id?'selected':'')+'>'+esc(ag(id).name)+'</option>').join('');
  return '<div class="tk"><div class="t">'+esc(t.title)+'</div><div class="b">'+(a?av(a,'s22'):'')+(t.state==='todo'?'<select data-chg="taskAssign" data-id="'+esc(t.id)+'">'+opts+'</select>':'<span>'+(a?esc(a.name):'未分配')+'</span>')+'<span class="chip">'+esc(t.src)+'</span>'+(t.why?'<span style="color:var(--warn)">'+esc(t.why)+'</span>':'')
    +((t.state==='todo'&&t.to)?'<button class="btn sm" data-act="taskStart" data-id="'+esc(t.id)+'">'+ic('play')+'开始</button>':'')+(t.state!=='doing'?'<span style="flex:1"></span><button class="ib sm" data-act="taskDel" data-id="'+esc(t.id)+'" title="删掉这个任务">'+ic('x')+'</button>':'')+'</div></div>';
}
PANES.tasks=r=>{
  let h='<div class="ph"><span>任务</span><button class="btn sm ghost" data-act="kanban">'+ic('columns')+'看板视图</button></div>'
    +'<div class="addrow" style="margin:0 0 12px"><input class="inp" id="newTask" placeholder="新任务，回车添加"><button class="btn sm" style="height:auto" data-act="taskAdd">'+ic('plus')+'</button></div>';
  if(!r.tasks.length) h+='<div class="empty">还没有任务。可以手动加一个，分配给某个 agent 后点「开始」'+(st.feat.lead?'；也可以把大任务交给总指挥，由它拆出来':'')+'。</div>';
  TSTATE.forEach(s=>{ const l=r.tasks.filter(t=>t.state===s[0]); if(l.length) h+='<div class="ph"><span>'+s[1]+' · '+l.length+'</span></div>'+l.map(t=>taskHTML(r,t)).join(''); });
  return h;
};
function fileName(p){ const k=Math.max(p.lastIndexOf('/'),p.lastIndexOf('\\')); return k<0?['',p]:[p.slice(0,k),p.slice(k+1)]; }
const copyLeft=r=>Object.keys(r.copies||{}).reduce((n,id)=>n+((r.copies[id]||{}).n||0),0);
function copiesHTML(r){   // 独立副本模式：每个 agent 的副本里还没合并的改动
  const cs=r.copies||{}, ids=r.members.filter(id=>cs[id]);
  if(!ids.length) return '<div class="empty">每个 agent 第一次干活时，Hub 会给它建一份项目副本。它改的文件先留在副本里，列在这里，由你决定合并进主目录还是丢弃。</div>';
  return ids.map(id=>{ const c=cs[id], a=ag(id), n=c.n||0, fl=c.files||[], dis=r.busy[id]?' disabled title="它正在干活，等它停下再处理"':'';
    return '<div class="cph" style="--ac:'+esc(a.color)+'" title="副本在：'+esc(c.dir||'')+'">'+av(a,'s22')+'<b>'+esc(a.name)+' 的副本</b>'+(n?'<span class="chip warn">'+n+' 个没合并</span>':'<span class="chip">没有待处理的</span>')+'<span class="sp"></span>'
      +(n?'<button class="btn sm bad ghost" data-act="copyDropAsk" data-a="'+esc(id)+'"'+dis+'>丢弃</button><button class="btn sm pri" data-act="copyMerge" data-a="'+esc(id)+'"'+dis+'>合并</button>':'')+'</div>'
      +fl.map(f=>{ const nm=fileName(f.path); return '<div class="fr" data-act="diff" data-p="'+esc(f.path)+'" data-a="'+esc(id)+'" title="'+esc(f.path)+'">'+ic('file')+'<span class="p"><b>'+esc(nm[1])+'</b> <span style="color:var(--faint)">'+esc(nm[0])+'</span></span>'
        +(f.nested?'<span class="chip warn" title="它在副本里放了另一个 git 项目">嵌套的 git 项目</span>':f.st==='add'?'<span class="chip ok">新文件</span>':f.st==='del'?'<span class="chip bad">删除</span>':'')+((f.add||f.del)?'<span class="plus">+'+f.add+'</span><span class="minus">−'+f.del+'</span>':(f.st==='mod'?'<span class="chip">有改动</span>':''))+'</div>'; }).join('')
      +(n>fl.length?'<div class="empty">还有 '+(n-fl.length)+' 个文件没列出来，合并、丢弃时会一起处理。</div>':'')
      +(c.skipped?'<div class="empty">建副本时，主目录里有 '+c.skipped+' 个没纳入 git 的大文件没有带进来。</div>':''); }).join('');
}
PANES.outs=r=>{
  const cp=r.iso==='copy';
  let h='<div class="ph"><span>文件改动</span><span class="chip">'+(cp?'独立副本':'共享目录')+'</span></div>';
  if(cp) h+=copiesHTML(r)+'<div class="ph"><span>已经合并进主目录的</span></div>';
  h+=r.files.length?r.files.slice().sort((a,b)=>(b.ts||0)-(a.ts||0)).map(f=>{ const c=r.claims.find(q=>q.path===f.path), n=fileName(f.path);
    return '<div class="fr" data-act="diff" data-p="'+esc(f.path)+'" title="'+esc(f.path)+'">'+ic('file')+'<span class="p"><b>'+esc(n[1])+'</b> <span style="color:var(--faint)">'+esc(n[0])+'</span></span>'+(c?'<span class="chip ag" style="--ac:'+esc(ag(c.by).color)+'" title="'+esc(ag(c.by).name)+' 认领中">'+ic('lock')+'</span>':'')
      +(f.out?'<span class="chip warn" title="这个文件不在房间的工作目录里">目录外</span>':'')
      +(f.gone?'<span class="chip bad">已删除</span>':(f.add||f.del)?'<span class="plus">+'+f.add+'</span><span class="minus">−'+f.del+'</span>':'<span class="chip" title="是通过命令改的，没有逐行记录">有改动</span>')+av(ag(f.by),'s22')+'</div>'; }).join(''):'<div class="empty">'+(cp?'还没有。合并过的文件会记在这里。':'还没有改动。agent 改过的文件会列在这里，点开能看逐行改了什么。')+'</div>';
  h+='<div class="ph"><span>产出物</span></div>';
  h+=r.outs.length?'<div class="pgal">'+r.outs.slice().reverse().map(o=>thumbHTML(r,o)).join('')+'</div>':'<div class="empty">agent 在工作目录里生成的图片、视频会集中在这里。</div>';
  h+='<div class="ph"><span>文档与纪要</span></div>';
  h+=r.docs.length?r.docs.map(d=>'<div class="fr" data-act="doc" data-id="'+esc(d.id)+'">'+ic('file')+'<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+esc(d.title)+'</span>'+av(ag(d.by),'s22')+'</div>').join(''):'<div class="empty">讨论纪要、汇总报告会放在这里。</div>';
  return h;
};
PANES.mail=r=>{
  let h='<div class="ph"><span>留言板（房间里的 agent 都看得到）</span></div>';
  h+=r.notes.length?r.notes.map((n,i)=>'<div class="ml"><div class="h">'+(n.by==='me'?'你':esc(ag(n.by).name))+'<span class="tm"><button class="ib sm" data-act="noteDel" data-i="'+i+'" title="删除">'+ic('x')+'</button></span></div>'+inl(n.text)+'</div>').join(''):'<div class="empty">还没有留言。这里写的约定，每个 agent 进房间干活前都会先看到。</div>';
  h+='<div class="addrow"><input class="inp" id="newNote" placeholder="加一条约定或提醒，回车保存"><button class="btn sm" style="height:auto" data-act="noteAdd">'+ic('plus')+'</button></div>';
  if(!st.feat.mail) return h+'<div class="ph"><span>agent 之间的消息、文件认领</span></div><div class="empty">这两项在下一期开放。</div>';
  h+='<div class="ph"><span>agent 之间的消息 · '+r.mails.length+'</span></div>';
  h+=r.mails.length?r.mails.slice().reverse().slice(0,80).map(x=>'<div class="ml"><div class="h">'+av(ag(x.from),'s22')+esc(ag(x.from).name)+ic('arrow')+av(ag(x.to),'s22')+esc(ag(x.to).name)+'<span class="tm">'+esc(x.time)+'</span></div><div style="color:var(--muted)">'+inl(x.text.length>110?x.text.slice(0,110)+'…':x.text)+'</div></div>').join(''):'<div class="empty">agent 直接发给对方的消息在这里留档，同时也出现在聊天流里。</div>';
  h+='<div class="ph"><span>文件认领 · '+r.claims.length+'</span></div>';
  h+=r.claims.length?r.claims.map((c,i)=>{ const n=fileName(c.path); return '<div class="fr" style="cursor:default" title="'+esc(c.path)+'">'+ic('lock')+'<span class="p"><b>'+esc(n[1])+'</b></span>'+av(ag(c.by),'s22')+'<button class="btn sm ghost" data-act="claimDel" data-i="'+i+'">释放</button></div>'; }).join(''):'<div class="empty">共享目录模式下，agent 改文件前先认领，别的 agent 看到就会绕开。</div>';
  return h;
};
const winName=m=>m>=10000?'本周':m>=1400?Math.round(m/1440)+' 天窗口':m>=60?Math.round(m/60)+' 小时窗口':(m||'')+' 分钟窗口';
PANES.cost=r=>{
  const ids=r.members.slice(); Object.keys(r.cost||{}).forEach(id=>{ if(ids.indexOf(id)<0&&r.cost[id]) ids.push(id); });
  const tot=ids.reduce((s,id)=>s+(r.cost[id]||0),0); const mx=Math.max(1,...ids.map(id=>r.cost[id]||0));
  let h='<div class="ph"><span>本房间用量（千 token）</span></div>';
  h+='<div class="note" style="margin-bottom:14px"><div style="display:flex;align-items:center;gap:8px;margin-bottom:6px"><b style="flex:1">合计 '+tot.toFixed(1)+'k，上限</b><input class="inp" id="budget" type="number" min="50" step="50" value="'+r.budget+'" style="width:92px;padding:3px 6px" data-chg="budget"><span>k</span></div><div class="meter"><b style="width:'+Math.min(100,tot/r.budget*100).toFixed(0)+'%;background:'+(tot>r.budget?'var(--danger)':'var(--accent)')+'"></b></div><div style="margin-top:6px">'+(tot>r.budget?'<span style="color:var(--danger)">已超上限：下一次派活前会先停下，等你放行。</span>':'到上限后，下一次派活前会先停下，等你放行。')+'</div></div>';
  h+=ids.map(id=>{ const a=ag(id), v=r.cost[id]||0, c=(r.costx||{})[id];
    let d=c?('新输入 '+fmtK(c.in)+' · 输出 '+fmtK(c.out)+(c.cached?' · 另有缓存读取 '+fmtK(c.cached):'')+' · '+c.turns+' 轮'+(c.approx?'<br>约数：它不报精确用量，这里按它的上下文占用估的':'')):'还没有用量';
    if(a.rate&&a.rate.usedPercent!=null) d+='<br>订阅额度：'+winName(a.rate.windowMins)+'已用 '+Math.round(a.rate.usedPercent)+'%<div class="meter thin"><b style="width:'+Math.min(100,Math.round(a.rate.usedPercent))+'%;opacity:.55"></b></div>';
    return '<div class="cr" style="--ac:'+esc(a.color)+'"><div class="rh">'+av(a,'s22')+'<b>'+esc(a.name)+'</b><span>'+v.toFixed(1)+'k</span></div><div class="meter"><b style="width:'+(v/mx*100).toFixed(0)+'%"></b></div><div class="costd">'+d+'</div></div>'; }).join('');
  h+='<div class="note">合计只算「新输入 + 输出」；缓存读取便宜得多，单独列出。金额各家算法不一样，这里不显示，以各家账单为准。</div>';
  return h;
};

function renderAll(){ if(!st.loaded||!cur()) return; applyTheme(theme()); renderLeft(); renderHead(); renderStream(); renderTyping(); renderComposer(); renderRight(); toBottom($('#stream')); }   // 输入区画出来以后消息区会变矮，最后再滚一次到底
function lookAll(){ if(!st.loaded||!cur()) return; renderLeft(); renderHead(); refreshStream(); renderTyping(); renderRight(); }
function saveUi(){ try{ localStorage.setItem('agenthub.ui',JSON.stringify({roomId:st.roomId,tab:st.tab,showOff:st.showOff})); }catch(e){} }
function switchRoom(id){
  if(!R[id]) return;
  const ta=$('#inp'); if(ta&&st.roomId) st.drafts[st.roomId]=ta.value;
  st.roomId=id; R[id].unread=0; st.dots={}; st.pop=null; saveUi();
  renderLeft(); renderHead(); renderStream(); renderTyping(); renderComposer(); renderRight(); toBottom($('#stream'));
}
/* 推送来得很密的时候，把要重画的部分攒一下再画 */
const need=new Set(); let needT=null;
function later(k){ need.add(k); if(!needT) needT=setTimeout(flushLater,30); }
function flushLater(){
  needT=null; if(!st.loaded||!cur()){ need.clear(); return; }
  const n=new Set(need); need.clear();
  if(n.has('all')){ lookAll(); renderModes(); return; }
  if(n.has('left')) renderLeft(); if(n.has('head')) renderHead(); if(n.has('stream')) refreshStream(); if(n.has('typing')) renderTyping();
  if(n.has('modes')) renderModes(); if(n.has('right')) renderRight(); else if(n.has('tabs')) renderTabs();
}
