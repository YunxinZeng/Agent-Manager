// Runs inside a native non-input desktop. Only a room host may start this worker.
import net from 'node:net';
import {createInterface} from 'node:readline';
import {verifyWorkerDesktop} from './room-host.mjs';
import {resolve,join} from 'node:path';
import {mkdirSync,realpathSync} from 'node:fs';

const [name,pipe,secret,home,role]=process.argv.slice(2);
const actsAsBrowser=role==='browser';
if(!name||!/^am-room-[0-9a-f]{48}$/.test(pipe)||!/^[0-9a-f]{64}$/.test(secret)||!home)process.exit(2);
const proof=verifyWorkerDesktop(name);
const root=realpathSync(process.cwd());
const socket=net.connect('\\\\.\\pipe\\'+pipe);
const send=m=>{if(!socket.destroyed)socket.write(JSON.stringify(m)+'\n')};
let stopped=false,active,connected=false,browser,session;
async function dispose(){
 if(stopped)return;
 stopped=true;active?.abort.abort();
 const deadline=setTimeout(()=>process.exit(1),2200);deadline.unref();
 try{if(browser)await browser.close()}catch{}
 socket.destroy();process.exit(0)
}
socket.on('close',dispose);socket.on('error',dispose);
socket.once('connect',()=>send({op:'hello',secret,proof}));
function check(){
 const r=verifyWorkerDesktop(name);
 if(!r.inputIsDifferent||r.desktopName!==name)throw Error('隔离桌面失效，已拒绝执行');
 return r;
}
async function work(m){
 if(active)throw Error('该桌面尚有任务在执行');
 const abort=new AbortController(),signal=abort.signal;
 const post=ev=>send({id:m.id,event:ev});
 active={id:m.id,abort};
 try{
  const proof=check();
  post({type:'isolation',proof});
  if(actsAsBrowser!==(m.op==='save'))throw Error('不允许跨执行器提交命令');
  if(m.op==='save'){
   const {openRoomBrowser}=await import('./room-browser.mjs');

   try{
    if(!browser)browser=await openRoomBrowser({cwd:root,keepOpen:true});
    const result=await browser.write({title:m.title,body:m.body,signal,onFrame:async({step})=>{
      check();signal.throwIfAborted();post({type:'info',text:step||'正在写入文稿'});
    }});
    signal.throwIfAborted();check();
    if(!result.verified)throw Error('文稿回读校验失败');
    await browser.capture();
    return result
   }catch(e){
    // The desktop and the last rendered page survive task failures and cancellation.
    throw e
   }
  }
  if(m.op!=='execute'||!/^[a-f0-9-]{36}$/.test(m.job)||!['sender','receiver'].includes(m.leg))throw Error('非法桌面操作');
  const {Connectors}=await import('./connectors.mjs');
  session??=new Connectors(home);
  const a=session.check(m.route,m.leg==='sender');
  if(!a||!['codex','claude','ollama','acp'].includes(a.kind))throw Error('该连接器不支持本机独立桌面执行');
  const cwd=join(root,'jobs',m.job,m.leg);
  mkdirSync(cwd,{recursive:true});
  if(resolve(realpathSync(cwd))!==resolve(cwd))throw Error('工作目录已重定向');
  const result=await session.run(m.route,{cwd,signal,prompt:m.prompt,privateOllama:m.privateOllama,keepAliveSeconds:m.release?0:undefined,
   image:m.image,onEvent:ev=>{if(!signal.aborted&&active?.id===m.id)post(ev)}});
  signal.throwIfAborted();check();
  return result
 }finally{active=null}
}
async function handle(m){
 if(!connected){
   if(m.op!=='start'||m.secret!==secret)return dispose();
   connected=true;return send({op:'ready'})
 }
 if(m.op==='exit')return dispose();
 if(m.op==='cancel'){if(active?.id===m.id)active.abort.abort();return}
 if(!Number.isSafeInteger(m.id))return dispose();
 try{
   let result;
   if(m.op==='capture'){
    check();
    if(!actsAsBrowser)throw Error('非文稿执行器');
    const image=browser?await browser.capture(m.options):null;
    result=image?.toString('base64')||null
   }else if(m.op==='verify'){result=check()}
   else result=await work(m);
   send({id:m.id,result})
 }catch(e){
   const {safeError}=await import('./connectors.mjs');
   send({id:m.id,error:safeError(e),cancelConfirmed:e?.cancelConfirmed===true})
 }
}
const lines=createInterface({input:socket,crlfDelay:Infinity});
lines.on('line',line=>{try{if(line.length>1800000)throw Error();handle(JSON.parse(line)).catch(dispose)}catch{dispose()}});
setTimeout(()=>{if(!connected)dispose()},15000).unref();

