import {getKeeper} from './keeper.mjs';
import {buildWorker,place} from './placement.mjs';
import {runDesktopAgent} from './agent.mjs';
import {setTimeout as wait} from 'node:timers/promises';
import {rm} from 'node:fs/promises';
import {basename,dirname,resolve} from 'node:path';

export async function startWindowsSession({home,existingOnly=false,interactive=false,onReady,onProgress}){
  const host=await getKeeper(home,{existingOnly,interactive,onProgress});
  onReady?.();
  const {sessionId,parentSessionId}=host;
  const cwd=await buildWorker(home);
  const cleanup=async()=>{
    if(dirname(cwd)===resolve(home)&&/^windows-[a-z0-9]{6}$/i.test(basename(cwd)))
      await rm(cwd,{recursive:true,force:true,maxRetries:10,retryDelay:180}).catch(()=>{})
  };
  let peers;
  try{peers=await place({cwd,sessionId})}catch(e){await cleanup();throw e}
  const {screen,model,verify:check,dispose}=peers;
  const desktopName='Windows · Session '+sessionId;
  let finish,ended=false,monitor,checking=false,failedChecks=0;
  const exited=new Promise(resolve=>finish=resolve);
  async function close(reason){
    if(ended)return;
    ended=true;clearInterval(monitor);dispose();finish(reason);
    await cleanup()
  }
  function alive(){
    if(ended||!screen.alive||!model.alive)throw Error('Windows 桌面连接已断开，禁止操作主屏');
    check(screen.pid);check(model.pid)
  }
  async function verify(){
    alive();
    const s=await screen.request('status');
    if(s.sessionId!==sessionId||s.ownerSessionId!==parentSessionId||s.pid!==screen.pid||!s.windowsShell||!s.taskbar||s.desktop!=='Default'||!s.shellPid||!s.taskbarPid)
     throw Error('尚未检测到 Windows 桌面外壳和系统任务栏');
    check(s.shellPid);check(s.taskbarPid);
    return {sessionId,parentSessionId,pid:model.pid,station:'WinSta0',desktopName,screenPid:screen.pid,
      shellPid:s.shellPid,taskbarPid:s.taskbarPid,width:s.width,height:s.height,inputIsDifferent:true}
  }
  async function capture(){
   alive();
   const f=await screen.request('frame');
   const b=Buffer.from(f.png,'base64');
   if(b.length<1000||b.readUInt32BE(0)!==0x89504e47||b.readUInt32BE(16)!==f.width||b.readUInt32BE(20)!==f.height)throw Error('Windows 画面不完整');
   return b
  }
  async function quickFrame(){
    alive();
    const f=await screen.request('quickFrame');
    const b=Buffer.from(f.jpeg,'base64');
    if(b.length<1000||b.readUInt16BE(0)!==0xffd8||b.readUInt16BE(b.length-2)!==0xffd9||
       f.width!==proof.width||f.height!==proof.height)throw Error('实时画面不完整，请刷新桌面');
    return b
  }
  let proof;
  try{
    const deadline=Date.now()+30000;
    while(!proof){
      try{proof=await verify()}
      catch(e){alive();if(Date.now()>=deadline)throw e;await wait(420)}
    }
    await capture()
  }catch(e){await close(e);throw e}
  monitor=setInterval(async()=>{
    if(checking||ended)return;
    checking=true;
    try{
      alive();
      try{await host.check();failedChecks=0}
      catch(e){if(++failedChecks>=3)throw e}
    }catch(e){await close(e)}finally{checking=false}
  },3000);monitor.unref();
  return {
    pid:host.pid,workerPid:model.pid,desktopName,sessionId,parentSessionId,width:proof.width,height:proof.height,
    verify,capture,quickFrame,exited,close,update:async()=>{},
    logoff:async()=>{await host.logoff();await close()},
    input:async(op,data)=>{alive();await screen.request(op,data);return {ok:true}},
    run:async(target,jobId,leg,request)=>{
      const proof=await verify();
      request.onEvent({type:'isolation',proof});
      return runDesktopAgent({target,leg,screen,model,request:{...request,privateOllama:true},proof})
    }
  }
}
