import {createServer} from 'node:net';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {resolve} from 'node:path';

const entry=fileURLToPath(new URL('./room-worker.mjs',import.meta.url));
const disconnected=()=>Error('独立桌面的执行器连接已断开，未回退主桌面');
async function connectWorker({home,role,start,onLoss}){
 const pipe='am-room-'+randomBytes(24).toString('hex'),secret=randomBytes(32).toString('hex');
 const pending=new Map();
 let host,peer,ending=false,ready=false,seq=0,resolveExit,resolveReady,rejectReady;
 const sockets=new Set();
 const exited=new Promise(resolve=>{resolveExit=resolve});
 const handshake=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject});
 handshake.catch(()=>{});
 let started,verified,deadline;
 const send=msg=>{if(!peer||peer.destroyed)throw disconnected();peer.write(JSON.stringify(msg)+'\n')};
 function authenticate(){
  if(!started||!verified||ready||ending)return;
  if(host.workerPid!==verified.pid||host.desktopName!==verified.desktopName||!verified.inputIsDifferent) return fail(Error('执行器桌面与目标不一致'));
  send({op:'start',secret})
 }
 const server=createServer(socket=>{
  if(ending||peer)return socket.destroy();
  sockets.add(socket);socket.setTimeout(8000,()=>socket.destroy());socket.on('error',()=>socket.destroy());
  socket.once('close',()=>{sockets.delete(socket);if(peer===socket&&!ending)fail(disconnected())});
  const reader=createInterface({input:socket,crlfDelay:Infinity});
  reader.on('line',line=>{
   try{
    if(line.length>5_000_000)throw disconnected();
    const msg=JSON.parse(line);
    if(socket!==peer){
     if(peer||msg.op!=='hello'||msg.secret!==secret||!msg.proof?.pid)return socket.destroy();
     socket.setTimeout(0);peer=socket;verified=msg.proof;server.close();
     for(const conn of sockets)if(conn!==peer)conn.destroy();
     authenticate();return;
    }
    if(msg.op==='ready'&&started&&!ready){ready=true;resolveReady();return}
    const ch=pending.get(msg.id);if(!ch)return;
    if(msg.event){ch.emit?.(msg.event);return}
    ch.finish(msg.error?Object.assign(Error(msg.error),{cancelConfirmed:msg.cancelConfirmed===true}):null,msg.result)
   }catch(e){if(peer===socket)fail(e);else socket.destroy()}
  })
 });
 let shutdown;
 function fail(e){if(!ending){void close(e);onLoss(e)}}
 function close(reason=disconnected()){
  if(shutdown)return shutdown;
  ending=true;clearTimeout(deadline);rejectReady(reason);
  for(const c of [...pending.values()])c.finish(reason);
  if(server.listening)server.close();
  shutdown=(async()=>{
    try{if(peer&&!peer.destroyed)peer.end(JSON.stringify({op:'exit'})+'\n')}catch{}
    for(const c of sockets)if(c!==peer)c.destroy();
    try{if(host)await host.close?.()}finally{peer?.destroy();resolveExit(reason)}
  })();shutdown.catch(()=>{});return shutdown
 }
 function request(message,options={}){
  const {signal,emit,ms=30_000}=options;
  return new Promise((resolve,reject)=>{
    if(!ready||ending)return reject(disconnected());
    if(signal?.aborted)return reject(signal.reason);
    const id=++seq;
    let timer=setTimeout(()=>{
     if(message.op==='capture'||message.op==='verify')finish(Error('工作桌面暂时没有响应，已停止本次操作'));
     else fail(Error('桌面响应超时，已中断独立会话'))
    },ms);
    function abort(){
      clearTimeout(timer);timer=setTimeout(()=>fail(Error('执行器未及时确认取消，已中止此桌面')),7500);
      try{send({id,op:'cancel'})}catch(e){fail(e)}
    }
    function finish(err,value){
      clearTimeout(timer);signal?.removeEventListener('abort',abort);pending.delete(id);
      if(err)reject(err);else if(signal?.aborted)reject(signal.reason);else resolve(value)
    }
    pending.set(id,{emit,finish});signal?.addEventListener('abort',abort,{once:true});
    try{send({...message,id})}catch(e){finish(e)}
  })
 }
 try{
  server.listen('\\\\.\\pipe\\'+pipe);await once(server,'listening');
  server.on('error',fail);
  host=await start({workerPath:entry,workerArgs:['__AM_DESKTOP__',pipe,secret,resolve(home),...(role==='browser'?['browser']:[])]});
  host.exited.then(()=>fail(disconnected()),fail);
  if(ending){await host.close?.();throw disconnected()}
  started=true;authenticate();
  deadline=setTimeout(()=>fail(Error('未能在独立桌面验证工作进程，拒绝运行')),16000);
  await handshake;clearTimeout(deadline);
  const info={desktopName:host.desktopName,pid:host.pid,workerPid:host.workerPid,station:verified.station};
  return {
   ...info,exited,close,
   verify:()=>request({op:'verify'},{ms:6500}),
   update:async view=>{if(ending)throw disconnected();await host.update(view)},
   async capture(browser){
    if(ending)throw disconnected();
    if(browser){const data=await request({op:'capture',options:browser===true?undefined:browser},{ms:10000});if(data)return Buffer.from(data,'base64')}
    return host.capture?.()
   },
   run:(route,job,leg,{signal,onEvent,cwd,...args})=>request({op:'execute',route,job,leg,prompt:args.prompt,
        image:args.image,privateOllama:args.privateOllama===true,release:args.keepAliveSeconds===0},{signal,emit:onEvent,ms:615_000}),
   write:(title,body,{signal,onEvent})=>request({op:'save',title,body},{signal,emit:onEvent,ms:55_000})
  }
 }catch(e){await close(e).catch(()=>{});throw e}
}

export async function startRoomSession({id,name,cwd,home}){
 if(process.platform!=='win32')throw Error('本机不支持 Win32 桌面');
 const {createRoomHost}=await import('./room-host.mjs');
 let host,main,browser,starting,closing,error,done;
 const exited=new Promise(r=>{done=r});
 function lost(e){error=e;close().catch(()=>{})}
 function close(){
  if(!closing){
   closing=(async()=>{
     try{await browser?.close()}finally{try{await main?.close()}finally{await host?.close();done(error||disconnected())}}
   })();
  }
  return closing
 }
 main=await connectWorker({home,role:'main',onLoss:lost,start:async options=>{
  host=await createRoomHost({...options,id,name,cwd:resolve(cwd)});
  return host
 }});
 if(closing)throw error||disconnected();
 async function getBrowser(){
  if(closing)throw disconnected();
  if(browser)return browser;
  if(!starting)starting=connectWorker({home,role:'browser',onLoss:lost,start:async options=>{
   const r=await host.startBrowserWorker(options);
   return {workerPid:r.workerPid,desktopName:host.desktopName,exited:host.exited}
  }}).then(async b=>{if(closing){await b.close();throw disconnected()}browser=b;return b}).finally(()=>{starting=null});
  return starting;
 }
 return {
  ...main,close,exited,uiRestrictions:host.uiRestrictions,
  get browserPid(){return browser?.workerPid},
  async capture(useBrowser,options){
   if(closing)throw disconnected();
   const png=(useBrowser&&browser)?await browser.capture(options||true):null;
   return png||await main.capture(false);
  },
  async write(title,body,options={}){
   await main.verify();options.signal?.throwIfAborted();
   const b=await getBrowser();options.signal?.throwIfAborted();
   return b.write(title,body,options)
  }
 }
}
