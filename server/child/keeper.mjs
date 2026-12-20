// One Windows child desktop per signed-in user. The RDP client is independent
// of the browser, queue and API service. Only a confirmed close requests logoff.
import {spawn} from 'node:child_process';
import {createServer,connect} from 'node:net';
import {randomBytes} from 'node:crypto';
import {mkdir,writeFile,readFile,rename,unlink} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {once,EventEmitter} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as wait} from 'node:timers/promises';
import {startChildHost,probeChildHost} from './host.mjs';
import {requireAvailable} from './account-state.mjs';
import {sessionOf,verifyChild,childId} from './placement.mjs';

const signing=new Map();
const promptStates=new Set(['waiting','foreground','visible','covered','unavailable']);
function signInControl(home){
 const parent=signing.get(home);
 if(!parent?.child.stdin?.writable||parent.child.exitCode!==null||parent.done)throw Error('没有正在等待的登录窗口，请刷新面板');
 return parent
}
export async function showLogin(home){
 const s=signInControl(home);
 if(!s.prompt)throw Error('系统窗口尚未创建，请稍等');
 if(s.request)return s.request;
 s.request=new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{s.reply=null;reject(Error('没有收到系统窗口回执，请在任务栏选择「Windows 桌面登录」'))},2600);
  s.reply=state=>{
    clearTimeout(timer);s.reply=null;
    if(state==='foreground'||state==='visible')resolve({ok:true,state});
    else if(state==='connected')resolve({ok:true,state});
    else reject(Error(state==='covered'?'登录框仍被遮挡，请从任务栏选择「Windows 桌面登录」':'未检测到登录窗口。可取消本次登录后重试。'))
  };
  s.child.stdin.write('show-login\n')
 }).finally(()=>{s.request=null});
 return s.request
}
export function cancelLogin(home){
 const s=signInControl(home);
 if(!s.prompt)throw Error('当前不在等待凭据，未中断连接');
 s.child.stdin.write('cancel-login\n');s.prompt=false;
 return {ok:true,cancelling:true}
}
export function listenForLogin(home,child,onProgress){
 const s={child,prompt:false,done:false};
 signing.set(home,s);
 const messages=createInterface({input:child.stdout,crlfDelay:Infinity});
 messages.on('line',line=>{
   if(line.length>400||s.done)return;
   let data;
   try{data=JSON.parse(line)}catch{return}
   if(data.type==='prompt'&&promptStates.has(data.state)){
     s.prompt=true;
     onProgress?.(data.state);
     if(data.reply)s.reply?.(data.state)
   }else if(data.type==='connected'||data.type==='ready'||data.type==='login'){
     s.done=true;s.prompt=false;s.reply?.('connected');onProgress?.('connected')
   }
 });
 return ()=>{
   if(signing.get(home)===s)signing.delete(home);
   s.reply?.(s.done?'connected':'ended');messages.close();child.stdout.destroy()
 }
}
const self=fileURLToPath(import.meta.url);
const file=home=>join(home,'child-host.json');
const read=async home=>{try{return JSON.parse(await readFile(file(home),'utf8'))}catch{return null}};
const pipe=secret=>'\\\\.\\pipe\\am-desktop-'+secret;
async function serve(home,interactive){
 const secret=randomBytes(32).toString('hex');
 let updates=Promise.resolve();
 // Keep a bounded lifecycle history. No window titles, text, account names,
 // desktop frames, pipe secrets or bearer tokens belong in this file.
 const log=event=>{
   const now=new Date(),entry={time:now,type:event.type,sessionId:event.sessionId,code:event.code,logoff:event.logoff};
   if(event.error)entry.reason=String(event.error).match(/(?:RDP |错误 |锁定（)(\d+)/)?.[1]||'connection';
   updates=updates.then(async()=>{
    const history=join(home,'child-history.json');
    await writeFile(join(home,'child-status.json'),JSON.stringify({time:now,...event}));
    let events=[];
    try{events=JSON.parse(await readFile(history,'utf8'))}catch{}
    await writeFile(history,JSON.stringify([...(Array.isArray(events)?events.slice(-99):[]),entry]))
   }).catch(()=>{});
   return updates
 };
 try{
  requireAvailable();
  const loginRequest=new EventEmitter();
  const lines=interactive?createInterface({input:process.stdin}):null;
  lines?.on('line',s=>{if(['show-login','cancel-login'].includes(s))loginRequest.emit(s)});
  process.stdout.on('error',()=>{});
  const onEvent=event=>{
    if(interactive&&['prompt','connected','login','ready'].includes(event.type))
     process.stdout.write(JSON.stringify({type:event.type,state:event.state,reply:event.reply})+'\n');
    log({...event,keeper:process.pid})
  };
  const host=await startChildHost({cwd:home,interactive,loginRequest,onEvent}).finally(()=>lines?.close());
  const {sessionId,parentSessionId,pid,width,height}=host;
  const state={sessionId,parentSessionId,pid,width,height,keeper:process.pid};
  let stopping=false;
  const server=createServer(socket=>{
    socket.setTimeout(21000,()=>socket.destroy());socket.on('error',()=>socket.destroy());
    let body='';
    socket.on('data',async bytes=>{
      body+=bytes;
      if(body.length>250)return socket.destroy();
      if(!body.includes('\n'))return;
      socket.removeAllListeners('data');
      try{
        const q=JSON.parse(body);
        if(stopping||q.secret!==secret||q.sessionId!==sessionId||q.pid!==pid)throw Error('会话身份失效');
        verifyChild(sessionId,parentSessionId);
        if(q.op==='logoff'){
          stopping=true;await host.close({logoff:true});
          socket.end(JSON.stringify({closed:true}));
        }else if(q.op==='status')socket.end(JSON.stringify(state));
        else socket.destroy()
      }catch(e){socket.end(JSON.stringify({error:e.message}))}
    })
  });
  server.listen(pipe(secret));await once(server,'listening');
  const temp=file(home)+'.'+process.pid;
  await writeFile(temp,JSON.stringify({...state,secret}),{mode:0o600});await rename(temp,file(home));
  const reason=await host.exited;server.close();
  if((await read(home))?.secret===secret)await unlink(file(home)).catch(()=>{});
  await log({type:'exit',error:reason.error,logoff:reason.logoff});
 }catch(e){await log({type:'error',error:e.message});process.exitCode=1}
}
async function ask(cfg,op){
 if(!cfg||!/^[a-f0-9]{64}$/.test(cfg.secret)||sessionOf(cfg.pid)!==sessionOf(process.pid)||sessionOf(cfg.keeper)!==sessionOf(process.pid))throw Error('桌面宿主不存在');
 verifyChild(cfg.sessionId,cfg.parentSessionId);
 return new Promise((resolve,reject)=>{
   const s=connect(pipe(cfg.secret),()=>s.write(JSON.stringify({...cfg,op})+'\n'));
   let body='';s.on('data',b=>{body+=b;if(body.length>1024)s.destroy()});
   s.setTimeout(op==='logoff'?20000:2000,()=>s.destroy());
   s.on('error',reject);s.on('close',()=>{try{
    const info=JSON.parse(body);
    if(info.error)throw Error(info.error);
    if(op==='logoff'?!info.closed:(info.pid!==cfg.pid||info.sessionId!==cfg.sessionId))throw Error('桌面身份改变');
    resolve(info)
   }catch(e){reject(Error(e instanceof SyntaxError?'桌面宿主断开':e.message))}})
 })
}
export async function getKeeper(home,{interactive=false,existingOnly=false,onProgress}={}){
 await mkdir(home,{recursive:true});
 let cfg=await read(home);
 if(!cfg||sessionOf(cfg.pid)!==sessionOf(process.pid)||childId()!==cfg.sessionId){
  if(existingOnly)throw Error('尚未连接，点击恢复以创建新的 Windows 子会话');
  requireAvailable();
  const child=spawn(process.execPath,[self,'--serve',home,...(interactive?['--interactive']:[])],{windowsHide:true,detached:true,stdio:interactive?['pipe','pipe','ignore']:'ignore',cwd:home});
  let problem;child.on('error',e=>problem=e);child.unref();
  const finish=interactive?listenForLogin(home,child,onProgress):null;
  if(interactive)child.stdin.on('error',()=>{});
  try{
  for(let i=0;i<(interactive?900:340);i++){
    await wait(250);
    if(problem)throw problem;
    if(child.exitCode!==null){
      const status=await readFile(join(home,'child-status.json'),'utf8').catch(()=>'{}');
      throw Error(JSON.parse(status).error||'桌面宿主启动失败')
    }
    cfg=await read(home);
    if(cfg?.keeper===child.pid)break
  }
  if(cfg?.keeper!==child.pid)throw Error('桌面宿主启动超时')
  }finally{
    finish?.();
    if(interactive)child.stdin.end()
  }
 }
 const state=await ask(cfg,'status');
 return {...state,logoff:()=>ask(cfg,'logoff'),check:()=>ask(cfg,'status')}
}
export async function logoffIfOwned(home){
 const probe=await probeChildHost({cwd:home});
 if(!probe.occupied)return;
 const host=await getKeeper(home,{existingOnly:true});
 await host.logoff()
}
if(process.argv[1]===self&&process.argv[2]==='--serve')await serve(process.argv[3],process.argv[4]==='--interactive');
