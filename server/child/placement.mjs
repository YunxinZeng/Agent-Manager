// These two fixed workers are created only in an active RDP child session.
// RunEx uses the current user's existing interactive token. No account material is read.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {createInterface} from 'node:readline';
import {randomBytes} from 'node:crypto';
import {readFile,mkdtemp,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import koffi from 'koffi';

const exec=promisify(execFile);
const dir=fileURLToPath(new URL('.',import.meta.url));
const key=()=>randomBytes(32).toString('hex');
let kernel;
function win(){
 if(!kernel){
  const k=koffi.load('kernel32.dll'),w=koffi.load('wtsapi32.dll');
  kernel={
    sid:k.func('int __stdcall ProcessIdToSessionId(uint32_t,void *)'),
    child:w.func('int __stdcall WTSGetChildSessionId(void *)'),
    console:k.func('uint32_t __stdcall WTSGetActiveConsoleSessionId()')
  }
 }
 return kernel
}
export function sessionOf(pid){
 const b=Buffer.alloc(4);return win().sid(pid,b)?b.readUInt32LE(0):null
}
export function childId(){
 const b=Buffer.alloc(4);
 return win().child(b)&&b.readUInt32LE(0)!==0xffffffff?b.readUInt32LE(0):0
}
export function verifyChild(id,owner,pid){
 if(!Number.isInteger(id)||id<=0||id===owner||id!==childId()||owner!==sessionOf(process.pid)||id===win().console()||pid&&sessionOf(pid)!==id)
   throw Error('无法确认 Windows 子会话的归属，已阻止桌面操作');
}
export async function buildWorker(root){
 const cwd=await mkdtemp(join(root,'windows-'));
 const csc=join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
 const compile=async(name,files,extra=[])=>{
   const argv=['/nologo','/platform:x64','/codepage:65001','/optimize+',name==='Place'?'/target:exe':'/target:winexe','/out:'+join(cwd,name+'.exe'),...extra,...files];
   try{await exec(csc,argv,{cwd,windowsHide:true,timeout:30000,encoding:'utf8'})}
   catch(e){throw Error('编译 '+name+' 失败：'+String(e.stdout||e.code).slice(0,650))}
 };
 const src=(await readFile(join(dir,'StartChild.cs'),'utf8')).replace('__NODE__',()=>process.execPath.replaceAll('"','""')).replace('__WORKER__',()=>join(dir,'model-worker.mjs').replaceAll('"','""'));
 await writeFile(join(cwd,'StartChild.cs'),src);
 const sources=(await import('node:fs/promises')).readdir;
 const workers=(await sources(dir)).filter(n=>/^ChildWorker.*\.cs$/.test(n)).map(n=>join(dir,n));
 if(!workers.length)throw Error('缺少 ChildWorker.cs');
 await Promise.all([compile('ChildWorker',workers,['/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:System.Web.Extensions.dll']),
  compile('StartChild',[join(cwd,'StartChild.cs')]),compile('Place',[join(dir,'Place.cs')],['/r:Microsoft.CSharp.dll'])]);
 return cwd
}
function wire(socket,hello,verify,lines){
 const calls=new Map();let n=0,ended=false;
 const out=m=>socket.write(JSON.stringify(m)+'\n');
 const end=()=>{
   if(ended)return;
   ended=true;
   for(const {finish} of [...calls.values()])finish(Error('子会话已断开，不会在主屏重试'));
   socket.destroy()
 };
 socket.on('close',end);socket.on('error',end);
 lines.on('line',s=>{
   if(s.length>24*1024*1024)return end();
   try{
    const msg=JSON.parse(s),c=calls.get(msg.id);if(!c)return;
    verify(hello.pid);
    if(msg.event){c.emit?.(msg.event);return}
    if(!msg.ok)c.finish(Error(String(msg.error||'桌面动作被拒绝').slice(0,350)));
    else c.finish(null,msg.result)
   }catch{end()}
 });
 function request(op,props={},opt={}){
  const {signal,emit,timeout=17000}=opt;
  return new Promise((resolve,reject)=>{
   if(ended||socket.destroyed)throw Error('子会话工作进程已断开');
   verify(hello.pid);signal?.throwIfAborted();
   const id=++n;
   const timer=setTimeout(()=>{finish(Error('子会话响应超时，操作结果待核对'));end()},timeout);
   function stop(){try{out({op:'cancel',id})}catch{}finish(signal.reason)}
   function finish(err,result){
    calls.delete(id);clearTimeout(timer);signal?.removeEventListener('abort',stop);
    if(err)reject(err);else resolve(result)
   }
   calls.set(id,{finish,emit});signal?.addEventListener('abort',stop,{once:true});
   out({...props,id,op})
  })
 }
 return {request,pid:hello.pid,sessionId:hello.sessionId,end,get alive(){return !ended}}
}

export async function place({cwd,sessionId,onEvent=()=>{}}){
 const owner=sessionOf(process.pid),verify=pid=>verifyChild(sessionId,owner,pid);
 verify();
 const secrets={screen:key(),model:key()};
 const pipe='am-win-'+randomBytes(24).toString('hex');
 const sockets=new Set(),peers={};let accept;
 const ready=new Promise(r=>{accept=r});
 const server=createServer(socket=>{
  sockets.add(socket);socket.setTimeout(15000,()=>socket.destroy());socket.on('error',()=>socket.destroy());
  socket.once('close',()=>sockets.delete(socket));
  const lines=createInterface({input:socket,crlfDelay:Infinity});
  lines.once('line',line=>{
   try{
    if(line.length>4096)throw Error();
    const hello=JSON.parse(line.replace(/^\uFEFF/,''));
    const who=Object.keys(secrets).find(k=>secrets[k]===hello.nonce);
    if(!who||peers[who]||hello.op!=='hello'||hello.sessionId!==sessionId||hello.ownerSessionId!==owner||
        !Number.isSafeInteger(hello.pid)||hello.pid<=0)throw Error();
    verify(hello.pid);socket.setTimeout(0);
    peers[who]=wire(socket,hello,verify,lines);
    onEvent({type:'session',text:'子会话已接入 '+who,pid:hello.pid});
    if(peers.screen&&peers.model)accept(true)
   }catch{socket.destroy()}
  })
 });
 server.listen('\\\\.\\pipe\\'+pipe);await once(server,'listening');
 const dispose=()=>{for(const s of sockets)s.destroy();if(server.listening)server.close()};
 try{
  let log;
  try{const result=await exec(join(cwd,'Place.exe'),[String(sessionId),pipe,secrets.screen,secrets.model],{windowsHide:true,cwd,timeout:18000});
   log=result.stdout.trim();if(result.stderr)onEvent({type:'info',text:result.stderr.slice(0,160)});
  }catch(e){throw Error('子会话启动失败：'+String(e.stderr||e.code).slice(0,240))}
  onEvent({type:'info',text:log});
  const ok=await Promise.race([ready,new Promise(r=>{setTimeout(()=>r(false),18000).unref()})]);
  if(!ok)throw Error('无法确认子会话工作进程：'+Object.keys(peers).join(',')+' '+log);
  server.close();
  return {screen:peers.screen,model:peers.model,owner,verify,dispose}
 }catch(e){dispose();throw e}
}

