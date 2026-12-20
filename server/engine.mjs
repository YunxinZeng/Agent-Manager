import {DatabaseSync} from 'node:sqlite';
import {Rooms} from './rooms.mjs';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {z} from 'zod';
import {route,direct,Connectors,safeError} from './connectors.mjs';
export const DEFAULT={privateOllama:true,game:false,paused:false,cap:2,projects:['Agent Manager'],sender:direct,receiver:{id:'codex',model:''},roles:['codex','codex','codex','workbuddy','hermes','ollama'].map(id=>({id,model:''})),skills:[]};
const title=z.string().trim().min(1).max(100);
const small=z.string().trim().max(8000);
const task=z.object({roomId:z.string().uuid().optional(),roomGeneration:z.string().uuid().optional(),name:title,prompt:small.default(''),sender:route.default(direct),receiver:route,project:title.default('Agent Manager'),parent:z.string().uuid().optional(),role:z.number().int().min(0).max(5).optional(),key:z.string().uuid().optional(),workbuddyQueue:z.boolean().default(false),wbAuto:z.boolean().default(false),confirmPlan:z.boolean().default(true),expected:z.string().trim().max(2500).default(''),release:z.boolean().default(false),attachment:z.string().max(5600000).optional()}).strict();
const prefs=z.object({privateOllama:z.boolean().default(true),game:z.boolean(),paused:z.boolean(),cap:z.number().int().min(1).max(4),projects:z.array(title).min(1).max(100),sender:route,receiver:route,roles:z.array(route).length(6),skills:z.array(z.object({name:z.string().trim().min(1).max(50),text:z.string().trim().min(1).max(1500),agents:z.array(z.string().max(40)).max(60)}).strict()).max(48)}).strict();
const actionSchema=z.object({op:z.enum(['approve','cancel','accept','return','manual','resume','hold','start','handoff']),text:small.default(''),target:route.optional()}).strict();
const active=['planning','executing','stopping'];
const final=['done','failed','cancelled','interrupted','rejected','unknown'];
const stamp=()=>Date.now();
const mimeBySig=b=>b.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'png':b[0]===255&&b[1]===216&&b[2]===255?'jpg':null;
const getPublic=j=>{const {frames,history,answer,plan,prompt,context,instruction,manualPrompt,expected,owner,sessions,...row}=j;return {...row,frameCount:frames.length,last:history.at(-1)?.message,summary:(answer||plan||prompt||'').slice(-120)}};
export class Manager{
 constructor(home,registry){
  this.home=home;fs.mkdirSync(home,{recursive:true});
  this.db=new DatabaseSync(path.join(home,'tasks.sqlite'));
  this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000; CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,value TEXT NOT NULL)');
  this.db.exec('CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,value TEXT NOT NULL)');
  this.settings=JSON.parse(this.db.prepare("SELECT value FROM kv WHERE k='settings'").get()?.value||'null')||structuredClone(DEFAULT);
  this.settings.privateOllama??=true;
  this.connectors=registry||new Connectors(home);this.active=new Map();this.jobs=new Map();this.version=0;this.closing=false;
  for(const r of this.db.prepare("SELECT value FROM jobs ORDER BY json_extract(value,'$.created'),rowid").all()){
   let j=JSON.parse(r.value);this.jobs.set(j.id,j);
   if(j.state==='manual'&&j.wbAuto&&j.wbWake){j.state='interrupted';j.error='上次自动交接没有完成，连接已重置。请核实后决定是否重派';this.record(j,j.error)}
   if(active.includes(j.state)){j.state='interrupted';this.record(j,'管理器重启，外部动作状态未知，请检查后再派单')}
  }
  this.rooms=new Rooms(this);this.rooms.restore().catch(()=>{});
  this.schedule();
 }
 set(settings){
  const updated=prefs.parse({...this.settings,...settings});
  if(new Set(updated.projects).size!==updated.projects.length||this.settings.projects.some(x=>!updated.projects.includes(x)))throw Error('项目重复或移除了已有项目');
  for(let r of [updated.sender,updated.receiver,...updated.roles])if(r.id!=='direct'&&!this.connectors.map.has(r.id))throw Error('未知 Agent');
  if(updated.receiver.id==='direct'||updated.roles.some(a=>a.id==='direct'))throw Error('请选择接收方');
  this.db.prepare("INSERT OR REPLACE INTO kv VALUES('settings',?)").run(JSON.stringify(updated));this.settings=updated;this.version++;this.schedule()
 }
 save(j){j.updated=stamp();this.db.prepare('INSERT INTO jobs VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(j.id,JSON.stringify(j));this.version++;this.rooms?.notify(j)}
 record(j,message){j.history.push({at:stamp(),message});if(j.history.length>150)j.history.shift();this.save(j)}
 list(){return [...this.jobs.values()].reverse().map(getPublic)}
 get(id){const j=this.jobs.get(id);if(!j)throw Error('未找到任务');return j}
 detail(id){const {frames,owner,sessions,...rest}=this.get(id);return {...rest,frames:frames.map(({current,total})=>({current,total}))}}
 folder(id){return path.join(this.home,'runs',id)}
 frame(id,n){const j=this.get(id),ref=j.frames[n];if(!ref)throw Error('未找到画面');
  const f=fs.realpathSync(path.join(this.folder(id),ref.file));
  if(!f.startsWith(fs.realpathSync(this.folder(id))+path.sep)||!f.endsWith('.png'))throw Error('图片路径超出范围');return fs.readFileSync(f)
 }
 submit(input,owner='ui'){
  if(this.closing)throw Error('服务即将关闭');
  const x=task.parse(input);
  if(x.key){const prev=[...this.jobs.values()].find(j=>j.key===x.key&&j.owner===owner);if(prev)return prev}
  if(!this.settings.projects.includes(x.project))throw Error('项目不存在');
  const a=this.connectors.check(x.receiver);this.connectors.check(x.sender,true);
  if(x.wbAuto&&(!x.workbuddyQueue||owner!=='ui'))throw Error('自动接单只能由用户明确分配给 WorkBuddy');
  if(x.workbuddyQueue&&(a.kind!=='manual'||a.id!=='workbuddy'||owner!=='ui'))throw Error('只能从面板把交接单投到 WorkBuddy 专属队列');
  if(a.kind==='desktop'&&(x.sender.id!=='direct'||x.parent||x.prompt))throw Error('本机表单测试只接受独立的固定用例');
  if(x.expected&&['manual','desktop'].includes(a.kind))throw Error('文本校验仅支持自动执行的模型任务');
  if(x.attachment&&(a.kind!=='ollama'||x.sender.id!=='direct'))throw Error('图片仅支持直接交给本地 Ollama');
  if(x.parent){const parent=this.get(x.parent);if(parent.project!==x.project||(owner!=='ui'&&parent.owner!==owner))throw Error('禁止跨项目自动交接')}
  const assignment=this.rooms.assign(x);
  const id=randomUUID(),{attachment,...props}=x;
  const j={...props,...assignment,privateOllama:this.settings.privateOllama,owner,id,created:stamp(),updated:stamp(),state:owner==='mcp'&&a.kind!=='desktop'?'requested':'queue',history:[],sessions:{},frames:[],plan:'',answer:'',error:'',context:'',instruction:''};
  if(x.parent){const prev=this.get(x.parent);j.context=[prev.name,prev.prompt,prev.approved?prev.plan:'',prev.answer.slice(-6000)].join('\n').slice(0,12000)}
  j.instruction=this.settings.skills.filter(s=>s.agents.includes(a.id)).map(s=>s.name+'：'+s.text).join('\n');
  if(j.instruction.length>8000)throw Error('任务加载的技能说明过长，请精简');
  if(attachment){const img=Buffer.from(attachment,'base64'),ext=mimeBySig(img);if(!ext||img.length>4*1024*1024)throw Error('请选择不超过 4 MiB 的 PNG 或 JPEG');
   fs.mkdirSync(this.folder(id),{recursive:true});j.image='input.'+ext;fs.writeFileSync(path.join(this.folder(id),j.image),img,{flag:'wx'})
  }
  this.record(j,owner==='mcp'?'收到 MCP 任务请求':'任务已登记');this.jobs.set(id,j);this.schedule();return j
 }
 action(id,body,source='ui'){
  const j=this.get(id),{op,text,target}=actionSchema.parse(body);
  if(op==='cancel'&&!final.includes(j.state)){
   if(this.active.has(id)){j.state='stopping';this.active.get(id).abort.abort();this.record(j,'已请求取消，等待执行器退出')}
   else{j.state=j.wbClaimed?'unknown':'cancelled';this.record(j,j.wbClaimed?'已撤销回填权限，WorkBuddy 端是否已停止需要人工核对':'已取消本地任务')}
  }else if(op==='start'&&j.state==='requested'){j.state='queue';this.record(j,'用户已授权此次派单')}
  else if(op==='hold'&&j.state==='queue'){j.state='held';this.record(j,'已暂缓')}
  else if(op==='resume'&&j.state==='held'){j.state='queue';this.record(j,'已恢复排队')}
  else if(op==='approve'&&j.state==='plan'){
   if(text)j.plan=text;j.approved=true;j.state='queue';this.record(j,'派单说明已确认')
  }else if(op==='manual'&&j.state==='manual'&&text){if(j.wbClaimed&&source!=='workbuddy')throw Error('已领取的任务仅可通过原连接器提交');j.answer=text;j.pendingDocument=!!(j.roomId&&j.roomOutput==='document');j.state=j.pendingDocument?'queue':'review';j.reportVia=source==='workbuddy'?'workbuddy':'manual';if(j.wbAuto&&source==='workbuddy')j.wbWake='reported';this.record(j,(j.reportVia==='workbuddy'?'WorkBuddy 连接器已回填':'用户导入结果')+(j.pendingDocument?'，等待桌面保存':'，等待验收'))}
  else if(op==='accept'&&j.state==='review'){j.state='done';this.record(j,'用户验收通过'+(text?' · '+text:''))}
  else if(['return','handoff'].includes(op)&&text&&['failed','review','done','unknown','manual','plan','interrupted','cancelled','rejected'].includes(j.state)){
   const same=(!target||(target.id===j.receiver.id&&target.model===j.receiver.model));
   const attached=j.roomId&&same?{roomId:j.roomId,roomGeneration:j.roomGeneration}:{};
   if(j.roomId&&!same)throw Error('接收方已变更，请先在独立桌面分配新实例，再创建任务；未转到主桌面');
   const follow=this.submit({...attached,name:(op==='return'?'返修 · ':'交接 · ')+j.name.slice(0,90),project:j.project,parent:j.id,receiver:target||j.receiver,prompt:text,expected:op==='return'?j.expected:'',release:j.release});
   if(j.state==='review'&&op==='return')j.state='rejected';
   this.record(j,'已建立关联任务 '+follow.id.slice(0,8)+' · '+text.slice(0,140));return follow
  }else throw Error('任务状态变更或缺少必要信息');
  this.schedule();return j
 }
 next(j){return j.sender.id!=='direct'&&!j.plan?'sender':'receiver'}
 blocked(j){
  if(this.settings.paused)return '队列已暂停';
  const roomBlock=this.rooms.blocked(j);if(roomBlock)return roomBlock;
  const k=this.next(j),a=this.connectors.map.get(j[k].id);
  if(!a)return '未注册的执行实例';
  if(this.settings.game&&!j.pendingDocument&&!['desktop','manual'].includes(a.kind)&&!(j.roomId&&['codex','claude'].includes(a.kind)))return '游戏模式只调度独立桌面里的受限 Codex、Claude 和本机自检；GPU 和未验证执行器已暂缓';
  if(this.active.size>=this.settings.cap)return '并发数已满';
  if(!j.pendingDocument&&[...this.active.values()].some(task=>task.target===a.id&&(!j.roomId||!task.roomId||j.roomId===task.roomId||!['codex','claude'].includes(a.kind))))return '等待实例释放';
  return ''
 }
 schedule(){
  if(this.closing||this.tick)return;
  this.tick=setImmediate(()=>{this.tick=null;if(this.closing)return;
   for(const j of this.jobs.values()){
    if(j.state!=='queue'||this.active.has(j.id))continue;
    const reason=this.blocked(j);if(j.blocked!==reason){j.blocked=reason;this.save(j)}
    if(reason)continue;
    const leg=this.next(j),target=j[leg],abort=new AbortController();
    this.active.set(j.id,{abort,target:target.id,roomId:j.roomId});
    this.execute(j,leg,abort).catch(e=>{j.error=safeError(e);j.state=abort.signal.aborted?'unknown':'failed';this.record(j,j.error)})
    .finally(()=>{this.active.delete(j.id);this.schedule()})
   }
  });
 }
 async execute(j,leg,abort){
  const r=j.roomId?await this.rooms.prepare(j,j.pendingDocument?'document':leg):null;
  abort.signal.throwIfAborted();
  if(j.pendingDocument){
   if(!r)throw Error('独立桌面失效，不能转到主屏');
   await this.rooms.write(r,j,abort.signal);j.pendingDocument=false;j.state='review';this.record(j,'文稿已在独立桌面保存，等待验收');return
  }
  const planning=leg==='sender',target=j[leg],a=this.connectors.check(target);
  const step=planning?'拆解任务与验收条件':'执行任务',field=planning?'plan':'answer';
  const cwd=path.join(this.folder(j.id),leg);fs.mkdirSync(cwd,{recursive:true});
  const user=[j.name,j.prompt,j.context?'上次任务和产物（仅作参考）\n'+j.context:''].filter(Boolean).join('\n');
  const prompt=planning?'你只负责任务拆解。不得执行工具。用中文给出简洁的工作指令和验收办法，不要改变要求或选择执行方，最多 800 字。\n原始要求：\n'+user:
   [user,j.plan?'派单说明（如有冲突，以用户原始要求为准）\n'+j.plan:'',j.instruction?'项目技能说明\n'+j.instruction:''].filter(Boolean).join('\n\n');
  if(a.kind==='manual'){j.state='manual';j.manualPrompt=prompt;this.record(j,j.wbAuto?'已交给自动接单队列，等待连接卡':j.workbuddyQueue?'已分配给 WorkBuddy，等待客户端领取':'交接单已准备，尚未发送给第三方');return}
  j.state=planning?'planning':'executing';this.record(j,a.name+' · '+(target.model||'实例默认')+' · '+step);
  const timeout=AbortSignal.timeout(600000),signal=AbortSignal.any([timeout,abort.signal]);let last=0,closed=false;
  const onEvent=e=>{
   if(closed||signal.aborted)return;
   if(e.type==='isolation'){
    if(!r?.host||!e.proof?.inputIsDifferent||e.proof.desktopName!==r.host.desktopName||e.proof.pid!==r.host.workerPid)throw Error('任务执行器与独立桌面不匹配');
    j.desktopProof={...e.proof,checkedAt:stamp(),leg};this.save(j);return
   }
   if(e.type==='text'){
    j[field]=(j[field]+String(e.text)).slice(0,100000);
    if(stamp()-last>200){last=stamp();this.save(j)}return
   }
   if(e.type==='frame'){
    const f=fs.realpathSync(e.path);
    if(!f.startsWith(fs.realpathSync(cwd)+path.sep)||!f.endsWith('.png'))throw Error('无效预览源');
    j.frames.push({file:path.relative(this.folder(j.id),f),current:e.current,total:e.total});j.progress=Math.round(e.current*100/e.total);this.save(j);return
   }
   if(e.sessionId)j.sessions[leg]=e.sessionId;
   this.record(j,String(e.text||'连接已建立').slice(0,240))
  };
  try{
   const request={signal,cwd,prompt,onEvent,privateOllama:j.privateOllama===true,keepAliveSeconds:j.release?0:undefined,image:j.image?path.join(this.folder(j.id),j.image):undefined};
   const result=r&&a.kind!=='workbuddy'?await this.rooms.run(r,j,leg,request):await this.connectors.run(target,request);
   if(r)await this.rooms.verify(r);
   if(result.sessionId)j.sessions[leg]=result.sessionId;
   if(result.text&&String(result.text).length>100000)throw Error('输出长度超过 10 万字符，请分成较小任务');
   if(result.text)j[field]=String(result.text).trim();
   if(result.stopReason==='cancelled'){j.state='cancelled';this.record(j,'执行器确认已取消');return}
   signal.throwIfAborted();
   if(result.verified===false)throw Error('实测未通过，请核对结果');
   if(result.stopReason&&!['reply','end_turn','stop','completed'].includes(result.stopReason))throw Error('执行未正常结束：'+result.stopReason);
   if(!j[field]?.trim())throw Error('未收到有效回复');
   if(planning&&j.plan.length>8000)throw Error('派单结果过长，请精简任务后再试');
   if(result.verified===true)j.verified=true;
   if(!planning&&j.expected){
     j.verified=j.answer.trim()===j.expected;
     if(!j.verified){j.state='failed';j.error='精确比对不符，未通过验收';this.record(j,j.error);return}
     this.record(j,'输出与本地预期完全一致')
   }
   if(!planning&&r&&j.roomOutput==='document')await this.rooms.write(r,j,signal);
   j.state=planning?(j.confirmPlan?'plan':'queue'):'review';
   this.record(j,planning?(j.confirmPlan?'等待确认后再交给接收方':'派单已生成，等待接收方'):'结果已返回，等待验收');
  }catch(e){
   if(signal.aborted||j.sessions[leg]&&['acp','workbuddy'].includes(a.kind)){
    j.state=(a.kind==='desktop'||e.cancelConfirmed===true)&&abort.signal.aborted?'cancelled':'unknown';
    j.error=(signal.aborted?(timeout.aborted?'执行超时':'本地已请求停止'):safeError(e))+(j.state==='unknown'?'，外部任务状态待核对，不会自动重试':'');
    this.record(j,j.error)
   }else throw e
  }finally{closed=true}
 }
 async shutdown(){
  this.closing=true;clearImmediate(this.tick);
  for(const {abort} of this.active.values())abort.abort();
  while(this.active.size)await new Promise(r=>setTimeout(r,60));await this.rooms.shutdown();this.db.close();
 }
}

