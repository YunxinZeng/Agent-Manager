// This executor only drives the bundled, offline fixtures. It accepts neither a
// target executable, a URL, nor actions for the user's interactive desktop.
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, readdir, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const validation = fileURLToPath(new URL('./desktop/', import.meta.url));
const guardSource = fileURLToPath(new URL('./desktop/Guard.cs', import.meta.url));
const baseline = '仅验证自有测试表单，未覆盖游戏或其他软件。';

// Limit screenshots to the expected canvas, decode their pixels and verify the
// PNG CRCs before publishing a frame. A receipt alone does not verify a picture.
function imageContent(bytes, width) {
  if (bytes.length < 100 || bytes.length > 1024 * 1024 ||
      bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== 268)
    throw new Error('预览图片尺寸异常');
  const { data } = PNG.sync.read(bytes, {checkCRC:true});
  let light=0, dark=0;
  for (let i=0;i<data.length;i+=16) {
    if(data[i+3] < 200) continue;
    const sum=data[i]+data[i+1]+data[i+2];
    if(sum>630) light++;
    if(sum<380) dark++;
  }
  if (light<2000 || dark<100) throw new Error('预览为空，或表单内容未正确绘制');
}

function limitedEnv() {
  const env = {};
  // Keep application secrets out of both the test window and the browser.
  const allowed=/^(windir|SystemRoot|SystemDrive|Path|TEMP|TMP|ProgramData|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramFiles\(x86\)|CommonProgramW6432|AppData|LocalAppData|Userprofile|Username|Homedrive|Homepath|ComSpec|Processor_Architecture|OS|PATHEXT|LANG)$/i;
  for(const [name,value] of Object.entries(process.env)) if(allowed.test(name)) env[name]=value;
  return env;
}

async function managedProcess(exe, args, cwd, signal, poll) {
  signal.throwIfAborted();
  const child=spawn(exe,args,{
    cwd, windowsHide:true, shell:false, stdio:['pipe','pipe','pipe'],
    env:{...limitedEnv(),DESK_CHECK_PREVIEW:'watch'}
  });
  let finished=false, output='', problem;
  const exited=new Promise(resolve=>{
    child.once('error',e=>{problem=e;});
    child.once('close',code=>{finished=true;resolve(code);});
  });
  const collect=chunk=>{output=(output+chunk.toString('utf8')).slice(-12000);};
  child.stdout.on('data',collect);
  child.stderr.on('data',collect);
  // Only this exact compiler / job guard is stopped. Never search by PID or
  // image name to avoid affecting another instance or an unrelated process.
  const halt=()=>{if(!finished)child.kill();};
  signal.addEventListener('abort',halt,{once:true});
  try {
    signal.throwIfAborted();
    while(poll && !finished){
      await poll(false);
      if(!finished)await delay(90,undefined,{signal});
    }
    const code=await exited;
    signal.throwIfAborted();
    if(problem)throw problem;
    if(code!==0)throw new Error(`本地表单进程异常退出（${code}） ${output.trim().slice(-450)}`);
    if(poll)await poll(true);
    return output;
  } finally {
    signal.removeEventListener('abort',halt);
    halt();
    await exited;
  }
}

async function nativeRun(dir, signal, emit) {
  if(process.platform!=='win32' || process.arch!=='x64')
    throw new Error('Windows 表单测试需要 x64 Windows 桌面环境');
  const csc=join(process.env.SystemRoot || 'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  try { await access(csc); }
  catch { throw new Error('未找到 Windows 自带的 .NET Framework 4 编译器'); }
  const binaries=[
    [join(dir,'Guard.exe'),guardSource],
    [join(dir,'DeskCheck.exe'),join(validation,'DeskCheck.cs')]
  ];
  let current=-1;
  const poll=async final=>{
    const latest=(await readdir(dir)).map(f=>/^form-([0-9]{1,2})\.png$/.exec(f))
        .filter(Boolean).map(m=>Number(m[1])).filter(n=>n>current&&n<=50).sort((a,b)=>b-a)[0];
    if(latest===undefined)return;
    const path=join(dir,`form-${latest}.png`);
    // DeskCheck saves directly to a file, so the first observation can find a
    // partial PNG or a writer lock. Never send that partial file to the UI.
    let bytes;
    try {bytes=await readFile(path);}
    catch(e){if(!final && ['EPERM','EBUSY','EACCES'].includes(e.code))return;throw e;}
    if(!final && bytes.subarray(-8,-4).toString('ascii')!=='IEND')return;
    imageContent(bytes,580);
    current=latest;
    await emit({type:'frame',path,current,total:50});
  };
  try {
    await emit({type:'info',text:'正在编译自有 WinForms 表单与进程退出保护程序'});
    for(const [exe,file] of binaries){
      await managedProcess(csc,['/nologo','/target:exe','/platform:x64','/codepage:65001',
        '/r:System.Drawing.dll','/r:System.Windows.Forms.dll',`/out:${exe}`,file],dir,signal);
    }
    await emit({type:'info',text:'正在创建独立 Win32 桌面并回读 50 笔表单值'});
    const log=await managedProcess(binaries[0][0],[],dir,signal,poll);
    await writeFile(join(dir,'results.txt'),log,{flag:'wx'});
    const host=/samples=(\d+) foreground_changes=(\d+) clipboard_changes=(\d+) cursor_changes=(\d+) incomplete_samples=(\d+) closed=True/.exec(log);
    const verified=current===50 && Boolean(host && Number(host[1])>0) &&
      log.includes('different_desktop=True different_pid=True') &&
      log.includes('submitted_verified=50 snapshots=') && log.includes('fixture_exit=0');
    const summary=host ? `采样 ${host[1]} 次，前台窗口变化 ${host[2]} 次，剪贴板变化 ${host[3]} 次，光标变化 ${host[4]} 次，缺失 ${host[5]} 次。变化未归因。` : '未取得完整的桌面释放记录。';
    return {verified,text:(verified?'独立桌面已释放，50 笔录入逐项回读一致。':'桌面或表单记录不完整，请复核。')+summary+baseline};
  } finally {
    // The job-specific directory was exclusively created by us. Preserve only
    // the raw evidence and images. No system settings or user files are edited.
    // Windows can keep an image mapped for a short interval after the job
    // exits. Wait for that handle rather than leaving an executable behind.
    for(const [exe] of binaries){
      for(let retry=0;;retry++){
        try { await unlink(exe); break; }
        catch(e){
          if(e.code==='ENOENT')break;
          if(!['EPERM','EBUSY','EACCES'].includes(e.code) || retry===10)throw e;
          await delay(25*(retry+1));
        }
      }
    }
  }
}

async function browserRun(dir, signal, emit) {
  await emit({type:'info',text:'正在启动隔离的无头浏览器并打开离线样例'});
  signal.throwIfAborted();
  const {offlineBrowser}=await import('./offline-browser.mjs');
  const browser=await offlineBrowser(limitedEnv());
  const stop=()=>{ void browser.close().catch(()=>{}); };
  signal.addEventListener('abort',stop,{once:true});
  try {
    signal.throwIfAborted();
    const ctx=await browser.newContext({offline:true,viewport:{width:560,height:268},acceptDownloads:false,serviceWorkers:'block'});
    const page=await ctx.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(new URL('./desktop/fixture.html#A',import.meta.url).href);
    const expected=[];
    const capture=async current=>{
      signal.throwIfAborted();
      const bytes=await page.screenshot({type:'png',animations:'disabled',caret:'hide'});
      imageContent(bytes,560);
      const path=join(dir,`browser-${current}.png`);
      await writeFile(path,bytes,{flag:'wx'});
      await emit({type:'frame',path,current,total:20});
    };
    await capture(0);
    const input=page.getByRole('textbox'), submit=page.getByRole('button');
    for(let n=1;n<=20;n++){
      signal.throwIfAborted();
      const code=`TASK-A-${String(n).padStart(3,'0')}`;
      expected.push(code);
      await input.click();
      await page.keyboard.type(code,{delay:5});
      await submit.click();
      if(await page.locator('output').textContent()!==code || await page.locator('#count').textContent()!==String(n))
        throw new Error(`第 ${n} 笔网页回读失败`);
      await capture(n);
    }
    const {entries,last}=await page.evaluate(()=>({entries:window.entries,last:localStorage.getItem('last')}));
    const verified=JSON.stringify(entries)===JSON.stringify(expected)&&last===expected.at(-1);
    await writeFile(join(dir,'result.json'),JSON.stringify({browser:browser.version(),headless:true,offline:true,entries,last,verified},null,2),{flag:'wx'});
    return {verified,text:(verified?'无头浏览器离线表单 20 笔顺序、回读与本地存储均一致。':'网页提交顺序或本地存储不符。')+baseline};
  } finally {
    signal.removeEventListener('abort',stop);
    await browser.close();
  }
}

export async function runDesktop({mode,cwd,signal,onEvent=()=>{}}) {
  if(!['win32','browser'].includes(mode))throw new Error('只支持 win32 或 browser 自有测试表单');
  if(!cwd||!isAbsolute(cwd)||!(await stat(cwd)).isDirectory())throw new Error('需要绝对路径的本地任务目录');
  const timeout=AbortSignal.timeout(45000);
  const active=signal?AbortSignal.any([signal,timeout]):timeout;
  active.throwIfAborted();
  const dir=await mkdtemp(join(await realpath(cwd),mode+'-'));
  const emit=async event=>{
    active.throwIfAborted();
    await onEvent(event);
    active.throwIfAborted();
  };
  try {
    const result=await (mode==='win32'?nativeRun:browserRun)(dir,active,emit);
    active.throwIfAborted();
    return result;
  } catch(e) {
    if(signal?.aborted)signal.throwIfAborted();
    if(timeout.aborted)throw new Error('本机验证超时，已停止本次测试');
    throw e;
  }
}
