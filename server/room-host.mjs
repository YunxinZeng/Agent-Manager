// Real named Win32 desktop, a persistent manager-owned work window and an
// optional, fixed local Node worker. No foreground path, injection or hooks.
import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, realpath, stat, rm, writeFile, rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute, basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';

const exec=promisify(execFile);
const source=fileURLToPath(new URL('desktop/RoomHost.cs',import.meta.url));
const agentWorker=fileURLToPath(new URL('room-worker.mjs',import.meta.url));
const deskFormat=/^AM_[a-f0-9]{32}_[a-f0-9]{32}$/;
const idFormat=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const supported=process.platform==='win32'&&process.arch==='x64';
const check=ok=>{if(!ok)throw Error('无法验证独立桌面归属，已阻止操作')};
let api;
function win32(){
  if(api)return api;
  const koffi=createRequire(import.meta.url)('koffi'),u=koffi.load('user32.dll'),k=koffi.load('kernel32.dll');
  api={
    tid:k.func('uint32_t __stdcall GetCurrentThreadId()'),
    thread:u.func('void * __stdcall GetThreadDesktop(uint32_t)'),
    station:u.func('void * __stdcall GetProcessWindowStation()'),
    input:u.func('void * __stdcall OpenInputDesktop(uint32_t, int, uint32_t)'),
    close:u.func('int __stdcall CloseDesktop(void *)'),
    info:u.func('int __stdcall GetUserObjectInformationW(void *, int, void *, uint32_t, void *)')
  };
  return api;
}

// Called inside the spawned worker (and again at job admission). No desktop
// handle or window title from the interactive desktop leaves this call.
export function verifyWorkerDesktop(expected){
  check(supported&&deskFormat.test(expected));
  const f=win32();
  const name=h=>{
    const b=Buffer.alloc(1024);
    check(h&&f.info(h,2,b,b.length,Buffer.alloc(4)));
    return b.toString('utf16le').split('\0')[0]
  };
  const desktopName=name(f.thread(f.tid())),station=name(f.station());
  check(station.toLowerCase()==='winsta0'&&desktopName===expected);
  const input=f.input(0,0,1);
  check(input);
  try{check(name(input)!==desktopName)}finally{f.close(input)}
  return {desktopName,station,inputIsDifferent:true,pid:process.pid}
}

function environment(needWorker){
  const system=/^(?:APPDATA|LOCALAPPDATA|PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|USERDOMAIN|USERNAME|TMP|TEMP|TMPDIR|LANG|LC_ALL|ProgramFiles(?:\(x86\))?|ProgramW6432|CommonProgramFiles(?:\(x86\))?|CommonProgramW6432|ProgramData|SystemDrive|PROCESSOR_ARCHITECTURE|OS)$/i;
  const worker=/^(?:HTTP_PROXY|HTTPS_PROXY|NO_PROXY|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS|HERMES_HOME|XDG_CONFIG_HOME|XDG_DATA_HOME|XDG_CACHE_HOME|CODEX_HOME|CODEX_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|OLLAMA_MODELS|CUDA_VISIBLE_DEVICES|HIP_VISIBLE_DEVICES|ROCR_VISIBLE_DEVICES|GGML_VK_VISIBLE_DEVICES|OLLAMA_LLM_LIBRARY)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([key])=>system.test(key)||(needWorker&&worker.test(key))))
}
async function build(signal){
  const root=await mkdtemp(join(await realpath(tmpdir()),'am-room-'));
  const file=join(root,'RoomHost.exe'),pin=join(root,'RoomTrust.g.cs');
  const release=async()=>{
    // The compiler never receives any credential or caller-controlled code.
    // Only the generated file and its *empty* private directory are reclaimed.
    await rm(pin,{force:true}).catch(()=>{});
    for(let n=0;n<15;n++){
      try{await rm(file,{force:true});await rmdir(root);return}
      catch{await delay(20+n*20)}
    }
  };
  try{
    const encoded=s=>Buffer.from(s,'utf8').toString('base64');
    await writeFile(pin,'internal static class TrustedRoom {'+
      'static string Decode(string p){return System.Text.Encoding.UTF8.GetString(System.Convert.FromBase64String(p));}'+
      'public static readonly string Worker=Decode("'+encoded(agentWorker)+'"),Node=Decode("'+encoded(process.execPath)+'");}',{flag:'wx'});
    const csc=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
    await exec(csc,['/nologo','/target:exe','/platform:x64','/optimize+','/codepage:65001','/r:System.Drawing.dll','/r:System.Windows.Forms.dll','/r:System.Web.Extensions.dll','/out:'+file,source,pin],
      {windowsHide:true,shell:false,signal,timeout:25000,cwd:root,env:environment(false)});
    await rm(pin);return {file,release};
  }catch(e){
    await release();
    throw Error('独立桌面组件编译失败：'+String(e.stdout||e.message).slice(0,450))
  }
}
export async function createRoomHost({id,name,cwd,workerPath,workerArgs=[],signal}={}){
  if(!supported)throw Error('独立桌面需要 Windows x64');
  if(typeof id!=='string'||!idFormat.test(id))throw Error('无效的桌面标识');
  if(typeof name!=='string'||!name.trim()||name.length>150)throw Error('请提供桌面名称');
  if(!cwd||!isAbsolute(cwd)||!(await stat(cwd)).isDirectory())throw Error('必须指定桌面专用绝对目录');
  cwd=await realpath(cwd);
  if(workerPath){
    if(!isAbsolute(workerPath)||resolve(workerPath)!==agentWorker||await realpath(workerPath)!==agentWorker||
       basename(process.execPath).toLowerCase()!=='node.exe')throw Error('只允许管理器内置的桌面执行器')
  }
  if(!Array.isArray(workerArgs)||workerArgs.length>32||workerArgs.some(x=>typeof x!=='string'||x.length>4096||x.includes('\0')))throw Error('桌面执行参数无效');
  signal?.throwIfAborted();
  const {file,release}=await build(signal);
  let child;
  try{
    signal?.throwIfAborted();
    child=spawn(file,[],{windowsHide:true,shell:false,cwd:dirname(file),stdio:['pipe','pipe','pipe'],env:environment(!!workerPath)});
  }catch(e){await release();throw e}
  const output=createInterface({input:child.stdout,crlfDelay:Infinity});
  let err='',closed=false,closing=null,pending=[],exitNow=false;
  child.stderr.setEncoding('utf8');
  child.stderr.on('data',s=>{err=(err+s).slice(0,360)});
  child.on('error',e=>{err=e.message});
  child.stdin.on('error',()=>{if(!closed)child.kill()});
  const halt=()=>{if(!closed)child.kill()};
  signal?.addEventListener('abort',halt,{once:true});
  const exited=new Promise(resolveExit=>{
    child.once('close',(code,why)=>{
      closed=true;signal?.removeEventListener('abort',halt);
      const message=err.trim()||('独立桌面执行器已退出（'+(code??why??'unknown')+'）');
      for(const req of pending.splice(0)){clearTimeout(req.timer);req.reject(Error(message))}
      resolveExit({code,signal:why,error:code===0?undefined:message})
    })
  });
  const cleaned=exited.then(release);
  output.on('line',line=>{
    const req=pending.shift();
    if(!req){halt();return}
    clearTimeout(req.timer);
    try{
      const result=JSON.parse(line);
      if(result.ok!==true){req.reject(Error(String(result.error||'桌面操作失败').slice(0,400)));return}
      req.resolve(result)
    }catch(e){req.reject(e);halt()}
  });
  function send(c,ms=10000){
    if(closed||exitNow||!child.stdin.writable)return Promise.reject(Error('独立桌面已释放'));
    if(pending.length>64)return Promise.reject(Error('桌面响应拥堵，请稍后重试'));
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{reject(Error('独立桌面响应超时'));if(c.op==='init'||c.op==='close')halt()},ms);
      pending.push({resolve,reject,timer});
      child.stdin.write(JSON.stringify(c)+'\n')
    })
  }
  async function closeImpl(){
    if(!closed){
      const final=send({op:'close'},4000);exitNow=true;child.stdin.end();
      try{await final}catch{halt()}
      if(!closed)await Promise.race([exited,delay(1200,undefined,{ref:false})]);
      halt();
    }
    await exited;await cleaned;
  }
  const close=()=>closing??=closeImpl();
  let meta;
  try{
    meta=await send({op:'init',id,name,cwd,node:process.execPath,worker:workerPath||'',args:workerArgs},14000);
    check(meta.station==='WinSta0'&&meta.inputIsDifferent&&deskFormat.test(meta.desktopName)&&
      meta.desktopName.startsWith('AM_'+id.toLowerCase().replaceAll('-','')+'_')&&
      (workerPath?Number.isInteger(meta.workerPid)&&meta.workerPid>0:meta.workerPid===0));
    signal?.throwIfAborted();
  }catch(e){await close();throw e}
  let inflight=null,pageLabel='',generation=0;
  function update(patch={}){
    generation++;inflight=null;const c={op:'update'};
    for(const key of ['name','agent','title','status','body','mode']){
      if(patch[key]===undefined)continue;
      const v=String(patch[key]??'');
      c[key]=v.slice(0,key==='body'?100000:400)
    }
    if(patch.page!=null)c.page=Math.max(0,Math.min(159,Math.floor(Number(patch.page)||0)));
    return send(c)
  }
  function capture(){
    if(inflight)return inflight;
    const revision=generation;
    inflight=send({op:'capture'}).then(result=>{
      const bytes=Buffer.from(result.png,'base64');
      check(bytes.length>1024&&bytes.readUInt32BE(0)===0x89504e47&&bytes.readUInt32BE(16)===1280&&bytes.readUInt32BE(20)===720);
      pageLabel=result.page||'';
      return bytes
    }).finally(()=>{if(revision===generation)inflight=null});
    return inflight
  }
  return {desktopName:meta.desktopName,station:meta.station,pid:child.pid,workerPid:meta.workerPid,
    inputIsDifferent:true,uiRestrictions:meta.uiRestrictions,get pageLabel(){return pageLabel},
    async startBrowserWorker({workerPath:entry,workerArgs:args}={}){
      if(!workerPath||!entry||resolve(entry)!==agentWorker||!Array.isArray(args)||args.length!==5||args[4]!=='browser'||
          args.some(s=>typeof s!=='string'||s.length>4096||s.includes('\0')))throw Error('非法文稿执行器参数');
      const {workerPid}=await send({op:'browser',args});
      check(Number.isInteger(workerPid)&&workerPid>0);
      return {workerPid}
    },
    update,capture,close,exited};
}

