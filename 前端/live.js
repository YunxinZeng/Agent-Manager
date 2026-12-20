// Agent Manager · same shell, live data. This entry never imports the simulated task list.
let directWindows=location.hash.startsWith('#windows/');
const launchParts=location.hash.slice(directWindows?9:1).split('/');
let launchTicket=directWindows&&/^[0-9a-f]{64}$/.test(launchParts[1])?launchParts[1]:'';
const secret=launchParts[0]||sessionStorage.getItem('agent.session');
if(location.hash){sessionStorage.setItem('agent.session',secret);history.replaceState(null,'',location.pathname)}
let data,proj=-1,page=nav.some(x=>x[0]===sessionStorage.getItem('am.page'))?sessionStorage.getItem('am.page'):'home',mobile=false,compact=localStorage.getItem('compact')==='true',modal='',focusId='',tab='all',snap,rev='',busy=false,frameUrls=new Map(),watchers=new Map(),frameIndex=-1,extra=false;
sessionStorage.removeItem('am.page');
const st={queue:'排队中',held:'暂缓',requested:'待授权',planning:'派单中',plan:'待确认派单',executing:'执行中',manual:'待手动交接',review:'待验收',unknown:'待核对',done:'已验收',failed:'失败',stopping:'停止中',cancelled:'已取消',rejected:'已退回',interrupted:'曾中断'};
const run=j=>['planning','executing','stopping'].includes(j.state);
const attention=j=>['review','requested','manual','plan','unknown','failed','interrupted'].includes(j.state);
const testJob=j=>['browser','win32'].includes(j.receiver.id);
const jobs=()=>snap.jobs.filter(j=>!testJob(j)&&(proj<0||j.project===data.projects[proj]));
const pending=()=>jobs().filter(attention);
const byId=id=>snap.agents.find(a=>a.id===id);
const job=id=>snap.jobs.find(j=>j.id===id);
const engines=()=>snap.agents.filter(a=>a.kind!=='desktop');
const direct={id:'direct',model:''};
const fmt=v=>new Date(v).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
const card=()=>snap?.workbuddy?.dispatch||{status:'off'};
const cardWords=()=>snap.workbuddy?.install==='disabled'?'请先在 WorkBuddy 信任并启用连接器':({ready:'自动接单已就绪',waiting:'已通知，等待领取',busy:'正在处理上一单',off:'接单卡未连接',origin:'连接来源未通过检查',opening:'等待接单卡连接',other:'已有另一张接单卡',unsupported:'此宿主不支持主动发送',paused:'自动接单已暂停',unconfirmed:'上次派送待核对'})[card().status]||'等待确认';
const cardHelp='请调用 agent_manager_workbuddy 的 open_workbuddy_dispatch 打开自动接单卡。只打开一次，不要自行领取或轮询。卡片保持在线时，仅当收到我从管理器发出的带交接码的请求，才调用 take_workbuddy_job 领取，并用 report_workbuddy_result 回填。不要读取文件或执行命令。';
function autoField(id){
 return `<div class="wbToggle" id="${id}" hidden><div class="previewbar"><label class="checkline"><input type="checkbox" name="automatic" checked>自动交给 WorkBuddy</label>${btn('连接说明','circle-help','wbhelp')}</div><small class="wbHealth"></small></div>`;
}
function wbHint(){
 return cardWords()+(card().online?'。只在派单时唤起当前会话，可能消耗积分。':'。请在专用会话打开接单卡，离线时只排队。')
}
function wbSetup(){
 if(modal==='create'&&$('createWb')){
  // Keep the live form (including its file input and permission choices) intact.
  let guide=$('wbGuide');
  if(!guide){
   guide=document.createElement('div');guide.id='wbGuide';
   guide.innerHTML='<p>把这条指令发到 WorkBuddy 的专用新会话，保留接单卡。</p><textarea id="wbPrompt" readonly aria-label="接单卡初始化指令"></textarea>'+btn('复制初始化指令','copy','copyWB');
   $('createWb').append(guide);$('wbPrompt').value=cardHelp;
  }else guide.hidden=!guide.hidden;
  return
 }
 modal='wbhelp';
 dialog('WorkBuddy 自动接单',`<p>${esc(wbHint())}</p><h3>首次使用或会话失效时</h3><p>把下方指令发到 WorkBuddy 的专用新会话，等待接单卡显示在线。请保持会话打开。</p><br><textarea id="wbPrompt" readonly style="width:100%;height:130px">${esc(cardHelp)}</textarea><div class="note">${ic('shield-check')}同一个会话会保留上下文，不要混用不同保密范围的任务。卡片不发送文件、终端指令或任务正文，也不执行付费定时轮询。</div>${foot(btn('返回','','close')+btn('复制初始化指令','copy','copyWB','','primary'))}`)
}
const stateFlag=j=>j.state==='manual'&&j.wbAuto?`<span class="status ${j.wbClaimed&&!j.error?'run':'wait'}"><i></i>${j.error?'待核对':j.wbClaimed?'已领取':j.wbWake?'已通知':'自动排队'}</span>`:j.state==='manual'&&j.receiver.id==='workbuddy'&&j.wbClaimed?'<span class="status run"><i></i>已领取</span>':j.state==='manual'&&j.workbuddyQueue?'<span class="status wait"><i></i>待领取</span>':testJob(j)&&j.verified?'<span class="status run"><i></i>自检通过</span>':`<span class="status ${run(j)||j.state==='done'?'run':j.state==='review'?'check':attention(j)?'wait':'idle'}"><i></i>${st[j.state]}</span>`;
const titleOf=id=>id==='direct'?'我直接派单':byId(id)?.name||id;
const describe=t=>titleOf(t.id)+(t.id==='direct'||byId(t.id)?.fixed?'':' · '+(t.model||'实例默认'));
const iconOf=(a,size=30)=>a?.logo!=null?logo(a.logo,size):`<span class="brand generic" style="width:${size}px;height:${size}px">${ic(a?.kind==='desktop'?'monitor':'bot',Math.max(15,size-10))}</span>`;
const connected=a=>['checked','ready','connected'].includes(a.status);
const agentFlag=a=>`<span class="status ${connected(a)?'run':a.status==='found'?'check':['error','auth'].includes(a.status)?'wait':''}"><i></i>${({inactive:'待信任或启用',registered:'已安装 · 待唤起',connected:'MCP 已连接',found:'已发现',checked:'接口已检测',offline:'离线',missing:'未检测到',ready:'本机测试',manual:'手动交接',auth:'需凭据',error:'检测异常'})[a.status]||'待检测'}</span>`;
const allBtn=(s,a,v)=>btn(s,'arrow-right',a,v,'primary');
async function api(route,payload,blob=false,keepalive=false){
 const r=await fetch('/api/'+route,{keepalive,method:payload===undefined?'GET':'POST',cache:'no-store',headers:{Authorization:'Bearer '+secret,...(payload===undefined?{}:{'Content-Type':'application/json'})},body:payload===undefined?undefined:JSON.stringify(payload)});
 if(!r.ok){
   const msg=(await r.json().catch(()=>({}))).error||'请求失败 '+r.status;
   throw Object.assign(Error(typeof englishStatus==='function'?englishStatus(msg):msg),{status:r.status})
 }
 if(blob)return r.blob();
 const result=await r.json();return typeof englishResponse==='function'?englishResponse(route,result):result
}
function warn(e){
 let msg=e?.message||String(e);
 if($('modal').open){
  let t=$('issue');if(!t){t=document.createElement('div');t.id='issue';t.className='note warn';$('modal').querySelector('.mBody').append(t)}
  t.textContent=msg;t.scrollIntoView({block:'nearest'});
 }else notice(msg,true)
}
function navItem([id,icon,label]){
 const n=id==='desks'?rooms().length:id==='tasks'?jobs().filter(j=>run(j)||j.state==='queue').length:id==='review'?pending().length:0;
 return `<button class="navitem ${page===id?'selected':''}" title="${label}" aria-label="${label}" ${act('nav',id)}>${ic(icon,19)}<span>${label}</span>${count(n)}</button>`
}
nav[4][2]='Agent 接入';
function navigate(dest,f='all'){
 close();page=dest;tab=f;mobile=false;render();window.scrollTo(0,0)
}
let syncId=0,appliedSync=0;
async function sync(force=false){
 const ticket=++syncId;
 const next=await api('state');
 if(ticket<appliedSync)return;appliedSync=ticket;
 const id=next.version+':'+JSON.stringify(next.windowsConnect)+':'+next.windowsDesktop+':'+JSON.stringify(next.rooms||[])+':'+next.workbuddy?.dispatch?.status+':'+JSON.stringify(next.agents.map(a=>[a.status,a.models.length,a.error]));
 if(!next.windowsConnect?.opening){cancelling=false;revealFeedback=''}
 if(next.windowsConnect?.prompt==='foreground')revealFeedback='';
 snap=next;data=snap.settings;
 if(proj>=data.projects.length)proj=-1;
 const repaint=force||rev!==id||page==='resources';
 rev=id;
 if(repaint&&(force||!['settings','roles','skills'].includes(page))){
  if(!force&&page==='home'&&$('quick')?.contains(document.activeElement)){
   const saved=$('quick');const target=saved.parentElement;
   const holder=document.createElement('div');holder.innerHTML=home();
   while(saved.nextElementSibling)saved.nextElementSibling.remove();
   const upcoming=holder.querySelector('#quick');while(upcoming.nextElementSibling)target.appendChild(upcoming.nextElementSibling);
   target.querySelector('.metrics').replaceWith(holder.querySelector('.metrics'));
   target.querySelector('.roomSection').replaceWith(holder.querySelector('.roomSection'));
   chooseRoom(saved);quickHint();showFrames();paintRooms();
  }else render()
 }
 if(repaint&&$('roomMode')&&!$('roomForm').querySelector('.signinStrip'))scopeHint();
 if(repaint&&$('roomForm')?.querySelector('.signinStrip'))updateSignIn();
 if(modal==='create'&&$('modal').open&&repaint){chooseRoom($('createForm'));refreshHint()}
 if(modal==='room'&&$('modal').open&&repaint)viewRoom(roomFocusId,true);
 if(repaint)paintRooms();
 if(modal==='job'&&$('modal').open&&repaint)await inspect(focusId,true);
 if(watchers.size)refreshWatchers();
}
function render(){
 document.title='Agent Manager · '+nav.find(x=>x[0]===page)[2];
 const selfTestOpen=page==='desks'&&document.querySelector('.selftest')?.open;
 const keep=page==='home'&&$('quick')?.dataset.dirty?$('quick'):null;
 const html=({home,desks,tasks,projects,agents:agentsPage,roles,skills,resources,review,settings})[page]();
 $('app').className=(compact?'compact ':'')+(mobile?'mobileOpen':'');
 $('app').innerHTML=sidebar()+`<div class="scrim" ${act('collapse')}></div><div class="work">${topbar(true)}<main>${data.paused?'<div class="note holdBar">队列已暂停，已运行的任务仍会继续。'+lineBtn('恢复调度','pause')+'</div>':''}${html}</main></div>`;
 if(keep&&$('quick'))$('quick').replaceWith(keep);
 if($('quick'))chooseRoom($('quick'),keep?'update':'initial');
 if(selfTestOpen)document.querySelector('.selftest').open=true;
 quickHint();showFrames();paintRooms()
}
async function change(patch){await api('settings',patch);await sync(true)}
const pause=()=>btn(data.paused?'恢复队列':'暂停队列',data.paused?'play':'pause','pause');
const tag=t=>`<span class="tag">${esc(t)}</span>`;
function metrics(){
 return `<div class="metrics">${[
 ['运行中任务','activity',jobs().filter(run).length,'#a293ff','tasks','run','并发上限 '+data.cap],
 ['已检测接口','bot',engines().filter(connected).length,'#60d8b0','agents','','共 '+engines().length+' 个入口'],
 ['待我处理','inbox',pending().length,'#edb468','review','','审批与验收'],
 ['已验收','circle-check',jobs().filter(j=>j.state==='done').length,'#72abff','tasks','done','当前项目范围']
 ].map(([label,icon,num,col,a,f,h])=>`<button class="stat panel" style="--stat:${col}" ${act('metric',a+','+f)}><span class="statLabel">${ic(icon,17)}${label}</span><strong>${num}</strong><small class="metricNote">${h}</small></button>`).join('')}</div>`;
}
function rowList(list){
 if(!list.length)return blank('暂无任务记录');
 return `<div class="rows"><div class="tr tablehead"><span>任务名称</span><span>接收方</span><span>状态</span><span>时间</span></div>${list.map(j=>`<div class="tr bodyRow"><button ${act('job',j.id)} class="rowName"><span style="--type:var(--accent)">${ic(j.frameCount?'monitor':'list-todo',16)}</span><b class="truncate">${esc(j.name)}</b></button><span class="line who">${iconOf(byId(j.receiver.id),19)}<span class="truncate">${esc(titleOf(j.receiver.id))}${j.roomName?`<small class="truncate jobDesk">${esc(j.roomName)}</small>`:''}</span></span>${stateFlag(j)}<span class="time">${fmt(j.updated).slice(-5)}</span></div>`).join('')}</div>`;
}
function todo(j){
 return `<button class="todo" ${act('job',j.id)}><span class="todoIcon ${j.state==='review'?'violet':'amber'}">${ic(j.state==='review'?'clipboard-check':'shield-alert')}</span><span class="todoCopy"><b class="truncate">${esc(j.name)}</b><small class="truncate">${esc(describe(j.receiver))}</small></span><span class="goAct">${st[j.state]}</span></button>`
}
function scene(j,idx=-1){
 let n=idx<0?j.frameCount-1:idx;
 return `<img data-frame="${j.id}/frame/${n}" alt="当前任务的本机截图">`
}
async function urlFor(s){
 if(!frameUrls.has(s)){
  frameUrls.set(s,api('jobs/'+s,undefined,true).then(b=>URL.createObjectURL(b)));
  if(frameUrls.size>48){let old=frameUrls.keys().next().value;frameUrls.get(old).then(u=>URL.revokeObjectURL(u)).catch(()=>{});frameUrls.delete(old)}
 }
 return frameUrls.get(s)
}
function showFrames(){
 for(const el of document.querySelectorAll('img[data-frame]:not([src])')){
  const s=el.dataset.frame;urlFor(s).then(u=>{if(el.isConnected&&el.dataset.frame===s)el.src=u}).catch(()=>{el.alt='画面不可用';frameUrls.delete(s)})
 }
}
function tile(a,j,k){
 const desktop=a.kind==='desktop',cur=j?.state==='planning'?j.sender:j?.receiver;
 const label=desktop?(a.id==='browser'?'无头浏览器':'后台表单自检'):a.label;
 const r=room(j?.roomId),win=isWindows(r)&&j?.roomGeneration===r.generation;
 return `<article class="panel deskCard"><div class="dHead">${iconOf(a)}<b class="truncate">${esc(a.name)}</b><span class="push"></span>${j?stateFlag(j):agentFlag(a)}${mini(j?'job':'agent','ellipsis','详情',j?.id||a.id)}</div>
 <button class="${win?'roomSurface roomThumb':'screen liveScreen'}" ${win?act('roomView',r.id):j?act('job',j.id):desktop?act('deskTest',a.id):act('new',a.id)} style="--hue:${colors[k%4]}">
 ${win?roomSurface(r):j?.frameCount?scene(j):`<div class="liveScene">${ic(desktop?'monitor':j?'terminal':'layers-3',25)}<strong>${esc(j?describe(cur):label)}</strong><span>${esc(j?.summary||j?.blocked||j?.last||(desktop?'开始本机表单验证':'新建任务'))}</span></div>`}
 <span class="expand">${ic(j?'maximize-2':'plus',15)}</span></button>
 <button class="dFoot" ${j?act('job',j.id):desktop?act('deskTest',a.id):act('new',a.id)}><span class="truncate">${esc(j?.name||(desktop?'运行本机验证':a.models.length+' 个候选模型'))}</span>
 <small class="truncate">${esc(j?.blocked||j?.error||j?.last||(desktop?'仅操作自有表单':'查看可用模型与派单设置'))}</small>
 <span class="pct">${j?.progress!=null?j.progress+'%':ic('chevron-right',15)}</span></button></article>`;
}
function latest(id){return jobs().filter(j=>j.receiver.id===id).sort((a,b)=>b.updated-a.updated)[0]}
function quickPair(s,r){
 return `<div class="pair"><div><h3>${ic('send-horizontal',17)} 谁派单</h3>${choice('派单人',s,true)}</div><div class="arrow">${ic('arrow-right',20)}</div><div><h3>${ic('inbox',17)} 谁执行</h3>${choice('执行人',r)}</div></div>`
}
function quickForm(){
 return `<form id="quick" class="panel block quick"><div class="sectionHead"><h2>安排任务</h2><span class="push"></span><div class="actions">${btn('我直接派单','user-round','preset','direct')}${btn('Codex 派给千问','workflow','preset','pair')}${byId('workbuddy')?.bridge?btn('派给 WorkBuddy','send-horizontal','preset','workbuddy'):''}</div></div>
 <div id="quickPair">${quickPair(data.sender,data.receiver)}</div>${roomSelect()}${autoField('quickWb')}
 <label class="field">要做什么？<textarea name="request" required maxlength="8000" placeholder="例如，把下面这段会议记录整理成待办清单，列出负责人和截止日期。"></textarea></label>
 <div class="previewbar"><div id="routeSummary"></div><div class="actions">${btn('详细设置','sliders-horizontal','more')}${submit('创建任务')}</div></div>
 <div id="quickErr" role="alert" class="warn"></div></form>`
}
function quickHint(){
 const el=$('routeSummary');if(!el)return;
 const a=byId(document.querySelector('[data-picker="派单人"]').value),b=byId(document.querySelector('[data-picker="执行人"]').value);
 const aid=esc(a?.name),bid=esc(b?.name);
 if($('quickWb')){$('quickWb').hidden=!b?.bridge;$('quickWb').querySelector('.wbHealth').textContent=$('quick').elements.automatic.checked?wbHint():'手动模式需在客户端发送领单指令。'}
 el.innerHTML=`<small>${a?aid+' 先拟方案，你确认后再交给 '+bid:'你发出要求，'+bid+(b?.bridge?($('quick').elements.automatic.checked?' 将通过接单卡处理。':' 需在客户端领取。'):b?.manual?' 需要手动交接。':' 直接执行。')}${data.paused?' 队列暂停。':' '+checkGame(b,room($('quick').elements.roomId.value))}</small>`
}
function workStrip(show){
 if(!show.length)return '';
 return `<section class="deskSection"><div class="sectionHead"><h2>正在工作</h2><span class="push"></span>${lineBtn('全部任务','nav','tasks')}</div><div class="deskGrid">${show.map((j,k)=>tile(byId(j.receiver.id)||{id:j.receiver.id,name:j.receiver.id},j,k)).join('')}</div></section>`
}
function home(){
 const recent=jobs().sort((a,b)=>b.updated-a.updated);
 const show=recent.filter(run).slice(0,3);
 return head('工作台',pause()+createRoomBtn()+newButton())+metrics()+roomSection(true)+quickForm()+workStrip(show)+`<div class="bottomGrid"><section class="panel recents"><div class="sectionHead"><h2>最近任务</h2><span class="push"></span>${lineBtn('全部任务','nav','tasks')}</div>${rowList(recent.slice(0,5))}</section><section class="panel todoPanel"><div class="sectionHead"><h2>待我处理</h2>${count(pending().length)}<span class="push"></span>${mini('nav','arrow-up-right','查看全部','review')}</div>${pending().slice(0,3).map(todo).join('')||blank('暂无待处理事项')}<div class="safety">${ic('shield-check',17)}${data.game?'游戏模式 · 限制后台任务':'不自动操作主桌面'}<span class="push"></span>${lineBtn('设置','nav','settings')}</div></section></div>`
}
function tasks(){
 const list=jobs().filter(j=>tab==='all'||tab==='run'&&run(j)||tab==='attention'&&attention(j)||tab===j.state);
 return head('任务中心',pause()+newButton())+`<div class="toolbar">${tabs([['all','全部'],['run','运行中'],['queue','排队中'],['held','暂缓'],['attention','待处理'],['done','已验收']],tab,'filter')}<small>${list.length} 个任务</small></div><section class="panel tablePanel">${rowList(list)}</section>`
}
async function connections(){
 const {preferences,lastMcp,servers}=await api('connections');
 modal='connections';
 const row=(key,label,note)=>`<section class="mcpRow"><div class="line"><h3>${label}</h3><span class="push"></span><small>${preferences[key]?'已启用':'已禁用'}</small>${sw('mcpToggle',preferences[key],key,label)}</div>
  <p>${esc(note)}</p><details><summary>连接配置</summary><textarea readonly spellcheck="false" aria-label="${label} JSON">${esc(JSON.stringify(servers[key],null,2))}</textarea></details></section>`;
 dialog('MCP 连接管理',row('mcp','Codex / MCP',lastMcp?'上次请求 '+fmt(lastMcp):'允许外部客户端派单，模型请求仍需人工确认。')+
 row('workbuddy','WorkBuddy MCP',cardWords())+'<p>开关控制管理器是否接受该连接的请求，不会修改外部客户端配置。</p>'+foot(btn('关闭','','close')))
}
function agentsPage(){
 return head('Agent 接入',btn('MCP 连接管理','plug-2','connections')+btn('检测本地接口','refresh-cw','detect'),'只检查已安装的命令和本机服务。接口已检测不代表已登录或完成推理。')+
 `<div class="grid2">${engines().map(a=>`<section class="panel block"><div class="line">${iconOf(a,36)}<div><h2>${esc(a.name)}</h2><small>${esc(a.label)} ${esc(a.desktopVersion?' · 桌面版 '+a.desktopVersion:a.version||'')}</small></div><span class="push"></span>${agentFlag(a)}</div>
 <p class="desc">${esc(a.error||a.bridge&&(cardWords()+' · 自动排队 '+(card().awaiting||0)+' 项 · 手动 '+snap.workbuddy.pending+' 项')||a.manual&&'通过交接单手动发送并导入结果，未连接远程服务。'||a.status==='missing'&&'未在 PATH 中检测到可用程序。'||(a.models.length?a.models.length+' 个候选模型':a.kind==='acp'?'可按需获取可选模型。':'使用平台默认配置'))}</p>
 <div class="actions end">${btn('接入详情','plug-2','agent',a.id)}${a.manual?'':btn('检测','refresh-cw','probe',a.id)}${a.status==='missing'?'':btn(a.bridge?'分配任务':a.manual?'创建交接单':'派单','plus','new',a.id,'primary')}</div></section>`).join('')}</div>`
}
function desks(){
 const ds=snap.agents.filter(a=>a.kind==='desktop'),all=snap.jobs.filter(testJob);
 return head('后台桌面',btn('新建任务','plus','new')+createRoomBtn('primary'),'先创建桌面，再分配 Agent。任务结束或收起预览后，桌面仍会保留，直到你手动关闭。')+
 roomSection()+`<div class="roomInfo">${ic('shield-check',17)}<span>${windowsLimit}${windowsAgents}会话键鼠与主屏分开，仍共享本机账号和文件权限。后台工作窗口只展示任务内容，不含开始菜单和任务栏。WorkBuddy 仍在原客户端运行。</span></div>`+
 `<details class="panel block selftest"><summary>本机自检 · 测试后台输入与画面回传</summary>
 <p class="desc">只操作程序自己的测试表单，不会派给 AI。进度表示测试填表的笔数。成功只代表本次测试通过。</p>
 <div class="grid2">${ds.map((a,i)=>`<div>${tile(a,all.find(j=>j.receiver.id===a.id),i)}<div class="actions end">${btn('开始自检','play','deskTest',a.id,'primary')}</div></div>`).join('')}</div>
 <div class="sectionHead space"><h2>自检记录</h2></div><div class="tablePanel">${rowList(all)}</div></details>`;
}
function projects(){
 return head('项目空间',btn('新建项目','plus','newProject','','primary'),'项目按名称分组，每次执行分配独立目录。')+`<div class="grid2">${data.projects.map((p,i)=>box(esc(p),setting(snap.jobs.filter(j=>j.project===p).length+' 个任务',i===proj?'当前项目':'本机项目',btn('项目任务','list-todo','projectJobs',i)))).join('')}</div>`;
}
function review(){
 return head('成果验收')+`<div class="reviewCols">${box('待处理',pending().map(todo).join('')||blank('暂无待处理事项'))}${box('最近动态',jobs().sort((a,b)=>b.updated-a.updated).slice(0,7).map(j=>setting(esc(j.name),esc(j.last),mini('job','chevron-right','详情',j.id))).join('')||blank('暂无操作'))}</div><div class="sectionHead space"><h2>已验收</h2></div><section class="panel tablePanel">${rowList(jobs().filter(j=>j.state==='done'))}</section>`
}

function choice(key,v,send=false){
 const list=engines().filter(a=>!send||!a.fixed);
 const items=send?[{id:'direct',name:'我自己 · 不用模型拆解'},...list]:list;
 const a=items.find(a=>a.id===v?.id)||items[0];
 return `<div class="selector" data-key="${key}"><select aria-label="${key} Agent" data-picker="${key}">${items.map(x=>`<option value="${x.id}" ${x.id===a.id?'selected':''} ${x.status==='missing'?'disabled':''}>${esc(x.name)}${x.bridge?' · MCP 领单':x.manual?' · 手动':x.status==='missing'?' · 未安装':x.status==='offline'?' · 离线':''}</option>`).join('')}</select><div class="models">${models(key,a.id,v?.model||'')}</div></div>`;
}
function models(key,id,model=''){
 const a=byId(id);
 if(!a||a.fixed)return `<span class="modelHint">${!a?'只传原始任务':a.bridge?'在 WorkBuddy 中选择模型':a.manual?'生成手动交接单':'由平台决定模型'}</span>`;
 let opts=a.models.slice();if(model&&!opts.some(x=>x.id===model))opts.push({id:model,name:model});
 const name=key+' 模型',options=opts.map(x=>`<option value="${esc(x.id)}" ${model===x.id?'selected':''}>${esc(x.id)}</option>`).join('');
 return `<div class="modelLine"><select data-model="${key}" aria-label="${name}"><option value="">${a.kind==='ollama'?'选择本机模型':'使用实例默认模型'}</option>${options}${['ollama','codex'].includes(a.kind)&&opts.length?'':'<option value="!">手动填写模型 ID…</option>'}</select>${mini('fetchModels',a.kind==='acp'?'list-filter':'refresh-cw',a.kind==='acp'?'获取模型（可能新建空会话）':'刷新模型',key)}</div><input class="customModel" placeholder="模型 ID" aria-label="${name} ID" maxlength="180" hidden>`;
}
const readChoice=(k,allowBlank=false)=>{
 const root=document.querySelector('[data-key="'+k+'"]');
 const id=root.querySelector('[data-picker]').value;
 let model=root.querySelector('[data-model]')?.value||'';
 if(model==='!'){model=root.querySelector('.customModel').value.trim();if(!model)throw Error('请填写模型 ID')}
 if(!id)throw Error('请选择可用的 Agent');
 if(id==='ollama'&&!model&&!allowBlank)throw Error('请为 Ollama 选择具体模型');
 return {id,model}
};
function pair(s,r){
 return `<div class="pair"><div><h3>${ic('send-horizontal',16)} 派单方</h3>${choice('派单',s,true)}</div><div class="arrow">${ic('arrow-right')}</div><div><h3>${ic('inbox',16)} 接收方</h3>${choice('接收',r)}</div></div>`;
}
function roles(){
 return head('协作分工',btn('保存分工','save','saveRoles','','primary'),'可选同一平台的不同模型。对于自动派单，先生成工作说明，再调用接收方。')+
 box('默认派单组合',pair(data.sender,data.receiver)+`<div class="note">${ic('shield-check')}显式模型不可用时停止。工具调用和推理费用由各平台的登录状态、权限和计费方式决定。</div>`)+
 `<div class="space grid2">${roleNames.map((x,i)=>box(x,`<p class="desc">${roleNotes[i]}</p>${choice('角色'+i,data.roles[i])}`)).join('')}</div>`
}
function skills(){
 return head('技能与工具',btn('新建指令技能','plus','addSkill','','primary'),'将可复用的工作要求附加到接收方。提交时固定副本，不安装第三方脚本或授予工具权限。')+
 `<div class="grid2">${data.skills.map((s,i)=>box(esc(s.name),`<p class="desc pre">${esc(s.text)}</p><div class="agentChips">${engines().map(a=>`<button ${act('skill',i+','+a.id)} aria-pressed="${s.agents.includes(a.id)}">${iconOf(a,18)}${esc(a.name)}${ic(s.agents.includes(a.id)?'check':'plus',14)}</button>`).join('')}</div><div class="actions end">${btn('编辑','pencil','editSkill',i)}</div>`)).join('')||box('从第一条工作要求开始',`<p class="desc">例如，在交付前列出实测证据和未验证项。</p>${btn('新建指令技能','plus','addSkill')}`)}</div>`
}
function resources(){
 const r=snap.resources,gb=n=>(n/2**30).toFixed(1);
 return head('资源监控',lineBtn('调整策略','nav','settings'),'当前电脑的系统采样。模型使用量和显存尚未计入。')+`<div class="grid2">${[['CPU',r.cpu+'%',r.cpu],['系统内存',gb(r.ram-r.free)+' / '+gb(r.ram)+' GiB',(r.ram-r.free)*100/r.ram],['管理服务工作集',Math.round(r.rss/1048576)+' MiB',100*r.rss/r.ram],['在执行的任务',snap.jobs.filter(run).length+' / '+data.cap,100*snap.jobs.filter(run).length/data.cap]].map(([s,v,q],i)=>box(s,`<div class="rvalue">${v}</div><div class="meter"><i style="width:${Math.min(100,q)}%;background:${colors[i]}"></i></div>`)).join('')}</div>`
}
function settings(){
 return head('设置')+`<div class="twoCols">${box('任务调度',setting('游戏模式','允许 Windows 桌面上的 Codex、Claude 操作、后台工作窗口中的 Codex、Claude 只读任务、手动文字交接及自检。暂缓 Ollama、ACP 与 WorkBuddy 自动操作。已运行任务不会被强停。',sw('game',data.game,'','游戏模式'))+
 setting('暂停队列','只暂停新任务调度，保留正在执行的任务。',sw('pause',data.paused,'','暂停队列'))+
 setting('Ollama 独立运行','使用临时本机实例与高精度缓存，完成后释放。关闭后调用已有的 11434 服务。',sw('privateOllama',data.privateOllama,'','Ollama 独立运行'))+
 setting('最大并发','同一桌面的任务排队执行。',`<select id="cap" aria-label="最大并发">${[1,2,3,4].map(x=>`<option ${x===data.cap?'selected':''}>${x}</option>`).join('')}</select>`)+
 setting('停止本机服务','停止管理器与预览连接，保留桌面配置和已保存文稿。第三方任务可能仍在运行。',btn('停止','power','exit','','warn')))}
 ${box('本机数据',`<p class="desc pre">${esc(snap.home)}</p><p class="desc">任务、输出和验证图片仅保存在本机工作区。提交模型任务时所选平台会收到文本。请勿将密钥放入提示词。</p>${btn('关于接入','plug-2','about')}`)}</div>`
}
function create(agent, preset){
 modal='create';const recv=preset?.receiver||(agent?{id:agent,model:data.receiver.id===agent?data.receiver.model:''}:data.receiver);
 dialog('新建任务',`<form id="createForm">
 ${input('任务名称','<input name="title" required maxlength="100" placeholder="希望 Agent 完成什么？">')}
 <div class="formCols">${input('所属项目',`<select name="project">${options(data.projects,Math.max(proj,0))}</select>`)}${input('套用接收角色',`<select id="newRole" name="role"><option value="">自定义</option>${options(roleNames,-1)}</select>`)}</div>
 ${pair(preset?.sender||data.sender,recv)}${roomSelect()}
 ${autoField('createWb')}<label id="confirmLine" class="checkline"><input type="checkbox" name="confirm" checked>生成派单说明后先让我确认</label>
 ${input('任务要求与验收条件','<textarea name="prompt" maxlength="8000" placeholder="可提供文本、预期输出、禁止操作和验收条件"></textarea>')}
 <label class="field" id="attach" hidden>本地视觉输入（PNG / JPEG · 4 MiB 内）<input type="file" name="attachment" accept="image/png,image/jpeg"></label>
 <details><summary>可选 · 本地验收标准与资源</summary>${input('精确匹配预期（仅在本地比对，不随任务发送）','<input name="expected" maxlength="2500" placeholder="留空则手动验收">')}${data.privateOllama?'<small>独立 Ollama 仅在任务期间加载，结束即释放。</small>':'<label class="checkline"><input name="release" type="checkbox">Ollama 回答后立即卸载所选模型（可能影响其他任务）</label>'}</details><div class="note" id="routeNote"></div>${foot(btn('取消','','close')+submit('创建任务'))}</form>`,'dispatch',()=>{
  const f=$('createForm');
  if(preset){
   f.elements.title.value=preset.name;f.elements.prompt.value=preset.prompt;
   f.elements.automatic.checked=preset.automatic;
  }
  chooseRoom(f,'initial',preset?.roomId??null);f.elements.title.focus();refreshHint()
 })
}
function refreshHint(){
 if(!$('routeNote'))return;
 const send=document.querySelector('[data-picker="派单"]').value,recv=document.querySelector('[data-picker="接收"]').value;
 $('attach').hidden=recv!=='ollama'||send!=='direct';$('confirmLine').hidden=send==='direct';
 $('createWb').hidden=!byId(recv)?.bridge;$('createWb').querySelector('.wbHealth').textContent=$('createForm').elements.automatic.checked?wbHint():'手动模式需在客户端发送领单指令。';
 $('routeNote').textContent=(data.paused?'队列已暂停。':checkGame(byId(recv),room($('createForm').elements.roomId.value)))+(byId(recv)?.bridge?'WorkBuddy 的模型由桌面应用选择。':byId(recv)?.manual?'接收方为手动交接，需要你在对应平台发送并回填结果。':'仅提交此表单的文字和分配的指令技能。每个阶段在独立目录中运行，平台可能按量计费。')+(send!=='direct'?' 使用两次独立模型调用。':'')+(byId(recv)?.kind==='acp'||byId(send)?.kind==='acp'?' ACP 模型列表按钮可能创建一个空会话。':'')
}
function agentInfo(id){
 const a=byId(id);modal='agent';
 dialog(a.name,`<div class="line">${iconOf(a,36)}${agentFlag(a)}${tag(a.label)}</div><p class="desc">${esc(a.error||a.version||'暂未返回版本号')}</p>
 ${a.bridge?`<h3>连接器状态</h3><p>${snap.workbuddy.at?'最近连接 '+fmt(snap.workbuddy.at):'请从 WorkBuddy 发起连接'} · 待领取 ${snap.workbuddy.pending} 项</p>`:''}<h3>可选模型</h3><div class="tags">${a.models.map(m=>tag(m.id)).join('')||'<small>没有可显示的模型列表</small>'}</div>
 <div class="note">${ic('shield-check')}${a.bridge?wbHint():a.manual?'当前采用手动交接，不会自动发送。':a.kind==='acp'?'获取模型可能新建空会话。ACP 客户端会拒绝工具授权请求，但外部 Agent 自有权限仍由其自身控制。':a.kind==='desktop'?'仅操作程序自建的测试窗口。':'检测结果与任务验收分别记录，模型名以实例加载的清单为准。'}</div>
 ${foot((a.id==='workbuddy'&&a.manual?btn('自动接单','zap','wbhelp')+btn('连接器配置','plug-2','wbconfig'):'')+(a.kind==='acp'&&a.status!=='missing'?btn('获取模型','list','discover',a.id):'')+btn('关闭','','close'))}`);
}
async function probe(id,load=false,key){
 const el=key?document.querySelector('[data-key="'+key+'"]'):null;
 if(el){el.querySelector('.mini').disabled=true}
 try{
  await api('agents/'+id+'/probe',{models:load});
  const r=await api('state');snap.agents=r.agents;
  if(el&&el.isConnected&&el.querySelector('select').value===id){
    const old=el.querySelector('[data-model]').value;el.querySelector('.models').innerHTML=models(key,id,old==='!'?'':old);
    const len=byId(id).models.length;
    if(!len)warn(Error('未列出模型，可手动填写或使用默认值'));else el.querySelector('[data-model]').focus()
  }else if(!key){render();if(modal==='agent')agentInfo(id);else notice('接口信息已更新')}
 }catch(e){warn(e);if(!key)await sync(true)}finally{if(el)el.querySelector('.mini').disabled=false}
}
function skillEditor(i=-1){
 modal='skill';const s=data.skills[i];dialog('指令技能',`<form id="skillForm" data-index="${i}">${input('技能名称',`<input required maxlength="50" name="name" value="${esc(s?.name||'')}">`)}${input('指令内容',`<textarea name="body" maxlength="1500" required>${esc(s?.text||'')}</textarea>`)}<small>保存后在技能卡片上选择允许使用的 Agent。</small>${foot(btn('取消','','close')+submit('保存技能'))}</form>`)
}
function search(){
 modal='search';dialog('搜索工作区','<input id="query" class="searchInput" placeholder="输入任务或 Agent 名称"><div id="hits"></div>','',()=>$('query').focus());hits()
}
function hits(){
 const q=$('query').value.toLowerCase();
 const items=[...jobs().map(j=>[j.name,'job',j.id,st[j.state]]),...engines().map(a=>[a.name,'agent',a.id,a.label]),...nav.map(([id,,name])=>[name,'nav',id,'页面'])];
 $('hits').innerHTML=items.filter(([s])=>s.toLowerCase().includes(q)).slice(0,15).map(([s,a,id,label])=>`<button class="result" ${act(a,id)}><span class="truncate">${esc(s)}</span><small>${esc(label)}</small></button>`).join('')||blank('未找到')
}

const briefName=t=>{let s=t.split(/[。？！!?\n]/)[0].trim()||t;return s.length>32?s.slice(0,32)+'…':s};
function actions(j){
 if(testJob(j)&&!run(j)&&j.state!=='queue')return '';
 let html='';
 if(j.state==='requested')html+=btn('允许本次派单','shield-check','op','start','primary');
 if(j.state==='queue')html+=btn('暂缓','pause','op','hold');
 if(j.state==='held')html+=btn('继续排队','play','op','resume');
 if(j.state==='review')html+=btn('退回修复','rotate-ccw','return')+btn('验收通过','check','op','accept','primary');
 if(j.state==='plan')html+=btn('确认派单','send-horizontal','op','approve','primary');
 if(j.wbAuto&&j.state==='manual'&&!j.wbClaimed&&!j.wbWake)html+=btn('转手动领取','arrow-right','wbmanual',j.id);
 if(j.state==='manual'&&j.receiver.id==='workbuddy'&&!j.wbClaimed&&!j.wbAuto)html+=btn('指定交接码','plug-2','wbcode',j.id);
 if(j.state==='manual'&&!j.wbClaimed&&!j.wbAuto)html+=btn('录入结果','check','op','manual','primary');
 if(['unknown','interrupted','review','done','rejected','manual','cancelled','failed'].includes(j.state))html+=btn(j.roomId?'追加任务':'交接任务','arrow-right','handoff');
 if(!['cancelled','rejected','done','interrupted','failed','unknown','stopping','review'].includes(j.state))html+=btn(run(j)?'请求停止':'取消任务','x','cancelJob','','warn');
 return html
}
async function inspect(id,refresh=false){
 if(!refresh){focusId=id;frameIndex=-1}
 const j=await api('jobs/'+id);if(focusId!==id||(refresh&&modal!=='job'))return;
 const revEl=$('jobRevision');
 if(refresh&&revEl?.dataset.state===j.state&&(revEl.dataset.v===String(j.updated)||j.state==='plan')){
  // A health pulse is not a new plan. Don't replace an in-progress edit.
  if($('jobCardState'))$('jobCardState').textContent=cardWords();
  return
 }
 const oldY=refresh?$('modal').scrollTop:0;
 const last=j.frames.length-1,idx=frameIndex<0?last:Math.min(frameIndex,last);
 const frameCount=j.frames.length;
 const sceneBody=idx<0?'':`<div class="actual">${scene({id,frameCount},idx)}</div><div class="previewbar"><span class="infoLine">${ic('monitor',15)}${run(j)?'实时':'已存'} · ${j.frames[idx].current} / ${j.frames[idx].total} 笔</span>
 ${!run(j)?`<input aria-label="帧序号" id="seek" type="range" min="0" max="${last}" value="${idx}">`:''}${btn('独立窗口','square-arrow-out-up-right','detach',id)}</div>`;
 const partial=run(j)&&j.state!=='stopping';
 const hasPlan=j.sender.id!=='direct';
 modal='job';
 dialog(j.name,`<div id="jobRevision" data-v="${j.updated}" data-state="${j.state}" class="previewbar"><div class="line">${stateFlag(j)}${tag(j.project)}<small>${fmt(j.created)}</small></div>
 ${j.verified===true?'<span class="infoLine">本地核验通过</span>':j.verified===false?'<span class="warn">本地核验失败</span>':''}</div>
 <div class="chain"><span>${esc(describe(j.sender))}</span>${ic('arrow-right',16)}<span>${esc(describe(j.receiver))}</span></div>
 ${taskRoomLink(j)}${sceneBody}${documentLink(j)}
 ${j.blocked||j.error?`<div class="note">${ic('circle-alert',17)}${esc(j.error||j.blocked)}</div>`:''}
 ${j.answer?`<h3>${j.reportVia==='workbuddy'?'WorkBuddy 回填结果':j.reportVia==='manual'?'手动导入的结果':'执行结果'}</h3><p class="pre response">${esc(j.answer)}</p>`:''}
 ${j.prompt?`<h3>原始任务</h3><p class="pre">${esc(j.prompt)}</p>`:''}
 ${j.context?`<details><summary>随附的上一步信息</summary><p class="pre">${esc(j.context)}</p></details>`:''}
 ${j.instruction?`<details><summary>本次技能副本</summary><p class="pre">${esc(j.instruction)}</p></details>`:''}
 ${j.state==='plan'?input('派单说明 · 可修改后确认',`<textarea id="decision" maxlength="8000">${esc(j.plan)}</textarea>`):hasPlan&&j.plan?`<h3>派单说明</h3><p class="pre">${esc(j.plan)}</p>`:''}
 ${j.state==='manual'&&j.wbAuto?`<div class="note">${ic('zap',17)}<div><b${!j.error&&!j.wbClaimed&&!j.wbWake?' id="jobCardState"':''}>${j.error?'需核对原会话':j.wbClaimed?'WorkBuddy 已领取，等待回填':j.wbWake?'已发送，等待领取':cardWords()}</b><p>${esc(j.error||j.history.at(-1)?.message||'')}</p>${!j.wbWake?lineBtn('如何打开接单卡','wbhelp'):''}</div></div>`:''}
 ${j.state==='manual'&&j.workbuddyQueue&&!j.wbAuto?(j.wbClaimed?'<div class="note">WorkBuddy 已领取。正在等待它提交结果。15 分钟内未回填请到客户端核对。</div>':`<div class="sectionHead space"><h3>下一步 · 发给 WorkBuddy</h3><span class="push"></span>${btn('复制领单指令','copy','copyWB')}</div><textarea id="wbPrompt" readonly style="width:100%;min-height:102px">使用 agent_manager_workbuddy 的 take_next_workbuddy_job 领取一条任务，按要求处理后，用 report_workbuddy_result 和返回的 code 回填文字结果。不要公开 code。若没有任务就停止。</textarea><p class="caption">已进入队列，等待 WorkBuddy 主动领取。要指定某一单，请生成交接码。</p>`):''}
 ${j.state==='manual'&&!j.wbClaimed&&!j.wbAuto?`<details ${j.workbuddyQueue?'':'open'}><summary>手动交接与回填</summary>${input('交接内容',`<textarea readonly>${esc(j.manualPrompt)}</textarea>`)+input('接收方返回的结果','<textarea id="decision" maxlength="8000"></textarea>')}</details>`:''}
 ${j.state==='requested'?'<div class="note">来自 MCP 的派单请求。请核对双方、目标平台和内容，授权可能产生平台费用。</div>':''}
 
 ${j.expected?`<h3>本地比对标准</h3><p class="pre">${esc(j.expected)}</p>`:''}
 <details ${partial?'open':''}><summary>执行记录 ${partial?'· 更新中':''}</summary>${j.history.slice(-10).reverse().map(e=>`<div class="event">${fmt(e.at)}　${esc(e.message)}</div>`).join('')}</details>
 ${foot(actions(j)+btn('关闭','','close'))}`,'mid');
 if(oldY)$('modal').scrollTop=oldY;showFrames()
}
async function operate(op,text='',target){
 const id=focusId;
 const j=await api('jobs/'+id+'/action',{op,text,target});
 close();await sync(true);await inspect(j.id)
}
// Reuse a request ID until we have a receipt. Store only a digest and an opaque
// random ID, never prompts or images. Equivalent quick/detail retries match.
const unresolved=new Map();
async function requestSlot(job){
 const fields={prompt:'',expected:'',release:false,confirmPlan:true,...job};
 const ordered=Object.keys(fields).sort().map(k=>[k,fields[k]]).filter(([,v])=>v!==undefined);
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(ordered)));
 return 'agent.pending.'+Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')
}
async function submitJob(body){
 const managed=!!byId(body.receiver.id)?.bridge;
 const payload={...body,wbAuto:managed&&!!body.wbAuto,workbuddyQueue:managed};
 const slot=await requestSlot(payload);
 let key=unresolved.get(slot);
 try{key??=sessionStorage.getItem(slot)}catch{}
 key??=crypto.randomUUID();
 unresolved.set(slot,key);
 try{sessionStorage.setItem(slot,key)}catch{}
 const forget=()=>{unresolved.delete(slot);try{sessionStorage.removeItem(slot)}catch{}};
 let id;
 try{
  id=(await api('jobs',{...payload,key}))?.id;
  if(!id)throw Error('没有收到任务编号');
 }catch(e){
  if(e.status>=400&&e.status<500)throw e;
  // Read only. Never issue a second POST automatically.
  try{id=(await api('state')).jobs.find(j=>j.key===key)?.id}catch{}
  if(!id)throw Error('尚未收到派单回执，请先核对任务列表。原样重试会复用本次请求编号。')
 }
 forget();
 if($('quick')){$('quick').elements.request.value='';delete $('quick').dataset.dirty}
 close();
 try{await sync(true);await inspect(id)}
 catch{notice('任务已创建（'+id.slice(0,8)+'），刷新失败，请到任务中心查看，无需重新派单。')}
}
async function refreshWatchers(){
 for(const [id,w] of watchers){
  try{
   if(w.closed||!w.document.getElementById('status')){watchers.delete(id);continue}
   const j=job(id);if(!j)continue;
   w.document.getElementById('status').textContent=j.name+' · '+st[j.state]+' · '+(j.progress||0)+'%';
   const img=w.document.querySelector('img'),f=j.frameCount;
   if(f&&img.dataset.n!==String(f)){img.dataset.n=f;const u=await urlFor(j.id+'/frame/'+(f-1));if(img.dataset.n===String(f))img.src=u}
  }catch{watchers.delete(id)}
 }
}
function detach(id){
 const w=window.open('','_blank','popup=true,width=760,height=440,resizable=yes');
 if(!w)throw Error('浏览器阻止了预览窗口');
 w.document.title='Agent Manager · 只读预览';
 const d=w.document,bar=d.createElement('div'),img=d.createElement('img');
 d.body.style.cssText='background:#14151b;color:white;margin:0;font:15px Microsoft YaHei;display:flex;flex-direction:column;height:100dvh';
 bar.id='status';bar.style.cssText='padding:12px 18px';
 img.style.cssText='flex:1;min-height:0;object-fit:contain;width:100%';img.alt='后台验证画面';
 d.body.append(bar,img);watchers.set(id,w);refreshWatchers();close()
}
function exitUi(m){for(const id of new Set([...roomFrames.keys(),...roomWatchers.keys()]))releasePreview(id);close();clearInterval(timer);$('app').innerHTML=`<div class="empty offline">${ic('server',30)}<h2>${esc(m)}</h2>请运行工作区的「启动 Agent Manager.vbs」。</div>`}
const trigger=async el=>{
 const a=el.dataset.a,v=el.dataset.v,n=Number(v);
 switch(a){
 case 'nav':navigate(v);break;
 case 'language':{
   if($('quick')?.querySelector('textarea')?.value&& !confirm('切换语言会清空当前草稿。继续吗？'))break;
   await api('preferences/language',{language:document.documentElement.lang==='en'?'zh-CN':'en'});
   sessionStorage.setItem('am.page',page);location.reload();break
 }
 case 'connections':await connections();break;
 case 'mcpToggle':await api('connections',{id:v,enabled:el.getAttribute('aria-checked')!=='true'});await sync(true);await connections();break;
 case 'collapse':if(innerWidth<=980)mobile=!mobile;else{compact=!compact;localStorage.setItem('compact',String(compact))}render();break;
 case 'game':await change({game:!data.game});notice(data.game?'已暂缓新模型步骤，已启动的进程不会自动停止':'已切回日常模式，允许继续执行');break;
 case 'privateOllama':await change({privateOllama:!data.privateOllama});break;
 case 'pause':await change({paused:!data.paused});break;
 case 'gameHelp':case 'account':navigate('settings');break;
 case 'metric':navigate(...v.split(','));break;
 case 'about':dialog('Agent Manager · 本机服务',`<p>这里连接本机管理器。任务存入 SQLite，后台验证显示实际截图，第三方模型使用已登录实例。独立工作目录不提供系统级沙箱。<br><br>要让 Codex 从主对话派任务，运行工作区「启动带调度工具的 Codex.cmd」。通过 MCP 提交的模型任务需在此面板确认。</p>${foot(btn('关闭','','close'))}`);break;
 case 'projectPick':pop(el,[-1,...data.projects.keys()].map(i=>btn(esc(data.projects[i]||'全部项目'),proj===i?'check':'folder','project',i)).join('')+btn('新建项目','plus','newProject'));break;
 case 'project':case 'projectJobs':proj=n;navigate(a==='project'?'home':'tasks');break;
 case 'newProject':modal='project';dialog('新建项目',`<form id="projectForm">${input('项目名称','<input name="name" maxlength="100" required>')}${foot(submit('创建项目'))}</form>`);break;
 case 'search':search();break;
 case 'notify':navigate('review');break;
 case 'filter':tab=v;render();break;
 case 'new':create(v);break;
 case 'roomCreate':if(!roomSupported())throw Error(oldService);roomEditor();break;
 case 'windowsOpen':await openWindows();break;
 case 'windowsPrompt':await revealLogin();break;
 case 'windowsCancel':await cancelSignIn();break;
 case 'windowsControl':await toggleControl();break;
 case 'windowsShow':if(control&&canControl(control))queueInput(control,{op:'key',keys:'WIN+D'});break;
 case 'windowsStart':if(control&&canControl(control))queueInput(control,{op:'key',keys:'WIN'});break;
 case 'windowsLaunch':await launchApp(v);break;
 case 'windowsType':sendText();break;
 case 'roomView':viewRoom(v);break;
 case 'roomMenu':roomMenu(el,v);break;
 case 'roomBind':roomEditor(v,'bind');break;
 case 'roomRename':roomEditor(v,'rename');break;
 case 'roomClose':confirmRoom(v,'close');break;
 case 'roomUnbind':confirmRoom(v,'unbind');break;
 case 'roomTask':roomDraft(v);break;
 case 'roomDownload':await downloadRoomFile(v);break;
 case 'roomDetach':roomDetach(v);break;
 case 'roomRefresh':releasePreview(v,false);paintRooms();break;
 case 'roomReopen':{
  const r=room(v);if(!r)throw Error('桌面已关闭');
  if(isWindows(r)&&snap.windowsConnect){await openWindows();break}
  const result=await api('rooms/'+v,{op:'reopen',generation:r.generation}).catch(e=>{throw isWindows(r)?windowsFailure(e):e});await sync(true);viewRoom(result.id||v);break
 }
 case 'preset':{
  const dual=v==='pair';const ollama=byId('ollama');
  const small=ollama.models.find(x=>x.id==='qwen2.5:7b-instruct');
  const s=dual?{id:'codex',model:data.sender.id==='codex'?data.sender.model:''}:direct;
  const r=v==='workbuddy'?{id:'workbuddy',model:''}:dual?{id:'ollama',model:data.receiver.id==='ollama'&&data.receiver.model?data.receiver.model:small?.id||''}:data.receiver;
  $('quickPair').innerHTML=quickPair(s,r);$('quick').dataset.dirty='1';chooseRoom($('quick'),'preset');quickHint();break
 }
 case 'more':{
  const t=$('quick').elements.request.value;roomTarget($('quick'),readChoice('执行人',true));
   create('',{sender:readChoice('派单人',true),receiver:readChoice('执行人',true),name:briefName(t),prompt:briefName(t)===t?'':t,automatic:$('quick').elements.automatic.checked,roomId:$('quick').elements.roomId.dataset.bound||''});break
 }
 case 'agent':agentInfo(v);break;
 case 'job':await inspect(v);break;
 case 'copyWB':{await navigator.clipboard.writeText($('wbPrompt').value);el.textContent='已复制';break}
 case 'wbhelp':wbSetup();break;
 case 'wbmanual':await api('jobs/'+v+'/workbuddy',{queue:true});await sync(true);await inspect(v);break;
 case 'wbconfig':{
  const cfg=await api('workbuddy/config');
  dialog('WorkBuddy 连接器',`<p>在 WorkBuddy 的「专家·技能·连接器」中添加自定义 MCP，选择标准输入输出，使用以下配置。工具只会领取你明确给出交接码的任务。</p><br><textarea readonly style="width:100%;min-height:220px">${esc(JSON.stringify(cfg,null,2))}</textarea><p>新建交接任务后，点「生成交接码」。不添加连接器时也可手动转交文字。</p>${foot(btn('关闭','','close'))}`);break
 }
 case 'wbcode':{
  const ticket=await api('jobs/'+v+'/workbuddy',{});
  modal='wbcode';
  const hand='请用 take_workbuddy_job 领取交接码 '+ticket.code+' 的任务。只按任务要求整理文字，完成后用 report_workbuddy_result 和同一个码回填结果。';
  dialog('WorkBuddy 单次交接',`<p>仅适用于已添加 Agent Manager 连接器的 WorkBuddy。把下面的内容交给 WorkBuddy，15 分钟内可领取一次并回传。</p><br><textarea readonly style="width:100%;min-height:130px">${esc(hand)}</textarea><div class="note">${ic('shield-check')}仅分享这一单。重新生成、撤销或重启管理器会让旧码失效。</div>${foot(btn('撤销交接码','x','wbrevoke',v)+btn('返回任务','','job',v,'primary'))}`);
  break
 }
 case 'wbrevoke':await api('jobs/'+v+'/workbuddy',{revoke:true});await inspect(v);break;
 case 'deskTest':await submitJob({name:titleOf(v)+'验证',receiver:{id:v},project:data.projects[proj<0?0:proj]});break;
 case 'detach':detach(v);break;
 case 'detect':
  el.disabled=true;el.textContent='检测中…';
  for(const x of engines().filter(x=>!x.manual&&x.kind!=='workbuddy'))try{await api('agents/'+x.id+'/probe',{})}catch{}
  await sync(true);notice('本地检测结束');break;
 case 'discover':case 'probe':el.disabled=true;el.textContent='检测中…';try{await probe(v,a==='discover')}finally{el.disabled=false;if(el.isConnected)el.textContent=a==='discover'?'获取模型':'检测'}break;
 case 'fetchModels':{
   const id=el.closest('.selector').querySelector('select').value;
   await probe(id,byId(id).kind==='acp',v);break
 }
 case 'op':{
  const text=$('decision')?.value.trim()||'';if($('decision')&&!text){const d=$('decision').closest('details');if(d)d.open=true;throw Error('请填写内容')}
  await operate(v,text);break
 }
 case 'cancelJob':modal='cancel';dialog('停止任务',`<p>仅停止此次本地执行连接。第三方平台可能仍在处理，需要核对远端状态。</p>${foot(btn('返回','','job',focusId)+btn('确认停止','power','op','cancel','warn'))}`);break;
 case 'return':case 'handoff':{
  modal=a;const x=job(focusId);
  if(x.roomId&&room(x.roomId)?.generation!==x.roomGeneration)throw Error('原桌面已关闭或被重新分配，请新建任务，避免自动转发旧内容');
  dialog(a==='return'?'退回修复':x.roomId?'追加任务':'交接任务',`<form id="handoffForm"><p>交接会带上上次任务、输入与回答摘要，请确认允许交给所选平台。</p>${x.roomId?`<div class="note">${ic('monitor')}<span>本次将沿用「${esc(x.roomName||room(x.roomId).name)}」和原接收方。要使用其他 Agent，请重新分配桌面后新建任务。</span></div>`:''}${choice('交接',byId(x.receiver.id)?.kind==='desktop'?data.receiver:x.receiver)}${input('补充要求','<textarea required name="text" maxlength="8000"></textarea>')}${foot(btn('返回','','job',focusId)+submit('提交'))}</form>`);
  if(x.roomId)for(const f of $('handoffForm').querySelectorAll('.selector input,.selector select,.selector button'))f.disabled=true;
  break
 }
 case 'saveRoles':await change({sender:readChoice('派单'),receiver:readChoice('接收'),roles:roleNames.map((_,i)=>readChoice('角色'+i,true))});notice('分工和默认组合已保存');break;
 case 'addSkill':skillEditor();break;
 case 'editSkill':skillEditor(n);break;
 case 'skill':{
  let [index,id]=v.split(','),skills=structuredClone(data.skills),list=skills[index].agents;
  if(list.includes(id))list.splice(list.indexOf(id),1);else list.push(id);
  await change({skills});break
 }
 case 'exit':modal='exit';dialog('停止本机服务',`<p>请先确认正在运行的任务。停止服务会断开预览，结束后台工作窗口。请先保存文件。桌面配置和已保存文稿会保留，第三方会话可能需要重新连接。</p>${foot(btn('取消','','close')+btn('停止服务','power','yesExit','','warn'))}`);break;
 case 'yesExit':await api('exit',{});exitUi('已请求停止本机服务');break;
 case 'close':close();break;
 }
};
document.addEventListener('click',async e=>{
 const el=e.target.closest('[data-a]');$('pop').hidden=true;
 if(!el||el.disabled||el.dataset.working)return;
 el.dataset.working='1';try{await trigger(el)}catch(e){warn(e)}finally{delete el.dataset.working;paintRooms()}
});
document.addEventListener('submit',async e=>{
 e.preventDefault();const f=e.target,d=new FormData(f),b=f.querySelector('[type=submit]');if(b.disabled)return;b.disabled=true;
 try{
 if(f.id==='roomForm'||f.id==='roomConfirm'){
  const label=b.textContent;
  try{await saveRoom(f,d)}finally{b.textContent=label}
  return
 }
 if(f.id==='quick'){
   const s=readChoice('派单人'),r=readChoice('执行人'),t=d.get('request').trim();
   if(!t)throw Error('请写下任务内容');
   await submitJob({...roomTarget(f,r),wbAuto:d.has('automatic'),name:briefName(t),prompt:briefName(t)===t?'':t,sender:s,receiver:r,project:data.projects[proj<0?0:proj],confirmPlan:true});return
 }
 if(f.id==='createForm'){
  const sender=readChoice('派单'),receiver=readChoice('接收'),file=d.get('attachment');
  let attachment;
  if(!$('attach').hidden&&file?.size){if(file.size>4*1024*1024)throw Error('图片超过 4 MiB');attachment=await new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(r.result.split(',')[1]);r.onerror=no;r.readAsDataURL(file)})}
  const index=Number(d.get('project'));
  if(proj>=0)proj=index;
  await submitJob({...roomTarget(f,receiver),wbAuto:d.has('automatic'),sender,receiver,attachment,name:d.get('title'),prompt:d.get('prompt'),role:d.get('role')===''?undefined:Number(d.get('role')),project:data.projects[index],confirmPlan:d.has('confirm'),expected:!byId(receiver.id).manual?d.get('expected'):'',release:d.has('release')})
 }
 if(f.id==='projectForm'){await change({projects:[...data.projects,d.get('name')]});proj=data.projects.length-1;navigate('projects')}
 if(f.id==='handoffForm')await operate(modal,d.get('text'),readChoice('交接'));
 if(f.id==='skillForm'){let skills=structuredClone(data.skills),idx=Number(f.dataset.index);if(idx<0)idx=skills.length;skills[idx]={name:d.get('name'),text:d.get('body'),agents:skills[idx]?.agents||[]};await change({skills});close()}
 }catch(e){warn(e)}finally{b.disabled=false}
});
document.addEventListener('change',e=>{
 const x=e.target;
 if(x.closest('#quick'))$('quick').dataset.dirty='1';
 if(x.id==='roomMode')scopeHint();
 if(x.id==='bindOnCreate'){$('roomBinding').hidden=!x.checked;$('emptyHint').hidden=x.checked;scopeHint()}
 if(x.name==='roomId'){chooseRoom(x.form,'select');if(x.form.id==='createForm'){$('newRole').value='';refreshHint()}}
 if(x.dataset.picker){x.parentNode.querySelector('.models').innerHTML=models(x.dataset.picker,x.value);if(x.dataset.picker==='接收'&&$('newRole'))$('newRole').value='';refreshHint()}
 if(x.dataset.model)x.closest('.models').querySelector('input').hidden=x.value!=='!';
 if(x.dataset.picker==='桌面绑定')scopeHint();
 if(['执行人','接收'].includes(x.dataset.picker||x.dataset.model||x.closest('.selector')?.dataset.key)&&x.form?.elements.roomId){chooseRoom(x.form,'match');refreshHint()}
 if(x.id==='newRole'){
  const r=x.value===''?data.receiver:data.roles[+x.value];
  document.querySelector('[data-key="接收"]').outerHTML=choice('接收',r);chooseRoom(x.form,'match');refreshHint()
 }
 quickHint();
 if(x.name==='automatic')refreshHint();
 if(x.id==='cap')change({cap:+x.value}).catch(warn);
 if(x.id==='seek'){frameIndex=+x.value;inspect(focusId).catch(warn)}
});
document.addEventListener('input',e=>{if(e.target.closest('#quick'))$('quick').dataset.dirty='1';if(e.target.id==='query')hits()});
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'){$('pop').hidden=true;mobile=false;$('app').classList.remove('mobileOpen')}
 if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();if(!$('modal').open)search()}
 if(e.target.id==='query'&&e.key==='Enter')$('hits').querySelector('button')?.click()
});
$('modal').addEventListener('cancel',e=>{
 if(control&&control.surface.isConnected){e.preventDefault();stopControl();return}
 modal=''
});
window.addEventListener('blur',()=>stopControl());
$('modal').addEventListener('close',()=>paintRooms());
// Desktops belong to the workspace, not to a particular task or project.
const rooms=()=>snap?.rooms||[];
const room=id=>rooms().find(r=>r.id===id);
const isWindows=r=>r?.mode==='windows';
const windowsRoom=()=>rooms().find(isWindows);
const windowsSupported=()=>snap?.windowsDesktop===true||!!windowsRoom();
const windowsAgent=id=>['codex','claude','ollama'].includes(id);
const windowsLimit='一台电脑只支持一个 Windows 子会话，同一桌面的任务按顺序执行。';
const windowsAgents='完整桌面仅支持 Codex、Claude 和 Ollama。';
const windowsLogin='点击「登录并打开」，在 Windows 系统窗口完成登录，桌面将自动打开。';
const loginBlocked=()=>!!snap?.windowsConnect?.blocked;
let revealFeedback='',revealing=false,cancelling=false;
const promptText={
 waiting:['正在查找 Windows 登录框','请稍候，暂时不需要输入密码。'],
 foreground:['等待你完成 Windows 登录','请在屏幕上的 Windows 安全窗口中验证身份。'],
 visible:['Windows 登录框已显示','点击系统窗口后输入账户密码。完成后会自动进入桌面。'],
 covered:['登录窗口被挡住了','点击「显示登录窗口」，或在任务栏选择「Windows 桌面登录」。'],
 unavailable:['暂时找不到登录框','可先取消本次登录，再重新打开。']
};
function loginBar(){
 const state=snap?.windowsConnect||{},prompt=state.prompt;
 const stage=promptText[prompt];
 const [heading,note]=cancelling?['正在取消登录','不会注销已连接的桌面。']:
   stage||[state.phase||'正在打开 Windows 桌面','请稍候，连接完成后会自动打开桌面。'];
 const recover=stage&&!cancelling&&prompt!=='foreground'&&prompt!=='waiting';
 return `<section class="panel signinStrip" role="status" data-stage="${esc(prompt||'preparing')}">
  <span class="introGlyph">${ic('monitor',24)}</span><div class="signinCopy"><b>${esc(heading)}</b>
  <small>${esc(note)}</small>${revealFeedback&&recover?`<small class="loginFeedback" role="alert">${esc(revealFeedback)}</small>`:''}</div>
  <div class="signinActions">${stage&&!cancelling?btn('取消登录','','windowsCancel'):''}
  ${recover?btn(revealing?'正在检查…':'显示登录窗口','square-arrow-out-up-right','windowsPrompt','','primary'):''}</div></section>`
}
function updateSignIn(){
 for(const el of document.querySelectorAll('.signinStrip'))el.outerHTML=loginBar()
}
async function revealLogin(){
 if(revealing||cancelling)return;
 revealing=true;revealFeedback='';updateSignIn();
 try{
   const result=await api('windows/show-login',{});
   if(!result.ok||!['connected','foreground','visible'].includes(result.state))throw Error('未确认登录框可见，请查看任务栏。');
   await sync(true)
 }catch(e){revealFeedback=e.message}
 finally{revealing=false;updateSignIn()}
}
async function cancelSignIn(){
 if(cancelling)return;
 cancelling=true;revealFeedback='';updateSignIn();
 try{await api('windows/cancel',{});await sync(true)}
 catch(e){cancelling=false;revealFeedback=e.message;updateSignIn()}
}
const connectHint=()=>promptText[snap.windowsConnect?.prompt]?.[0]||snap.windowsConnect?.phase||'正在准备 Windows 桌面';
const lockError=s=>/账户已锁定|账户已停用|账户锁定|RDP 3335|（3335）/.test(s||'');
const windowsFailure=e=>lockError(e.message)||loginBlocked()?Error('Windows 账户已锁定，请等待系统解锁。'):snap.windowsConnect?e:snap.windowsDesktop?Error(e.message+' 请使用「登录 Windows 桌面.vbs」。'):e;
const heldManually=r=>isWindows(r)&&(r.controlled||control?.id===r.id);
const controlBlock='桌面正由用户接管，其他面板只能查看。请先退出接管，再派单或更改分配。';
let windowsStarting=false,windowsError='';
async function openWindows(ticket=''){
 const r=windowsRoom();
 if(r&&roomReady(r))return viewRoom(r.id);
 if(windowsStarting||snap.windowsConnect?.opening)return;
 if(loginBlocked())throw Error(snap.windowsConnect.message);
 if(r&&!snap.windowsConnect)return viewRoom(r.id);
 if(!snap.windowsDesktop)throw Error('当前服务不支持完整 Windows 桌面，请更新本机服务。');
 windowsStarting=true;windowsError='';cancelling=false;revealFeedback='';
 sessionStorage.setItem('agent.windows.pending',String(Date.now()));
 const source=page;
 render();
 try{
  const name=rooms().some(x=>x.name==='Windows 桌面')?'Windows 桌面 '+Date.now().toString().slice(-5):'Windows 桌面';
  const result=snap.windowsConnect?await (ticket?api('windows/launch',{ticket}):api('windows/open',{})):await api('rooms',{name,mode:'windows',agent:null,output:'activity'});
  await sync(true);
  if(!isWindows(room(result.id)))throw Error('Windows 桌面尚未就绪，请检查服务状态。');
  if((!$('modal').open||modal==='room'&&roomFocusId===result.id)&&source===page)viewRoom(result.id);
 }catch(e){const failure=windowsFailure(e);windowsError=failure.message;throw failure}
 finally{sessionStorage.removeItem('agent.windows.pending');windowsStarting=false;render()}
}
const roomReady=r=>!!r&&!r.changing&&['idle','busy'].includes(r.state);
const bound=r=>roomReady(r)&&!!r.agent;
const roomJobs=r=>snap.jobs.filter(j=>j.roomId===r.id&&j.roomGeneration===r.generation);
const roomHolder=r=>job(r.activeJob)||roomJobs(r).find(j=>['requested','queue','held','planning','plan','executing','stopping','manual'].includes(j.state));
const reserved=r=>r.state==='busy'||!!r.activeJob||!!roomHolder(r);
const protectedClose='<button type="button" disabled class="btn" title="请先完成或取消占用任务">关闭桌面</button>';
const roomLabel=r=>r.agent?describe(r.agent):'空白桌面';
const roomStatus=r=>r.changing?(isWindows(r)&&snap.windowsConnect?.opening?'连接中':'正在更新'):r.state==='offline'?'离线':heldManually(r)?'手动接管':reserved(r)?'使用中':!roomReady(r)?'启动中':r.agent?'空闲':'未分配';
const roomBadge=r=>`<span class="status ${r.state==='offline'?'wait':reserved(r)?'run':r.agent?'check':'idle'}"><i></i>${roomStatus(r)}</span>`;
const createRoomBtn=(style='')=>btn('创建桌面','monitor','roomCreate','',style);
const roomDocument=r=>isWindows(r)?'完整 Windows 桌面':'后台工作窗口'+(r.output==='document'?' · 文稿模式':'');
const roomWatchers=new Map(),roomFrames=new Map();
let roomTimer,roomFocusId,roomFocusGen,roomFocusVersion;
function agentScope(a){
 if(a?.id==='workbuddy')return 'WorkBuddy 仍在原客户端运行，后台工作窗口只接收文字与结果。';
 if(a?.manual)return '手动交接只向这张桌面写入文字与结果。';
 if(a?.kind==='acp')return '后台工作窗口运行本机连接器，外部 Agent 仍由其自身权限控制。';
 return '后台工作窗口只显示执行进度与结果，没有 Windows 任务栏。';
}
function checkGame(a,r){
 if(heldManually(r))return controlBlock;
 if(isWindows(r)&&!(data.game&&a?.id==='ollama'))return '仅在所选 Windows 会话内执行桌面操作。';
 if(!data.game)return '';
 if(a?.id==='ollama')return '游戏模式暂缓 Ollama，避免占用显存。';
 if(a?.kind==='acp'||a?.id==='workbuddy')return '游戏模式暂缓 ACP 和 WorkBuddy 自动执行。';
 if(a&&['codex','claude'].includes(a.kind)&&!r)return '游戏模式需选择已绑定的 Windows 桌面或后台工作窗口。';
 if(a&&r&&['codex','claude'].includes(a.kind))return '所选只读任务可在游戏模式下通过后台工作窗口执行。';
 return '游戏模式按执行阶段检查，未隔离的模型步骤将排队。';
}
function roomCard(r){
 const x=byId(r.agent?.id),id=r.id;
 const task=roomHolder(r);
 const title=r.agent?roomLabel(r):roomDocument(r);
 const optionsBtn=mini('roomMenu','ellipsis','桌面操作',id);
 return `<article class="panel roomTile" data-room-card="${esc(id)}">
  <div class="dHead">${x?iconOf(x,28):`<span class="roomGlyph">${ic('monitor',17)}</span>`}<b class="truncate" title="${esc(r.name)}">${esc(r.name)}</b><span class="push"></span>${roomBadge(r)}${optionsBtn}</div>
  <button class="roomSurface roomThumb" aria-label="查看桌面 ${esc(r.name)}" ${act('roomView',id)}>${roomSurface(r)}<span class="expand">${ic('maximize-2',15)}</span></button>
  <div class="roomFoot"><div><b class="truncate" title="${esc(title)}">${esc(title)}</b><small class="truncate">${esc(r.error||[r.agent?roomDocument(r):'',task?.name||(!r.agent?(isWindows(r)?'可分配 Codex、Claude、Ollama':'不含 Windows 桌面'):'')].filter(Boolean).join(' · '))}</small></div>
    ${!r.changing&&r.state==='offline'?btn(isWindows(r)?(snap.windowsConnect?'登录并打开':'恢复桌面'):'重新启动','power','roomReopen',id):!roomReady(r)?'':heldManually(r)?btn('只读查看','monitor','roomView',id):r.agent?btn('派单','send-horizontal','roomTask',id):btn('分配 Agent','user-round','roomBind',id,'primary')}
  </div></article>`
}
function roomSurface(r){
 if(isWindows(r)&&r.changing&&snap.windowsConnect?.opening)return `<div class="roomFallback">${ic('loader',22)}<span>${esc(connectHint())}</span></div>`;
 if(!roomReady(r))return `<div class="roomFallback">${ic(r.state==='offline'?'wifi-off':'loader',24)}<span>${r.state==='offline'?'桌面离线，请重新启动':'正在启动桌面'}</span></div>`;
 return `<span class="roomFallback">${ic('monitor',22)}<span>正在获取画面</span></span><img data-room-frame="${esc(r.id)}" data-gen="${esc(r.generation)}" alt="${esc(r.name)} 的实时画面" hidden>`
}
function roomSection(onHome=false){
 const win=windowsRoom(),all=win?[win,...rooms().filter(r=>!isWindows(r))]:rooms(),list=onHome?all.slice(0,3):all;
 if(windowsSupported()){
  const waiting=windowsStarting||snap.windowsConnect?.opening;
  const previous=windowsError||snap.windowsConnect?.error||win?.error||'';
  const failure=loginBlocked()||lockError(previous)?'':previous;
  const intro=win||waiting?'':`<button class="panel roomIntro windowsIntro" ${act('windowsOpen')} ${waiting||loginBlocked()?'disabled':''}>
   <span class="introGlyph">${ic('monitor',24)}</span><span class="introText"><b>${loginBlocked()?'Windows 账户已锁定':waiting?esc(connectHint()):'打开 Windows 桌面'}</b><small>${loginBlocked()?esc(snap.windowsConnect.message.replace(/^Windows 账户已锁定。/,'')):'已有会话会直接打开，首次登录请在 Windows 系统窗口输入密码。'+windowsLimit}</small></span>
   <span class="push"></span><span class="btn primary">${loginBlocked()?'等待解锁':waiting?'连接中…':snap.windowsConnect?'登录并打开':'立即打开'}</span></button>${failure?`<div class="note warn" role="alert">${esc(failure)} · 没有改用主屏或工作窗口。</div>`:''}`;
  const guidance=waiting?loginBar():win?.state==='offline'&&snap.windowsDesktop?`<div class="note warn">${loginBlocked()?esc(snap.windowsConnect.message):esc(lockError(win.error)?'可以重新连接 Windows 桌面。':win.error||'Windows 桌面离线。')}</div>`:'';
  const tiles=waiting?list.filter(r=>!isWindows(r)):list;
  const header=tiles.length?`<div class="sectionHead"><h2>${win&&!waiting?'Windows 桌面'+(all.length>1?'与后台工作窗口':''):'后台工作窗口'}</h2>${count(waiting?all.filter(r=>!isWindows(r)).length:all.length)}<span class="push"></span>${win&&!waiting?(win.state==='offline'&&snap.windowsConnect?lineBtn('登录并打开','windowsOpen',''):lineBtn('打开 Windows 桌面','roomView',win.id)):''}${onHome?lineBtn('管理全部','nav','desks'):''}</div>`:'';
  return `<section class="roomSection">${intro}${guidance}${header}<div class="roomTiles">${tiles.map(roomCard).join('')}</div></section>`
 }
 if(!list.length)return `<section class="roomSection"><button class="panel roomIntro" ${act('roomCreate')}>
  <span class="introGlyph">${ic('monitor',24)}</span><span class="introText"><b>创建后台工作窗口</b><small>当前服务尚不支持完整 Windows 桌面。</small></span><span class="push"></span>${ic('plus',20)}</button></section>`;
 const header=onHome?`<div class="sectionHead"><h2>后台工作窗口</h2>${count(all.length)}<span class="push"></span>${lineBtn('管理全部','nav','desks')}</div>`:'';
 return `<section class="roomSection">${header}<div class="roomTiles">${list.map(roomCard).join('')}</div></section>`
}
function roomMenu(el,id){
 const r=room(id);if(!r)throw Error('桌面已关闭');
 if(heldManually(r))return pop(el,btn('只读查看','monitor','roomView',id));
 pop(el,btn('查看桌面','monitor','roomView',id)+btn('重命名','pencil','roomRename',id)+
     (reserved(r)?btn('查看占用任务','list-todo','roomView',id):roomReady(r)?btn(r.agent?'更换 Agent':'分配 Agent','user-round','roomBind',id)+(r.agent?btn('解除分配','unplug','roomUnbind',id):''):'')+
     (reserved(r)?'':btn(isWindows(r)?'注销 Windows 桌面':'关闭桌面','power','roomClose',id,'warn')))
}
function roomEditor(id='',op='create'){
 const r=room(id),fresh=op==='create',assign=op==='bind',rename=op==='rename';
 if(!fresh&&!r)throw Error('这张桌面已关闭');
 if(heldManually(r))throw Error(controlBlock);
 if(assign&&reserved(r))throw Error('请先结束或取消占用的任务');
 const initial=r?.agent||(isWindows(r)||fresh&&windowsSupported()&&!windowsRoom()?{id:'codex',model:data.receiver.id==='codex'?data.receiver.model:''}:data.receiver),heading=rename?'重命名桌面':fresh?'创建桌面':r.agent?'更换 Agent':'分配 Agent';
 const names=new Set(rooms().map(x=>x.name));let idx=1;
 while(names.has('桌面 '+String(idx).padStart(2,'0')))idx++;
 const name=r?.name||'桌面 '+String(idx).padStart(2,'0');
 const exists=!!windowsRoom()||windowsStarting;
 modal='roomEdit';
 dialog(heading,`<form id="roomForm" data-id="${esc(id)}" data-op="${op}" data-gen="${esc(r?.generation)}">
  ${fresh&&windowsSupported()?input('类型',`<select id="roomMode" name="mode"><option value="windows" ${exists?'disabled':'selected'}>完整 Windows 桌面${exists?'（已占用 1/1）':''}</option><option value="workspace" ${exists?'selected':''}>后台工作窗口（无 Windows 桌面）</option></select>`):''}
  ${fresh?'<p class="roomModeHelp" id="modeHelp"></p>':''}
  ${assign?`<div class="line">${ic('monitor',17)}<b class="truncate">${esc(name)}</b></div>`:input('桌面名称',`<input name="name" required maxlength="40" autocomplete="off" value="${esc(name)}">`)}
  ${fresh?`<label class="checkline"><input type="checkbox" id="bindOnCreate" name="bind">现在分配 Agent</label><small id="emptyHint">仅创建空白环境，暂不调用模型。</small>`:''}
  ${rename?'':`<div id="roomBinding" ${fresh?'hidden':''}>${choice('桌面绑定',initial)}
    <label class="checkline"><input type="checkbox" name="document" ${r?.output==='document'?'checked':''}>生成文稿，在后台浏览器录入并保存回答</label>
    <p id="agentScope"></p>
    ${r?.agent?`<div class="note">${ic('circle-alert')}${isWindows(r)?'改绑后保留当前桌面和已打开的程序，请先收好敏感内容。':'重新分配会清空工作窗口画面并关闭旧预览。'}已有任务可在任务中心查看。</div>`:''}
  </div>`}
  ${foot(btn('取消','','close')+submit(fresh?'创建桌面':rename?'保存名称':'保存分配'))}
 </form>`,'',()=>{
    const field=$('roomForm').elements.name;if(field){field.focus();field.select()}
    scopeHint()
  })
}
function scopeHint(){
 const out=$('agentScope');if(!out)return;
 const form=$('roomForm'),fresh=form.dataset.op==='create';
 const win=fresh?form.elements.mode?.value==='windows':isWindows(room(form.dataset.id));
 const picker=$('roomBinding').querySelector('[data-picker]');
 for(const option of picker.options){
  option.hidden=win&&!windowsAgent(option.value);
  option.disabled=option.hidden||byId(option.value)?.status==='missing'
 }
 if(win&&(!windowsAgent(picker.value)||picker.selectedOptions[0]?.disabled)){
  picker.value=Array.from(picker.options).find(x=>!x.disabled)?.value||'';
  picker.parentNode.querySelector('.models').innerHTML=models('桌面绑定',picker.value)
 }
 form.elements.document.closest('label').hidden=win;
 if(fresh&&snap.windowsConnect){
   const submit=form.querySelector('[type=submit]');
   submit.disabled=win&&loginBlocked();submit.textContent=submit.disabled?'等待解锁':win?'登录并打开':'创建桌面';
   if(submit.disabled)$('modeHelp').textContent=snap.windowsConnect.message
 }
 form.elements.document.disabled=win;
 if(fresh){
  $('modeHelp').textContent=win&&loginBlocked()?snap.windowsConnect.message:win?windowsLimit+windowsAgents+'首次连接可能需要本人登录，失败时不会改开工作窗口。':(windowsRoom()?'本机唯一的 Windows 桌面已创建。':'')+'工作窗口只显示任务进度与文稿，不含开始菜单、任务栏或完整桌面。';
  form.querySelector('[type=submit]').textContent=win?'创建桌面':'创建工作窗口';
 }
 out.textContent=win?windowsAgents+'支持打开资源管理器、记事本、画图和计算器，也能在新记事本中写入并回读。不会把整屏发送给模型。'+(data.game&&picker.value==='ollama'?'游戏模式会暂缓 Ollama。':''):agentScope(byId(picker.value));
}
function confirmRoom(id,op){
 const r=room(id);if(!r)throw Error('桌面已关闭');
 if(heldManually(r))throw Error(controlBlock);
 if(reserved(r))throw Error('请先结束或取消占用的任务');
 const closing=op==='close',label=closing?(isWindows(r)?'注销 Windows 桌面':'关闭桌面'):'解除分配';
 modal='roomConfirm';
 dialog(label,`<form id="roomConfirm" data-id="${esc(id)}" data-gen="${esc(r.generation)}" data-op="${op}">
 <p>${isWindows(r)?
  (closing?`关闭「${esc(r.name)}」将注销 Windows 子会话并关闭其中的所有应用。<strong class="warn">未保存文件会丢失。</strong>只想收起预览，请返回后点右上角的关闭按钮。`:'解除分配后，Windows 会话保持打开。'):
  `${closing?'关闭':'解除分配'}「${esc(r.name)}」后，${closing?'将释放后台工作窗口':'将保留空白窗口'}，当前画面与独立预览会关闭。任务和已保存的结果仍可从任务中心查看。`}</p>
 ${foot(btn('返回','','roomView',id)+submit('确认'+label))}</form>`)
}
async function saveRoom(form,d){
 const {op,id,gen}=form.dataset,r=room(id),fresh=op==='create';
 if(heldManually(r))throw Error(controlBlock);
 if(!fresh&&(!r||r.generation!==gen))throw Error('桌面分配已变化，请重新打开后操作');
 const action={op,generation:gen};
 const win=fresh?d.get('mode')==='windows':isWindows(r);
 if(fresh&&d.has('mode'))action.mode=d.get('mode');
 if(fresh&&win&&(windowsRoom()||windowsStarting))throw Error('本机只支持一个完整 Windows 桌面，请直接打开已有桌面。');
 if(op==='close'&&win)action.confirmLogoff=true;
 if(op==='rename'||fresh){
  action.name=d.get('name').trim();
  if(!action.name)throw Error('请输入桌面名称');
 }
 if(op==='bind'||fresh){
  action.agent=fresh&&!d.has('bind')?null:readChoice('桌面绑定');
  if(win&&action.agent&&!windowsAgent(action.agent.id))throw Error(windowsAgents);
  action.output=!win&&action.agent&&d.has('document')?'document':'activity'
 }
 if(op==='unbind')Object.assign(action,{op:'bind',agent:null,output:'activity'});
 const b=form.querySelector('[type=submit]');
 b.textContent=fresh?'正在创建…':'正在保存…';
 if(fresh){delete action.op;delete action.generation}
 if(fresh&&win&&loginBlocked())throw Error('Windows 账户已锁定，请等待系统解锁。');
 if(fresh&&win&&snap.windowsConnect){
   sessionStorage.setItem('agent.windows.pending',String(Date.now()));
   b.textContent='连接中…';form.insertAdjacentHTML('afterbegin',loginBar())
 }
 const result=await api(fresh&&win&&snap.windowsConnect?'windows/open':fresh?'rooms':'rooms/'+id,action).catch(e=>{throw fresh&&win?windowsFailure(e):e}).finally(()=>{
   form.querySelector('.signinStrip')?.remove();
   if(fresh&&win)sessionStorage.removeItem('agent.windows.pending')
 });
 const same=form.isConnected;
 if(same)close();
 if(id&&op!=='rename')releasePreview(id);
 await sync(true);
 const next=room(result.id||id);
 if(fresh&&win&&!isWindows(next))throw Error('Windows 桌面尚未就绪，请检查服务状态。');
 if(same&&next&&op!=='close'&&op!=='rename')viewRoom(next.id);
 notice(fresh?'桌面已创建':op==='close'?'桌面已关闭':op==='unbind'?'已解除分配':op==='rename'?'名称已更新':'桌面分配已保存')
}
function roomTasks(r){
 const history=roomJobs(r).sort((a,b)=>b.updated-a.updated);
 return `<div class="sectionHead roomListHead"><h3>本次分配的任务</h3>${count(history.length)}<span class="push"></span>${lineBtn('任务中心','nav','tasks')}</div>
 ${history.length?rowList(history):`<p class="emptyRoom">${r.agent?'尚未派发任务':'桌面空闲，可随时分配 Agent'}</p>`}`
}
const roomPositions=new Map();
const scrollableRoom=r=>!!r?.browserPid&&r.browserActive!==false&&r.output==='document'&&r.state==='idle'&&!reserved(r)&&!r.changing;
function scrollMarkup(value=0){
 return `<span>文稿位置</span><input aria-label="文稿位置" data-room-seek type="range" min="0" step="0.01" max="1" value="${value}"><output>${Math.round(value*100)}%</output>`
}
function showPosition(el,ratio){
 if(!el)return;
 const range=el.querySelector('[data-room-seek]');
 if(range&&range.valueAsNumber!==ratio)range.value=String(ratio);
 const number=el.querySelector('output');if(number)number.textContent=Math.round(100*ratio)+'%'
}
function updatePosition(id,value){
 const r=room(id);
 if(!scrollableRoom(r)||!Number.isFinite(value)||value<0||value>1)return;
 roomPositions.set(id,{generation:r.generation,ratio:value});
 if(modal==='room'&&roomFocusId===id)showPosition($('roomScroll'),value);
 const popup=roomWatchers.get(id);if(popup)showPosition(popup.slider,value);
 paintRooms()
}
function readPosition(r){
 const pos=roomPositions.get(r.id);return pos?.generation===r.generation?pos.ratio:0
}
function seekRoom(e){
 if(e.target.hasAttribute('data-room-seek')&&modal==='room')updatePosition(roomFocusId,e.target.valueAsNumber);
}
document.addEventListener('input',seekRoom);document.addEventListener('change',seekRoom);
function windowsToolbar(r){
 if(!isWindows(r)||!roomReady(r))return '';
 if(heldManually(r))return `<div class="windowsTools">${controlBlock}</div>`;
 if(reserved(r))return '<div class="windowsTools">任务占用中 · 只读预览，任务结束后可手动接管。</div>';
 return `<div class="windowsTools">${[['explorer','文件资源管理器'],['notepad','记事本'],['mspaint','画图'],['calc','计算器']].map(([id,name])=>btn(name,'','windowsLaunch',id)).join('')}<span class="push"></span>${btn('手动接管','mouse-pointer-2','windowsControl')}</div>
 <div id="windowsEntry" hidden><small>你正在独占此桌面，其他面板只能查看，暂不可派单。点击画面后可输入，可拖动窗口或滚动。Esc 退出接管。剪贴板快捷键不可用，请用下方文字框发送。</small>
 <div class="windowsTools">${btn('开始菜单','','windowsStart')+btn('显示桌面','','windowsShow')}<input id="windowsText" aria-label="发送文字到 Windows" placeholder="输入中文或其他文字后点击发送" autocomplete="off" maxlength="500">${btn('发送文字','send-horizontal','windowsType')}</div></div>`
}
function activeWindows(){
 const r=room(roomFocusId);
 if(modal==='room'&&$('modal').open&&isWindows(r)&&roomReady(r)&&!reserved(r)&&(!r.controlled||control?.id===r.id)&&roomFocusGen===r.generation)return r
}
async function launchApp(app){
 const r=activeWindows();
 if(!r)throw Error('桌面不可用或已有任务占用。');
 if(control&&!canControl(control))throw Error('请等待接管确认后再启动应用。');
 await api('rooms/'+r.id+'/launch',{generation:r.generation,app,token:control?.token});
 if(activeWindows()?.id===r.id){const f=roomFrames.get(r.id);if(f)f.refresh=true;paintRooms()}
}
// Never forward global events. Inputs are scoped to one explicitly armed preview
// and cease when its DOM, session generation, frame or idle status changes.
let control;
const lease=(ref,op)=>api('rooms/'+ref.id+'/control',{op,token:ref.token,generation:ref.generation},false,op==='release');
const lostControl='手动接管已结束，请重新接管后再输入。';
function releaseControl(ref){
 // The server also expires the exclusive lease when the panel cannot send release.
 return lease(ref,'release').catch(()=>{}).finally(()=>{
  if(!control&&modal==='room'&&roomFocusId===ref.id&&roomFocusGen===ref.generation)sync().catch(()=>{})
 })
}
async function refreshLease(ref,op){
 const start=Date.now(),result=await lease(ref,op);
 if(!result.ok||!(result.ttl>0))throw Error(lostControl);
 const expiry=start+Math.min(result.ttl,12000);
 if(control!==ref){if(op==='acquire')releaseControl(ref);return false}
 if(expiry<=Date.now())throw Error(lostControl);
 ref.expires=expiry;
 return true
}
async function renewControl(ref){
 if(ref.renewing||ref!==control||!ref.owned)return;
 if(!canControl(ref)){stopControl();return}
 ref.renewing=true;
 try{await refreshLease(ref,'renew')}
 catch(e){if(control===ref){stopControl();warn(Error(lostControl+' '+e.message))}}
 finally{ref.renewing=false}
}
function stopControl(release=true){
 if(!control)return;
 const ref=control,{surface,button,signal}=control;control=null;signal.abort();
 clearInterval(ref.interval);
 if(release)releaseControl(ref);
 for(const el of ref.blocked)el.disabled=false;
 if(ref.badge)ref.badge.textContent=ref.status;
 surface.classList.remove('controlling');surface.removeAttribute('tabindex');
 if(!button.isConnected)return;
 button.textContent='手动接管';button.classList.remove('primary');
 if($('windowsEntry')){$('windowsEntry').hidden=true;$('windowsText').value=''}
 if($('windowsStatus'))$('windowsStatus').textContent='只读'
}
function canControl(ref){return ref.owned&&validPreview(ref)}
function validPreview(ref){
 const r=activeWindows(),f=roomFrames.get(ref.id);
 return ref===control&&ref.expires>Date.now()&&ref.surface.isConnected&&r?.id===ref.id&&r.generation===ref.generation&&
   !document.hidden&&!!f?.url&&!f.error&&Date.now()-f.at<5000&&!ref.img.hidden&&f.width>0&&f.height>0
}
function queueInput(ref,payload){
 ref.fastUntil=Date.now()+950;
 ref.pending=ref.pending.then(async()=>{
  if(!canControl(ref))return;
  await api('rooms/'+ref.id+'/input',{generation:ref.generation,token:ref.token,...payload});
  if(!canControl(ref))return;
  const f=roomFrames.get(ref.id);f.refresh=true;paintRooms()
 }).catch(e=>{if(ref===control){stopControl();warn(e)}})
}
function sendText(){
 const field=$('windowsText');
 if(!control||!canControl(control)||!field?.value)return;
 queueInput(control,{op:'type',text:field.value});field.value=''
}
function framePoint(img,e){
 // object-fit: contain centers the frame. Ignore clicks in the black bars.
 const {left,top,width,height}=img.getBoundingClientRect(),f=roomFrames.get(img.dataset.roomFrame);
 const w=img.naturalWidth||f?.width,h=img.naturalHeight||f?.height;
 const k=Math.min(width/w,height/h);
 const x=Math.floor((e.clientX-left-(width-w*k)/2)/k),y=Math.floor((e.clientY-top-(height-h*k)/2)/k);
 return x>=0&&y>=0&&x<w&&y<h?{x,y}:null
}
async function toggleControl(){
 if(control){stopControl();return}
 const r=activeWindows(),surface=$('modal').querySelector('.roomBig'),img=surface?.querySelector('img');
 if(!r||!img||img.hidden||!img.naturalWidth)throw Error('请等桌面画面可用且没有占用任务后再接管。');
 const button=$('modal').querySelector('[data-a=windowsControl]'),signal=new AbortController();
 const blocked=Array.from($('modal').querySelectorAll('.roomControls [data-a]:enabled')).filter(el=>!['roomRefresh','roomDetach'].includes(el.dataset.a));
 const badge=$('modal').querySelector('.roomIdentity .status')?.lastChild;
 const ref={surface,img,button,id:r.id,generation:r.generation,signal,pending:Promise.resolve(),
  token:crypto.randomUUID(),expires:Date.now()+12000,blocked,badge,status:badge?.textContent,owned:false};
 control=ref;
 button.textContent='正在接管…';
 for(const el of blocked)el.disabled=true;
 try{
  if(!await refreshLease(ref,'acquire'))return;
  ref.owned=true;ref.fastUntil=Date.now()+900;
  if(!canControl(ref))throw Error('桌面画面已失效，请刷新。')
 }catch(e){
  if(control!==ref)return;
  stopControl(!(e.status>=400&&e.status<500));throw e
 }
 if(badge)badge.textContent='手动接管';
 ref.interval=setInterval(()=>renewControl(ref),4000);
 button.textContent='退出接管';button.classList.add('primary');
 $('windowsEntry').hidden=false;$('windowsStatus').textContent='手动接管';
 surface.tabIndex=-1;surface.classList.add('controlling');
 const listen=(type,fn)=>surface.addEventListener(type,fn,{signal:signal.signal});
 paintRooms();
 let down,skipClick=false,scrollTimer,scroll,hover,hoverTimer,moving=false;
 // Keep at most one in-flight pointer motion and the most recent coordinates.
 // Button and keyboard events invalidate any unsent motion.
 function discardHover(){clearTimeout(hoverTimer);hoverTimer=undefined;hover=null}
 function sendHover(){
  hoverTimer=undefined;
  if(moving||!hover||!canControl(ref)||document.activeElement!==surface)return;
  const point=hover;hover=null;moving=true;
  queueInput(ref,{op:'move',...point});
  ref.pending.finally(()=>{
   moving=false;
   if(hover&&canControl(ref)&&!hoverTimer)hoverTimer=setTimeout(sendHover,12)
  })
 }
 listen('mousemove',e=>{
  if(e.buttons||down||document.activeElement!==surface||!canControl(ref))return;
  hover=framePoint(img,e);
  if(hover&&!hoverTimer&&!moving)sendHover()
 });
 listen('mouseleave',discardHover);
 listen('blur',discardHover);
 signal.signal.addEventListener('abort',discardHover);
 listen('mousedown',e=>{
  discardHover();
  e.preventDefault();skipClick=false;
  down=e.button===0&&canControl(ref)?framePoint(img,e):null
 });
 listen('mouseup',e=>{
  const from=down;down=null;
  if(!from||e.button!==0||!canControl(ref))return;
  const end=framePoint(img,e);
  if(!end){skipClick=true;return}
  if(Math.hypot(from.x-end.x,from.y-end.y)<6)return;
  skipClick=true;surface.focus({preventScroll:true});
  queueInput(ref,{op:'drag',...from,toX:end.x,toY:end.y})
 });
 listen('wheel',e=>{
   const xy=framePoint(img,e);
   if(!xy||!canControl(ref)||e.ctrlKey||!e.deltaY)return;
   e.preventDefault();
   scroll={...xy,delta:Math.max(-720,Math.min(720,(scroll?.delta||0)-120*Math.sign(e.deltaY)))};
   if(!scrollTimer)scrollTimer=setTimeout(()=>{
     scrollTimer=null;
     if(scroll?.delta&&canControl(ref))queueInput(ref,{op:'scroll',...scroll});
     scroll=null
   },16)
 });
 signal.signal.addEventListener('abort',()=>clearTimeout(scrollTimer));
 function point(e){
  e.preventDefault();
  if(skipClick&&e.type==='click'){skipClick=false;return}
  if(!canControl(ref))return;
  const xy=framePoint(img,e);if(!xy){surface.blur();return}
  surface.focus({preventScroll:true});
  const right=e.type==='contextmenu',event={op:'click',...xy,button:right?'right':'left',count:1};
  // Dispatch both clicks immediately. Windows detects a double click by
  // position and time, without delaying the first click in the browser.
  queueInput(ref,event)
 }
 listen('click',point);listen('contextmenu',point);
 listen('keydown',e=>{
  if(document.activeElement!==surface||e.isComposing)return;
  discardHover();e.preventDefault();e.stopPropagation();
  if(e.key==='Escape'){stopControl();button.focus();return}
  if(!canControl(ref)||e.metaKey||e.altKey)return;
  if(e.ctrlKey){
   if(/^[azys]$/i.test(e.key))queueInput(ref,{op:'key',keys:'CTRL+'+e.key.toUpperCase()});
   return
  }
  if(e.key.length===1){queueInput(ref,{op:'type',text:e.key});return}
  const keys={ArrowUp:'UP',ArrowDown:'DOWN',ArrowLeft:'LEFT',ArrowRight:'RIGHT',Enter:'ENTER',Backspace:'BACKSPACE',Delete:'DELETE',Tab:'TAB',Home:'HOME',End:'END'}[e.key];
  if(keys)queueInput(ref,{op:'key',keys})
 })
}
function roomSummary(r){
 if(isWindows(r)&&r.changing&&snap.windowsConnect?.opening)return loginBar();
 const task=roomHolder(r),offline=!r.changing&&r.state==='offline',active=reserved(r)||heldManually(r),available=roomReady(r);
 const help=isWindows(r)&&r.changing&&snap.windowsConnect?.opening?connectHint():isWindows(r)&&offline&&snap.windowsDesktop?(r.error||'Windows 桌面离线。')+' '+windowsLogin:r.error||(!available?'请重新启动桌面。':isWindows(r)?windowsLimit+windowsAgents+'可派单打开这四个应用，或在新记事本文档中写入并回读。':!r.agent?'先分配一个 Agent，就能向这张桌面派单。':agentScope(byId(r.agent.id)));
 return `<div class="previewbar"><div class="line roomIdentity">${iconOf(byId(r.agent?.id),27)}<b>${esc(roomLabel(r))}</b>${roomBadge(r)}</div><small>${roomDocument(r)} · <span id="windowsStatus">只读</span> · 收起预览后保留桌面</small></div>
 ${isWindows(r)&&r.changing&&snap.windowsConnect?.opening?loginBar():`<div class="roomSurface roomBig">${roomSurface(r)}</div>`}
 ${windowsToolbar(r)}
 ${scrollableRoom(r)?`<label class="roomScroll" id="roomScroll">${scrollMarkup(readPosition(r))}</label>`:''}
 <div class="previewbar roomControls"><div class="line">${available?mini('roomRefresh','refresh-cw','刷新画面',r.id)+btn('独立窗口','square-arrow-out-up-right','roomDetach',r.id):''}
 ${heldManually(r)?'':mini('roomRename','pencil','重命名桌面',r.id)}</div>
 <div class="actions">
 ${isWindows(r)?btn('收起桌面','','close'):''}
 ${heldManually(r)?'':active?protectedClose+(task?btn('占用任务','list-todo','job',task.id):''):btn(isWindows(r)?'注销会话':'关闭桌面','power','roomClose',r.id,'warn')}
 ${offline?btn(isWindows(r)?(snap.windowsConnect?'登录并打开':'恢复桌面'):'重新启动','refresh-cw','roomReopen',r.id,'primary'):''}
 ${available&&!active?((r.agent?btn('解除分配','unplug','roomUnbind',r.id):'')+btn(r.agent?'更换 Agent':'分配 Agent','user-round','roomBind',r.id,r.agent?'':'primary')):''}
 ${bound(r)&&!heldManually(r)?btn('派发任务','plus','roomTask',r.id,'primary'):''}
 </div></div>
 <div class="roomInfo">${ic('circle-help',15)}<span>${esc(help)}${active&&!heldManually(r)?' 请先完成或取消执行、排队及等待确认或领单的任务，再更换 Agent 或关闭桌面。':''}</span></div>
 ${available&&!isWindows(r)&&r.desktopName?`<details><summary>桌面信息</summary>${setting('Windows 桌面',esc(r.desktopName),r.inputIsDifferent?tag('已核对独立桌面'):'')}${r.workerPid?setting('执行进程','PID '+esc(r.workerPid),r.browserPid?tag('浏览器 PID '+esc(r.browserPid)):''):''}</details>`:''}
 ${roomTasks(r)}`
}
function viewRoom(id,refresh=false){
 const r=room(id);
 if(!r||refresh&&roomFocusGen!==r.generation){
  if(modal==='room')close();releasePreview(id);notice('该桌面已关闭或重新分配');return;
 }
 if(control?.owned&&control.id===id){
  if(r.controlled)control.confirmed=true;
  else if(control.confirmed){stopControl();notice(lostControl)}
 }
 const version=JSON.stringify([r,roomJobs(r).map(j=>[j.id,j.state,j.name,Math.floor(j.updated/60000)])]);
 if(refresh&&(version===roomFocusVersion||control&&validPreview(control)))return;
 stopControl();
 roomFocusId=id;roomFocusGen=r.generation;roomFocusVersion=version;modal='room';
 const previous=refresh?$('modal').scrollTop:0;
 const held=refresh?$('modal').querySelector('.roomBig'):null;
 dialog(r.name,roomSummary(r),'wide roomDialog'+(isWindows(r)?' windowsDialog':''));
 if(held&&roomReady(r)&&held.querySelector('img'))$('modal').querySelector('.roomBig')?.replaceWith(held);
 $('modal').scrollTop=previous;paintRooms()
}
function roomDraft(id){
 const r=room(id);if(heldManually(r))throw Error(controlBlock);
 if(!bound(r))throw Error('桌面未就绪或尚未分配');
 create('',{sender:data.sender,receiver:r.agent,roomId:r.id,automatic:true,name:'',prompt:''})
}

// Explicit room selections lock the recipient. A stale selection can never fall
// through to the default runner, even if the current workspace changed elsewhere.
const roomSupported=()=>Array.isArray(snap?.rooms);
const oldService='请用新版启动器加载独立桌面服务';
function matchRecipient(r,target){
 return bound(r)&&r.agent.id===target.id&&(r.agent.model||'')===(target.model||'')
}
function roomSelect(){
 return `<div class="roomSelect" ${rooms().length?'':'hidden'}>
 <label>${ic('monitor',17)}执行桌面<select name="roomId" aria-label="执行桌面"></select></label><small></small></div>`
}
function recipientKey(form){return form.id==='quick'?'执行人':'接收'}
function chooseRoom(form,mode='update',initialId=null){
 if(!form)return;
 const sel=form.elements.roomId;if(!sel)return;
 const wrap=sel.closest('.roomSelect'),key=recipientKey(form);
 let id=sel.dataset.bound||'',generation=sel.dataset.gen||'',target;
 try{target=readChoice(key,true)}catch{target={id:'',model:''}}
 const eligible=rooms().filter(bound);
 if((mode==='initial'&&initialId!==null)||mode==='select'){
  id=mode==='select'?sel.value:initialId;
  generation=room(id)?.generation||'';
  sel.dataset.mode=id?'locked':'none';
 }else if(mode==='initial'||mode==='preset'||mode==='match'&&sel.dataset.mode!=='none'){
  // A current Windows binding must never cause an implicit desktop grant or route to a work window with the same agent.
  const candidates=windowsRoom()?.agent?.id===target.id?[]:eligible;
  const exact=candidates.filter(r=>!isWindows(r)&&matchRecipient(r,target));
  const byAgent=candidates.filter(r=>!isWindows(r)&&r.agent.id===target.id);
  const hit=exact[0]||(!target.model&&byAgent.length===1?byAgent[0]:null);
  id=hit?.id||'';generation=hit?.generation||'';
  sel.dataset.mode='auto'
 }
 const selected=room(id),valid=id&&bound(selected)&&generation===selected.generation;
 sel.dataset.bound=id;sel.dataset.gen=generation;
 const options='<option value="">不使用独立桌面</option>'+rooms().map(r=>`<option value="${esc(r.id)}" ${bound(r)&&!heldManually(r)?'':'disabled'}>${esc(r.name)} · ${roomDocument(r)} · ${esc(!roomReady(r)?roomStatus(r):roomLabel(r))}${heldManually(r)?'（手动接管）':reserved(r)?'（排队）':''}</option>`).join('');
 if(sel.dataset.signature!==options){
  sel.innerHTML=options;sel.dataset.signature=options
 }
 sel.value=id;
 wrap.hidden=!rooms().length&&!id;
 if(id&&!valid)sel.selectedIndex=-1;
 const locked=sel.dataset.mode==='locked'||!!id&&!valid;
 if(valid&&mode!=='update'&&!matchRecipient(selected,target)){
   form.querySelector('[data-key="'+key+'"]').outerHTML=choice(key,selected.agent);
 }
 const group=form.querySelector('[data-key="'+key+'"]');
 for(const x of group.querySelectorAll('select,button,input'))x.disabled=locked;
 if(form.id==='createForm')$('newRole').disabled=locked;
 const info=wrap.querySelector('small');
 info.className=id&&(!valid||heldManually(selected))?'warn':'';
 info.textContent=heldManually(selected)?controlBlock:id&&!valid?'桌面已离线、关闭或重新分配。请重新选择，不会切换到其他桌面。':
  valid?(isWindows(selected)?titleOf(selected.agent.id)+' 可查看并操作此会话。':locked?'接收方已锁定。':'已匹配相应桌面。')+roomDocument(selected)+' · '+(reserved(selected)?'当前忙碌，新任务在这里排队。':'任务结束后保留桌面。')+(locked?' 切换为“不使用独立桌面”可更改接收方。':''):
   windowsRoom()?'未选择 Windows 桌面。需要操作桌面时请在此明确选择。':rooms().length?'选择已分配的桌面来固定接收方。':'';
 if(id&&!valid&&!roomSupported())info.textContent=oldService
}
function roomTarget(form,receiver){
 const sel=form.elements.roomId,id=sel?.dataset.bound;
 if(!id)return {};
 const r=room(id);
 if(!roomSupported())throw Error(oldService);
 if(heldManually(r))throw Error(controlBlock);
 if(isWindows(r)&&!windowsAgent(receiver.id))throw Error(windowsAgents);
 if(!matchRecipient(r,receiver)||sel.dataset.gen!==r.generation||sel.value!==id)
  throw Error('所选桌面不可用或绑定已改变，请重新选择。');
 return {roomId:id,roomGeneration:r.generation}
}
function taskRoomLink(j){
 if(!j.roomId)return '';
 const r=room(j.roomId);
 const live=r&&r.generation===j.roomGeneration;
 return `<div class="roomTaskLink">${ic('monitor',16)}<span>${esc(j.roomName||r?.name||'独立桌面')}</span>${live?lineBtn('查看桌面','roomView',r.id):'<small>历史分配</small>'}</div>`
}
function documentLink(j){
 if(!j.document)return '';
 return `<div class="roomTaskLink">${ic('file-text',17)}<span>${j.document.verified?'文稿已校验':'文稿未通过校验'}</span>${j.document.verified?btn('下载文稿','download','roomDownload',j.id):''}</div>`
}
async function downloadRoomFile(id){
 const blob=await api('jobs/'+id+'/document',undefined,true);
 const url=URL.createObjectURL(blob),a=document.createElement('a');
 a.href=url;a.download=(job(id)?.name||'结果文稿').replace(/[\\\/:*?"<>|\u0000-\u001f]/g,'_').slice(0,70)+'.txt';
 document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)
}
function roomDetach(id){
 const r=room(id);if(!roomReady(r))throw Error('桌面当前不可用');
 const old=roomWatchers.get(id);
 if(old&&!old.w.closed&&old.generation===r.generation){old.w.focus();close();return}
 const w=window.open('','_blank','popup=true,width=980,height=600,resizable=yes');
 if(!w)throw Error('浏览器阻止了独立窗口，可在面板内查看');
 w.document.title='Agent Manager · '+r.name;
 const d=w.document,bar=d.createElement('div'),img=d.createElement('img'),status=d.createElement('div');
 d.body.style.cssText='background:#11121a;color:#f1f1fb;margin:0;font:14px "Segoe UI","Microsoft YaHei UI",sans-serif;display:grid;grid-template-rows:auto minmax(0,1fr) auto;height:100dvh';
 bar.style.cssText='background:#1a1b24;padding:12px 16px;overflow-wrap:anywhere';
 status.style.cssText='color:#ada6df;padding:8px 16px';
 img.style.cssText='height:100%;width:100%;object-fit:contain';img.alt='读取中';
 const slider=d.createElement('label');slider.innerHTML=scrollMarkup(readPosition(r));
 slider.style.cssText='display:flex;gap:13px;align-items:center;padding:10px 16px;font-size:13px;color:#c9cbd6;background:#191b25';
 const range=slider.querySelector('input');range.style.cssText='accent-color:#9781ff;flex:1;min-width:0';
 slider.hidden=!scrollableRoom(r);slider.style.display=slider.hidden?'none':'flex';
 const onSeek=()=>updatePosition(id,range.valueAsNumber);
 range.addEventListener('change',onSeek);range.addEventListener('input',onSeek);
 d.body.style.gridTemplateRows='auto minmax(0,1fr) auto auto';d.body.append(bar,img,slider,status);
 const ref={w,bar,status,img,slider,generation:r.generation};roomWatchers.set(id,ref);
 w.addEventListener('pagehide',()=>{if(roomWatchers.get(id)===ref)roomWatchers.delete(id);paintRooms()},{once:true});
 d.addEventListener('visibilitychange',paintRooms);
 close();paintRooms()
}
function releasePreview(id,closeWindow=true){
 for(const img of document.querySelectorAll('img[data-room-frame]')){
  if(img.dataset.roomFrame!==id)continue;
  img.removeAttribute('src');img.hidden=true;
  const holder=img.parentNode.querySelector('.roomFallback');if(holder)holder.hidden=false;
 }
 const f=roomFrames.get(id);
 if(f){
  roomFrames.delete(id);f.controller?.abort();if(f.url)URL.revokeObjectURL(f.url)
 }
 if(!closeWindow)return;
 const ref=roomWatchers.get(id);roomWatchers.delete(id);
 if(ref)try{if(!ref.w.closed&&ref.img.isConnected&&ref.w.document===ref.img.ownerDocument){ref.img.removeAttribute('src');ref.w.close()}}catch{}
}
function invalidateRooms(){
 for(const [id,pos] of roomPositions){
  const r=room(id);
  if(!scrollableRoom(r)||r.generation!==pos.generation)roomPositions.delete(id)
 }
 for(const [id,w] of roomWatchers){
  let inactive=true;
  try{inactive=w.w.closed||w.img.ownerDocument!==w.w.document||!w.img.isConnected}catch{}
  if(inactive)roomWatchers.delete(id);
  else if(!roomReady(room(id))||room(id).generation!==w.generation)releasePreview(id)
 }
 for(const [id,f] of roomFrames){
  if(!roomReady(room(id))||room(id).generation!==f.generation)releasePreview(id)
 }
}
function visibleRooms(){
 const groups=new Map();
 function add(id,img,gen,detail){
  const r=room(id);if(!roomReady(r)||r.generation!==gen)return;
  if(!groups.has(id))groups.set(id,{r,detail:false,images:[]});
  const g=groups.get(id);g.detail||=detail;g.images.push(img)
 }
 if(!document.hidden){
  for(const el of document.querySelectorAll('img[data-room-frame]')){
   const detail=!!el.closest('dialog'),rect=el.parentNode.getBoundingClientRect();
   if(detail!==$('modal').open||rect.bottom<0||rect.top>innerHeight||!rect.width)continue;
   add(el.dataset.roomFrame,el,el.dataset.gen,detail)
  }
 }
 for(const [id,w] of roomWatchers){
  try{
   if(w.w.document.hidden)continue;
   const r=room(id);
   w.slider.hidden=!scrollableRoom(r);w.slider.style.display=w.slider.hidden?'none':'flex';
   if(!w.slider.hidden)showPosition(w.slider,readPosition(r));
   w.bar.textContent=r.name+' · '+roomLabel(r)+' · '+roomStatus(r);
   add(id,w.img,w.generation,true)
  }catch{roomWatchers.delete(id)}
 }
 return groups
}
function paintFrame(group,f){
 const ref=roomWatchers.get(group.r.id);
 for(const el of group.images){
  if(f.url){
   if(el.getAttribute('src')!==f.url){
    if(isWindows(group.r)){
      const src=f.url;
      el.onerror=()=>{
       if(roomFrames.get(group.r.id)!==f||f.url!==src||el.getAttribute('src')!==src)return;
       URL.revokeObjectURL(src);f.url=null;f.error='无法解码桌面画面，已停止接管';f.at=Date.now();
       if(control?.id===group.r.id)stopControl();
       paintRooms()
      };
    }
    el.src=f.url
   }
   el.hidden=false
  }
  else if(f.error){el.removeAttribute('src');el.hidden=true}
  const layer=el.parentNode?.querySelector('.roomFallback');if(layer){layer.hidden=!!f.url;layer.querySelector('span').textContent=f.error||'正在获取画面'}
  if(ref?.img===el)ref.status.textContent='只读预览 · '+(f.error||(!f.url?'正在获取画面':('更新于 '+new Date(f.at).toLocaleTimeString())))
 }
}
async function loadRoomFrame(r,f,ratio){
 f.started=Date.now();
 const c=new AbortController();f.controller=c;f.refresh=false;
 const change=frameFingerprint(r,ratio);
 const guard=setTimeout(()=>c.abort(),10000);
 try{
  const seek=ratio==null?'':'&scrollRatio='+ratio;
  const response=await fetch('/api/rooms/'+encodeURIComponent(r.id)+'/frame?generation='+encodeURIComponent(r.generation)+seek+(isWindows(r)&&snap.windowsConnect?'&speed=live':''),{signal:c.signal,cache:'no-store',headers:{Authorization:'Bearer '+secret}});
  if(!response.ok)throw Error((await response.json().catch(()=>null))?.error||'画面不可用，等待重试');
  const blob=await response.blob();
  if(!blob.size||(blob.type!=='image/png'&&!(isWindows(r)&&blob.type==='image/jpeg')))throw Error('画面不可用，等待重试');
  // A command completed while this image was being captured. Request the
  // next frame before spending time decoding a stale pre-input image.
  if(f.refresh&&f.url&&control?.id===r.id&&Date.now()-(f.shown||0)<110)return;
  // Validate the first image before allowing input. Later JPEG updates are
  // decoded by the visible image element. Preserve the last confirmed size.
  if(isWindows(r)&&blob.type==='image/png'){const decoded=await createImageBitmap(blob);f.width=decoded.width;f.height=decoded.height;decoded.close()}
  if(roomFrames.get(r.id)!==f||room(r.id)?.generation!==r.generation)return;
  const old=f.url,url=URL.createObjectURL(blob);
  if(isWindows(r)&&blob.type==='image/jpeg'&&(!f.width||!f.url)){
    const img=new Image();img.src=url;
    try{await img.decode();f.width=img.naturalWidth;f.height=img.naturalHeight}catch(e){URL.revokeObjectURL(url);throw e}
    if(roomFrames.get(r.id)!==f||room(r.id)?.generation!==r.generation){URL.revokeObjectURL(url);return}
  }
  f.url=url;f.error='';f.change=change;f.shown=Date.now();
  if(old)URL.revokeObjectURL(old)
 }catch(e){
   if(f.url)URL.revokeObjectURL(f.url);
   f.url=null;f.error=e.name==='Error'?e.message:'画面不可用，等待重试'
 }finally{
  clearTimeout(guard);f.controller=null;f.at=Date.now();
  if(roomFrames.get(r.id)===f)paintRooms()
 }
}
function frameFingerprint(r,ratio){
 const j=roomJobs(r)[0];
 return [r.generation,r.updated,r.workerPid,r.state,r.browserPid,ratio,j?.id,j?.state,j?.updated].join('|')
}
function paintRooms(){
 clearTimeout(roomTimer);if(!snap)return;
 invalidateRooms();
 if(control&&!validPreview(control))stopControl();
 const list=visibleRooms();let wake=300;
 for(const id of roomFrames.keys())if(!list.has(id))releasePreview(id,false);
 for(const [id,group] of list){
  const r=group.r;
  let f=roomFrames.get(id);if(!f){f={at:0,generation:r.generation};roomFrames.set(id,f)}
  paintFrame(group,f);
  const ratio=scrollableRoom(r)&&group.detail?readPosition(r):null;
  const rate=f.error?1200:isWindows(r)?(control?.id===id?(Date.now()<control.fastUntil?34:108):group.detail?(data.game?420:225):(data.game?6000:3000)):group.detail&&!scrollableRoom(r)?(data.game?1600:600):reserved(r)?(data.game?6000:2200):Infinity;
  const changed=f.change!==frameFingerprint(r,ratio)&&!reserved(r)&&!f.error;
  if(!changed)delete f.dirtyAt;
  else f.dirtyAt??=Date.now();
  // The native host coalesces paint notifications. Allow the final paint to settle.
  const due=Date.now()-(isWindows(r)?f.started||0:f.at)>=rate;
  if(!f.controller&&(!f.at||f.refresh||(changed&&Date.now()-f.dirtyAt>180)||due))loadRoomFrame(r,f,ratio);
  if(isWindows(r)&&!f.controller)wake=Math.min(wake,Math.max(1,rate-(Date.now()-f.started)))
 }
 if(list.size||roomWatchers.size)roomTimer=setTimeout(paintRooms,wake)
}
document.addEventListener('visibilitychange',paintRooms);
window.addEventListener('scroll',()=>{if(rooms().length)paintRooms()},{passive:true});
window.addEventListener('resize',()=>{if(rooms().length)paintRooms()},{passive:true});
window.addEventListener('pagehide',()=>{
 stopControl();clearTimeout(roomTimer);for(const id of new Set([...roomWatchers.keys(),...roomFrames.keys()]))releasePreview(id)
});

const pendingTime=Number(sessionStorage.getItem('agent.windows.pending'));
let resumeSignIn=!!pendingTime&&Date.now()-pendingTime<270000;
let timer;
async function tick(){
 if(busy)return;busy=true;
 try{
  await sync(!snap);$('app').classList.remove('lost');
  if(resumeSignIn&&snap&&!snap.windowsConnect?.opening&&!windowsRoom()?.changing){
    resumeSignIn=false;sessionStorage.removeItem('agent.windows.pending');
    if(!directWindows&&roomReady(windowsRoom())&&!$('modal').open&&page==='home')viewRoom(windowsRoom().id)
  }
  if(directWindows&&snap&&!snap.windowsConnect?.opening&&!windowsRoom()?.changing){
    directWindows=false;
    if(windowsRoom()&&roomReady(windowsRoom()))viewRoom(windowsRoom().id);
    else if(launchTicket&&snap.windowsConnect){
      const code=launchTicket;launchTicket='';
      void openWindows(code).catch(warn)
    }
    else if(snap.windowsConnect){if(windowsRoom())viewRoom(windowsRoom().id);else if(!loginBlocked())notice(windowsLogin)}
    else if(windowsSupported())await openWindows().catch(warn);
    else notice('请先更新本机管理器')
  }
 }
 catch(e){if(!snap||e.message.includes('连接失效'))exitUi('未连接本机服务');else $('app').classList.add('lost')}
 finally{busy=false}
}
if(!secret)exitUi('请从本机启动器打开面板');
else{timer=setInterval(tick,550);tick()}


