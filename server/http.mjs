import {showLogin,cancelLogin} from './child/keeper.mjs';
import {panelLogonState} from './child/account-state.mjs';
import {controlRoom,desktopAction} from './child/control.mjs';
import Fastify from 'fastify';
import {randomBytes,randomUUID} from 'node:crypto';
import {Manager} from './engine.mjs';
import {startDispatch} from './workbuddy-dispatch.mjs';
import {wbStatus,wbConfig} from './workbuddy-config.mjs';
import {safeError} from './connectors.mjs';
import {ZodError} from 'zod';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {HOME} from './paths.mjs';
const base=fileURLToPath(new URL('../',import.meta.url));
const token=()=>randomBytes(32).toString('hex');
export async function service({home=HOME,registry,port=0,widgetPort=0,uiToken=token(),mcpToken=token(),workbuddyToken=token(),html,onStop}={}){
 const page=()=>html??fs.readFileSync(path.join(base,'前端',preferences.language==='en'?'live.en.html':'live.html'),'utf8');
 const handoffs=new Map();let lastClient=null,lastCheck=0,install='absent';
 const app=Fastify({logger:false,bodyLimit:6000000,requestTimeout:30000});
 const mgr=new Manager(home,registry);
 const prefsKey='panel-preferences';
 const preferences=JSON.parse(mgr.db.prepare('SELECT value FROM kv WHERE k=?').get(prefsKey)?.value||'null')||{language:'zh-CN',mcp:true,workbuddy:true};
 const savePrefs=next=>{
  mgr.db.prepare("INSERT OR REPLACE INTO kv(k,value) VALUES(?,?)").run(prefsKey,JSON.stringify(next));
  Object.assign(preferences,next);mgr.version++
 };
 let lastMcp=0;
 function registered(){return preferences.workbuddy&&(!!registry||wbStatus()==='installed')}
 const relay=await startDispatch({mgr,handoffs,preferredPort:widgetPort,registered}).catch(async e=>{await mgr.shutdown();throw e});
 const inbox=()=>[...mgr.jobs.values()].filter(j=>j.workbuddyQueue&&!j.wbAuto&&j.receiver.id==='workbuddy'&&j.state==='manual'&&!j.wbClaimed);
 function stateWB(){
   if(Date.now()-lastCheck>3500){lastCheck=Date.now();install=wbStatus()}
   return {dispatch:relay.state(),installed:install==='installed',install,connected:!!lastClient&&Date.now()-lastClient.at<70000,at:lastClient?.at,client:lastClient?.name,pending:inbox().length}
 }
 function agents(){
   const wb=stateWB();
   return mgr.connectors.list().map(a=>a.id==='workbuddy'&&a.manual&&(wb.installed||wb.install==='disabled')?
    {...a,label:'MCP 任务队列',bridge:true,status:wb.install==='disabled'?'inactive':wb.connected?'connected':'registered'}:a)
 }
 let origin,host;let cpu=sample();
 function sample(){const rows=os.cpus().map(c=>c.times);return {idle:rows.reduce((n,t)=>n+t.idle,0),total:rows.flatMap(Object.values).reduce((n,t)=>n+t,0)}}
 app.addHook('onClose',async()=>{await relay.close();await mgr.shutdown()});
 app.setErrorHandler((e,req,reply)=>{
  const error=e instanceof ZodError?'参数不正确：'+e.issues[0].path.join('.')+' '+e.issues[0].message:safeError(e);
  reply.code(e.statusCode>=400&&e.statusCode<500?e.statusCode:400).send({error});
 });
 app.addHook('onRequest',async(req,rep)=>{
   rep.headers({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Cross-Origin-Resource-Policy':'same-origin'});
   if(req.headers.host!==host||req.headers.origin&&req.headers.origin!==origin||req.headers['sec-fetch-site']==='cross-site')return rep.code(403).send({error:'仅限本机同源请求'});
   if(req.url==='/'&&req.method==='GET'||req.url==='/health'&&req.method==='GET')return;
   const auth=req.headers.authorization;
   if(auth==='Bearer '+uiToken)req.scope='ui';
   else if(auth==='Bearer '+mcpToken&&preferences.mcp)req.scope='mcp';
   else if(preferences.workbuddy&&auth==='Bearer '+workbuddyToken&&req.method==='POST'&&['/api/workbuddy/widget','/api/workbuddy/heartbeat','/api/workbuddy/next','/api/workbuddy/take','/api/workbuddy/report'].includes(req.url))req.scope='workbuddy';
   else return rep.code(401).send({error:'连接失效，请重新运行启动器'});
   if(req.scope==='mcp'&&!/^\/api\/(agents|jobs(\/[a-f0-9-]+(\/action)?)?)$/.test(req.url))return rep.code(403).send({error:'超出 MCP 权限'});
   if(req.scope==='mcp')lastMcp=Date.now();
   if(req.method==='POST'&&req.headers['content-type']?.split(';')[0]!=='application/json')return rep.code(415).send({error:'需要 JSON'});
 });
 app.get('/health',async()=>({app:'AgentManager',version:'0.7'}));
 app.get('/',async(req,rep)=>rep.type('text/html; charset=utf-8').send(page()));
 app.post('/api/preferences/language',async req=>{
   const language=req.body?.language;
   if(!['zh-CN','en'].includes(language))throw Error('Invalid language');
   savePrefs({...preferences,language});return {ok:true}
 });
 app.get('/api/connections',async()=>({preferences,lastMcp,servers:{
  mcp:{mcpServers:{agent_manager:{command:process.execPath,args:[path.join(base,'server','mcp.mjs')]}}},
  workbuddy:{mcpServers:{agent_manager_workbuddy:wbConfig}}
 }}));
 app.post('/api/connections',async req=>{
  const {id,enabled}=req.body||{};
  if(!['mcp','workbuddy'].includes(id)||typeof enabled!=='boolean')throw Error('Invalid connector');
  if(!enabled&&id==='workbuddy'&&[...mgr.jobs.values()].some(j=>j.state==='manual'&&(j.wbClaimed||j.wbWake)))throw Error('Finish active WorkBuddy handoffs first.');
  savePrefs({...preferences,[id]:enabled});return {ok:true}
 });
 app.get('/api/workbuddy/config',async()=>({mcpServers:{agent_manager_workbuddy:wbConfig}}));
 app.get('/api/agents',async()=>agents());
 app.get('/api/state',async()=>{
   const s=sample();const delta=s.total-cpu.total;const usage=delta>0?Math.round(100*(1-(s.idle-cpu.idle)/delta)):0;cpu=s;
   const roomList=mgr.rooms.list(),windows=roomList.find(x=>x.mode==='windows');
   const windowsConnect={...mgr.rooms.windowsStatus,...(!windows?.sessionId?panelLogonState():{blocked:false})};
   return {preferences,windowsConnect,windowsDesktop:process.platform==='win32'&&process.arch==='x64',rooms:roomList,agents:agents(),workbuddy:stateWB(),jobs:mgr.list(),settings:mgr.settings,version:mgr.version,resources:{cpu:usage,ram:os.totalmem(),free:os.freemem(),rss:process.memoryUsage().rss},home};
 });
 app.get('/api/rooms',async()=>mgr.rooms.list());
 app.post('/api/windows/show-login',async()=>{
   if(!mgr.rooms.windowsStatus.opening)throw Error('当前不需要登录');
   return showLogin(home)
 });
 app.post('/api/windows/cancel',async()=>{
    if(!mgr.rooms.windowsStatus.opening||!mgr.rooms.windowsStatus.prompt)throw Error('此时没有待取消的 Windows 登录');
    return cancelLogin(home)
 });
 // Only a local, authenticated shortcut can ask for a one-use sign-in.
 // Plain GET, refresh and old URLs cannot start a credentials dialog.
 const tickets=new Map();
 app.post('/api/windows/ticket',async()=>{
   const now=Date.now();
   for(const [key,expiry] of tickets)if(expiry<=now)tickets.delete(key);
   if(tickets.size>=12)throw Error('请从现有面板打开桌面');
   const ticket=token();tickets.set(ticket,now+60000);return {ticket}
 });
 app.post('/api/windows/launch',async req=>{
   const code=req.body?.ticket;
   const expiry=tickets.get(code);tickets.delete(code);
   if(!expiry||expiry<=Date.now())throw Error('快捷方式已失效，请点击面板的登录按钮');
   return mgr.rooms.connectWindows({})
 });
 app.post('/api/windows/open',async req=>mgr.rooms.connectWindows(req.body));
 app.post('/api/rooms',async req=>mgr.rooms.create(req.body));
 app.post('/api/rooms/:id',async req=>mgr.rooms.modify(req.params.id,req.body));
 app.post('/api/rooms/:id/control',async req=>controlRoom(mgr.rooms,req.params.id,req.body));
 for(const action of ['launch','input'])app.post('/api/rooms/:id/'+action,async req=>desktopAction(mgr.rooms,req.params.id,action,req.body));
 app.get('/api/rooms/:id/frame',async(req,rep)=>{
   if(req.query.speed==='live'){
     const data=await mgr.rooms.quickFrame(req.params.id,req.query.generation);
     return rep.type('image/jpeg').send(data)
   }
   const png=await mgr.rooms.frame(req.params.id,req.query.generation,req.query.scrollRatio==null?undefined:Number(req.query.scrollRatio));
   return rep.type('image/png').send(png)
 });
 app.get('/api/jobs/:id/document',async(req,rep)=>{
   const job=owned(req);
   return rep.type('text/plain; charset=utf-8').header('Content-Disposition','attachment; filename="agent-document-'+job.id+'.txt"').send(mgr.rooms.document(job))
 });
 app.post('/api/settings',async req=>{mgr.set(req.body);return mgr.settings});
 app.post('/api/agents/:id/probe',async req=>{
   await mgr.connectors.probe(req.params.id,req.body?.models===true);return mgr.connectors.list().find(t=>t.id===req.params.id)
 });
 app.post('/api/jobs',async req=>{
   if(req.scope==='mcp'&&req.body?.attachment)throw Error('MCP 不接受附件');
   return mgr.detail(mgr.submit(req.body,req.scope).id)
 });
 app.post('/api/workbuddy/widget',async req=>{
   if(req.scope!=='workbuddy')throw Error('权限不足');
   return relay.issue()
 });
 app.post('/api/workbuddy/heartbeat',async req=>{
   if(req.scope!=='workbuddy')throw Error('权限不足');
   const name=typeof req.body.client==='string'&&/^[a-zA-Z0-9 ()._-]{1,56}$/.test(req.body.client)?req.body.client:'unknown';
   lastClient={at:Date.now(),name};
   return {ok:true,pending:inbox().length}
 });
 app.post('/api/workbuddy/next',async req=>{
   if(req.scope!=='workbuddy')throw Error('权限不足');
   if(!registered()||mgr.settings.paused||mgr.settings.game)return {found:false};
   const j=inbox()[0];if(!j)return {found:false};
   for(const [code,v] of handoffs)if(v.id===j.id)handoffs.delete(code);
   const code=randomUUID();handoffs.set(code,{id:j.id,taken:true,expires:Date.now()+900000});
   j.wbClaimed=true;mgr.record(j,'WorkBuddy 已从专属队列领取，等待回填');
   return {found:true,code,name:j.name,instruction:j.manualPrompt};
 });
 app.post('/api/jobs/:id/workbuddy',async req=>{
   const j=mgr.get(req.params.id);
   if(req.scope!=='ui'||j.receiver.id!=='workbuddy'||j.state!=='manual')throw Error('只能为待手动交接的 WorkBuddy 任务发码');
   if(j.wbWake&&!req.body.revoke)throw Error('唤醒请求已发送，请核对原会话');
   if(j.wbClaimed&&!req.body.revoke)throw Error('已被领取，禁止重复派发');
   for(const [code,v] of handoffs)if(v.id===j.id)handoffs.delete(code);
   if(req.body.queue){
     j.wbAuto=false;j.workbuddyQueue=true;mgr.record(j,'已加入 WorkBuddy 专属队列，等待领取');return {ok:true};
   }
   j.workbuddyQueue=false;j.wbAuto=false;
   if(req.body.revoke){mgr.record(j,'已撤回 WorkBuddy 回填许可');return {ok:true}}
   mgr.record(j,'已生成单项交接码');
   const code=randomUUID(),expires=Date.now()+900000;
   handoffs.set(code,{id:j.id,expires,taken:false});return {code,expires}
 });
 function buddyTask(req){
   const t=handoffs.get(req.body?.code);
   if(req.scope!=='workbuddy'||!t||Date.now()>=t.expires)throw Error('交接码无效或已过期');
   const j=mgr.get(t.id);
   if(j.state!=='manual'||j.receiver.id!=='workbuddy')throw Error('该任务不再等待交接');
   return {j,t}
 }
 app.post('/api/workbuddy/take',async req=>{
   const {t,j}=buddyTask(req);
   if(!registered()||mgr.settings.paused||mgr.settings.game)throw Error('工作台当前暂停领取或连接器已停用');
   if(t.taken)throw Error('交接单已经被领取');
   t.taken=true;j.wbClaimed=true;if(t.wake){j.wbWake='claimed';t.expires=Date.now()+900000}mgr.record(j,t.wake?'自动领单成功，等待 WorkBuddy 回填':'WorkBuddy 连接器已领取，等待返回结果');return {name:j.name,instruction:j.manualPrompt}
 });
 app.post('/api/workbuddy/report',async req=>{
   const {t,j}=buddyTask(req);
   if(!t.taken)throw Error('请先领取对应的交接单');
   const r=mgr.action(j.id,{op:'manual',text:req.body.text},'workbuddy');
   if(!t.wake)handoffs.delete(req.body.code);
   return {state:r.pendingDocument?'review':r.state}
 });
 app.get('/api/jobs',async req=>mgr.list().filter(j=>req.scope==='ui'||mgr.get(j.id).owner==='mcp'));
 function owned(req){
   const j=mgr.get(req.params.id);
   if(req.scope!=='ui'&&j.owner!==req.scope)throw Error('无权访问该任务');return j
 }
 app.get('/api/jobs/:id',async req=>mgr.detail(owned(req).id));
 app.post('/api/jobs/:id/action',async req=>{
   const j=owned(req);
   if(req.scope!=='ui'&&req.body.op!=='cancel')throw Error('MCP 不能审批或验收');
   return mgr.detail(mgr.action(j.id,req.body).id)
 });
 app.get('/api/jobs/:id/frame/:index',async(req,rep)=>rep.type('image/png').send(mgr.frame(owned(req).id,Number(req.params.index))));
 app.post('/api/exit',async()=>{if(onStop)setTimeout(onStop,180);return {ok:true}});
 try{
  await app.listen({port,host:'127.0.0.1'});port=app.server.address().port;host='127.0.0.1:'+port;origin='http://'+host;
 }catch(e){await relay.close();await mgr.shutdown();throw e}
 return {app,mgr,origin,info:{port,widgetPort:relay.port,uiToken,mcpToken,workbuddyToken,pid:process.pid}}
}
