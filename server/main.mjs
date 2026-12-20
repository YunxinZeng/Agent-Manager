import {service} from './http.mjs';
import {HOME,file,readConnection} from './paths.mjs';
import {createServer} from 'node:net';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {safeError} from './connectors.mjs';

const url=(s,ticket='')=>'http://127.0.0.1:'+s.port+(process.argv.includes('--desktop')?'/#windows/':'/#')+s.uiToken+(ticket?'/'+ticket:'');
async function present(s){
 if(process.argv.includes('--open')){
   // Only the explicit Windows shortcut may request a system sign-in.
   // Visiting a browser fragment or restarting the service never opens it.
   let ticket='';
   if(process.argv.includes('--desktop')){
     try{
       const r=await fetch('http://127.0.0.1:'+s.port+'/api/windows/ticket',{
         method:'POST',headers:{Authorization:'Bearer '+s.uiToken,'Content-Type':'application/json'},
         redirect:'error',signal:AbortSignal.timeout(4000),body:'{}'
       });
       if(r.ok){
         const t=await r.json();
         if(/^[0-9a-f]{64}$/.test(t.ticket))ticket=t.ticket
       }
     }catch{}
   }
   const opener=path.join(process.env.SystemRoot,'System32','rundll32.exe');
   spawn(opener,['url.dll,FileProtocolHandler',url(s,ticket)],{windowsHide:true,detached:true,stdio:'ignore'}).unref();
 }else if(process.stdout.isTTY)console.log('Agent Manager 仅限本机，请勿分享此链接\n'+url(s));
 else console.log('Agent Manager local '+s.port);
}
// A local, explicit code upgrade may retain the open browser's loopback
// endpoint while replacing an idle service. A normal exit still rotates keys.
async function updateIdle(){
 const s=readConnection();
 if(!Number.isInteger(s.pid)||s.pid===process.pid||!/^[a-f0-9]{64}$/.test(s.uiToken))throw Error('无法验证旧面板');
 const base='http://127.0.0.1:'+s.port;
 const query=async(path,method='GET')=>{
   const r=await fetch(base+path,{method,redirect:'error',signal:AbortSignal.timeout(5000),
    headers:{Authorization:'Bearer '+s.uiToken,'Content-Type':'application/json'},
    body:method==='POST'?'{}':undefined});
   if(!r.ok)throw Error('旧面板无法验证');return r.json()
 };
 if((await query('/health')).app!=='AgentManager')throw Error('面板身份发生变化');
 const state=await query('/api/state');
 if(state.windowsConnect?.opening||state.workbuddy?.dispatch?.hasCard||
    state.rooms.some(x=>x.controlled||x.changing||x.state==='busy')||
    state.jobs.some(x=>['executing','planning','queue','manual','stopping'].includes(x.state)))
    throw Error('正在登录、已接管、连接卡在线或有任务，保持原面板运行');
 if(readConnection().pid!==s.pid)throw Error('服务已更新');
 await query('/api/exit','POST');
 for(let i=0;i<60&&fs.existsSync(file);i++)await delay(100);
 if(fs.existsSync(file))throw Error('旧服务仍在停止中');
 await delay(80);
 return {uiToken:s.uiToken,port:s.port,widgetPort:s.widgetPort}
}
export async function start(){
 fs.mkdirSync(HOME,{recursive:true});
 const keep=process.argv.includes('--reload-idle')?await updateIdle():{};
 const pipeName='\\\\.\\pipe\\agent-manager-'+createHash('sha256').update(fs.realpathSync(HOME).toLowerCase()).digest('hex').slice(0,26);
 const lock=createServer(c=>c.end());
 const owns=await new Promise((resolve,reject)=>{
  lock.once('error',err=>err.code==='EADDRINUSE'?resolve(false):reject(err));lock.listen(pipeName,()=>resolve(true))
 });
 if(!owns){
  for(let i=0;i<15;i++){
   try{const s=readConnection();const r=await fetch('http://127.0.0.1:'+s.port+'/health',{signal:AbortSignal.timeout(900),redirect:'error'});
    if((await r.json()).app==='AgentManager'){await present(s);return}
   }catch{}
   await delay(250);
  }
  throw Error('服务正在启动，请稍后再试')
 }
 let current,stopped=false;
 async function stop(){
  if(stopped)return;stopped=true;
  try{if(current)await current.app.close()}finally{
   try{if(readConnection().pid===process.pid)fs.unlinkSync(file)}catch{}
   lock.close()
  }
 }
 try{
  const widgetPort=Number(process.env.AGENT_MANAGER_WIDGET_PORT||0);
  if(widgetPort&&(!Number.isInteger(widgetPort)||widgetPort<1024||widgetPort>65535))throw Error('无效的专用端口');
  current=await service({onStop:stop,widgetPort,...keep});
  const f=file+'.'+process.pid+'.tmp';fs.writeFileSync(f,JSON.stringify(current.info),{mode:0o600});fs.renameSync(f,file);
  for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.on(sig,stop);
  await present(current.info);
  for(const id of ['codex','ollama']){
   if(stopped)break;
   const c=current.mgr.connectors;
   if(c.map.get(id)?.status==='found')try{await c.probe(id,false)}catch{}
  }
 }catch(e){await stop();throw e}
}
start().catch(e=>{
 console.error(safeError(e));process.exitCode=1;
 try{fs.writeFileSync(path.join(HOME,'startup-error.txt'),new Date().toISOString()+' '+safeError(e))}catch{}
})

