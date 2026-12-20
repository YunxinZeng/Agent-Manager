// Dedicated capability-limited relay for one WorkBuddy MCP App window.
// No account credentials, task text, workspace identifiers or UI session keys leave this server.
// Reference: https://github.com/alibaba-damo-academy/yugoo-design/tree/main/packages/companion/hosts/workbuddy
import Fastify from 'fastify';
import {randomBytes,randomUUID} from 'node:crypto';
import {z} from 'zod';

const pulse=z.object({clientId:z.string().uuid(),canMessage:z.boolean(),paused:z.boolean()}).strict();
const receipt=z.object({clientId:z.string().uuid(),dispatch:z.string().uuid(),accepted:z.boolean()}).strict();
const since=(t,now)=>now-t;
const grantLife=180_000, pulseLife=85_000, maxIdle=60*60_000;
export async function startDispatch({mgr,handoffs,clock=Date.now,preferredPort=0,registered=()=>true}){
 const web=Fastify({logger:false,bodyLimit:1024,requestTimeout:8000});
 const tokens=new Map();
 const transport={checks:0,pulses:0,receipts:0,errors:0,lastResult:null,requestedHeaders:[],originKind:null};
 function outcome(code){transport.lastResult=code;if(code>=400)transport.errors++}
 web.addHook('onResponse',async(req,res)=>{outcome(res.statusCode)});
 let host,selected=null,cooldown=0,originIssue=false;
 const jobList=()=>[...mgr.jobs.values()].filter(j=>j.receiver.id==='workbuddy'&&j.state==='manual');
 const isPaused=()=>!registered()||mgr.closing||mgr.settings.game||mgr.settings.paused;
 function sweep(){
   const ts=clock();
   for(const [key,t] of tokens)if(since(t.last,ts)>(t.clientId?maxIdle:grantLife))tokens.delete(key);
   if(selected&&(!tokens.has(selected.key)||since(selected.last,ts)>pulseLife))selected=null;
   for(const [code,t] of handoffs){
     if(!t.wake){
       if(t.expires<=ts){
         handoffs.delete(code);
         const old=mgr.jobs.get(t.id);
         if(old?.state==='manual'&&t.taken){old.state='unknown';old.error='回填超时，请核对 WorkBuddy，不会自动重发';mgr.record(old,old.error)}
       }
       continue
     }
     const j=mgr.jobs.get(t.id);
     if(!j||j.state!=='manual'){
       if(j?.state==='review'||j?.state==='done')cooldown=Math.max(cooldown,j.updated+9000);
       handoffs.delete(code);continue
     }
     if(t.expires<=ts||(!t.taken&&since(t.sent,ts)>90000)){
       handoffs.delete(code);
       j.state='unknown';j.wbWake='unknown';j.error=t.taken?'回填超时，请核对 WorkBuddy，不会自动重发':'尚未确认领取，请核对 WorkBuddy，不会自动重发';
       mgr.record(j,j.error);
     }
   }
 }
 function state(){
   sweep();
   const ts=clock(),t=selected,awaiting=jobList().filter(j=>j.wbAuto&&!j.wbClaimed&&!j.wbWake).length;
   const live=[...tokens.values()].filter(v=>v.clientId&&since(v.last,ts)<=pulseLife);
   let status=originIssue?'origin':'off';
   if(!originIssue&&[...tokens.values()].some(v=>!v.clientId))status='opening';
   if(live.length)status=live.some(v=>v.canMessage)?'paused':'unsupported';
   if(t)status=!t.canMessage?'unsupported':isPaused()||t.paused?'paused':'ready';
   if(status==='ready'){
     if(jobList().some(j=>j.wbClaimed))status='busy';
     else if(jobList().some(j=>['sent','submitted'].includes(j.wbWake)))status='waiting';
     else if(jobList().some(j=>['unknown','refused'].includes(j.wbWake)))status='unconfirmed';
   }
   return {status,awaiting,lastSeen:t?.last,online:!!t?.canMessage&&!t.paused&&!isPaused(),hasCard:!!live.length,transport}
 }
 function issue(){
   sweep();
   if(tokens.size>=32)throw Error('连接卡片数量过多，请关闭旧卡片');
   const key=randomBytes(32).toString('hex');
   tokens.set(key,{key,last:clock(),created:clock(),clientId:null,canMessage:false,paused:true});
   return {origin:'http://'+host,token:key}
 }
 function revoke(id){
   for(const [code,t] of handoffs)if(t.id===id&&t.wake&&!t.taken)handoffs.delete(code)
 }
 function take(t){
   const current=state();
   if(!t.canMessage)return {ok:true,state:'off'};
   if(t.paused||isPaused())return {ok:true,state:'paused'};
   if(selected!==t)return {ok:true,state:'other'};
   if(current.status!=='ready')return {ok:true,state:current.status};
   if(clock()<cooldown||since(t.first,clock())<5000)return {ok:true,state:'ready'};
   const j=jobList().find(x=>x.workbuddyQueue&&x.wbAuto&&!x.wbClaimed&&!x.wbWake);
   if(!j)return {ok:true,state:'ready'};
   // Save intent before exposing the one-time grant. Never retry an ambiguous send.
   const sent=clock(),dispatch=randomUUID();
   j.wbWake='sent';j.wbNotifiedAt=sent;
   mgr.record(j,'已交给自动接单卡，等待 WorkBuddy 确认');
   handoffs.set(dispatch,{id:j.id,wake:true,widgetId:t.key,taken:false,sent,expires:sent+900000});
   return {ok:true,state:'waiting',dispatch}
 }
 web.addHook('onRequest',async(req,res)=>{
   const origin=req.headers.origin;
   // Diagnostic counters expose only the transport stage, never the request or credential.
   transport.originKind=!origin?'none':origin==='null'?'opaque':origin.startsWith('file:')?'file':/^https?:\/\/(?:127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)?'local':'other';
   if(req.method==='OPTIONS'){
     transport.checks++;
     transport.requestedHeaders=(req.headers['access-control-request-headers']||'').toLowerCase().split(',').map(s=>s.trim()).filter(s=>/^[a-z-]{1,40}$/.test(s)).slice(0,10);
   }else if(req.url==='/pulse')transport.pulses++;
   else if(req.url==='/receipt')transport.receipts++;
   res.headers({'cache-control':'no-store','x-content-type-options':'nosniff','vary':'Origin'});
   if(req.headers.host!==host||!['/pulse','/receipt'].includes(req.url))return res.code(403).send({ok:false});
   if(origin){
     if(!['null','file://','file://localhost'].includes(origin)&&!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)){
       originIssue=true;return res.code(403).send({ok:false})
     }
   }
   // Desktop WebViews may strip Origin from the loopback preflight. CORS here never
   // carries cookies or grants access to the main API; the card's own key is required.
   res.headers({'access-control-allow-origin':origin||'*','access-control-allow-headers':'authorization,content-type,cache-control,pragma,x-relay-token','access-control-allow-methods':'POST, OPTIONS','access-control-max-age':'180'});
   if(req.method==='OPTIONS')return res.code(204).send();
   sweep();
   const key=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization||'')?.[1]||req.headers['x-relay-token'];
   if(req.method!=='POST'||!tokens.has(key)||req.headers['content-type']?.split(';')[0]!=='application/json')return res.code(403).send({ok:false});
   req.peer=tokens.get(key);
 });
 web.options('/pulse',async()=>null);web.options('/receipt',async()=>null);
 web.post('/pulse',async(req,res)=>{
   const parsed=pulse.safeParse(req.body);
   if(!parsed.success)return res.code(400).send({ok:false});
   const p=parsed.data,t=req.peer;
   if(t.clientId&&p.clientId!==t.clientId){if(since(t.last,clock())<=pulseLife)return {ok:true,state:'other'};t.first=clock()}
   if(!t.clientId)t.first=clock();
   Object.assign(t,p,{last:clock()});originIssue=false;
   if(!selected&&t.canMessage)selected=t;
   return take(t)
 });
 web.post('/receipt',async(req,res)=>{
   const parsed=receipt.safeParse(req.body);
   if(!parsed.success)return res.code(400).send({ok:false});
   const p=parsed.data,t=req.peer,h=handoffs.get(p.dispatch);
   if(!h?.wake||h.widgetId!==t.key||p.clientId!==t.clientId)return res.code(409).send({ok:false});
   const j=mgr.jobs.get(h.id);
   if(j?.state==='manual'&&!h.taken&&j.wbWake==='sent'){
     j.wbWake=p.accepted?'submitted':'refused';
     if(!p.accepted){handoffs.delete(p.dispatch);j.error='WorkBuddy 没有确认接收，请检查原会话。不会自动重发。'}
     mgr.record(j,p.accepted?'接单卡已发送唤醒消息，等待实际领取':j.error)
   }
   return {ok:true}
 });
 await web.listen({host:'127.0.0.1',port:preferredPort});
 const port=web.server.address().port;host='127.0.0.1:'+port;
 const interval=setInterval(sweep,5000);interval.unref();
 return {issue,state,revoke,port,async close(){clearInterval(interval);tokens.clear();await web.close()}};
}

