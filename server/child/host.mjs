import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp,realpath,unlink,rmdir } from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';

const exec=promisify(execFile);
const here=fileURLToPath(new URL('.',import.meta.url));
const environment=()=>Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(?:APPDATA|LOCALAPPDATA|PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|USERDOMAIN|USERNAME|TMP|TEMP|TMPDIR|LANG|LC_ALL|ProgramFiles(?:\(x86\))?|ProgramW6432|CommonProgramFiles(?:\(x86\))?|CommonProgramW6432|ProgramData|SystemDrive|PROCESSOR_ARCHITECTURE|OS)$/i.test(k)));
async function run(probe,{cwd=here,width=1600,height=900,signal,onEvent,interactive=false,loginRequest}={}){
 if(typeof interactive!=='boolean')throw Error('无效的 Windows 登录模式');
 if(process.platform!=='win32'||process.arch!=='x64')throw Error('Windows 子会话需要 Windows x64');
 if(!isAbsolute(cwd)||!Number.isInteger(width)||!Number.isInteger(height)||width<800||width>4096||height<600||height>2160)throw Error('无效的子会话尺寸或目录');
 signal?.throwIfAborted();
 const tmp=await mkdtemp(join(await realpath(tmpdir()),'am-child-host-'));
 const exe=join(tmp,'ChildHost.exe'),env=environment();
 const release=async()=>{
   for(let i=0;i<10;i++){
     try{await unlink(exe).catch(e=>{if(e.code!=='ENOENT')throw e});await rmdir(tmp);return}
     catch{await delay(50+i*35)}
   }
 };
 let child;
 try{
   const compiler=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
   await exec(compiler,['/nologo','/target:exe','/codepage:65001','/platform:x64','/optimize+','/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:System.Web.Extensions.dll','/out:'+exe,join(here,'ChildHost.cs'),join(here,'ChildHostControl.cs'),join(here,'LoginWindow.cs')],{cwd:tmp,env,windowsHide:true,signal,timeout:25000});
   signal?.throwIfAborted();
   const action=(probe?'probe':'connect')+(interactive?'-login':'');
   child=spawn(exe,[action,String(width),String(height)],{cwd,env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
 }catch(e){await release();throw Error('无法启动 Windows 子会话组件：'+String(e.stdout||e.message).slice(0,500))}
 let closed=false,closing=false,problem,ready=false,logoff=false,probeInfo,resolveExit,resolveReady,rejectReady,timeout;
 const exited=new Promise(y=>resolveExit=y);
 const started=new Promise((y,n)=>{resolveReady=y;rejectReady=n});
 function setError(e){problem??=String(e.message||e).slice(0,450)}
 function fail(e){setError(e);if(!closed)child.kill()}
 child.stdin.on('error',()=>{});
 let signedIn=false;
 const cancelLogin=()=>{
   if(!interactive||probe||ready||signedIn||closing||closed)return;
   setError(Error('已取消本次 Windows 登录，未注销任何桌面'));
   stop()
 };
 loginRequest?.on('cancel-login',cancelLogin);
 const showLogin=()=>{if(interactive&&!probe&&!ready&&!closing&&!closed)child.stdin.write('show-login\n')};
 if(interactive&&!probe)loginRequest?.on('show-login',showLogin);
 child.stderr.resume();child.on('error',setError);
 function stop(){void close().catch(()=>{})}
 let lastClose;
 function close({logoff:request=false}={}){
   if(lastClose)return lastClose;
   closing=true;
   if(!closed)child.stdin.end(request&&ready?'logoff\n':'disconnect\n');
   lastClose=(async()=>{
     const t=setTimeout(()=>fail(Error('Windows 子会话连接器退出超时')),request?15000:4500);
     try{
       const result=await exited;
       if(request&&!result.logoff)throw Error(result.error||'未确认子会话注销');
       return result
     }finally{clearTimeout(t)}
   })();return lastClose
 }
 signal?.addEventListener('abort',stop,{once:true});if(signal?.aborted)stop();
 timeout=setTimeout(()=>fail(Error('等待 Windows 子会话登录超时')),probe?12000:interactive?190000:65000);
 child.once('close',(code,why)=>{
   clearTimeout(timeout);closed=true;loginRequest?.off('show-login',showLogin);loginRequest?.off('cancel-login',cancelLogin);signal?.removeEventListener('abort',stop);
   if(code!==0&&!problem)setError('Windows 子会话连接器退出，代码 '+(code??why));
   const result={code,signal:why,logoff,error:problem};
   void release().finally(()=>{
     resolveExit(result);
     if(probe&&probeInfo&&!problem)resolveReady(probeInfo);
     else if(!ready)rejectReady(signal?.aborted?signal.reason:Error(problem||'未完成子会话连接'))
   })
 });
 const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
 lines.on('line',line=>{
  try{
   const data=JSON.parse(line);
   if(['ready','login','connected'].includes(data.type))signedIn=true;
   if(data.type==='error')setError(data.error);
   if(data.type==='logoff')logoff=true;
   if(data.type==='probe'&&probe)probeInfo=data;
   if(data.type==='ready'&&!probe&&!closing&&!ready){
     if(!Number.isInteger(data.sessionId)||data.sessionId<=0||data.sessionId===data.parentSessionId||
       !data.loginComplete||!data.active||!data.inputBlocked||!data.pointerSuppressed||data.pid!==child.pid)
         throw Error('子会话身份或输入隔离验证未通过');
     ready=true;clearTimeout(timeout);loginRequest?.off('show-login',showLogin);loginRequest?.off('cancel-login',cancelLogin);
     resolveReady({...data,width,height,exited,close})
   }
   onEvent?.(data);
  }catch(e){fail(e)}
 });
 return started;
}

export const probeChildHost=options=>run(true,options);
export const startChildHost=options=>run(false,options);
