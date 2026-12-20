const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
function ic(name,size=18){return `<svg class="icon" width="${size}" height="${size}" aria-hidden="true"><use href="#i-${name}"/></svg>`}
const colors=['#9394ff','#70d4b2','#f4a067','#ba96ff'];
const nav=[['home','layout-grid','工作台'],['tasks','list-todo','任务中心'],['projects','folder-kanban','项目空间'],['desks','monitor','后台桌面'],['agents','bot','Agent 管理'],['roles','workflow','协作分工'],['skills','blocks','技能与工具'],['review','clipboard-check','成果验收'],['resources','activity','资源监控'],['settings','settings','设置']];
const roleNames=['项目总控','核心开发','独立验收','文档与整理','自动化巡检','视觉初筛'];
const roleNotes=['规划架构、拆分任务、处理方向冲突','实现核心模块，排查复杂缺陷','按原始需求独立复测候选版本','整理资料、编写文档、汇总结果','运行例行检查，汇报异常','筛选重复画面和可疑错误'];
const scenes=['编辑器','文档','终端','图像'];
const titleSVG=`<svg viewBox="0 0 36 36" width="35" height="35" fill="none" aria-hidden="true"><path d="M2 29 14 5a3 3 0 0 1 5.4 0L22 10 12 30H3a1 1 0 0 1-1-1" fill="#a69bff"/><path d="M16 30l8-16 8.6 14a1.3 1.3 0 0 1-1.1 2z" fill="#7863f7"/><path d="M14 5a3 3 0 0 1 5.4 0L22 10l-4.8 9.6-4.7-11.5z" fill="#c5baff"/></svg>`;
const logo=(n,size=32)=>`<span class="brand b${n}" style="width:${size}px;height:${size}px"><img src="${brands[n]}" alt=""></span>`;
const act=(a,v='')=>`data-a="${a}" data-v="${esc(v)}"`;
const btn=(label,icon,action,v='',style='')=>`<button type="button" class="btn ${style}" ${act(action,v)}>${icon?ic(icon,16):''}${label}</button>`;
const mini=(a,icon,label,v='',cls='')=>`<button class="mini ${cls}" type="button" aria-label="${label}" title="${label}" ${act(a,v)}>${ic(icon,18)}</button>`;
const lineBtn=(text,a,v='')=>`<button class="textlink" ${act(a,v)}>${text}${ic('chevron-right',15)}</button>`;
const tabs=(list,selected,a)=>`<div class="tabs">${list.map(([v,label])=>`<button class="${String(selected)===String(v)?'on':''}" ${act(a,v)}>${label}</button>`).join('')}</div>`;
function notice(s,error=false){
 const n=$('toast');n.innerHTML=ic(error?'circle-alert':'circle-check',18)+esc(s);n.className=error?'show error':'show';
 n.setAttribute('role',error?'alert':'status');
 clearTimeout(notice.timer);notice.timer=setTimeout(()=>n.className='',2900);
}
function close(){if($('modal').open)$('modal').close();modal='';$('modal').innerHTML='';$('pop').hidden=true}
function count(n){return n>0?`<span class="count">${n}</span>`:''}
function sidebar(){
 return `<aside>
 <button class="identity" ${act('nav','home')} aria-label="Agent Manager 首页">${titleSVG}<span>Agent Manager</span></button>
 <div class="navwrap"><div class="group">工作空间</div>${nav.slice(0,4).map(navItem).join('')}
 <div class="group">管理</div>${nav.slice(4,9).map(navItem).join('')}</div>
 <div class="low">
 <div class="gamebox ${data.game?'enabled':''}"><button ${act('gameHelp')} title="游戏模式设置">${ic('gamepad-2',21)}<span>游戏模式</span></button>${sw('game',data.game,'','游戏模式')}</div>
 ${navItem(nav[9])}</div></aside>`;
}
function topbar(local=false){
 return `<header><div class="line">${mini('collapse','panel-left','切换导航栏')}<span class="cut"></span>
 <button class="projectpick" ${act('projectPick')}>${ic('layers',17)}<span>${esc(data.projects[proj]||'全部项目')}</span>${ic('chevron-down',14)}</button></div>
 <div class="headerRight"><button type="button" class="localeBtn" data-a="language" aria-label="English / 中文">English</button>
 <button class="search" ${act('search')} aria-label="搜索任务、Agent">${ic('search',16)}<span>搜索任务、Agent</span><kbd>Ctrl K</kbd></button>
 <button class="demoTag" ${act('about')}>${local?ic('server',14)+'本机服务':ic('flask-conical',14)+'演示模式'}</button>
 <span class="cut"></span><button class="mini bell" ${act('notify')} title="消息中心" aria-label="消息中心">${ic('bell',19)}${pending().length?'<b></b>':''}</button>
 <button class="avatar" ${act('account')} aria-label="工作区菜单">Y</button></div></header>`;
}
const head=(title,tools='',caption='')=>`<div class="pageHead"><div><h1>${title}</h1>${caption?`<p>${caption}</p>`:''}</div><div class="actions">${tools}</div></div>`;
const newButton=()=>btn('新建任务','plus','new','','primary');
const blank=s=>`<div class="empty">${ic('inbox',25)}<span>${s}</span></div>`;
const options=(items,current)=>items.map((x,i)=>`<option value="${i}" ${Number(current)===i?'selected':''}>${esc(x)}</option>`).join('');
const box=(title,body,cls='')=>`<section class="panel block ${cls}"><h2>${title}</h2>${body}</section>`;
const setting=(a,b,c)=>`<div class="setting"><div><b>${a}</b><small>${b}</small></div>${c}</div>`;
function dialog(title,content,size='',onopen=null){
 const el=$('modal');$('pop').hidden=true;
 el.className=size;
 el.innerHTML=`<div class="mHead"><h2 id="modalTitle">${esc(title)}</h2>${mini('close','x','关闭')}</div><div class="mBody">${content}</div>`;
 if(!el.open)el.showModal();el.scrollTop=0;if(onopen)onopen();
}
const foot=s=>`<div class="mActions">${s}</div>`;
const input=(label,control)=>`<label class="field">${label}${control}</label>`;
const submit=s=>`<button class="btn primary" type="submit">${s}</button>`;
function pop(target,buttons){
 const el=$('pop');el.innerHTML=buttons;el.hidden=false;
 const a=target.getBoundingClientRect(),w=el.offsetWidth,h=el.offsetHeight;
 el.style.left=Math.max(8,Math.min(innerWidth-w-8,a.left>innerWidth*.55?a.right-w:a.left))+'px';
 el.style.top=Math.max(8,(a.bottom+h+8>innerHeight?a.top-h-6:a.bottom+6))+'px';
}
const sw=(a,yes,v='',label='启用')=>`<button type="button" role="switch" aria-label="${esc(label)}" aria-checked="${yes}" class="switch" ${act(a,v)}><i></i></button>`;
