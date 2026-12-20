import {randomUUID,createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {z} from 'zod';
import {route,safeError} from './connectors.mjs';
import {startWindowsSession} from './child/session.mjs';
import {checkWindowsRoute,controlled,release} from './child/control.mjs';
import {startRoomSession} from './room-session.mjs';

const roomName=z.string().trim().min(1).max(40).refine(s=>!/\p{Cc}/u.test(s));
const mode=z.enum(['activity','document']);
const createBody=z.object({mode:z.enum(['workspace','windows']).default('workspace'),name:roomName,agent:route.nullable().default(null),output:mode.default('activity')}).strict();
const changeBody=z.object({confirmLogoff:z.boolean().optional(),op:z.enum(['rename','bind','reopen','close']),generation:z.string().uuid().optional(),name:roomName.optional(),agent:route.nullable().optional(),output:mode.optional()}).strict();
const holding=new Set(['requested','queue','held','planning','plan','executing','manual','stopping']);
const labels={requested:'等待用户授权',queue:'排队中',held:'已暂缓',planning:'生成派单说明',plan:'等待确认派单',executing:'正在执行',manual:'等待外部交接',review:'待验收',failed:'未完成',stopping:'正在停止',cancelled:'已取消',done:'已验收',unknown:'结果待核对',interrupted:'已中断',rejected:'已退回'};
const equal=(a,b)=>a?.id===b?.id&&a?.model===b?.model;
const clock=()=>Date.now();
const digest=buf=>createHash('sha256').update(buf).digest('hex');
const offline=()=>Error('桌面未就绪，禁止转到主桌面执行。请先恢复桌面');
const safeFile=(base,file)=>{
 if(!file||file!==path.basename(file)||!/^稿件-[0-9a-f-]{36}\.txt$/i.test(file))throw Error('文稿名称异常');
 const full=path.join(base,file);
 if(!fs.statSync(full).isFile()||fs.realpathSync(full)!==path.resolve(full))throw Error('文稿已移动或路径发生变化');
 return full
};

export class Rooms{
 constructor(mgr,openSession=startRoomSession,openWindows=startWindowsSession){
  this.openWindows=openWindows;this.windowsStatus={opening:false,error:''};
  this.mgr=mgr;this.openSession=openSession;this.items=new Map();this.locked=new Set();this.inFlight=new Set();this.closing=false;
  mgr.db.exec('CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, value TEXT NOT NULL)');
  for(const row of mgr.db.prepare('SELECT value FROM rooms ORDER BY rowid').all()){
   const cfg=JSON.parse(row.value);
   const r=this.runtime(cfg);
   this.items.set(cfg.id,r)
  }
 }
 runtime(cfg){return {cfg,host:null,error:'',dirty:false,render:null,cache:null,preview:null,browser:false}}
 restore(){
  const work=(async()=>{
   for(const r of this.items.values()){
    if(this.closing)break;
    try{await this.lock(r.cfg.id,async()=>this.open(r,true))}catch(e){r.error=safeError(e);this.mgr.version++}
   }
  })();
  return this.restoring=this.track(work);
 }
 track(work){this.inFlight.add(work);work.finally(()=>this.inFlight.delete(work)).catch(()=>{});return work}
 lock(id,fn){
  if(this.closing||this.locked.has(id))throw Error('桌面正在变更，请稍后重试');
  this.locked.add(id);this.mgr.version++;
  return this.track(Promise.resolve().then(fn).finally(()=>{this.locked.delete(id);this.mgr.version++;this.mgr.schedule()}))
 }
 persist(r){
  const c=r.cfg;c.updated=clock();
  this.mgr.db.prepare('INSERT INTO rooms(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(c.id,JSON.stringify(c));this.mgr.version++
 }
 get(id,generation){
  const r=this.items.get(id);
  if(!r)throw Error('桌面不存在或已关闭');
  if(generation&&generation!==r.cfg.generation)throw Error('桌面绑定已变更，请刷新后重新选择');
  return r
 }
 jobs(r){return [...this.mgr.jobs.values()].filter(j=>j.roomId===r.cfg.id&&j.roomGeneration===r.cfg.generation)}
 reservations(r){
  return this.jobs(r).filter(j=>holding.has(j.state)||this.mgr.active.has(j.id))
 }
 busy(r){
  const wait=this.reservations(r);
  return wait.find(j=>this.mgr.active.has(j.id))||wait.find(j=>j.state==='manual'||j.state==='plan')||wait[0]
 }
 expose(r,stable=false){
  const c=r.cfg,h=r.host,active=this.busy(r),changing=!stable&&this.locked.has(c.id);
  return {...c,mode:c.mode||'workspace',controlled:controlled(r),sessionId:h?.sessionId,width:h?.width,height:h?.height,agent:c.agent?{...c.agent}:null,state:!h?'offline':changing||active?'busy':'idle',changing,activeJob:active?.id,
    pending:this.reservations(r).length,error:r.error||undefined,desktopName:h?.desktopName,workerPid:h?.workerPid,
    browserActive:!!r.browser,browserPid:h?.browserPid,hostPid:h?.pid,inputIsDifferent:!!h,agentLabel:this.mgr.connectors.map.get(c.agent?.id)?.name,
    external:['workbuddy','manus'].includes(c.agent?.id)}
 }
 list(){return [...this.items.values()].map(r=>this.expose(r))}
 base(c){return path.resolve(this.mgr.home,'rooms',c.id,c.generation)}
 roomAgent(target){
  if(!target)return;
  const a=this.mgr.connectors.check(target);
  if(!a||a.kind==='desktop')throw Error('请选择 Agent，不能把自检当成执行者')
 }
 unused(name,id){if([...this.items.values()].some(r=>r.cfg.id!==id&&r.cfg.name.toLowerCase()===name.toLowerCase()))throw Error('这个桌面名称已使用')}
 // Interactive sign-in has a dedicated local UI route. Restore, queue,
 // worker recovery and health checks may only reuse an existing session.
 connectWindows(body={}){
  if(this.windowsPending)return this.windowsPending;
  const params=createBody.parse({mode:'windows',name:'Windows 桌面',...body});
  if(params.mode!=='windows')throw Error('仅可连接完整 Windows 桌面');
  checkWindowsRoute(params);this.roomAgent(params.agent);
  const set=(phase,error='',opening=true)=>{this.windowsStatus={opening,phase,error};this.mgr.version++};
  set('正在检查已有桌面');
  const open=(async()=>{
   await this.restoring;
   const r=[...this.items.values()].find(x=>x.cfg.mode==='windows');
   if(this.closing)throw offline();
   if(r?.host)return this.expose(r);
   set('正在启动 Windows 桌面');
   if(!r)return this.create(params,true);
   if(body.agent||body.name)throw Error('已有完整 Windows 桌面，请通过恢复桌面重新连接');
   return this.modify(r.cfg.id,{op:'reopen',generation:r.cfg.generation},true)
  })();
  const ready=open.then(r=>{set('已连接','',false);return r},e=>{
   const msg=safeError(e);set('未能连接',msg,false);throw e
  }).finally(()=>{this.windowsPending=null});
  this.windowsPending=ready;return ready
 }
 create(body,interactive=false){
  const x=createBody.parse(body);checkWindowsRoute(x);this.roomAgent(x.agent);
  if(x.mode==='windows'&&[...this.items.values()].some(r=>r.cfg.mode==='windows'))throw Error('已有完整 Windows 桌面，请打开原桌面或等待当前任务结束后改绑');
  const cfg={...x,id:randomUUID(),generation:randomUUID(),created:clock(),updated:clock()};
  const r=this.runtime(cfg);
  this.unused(x.name);this.items.set(cfg.id,r);
  return this.lock(cfg.id,async()=>{
   try{await this.open(r,false,interactive);this.persist(r);return this.expose(r,true)}
   catch(e){this.items.delete(cfg.id);await this.drop(r);throw e}
  })
 }
 async open(r,existingOnly=false,interactive=false){
  if(this.closing)throw offline();
  const c=r.cfg,dir=this.base(c);
  fs.mkdirSync(dir,{recursive:true});
  if(fs.realpathSync(dir)!==dir)throw Error('桌面目录不能重定向');
  const open=c.mode==='windows'?this.openWindows:this.openSession;
  const h=await open({id:c.id,name:c.name,cwd:dir,home:this.mgr.home,existingOnly,interactive,onProgress:state=>{
    if(!interactive||!this.windowsStatus.opening)return;
    const phase=({waiting:'正在等待系统生成登录窗口',covered:'Windows 登录框被遮挡',foreground:'请在 Windows 安全窗口中登录',visible:'登录框已显示，点击窗口即可输入',unavailable:'未能确认登录框位置',connected:'正在登录 Windows'})[state];
    if(phase){this.windowsStatus={opening:true,phase,prompt:state==='connected'?null:state,error:''};this.mgr.version++}
  },onReady:()=>{
    if(interactive){this.windowsStatus={opening:true,prompt:null,phase:'正在加载桌面和任务栏',error:''};this.mgr.version++}
  }});
  r.host=h;r.error='';r.browser=false;r.cache=null;
  h.exited.then(reason=>{
    if(r.host!==h||this.closing)return;
    if(r.lease)release(this,r);
    r.host=null;r.cache=null;r.error=safeError(reason||offline());this.mgr.version++;
    for(const j of this.reservations(r)){
     const running=this.mgr.active.get(j.id);
     if(running)running.abort.abort();
     else if(j.state==='manual'){
      j.state=j.wbClaimed||j.wbWake?'unknown':'interrupted';j.error='独立桌面断开，撤回领取和回填。请核对外部任务';
      this.mgr.record(j,j.error)
     }
    }
    this.mgr.schedule();
    if(c.mode==='windows')this.recover(r)
  });
  try{
    if(this.closing)throw offline();
    await this.verify(r);
    const prev=this.jobs(r).at(-1);
    await this.paint(r,prev);
    if(!r.host)throw offline()
  }catch(e){await this.drop(r);throw e}
 }
 recover(r){
   clearTimeout(r.retry);
   const reconnect=async()=>{
     const id=r.cfg.id;
     if(this.closing||this.items.get(id)!==r||r.host||this.locked.has(id)||this.windowsPending)return;
     try{await this.lock(id,()=>this.open(r,true))}
     catch(e){r.error=safeError(e);this.mgr.version++}
   };
   r.retry=setTimeout(reconnect,1200);r.retry.unref()
 }
 async verify(r){
  const h=r.host;if(!h)throw offline();
  const info=await h.verify();
  if(h!==r.host||info.pid!==h.workerPid||info.desktopName!==h.desktopName||!info.inputIsDifferent)throw offline();
  return info
 }
 async drop(r){
  clearTimeout(r.retry);
  if(r.lease)release(this,r);
  const host=r.host;r.host=null;r.cache=null;r.browser=false;clearTimeout(r.delay);r.delay=null;
  if(host)await host.close()
 }
 modify(id,body,interactive=false){
  const x=changeBody.parse(body);
  return this.lock(id,async()=>{
    const r=this.get(id,x.generation),c=r.cfg;
    if(c.mode==='windows'&&!x.generation)throw Error('请刷新 Windows 桌面后重试');
    if(controlled(r)||r.manualBusy)throw Error('请先退出手动接管');
    if(x.op==='rename'){
      if(!x.name)throw Error('桌面名不能为空');
      this.unused(x.name,id);c.name=x.name;
      if(r.host)await r.host.update({name:c.name});
      r.cache=null;this.persist(r);return this.expose(r,true)
    }
    if(x.op==='reopen'){
      if(r.host)return this.expose(r,true);
      try{await this.open(r,false,interactive)}catch(e){r.error=safeError(e);throw e}
      this.persist(r);return this.expose(r,true)
    }
    if(this.busy(r))throw Error('此桌面还有未结束的任务，请先完成或取消');
    if(x.op==='close'){
      if(c.mode==='windows'){
        if(!x.confirmLogoff)throw Error('请先确认注销 Windows 子会话，未保存的工作可能丢失');
        if(r.host)await r.host.logoff();
        else {
          const {logoffIfOwned}=await import('./child/keeper.mjs');
          await logoffIfOwned(this.mgr.home)
        }
      }
      await this.drop(r);
      this.mgr.db.prepare('DELETE FROM rooms WHERE id=?').run(id);
      this.items.delete(id);return {id,ok:true}
    }
    if(x.agent===undefined)throw Error('请选择执行者或明确解绑');
    if(!r.host)throw offline();
    this.roomAgent(x.agent);
    const output=x.output||c.output;checkWindowsRoute({...c,output},x.agent);
    if(equal(x.agent,c.agent)&&output===c.output)return this.expose(r,true);
    // The first assignment attaches to the exact existing desktop. Subsequent
    // reassignment uses a fresh desktop and user data tree before retiring the old one.
    if(!c.agent||c.mode==='windows'){
      await this.verify(r);
      if(c.mode==='windows')c.generation=randomUUID();
      await r.host.update(this.view({...c,agent:x.agent,output},null));
      c.agent=x.agent;c.output=output;r.cache=null;this.persist(r);return this.expose(r,true)
    }
    const fresh=this.runtime({...c,agent:x.agent,output,generation:randomUUID()});
    try{await this.open(fresh);this.persist(fresh)}catch(e){await this.drop(fresh);throw e}
    this.items.set(id,fresh);await this.drop(r);
    return this.expose(fresh,true)
  })
 }
 assign(x){
  if(!x.roomId){if(x.roomGeneration)throw Error('缺少桌面编号');return {}}
  const r=this.get(x.roomId,x.roomGeneration);
  if(!r.host||this.locked.has(x.roomId))throw offline();
  if(controlled(r)||r.manualBusy)throw Error('你正在手动接管，请退出后派单');
  if(r.cfg.mode==='windows'){
    if(!x.roomGeneration)throw Error('请重新选择 Windows 桌面');
    checkWindowsRoute(r.cfg,x.receiver);
    if(x.sender&&x.sender.id!=='direct')checkWindowsRoute(r.cfg,x.sender);
    if(x.attachment)throw Error('Windows 桌面暂不接收图片附件')
  }
  if(!r.cfg.agent)throw Error('请先给空桌面分配 Agent');
  if(!equal(x.receiver,r.cfg.agent))throw Error('接收方与桌面绑定的 Agent 或模型不一致，已拒绝派单');
  return {roomId:r.cfg.id,roomGeneration:r.cfg.generation,roomName:r.cfg.name,roomOutput:r.cfg.output}
 }
 blocked(j){
  if(!j.roomId)return '';
  const r=this.items.get(j.roomId);
  if(!r?.host||!equal(r.cfg.agent,j.receiver)||r.cfg.generation!==j.roomGeneration||this.locked.has(j.roomId))return '独立桌面不可用，等待恢复，禁止转到主桌面';
  if(controlled(r)||r.manualBusy)return '等待手动接管结束';
  const wait=this.reservations(r);
  const other=wait.find(x=>x.id!==j.id&&(this.mgr.active.has(x.id)||x.state==='manual'||x.state==='plan'));
  return other?'等待同一桌面的上一个任务结束':''
 }
 view(c,j){
  const a=c.agent;
  return {name:c.name,agent:a?[(this.mgr.connectors.map.get(a.id)?.name||a.id),a.model].filter(Boolean).join('  ·  '):'',
    mode:c.output==='document'&&j?.document?'document':'activity',
    title:j?.name||'',status:j?(labels[j.state]||''):(a?'已分配 · 空闲':'等待分配'),
    body:j?(j.error||j.answer||j.plan||j.prompt||j.history.at(-1)?.message||''):''}
 }
 async paint(r,j){
  const h=r.host;if(!h)return;
  await h.update(this.view(r.cfg,j));r.cache=null;
  if(r.host===h&&r.error){r.error='';this.mgr.version++}
 }
 notify(j){
  if(!j.roomId||this.closing)return;
  const r=this.items.get(j.roomId);
  if(!r?.host||r.cfg.mode==='windows'||r.cfg.generation!==j.roomGeneration)return;
  const active=this.busy(r);
  if(active&&active.id!==j.id)return;
  if(!active&&j!==this.jobs(r).at(-1))return;
  r.latest=j;
  if(r.delay)return;
  r.delay=setTimeout(()=>{
   r.delay=null;
   if(!r.host||this.closing)return;
   const target=r.latest;
   this.paint(r,target).catch(e=>{r.error=safeError(e);this.mgr.version++})
  },55);
 }
 async prepare(j,leg){
  const r=this.get(j.roomId,j.roomGeneration);
  if(!r.host||!equal(r.cfg.agent,j.receiver)||controlled(r)||r.manualBusy)throw offline();
  if(r.cfg.mode==='windows')checkWindowsRoute(r.cfg,j[leg]);
  const info=await this.verify(r);
  j.desktopProof={...info,checkedAt:clock(),leg};
  r.browser=false;r.cache=null;
  this.mgr.record(j,'已核对独立桌面和执行进程，未连接主屏输入');
  return r
 }
 async run(r,j,leg,request){
  if(!r.host)throw offline();
  return r.host.run(j[leg],j.id,leg,request)
 }
 async write(r,j,signal){
  const h=r.host;if(!h)throw offline();
  j.state='executing';this.mgr.record(j,'在所属桌面的无头浏览器录入文稿');
  const onEvent=e=>{
   if(e.type==='isolation'){
    if(e.proof?.desktopName!==h.desktopName||!e.proof.inputIsDifferent)throw offline();
    j.documentProof=e.proof;return
   }
   if(e.type==='info'){r.browser=true;r.cache=null;this.mgr.record(j,e.text)}
  };
  const receipt=await h.write(j.name,j.answer,{signal,onEvent});
  if(!receipt.verified||!j.documentProof||r.host!==h)throw Error('未能确认所属桌面的文稿结果');
  signal.throwIfAborted();
  const file=path.basename(receipt.path),src=safeFile(this.base(r.cfg),file);
  const text=fs.readFileSync(src);
  const normalized=t=>t.replace(/\r\n?/g,'\n');
  if(normalized(text.toString('utf8'))!==normalized(j.name).replace(/\n/g,' ')+'\n\n'+normalized(j.answer))throw Error('最终文稿与任务回答不一致');
  j.document={file,verified:true,bytes:text.length,sha256:digest(text)};
  r.browser=true;r.cache=null;
  this.mgr.record(j,receipt.text)
 }
 document(j){
  if(!j.roomId||!j.document?.verified)throw Error('该任务没有已核验的文稿');
  const file=safeFile(this.base({id:j.roomId,generation:j.roomGeneration}),j.document.file);
  const bytes=fs.readFileSync(file);
  if(digest(bytes)!==j.document.sha256)throw Error('文稿与已验收的文件版本不同，拒绝下载');
  return bytes
 }
 async quickFrame(id,generation){
  const r=this.get(id,generation),h=r.host;
  if(!generation||r.cfg.mode!=='windows'||!h?.quickFrame||this.closing||this.locked.has(id))throw offline();
  // Producer backpressure: at most one JPEG is being produced per desktop.
  if(!r.quick){
    r.quick=h.quickFrame().finally(()=>{r.quick=null});
  }
  const data=await r.quick;
  if(r.host!==h||r.cfg.generation!==generation||this.items.get(id)!==r||this.locked.has(id))throw offline();
  return data
 }
 async frame(id,generation,scrollRatio){
  if(scrollRatio!==undefined&&(!Number.isFinite(scrollRatio)||scrollRatio<0||scrollRatio>1))throw Error('无效的预览位置');
  const r=this.get(id,generation),h=r.host;
  if(!h||this.locked.has(id))throw offline();
  if(scrollRatio!==undefined&&(!r.browser||this.busy(r)))throw Error('只有已完成的文稿可滚动');
  if(scrollRatio!==undefined&&r.preview){await r.preview;return this.frame(id,generation,scrollRatio)}
  if(scrollRatio===undefined&&r.cache&&clock()-r.cache.at<180)return r.cache.png;
  if(!r.preview){
    const browser=r.browser;
    r.preview=h.capture(browser,scrollRatio==null?undefined:{scrollRatio}).then(png=>{
     if(this.items.get(id)!==r||r.host!==h||this.locked.has(id)||generation&&generation!==r.cfg.generation)throw offline();
     if(png?.length<1000||png?.readUInt32BE(0)!==0x89504e47)throw Error('预览帧不完整');
     if(r.browser===browser)r.cache={png,at:clock()};
     return png
    }).finally(()=>{r.preview=null})
  }
  return r.preview
 }
 async shutdown(){
   this.closing=true;
   await Promise.allSettled([...this.inFlight]);
   await Promise.allSettled([...this.items.values()].map(r=>this.drop(r)))
 }
}

