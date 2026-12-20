// Launched only by StartChild.exe. The manager verifies the child association
// with WTSGetChildSessionId from its own session. Here we check our actual PID.
import {connect} from 'node:net';
import {realpathSync,statSync} from 'node:fs';
import {resolve,basename,relative,dirname} from 'node:path';
import koffi from 'koffi';
import {z} from 'zod';
import {sessionOf} from './placement.mjs';
import {Connectors,route,safeError} from '../connectors.mjs';

const args=process.argv.slice(2);
const [pipe,child,owner,nonce]=args;
const validId=s=>/^[1-9][0-9]{0,9}$/.test(s)&&Number(s)<0xffffffff;
if(process.platform!=='win32'||args.length!==4||!/^am-win-[a-f0-9]{48}$/.test(pipe)||
   !/^[a-f0-9]{64}$/.test(nonce)||!validId(child)||!validId(owner)||child===owner)process.exit(2);
const sessionId=Number(child),ownerSessionId=Number(owner);
const activeConsole=koffi.load('kernel32.dll').func('uint32_t __stdcall WTSGetActiveConsoleSessionId()');
function isolated(){
  const consoleId=activeConsole();
  return consoleId!==sessionId&&consoleId!==0xffffffff&&sessionOf(process.pid)===sessionId;
}
if(!isolated())process.exit(3);

const id=z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const request=z.discriminatedUnion('op',[
  z.object({op:z.literal('cancel'),id}).strict(),
  z.object({op:z.literal('run'),id,target:route,prompt:z.string().min(1).max(1024*1024),
    cwd:z.string().max(32767),privateOllama:z.boolean().default(true)}).strict()
]);
const socket=connect('\\\\.\\pipe\\'+pipe);
let closed=false,active,registry,buffer='';
const handshake=setTimeout(stop,15000);
function stop(){
  if(closed)return;
  closed=true;
  clearTimeout(handshake);
  socket.destroy();
  if(!active)process.exit(0);
  // Give the native adapter time to stop its own subprocess before exiting.
  active.abort.abort();
  setTimeout(()=>process.exit(1),12000);
}
function send(message){
  if(!closed&&!socket.destroyed)socket.write(JSON.stringify(message)+'\n');
}
socket.on('error',stop).on('end',stop).on('close',stop);
socket.once('connect',()=>{
  if(!isolated())return stop();
  clearTimeout(handshake);
  send({op:'hello',nonce,sessionId,ownerSessionId,pid:process.pid});
});
setInterval(()=>{if(!closed&&!isolated())stop()},1000).unref();

// buildWorker creates <home>/windows-XXXXXX, while the engine creates
// <home>/runs/<job uuid>/{sender,receiver} before dispatch.
const runs=resolve(dirname(process.cwd()),'runs');
const leg=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}[\\/](sender|receiver)$/i;
function workdir(path){
  if(!/^[a-z]:[\\/]/i.test(path)||path.includes('\x00'))throw Error('任务目录必须是本地绝对路径');
  const cwd=resolve(path);
  if(!leg.test(relative(runs,cwd))||realpathSync.native(cwd).toLowerCase()!==cwd.toLowerCase()||
     !statSync(cwd).isDirectory())
    throw Error('任务目录无效或已发生重定向');
  return cwd;
}
async function handle(input){
  if(closed||!isolated())return stop();
  const parsed=request.safeParse(input);
  if(!parsed.success){
    if(!id.safeParse(input?.id).success)return stop();
    return send({id:input.id,ok:false,error:'子会话仅接受受控的文字任务'});
  }
  const m=parsed.data;
  if(m.op==='cancel'){
    if(active?.id===m.id)active.abort.abort();
    return;
  }
  if(active)return send({id:m.id,ok:false,error:'子会话已有任务正在执行'});
  const abort=new AbortController(),signal=abort.signal;
  active={id:m.id,abort};
  try{
    if(!['codex','claude','ollama'].includes(m.target.id))throw Error('该连接器不支持子会话内受限文字任务');
    const cwd=workdir(m.cwd);
    registry??=new Connectors(process.cwd());
    const agent=registry.check(m.target);
    if(agent.kind!==m.target.id||agent.args.length||
      (agent.command&&(!/^[a-z]:[\\/]/i.test(agent.command)||basename(agent.command).toLowerCase()!==agent.kind+'.exe')))
      throw Error('子会话仅允许内置原生连接器');
    if(!isolated())return stop();
    const onEvent=event=>{
      if(closed||signal.aborted||active?.abort!==abort)return;
      if(!isolated())return stop();
      send({id:m.id,event});
    };
    const result=await registry.run(m.target,{cwd,signal,prompt:m.prompt,privateOllama:m.privateOllama,onEvent});
    signal.throwIfAborted();
    if(!isolated())return stop();
    send({id:m.id,ok:true,result});
  }catch(e){
    send({id:m.id,ok:false,error:signal.aborted?'任务已取消':safeError(e)});
  }finally{
    active=null;
    if(closed)process.exit(0);
  }
}
socket.setEncoding('utf8');
socket.on('data',chunk=>{
  buffer+=chunk;
  if(buffer.length>8*1024*1024)return stop();
  let i;
  while(!closed&&(i=buffer.indexOf('\n'))!==-1){
    const line=buffer.slice(0,i);
    buffer=buffer.slice(i+1);
    try{handle(JSON.parse(line)).catch(stop)}catch{return stop()}
  }
});
