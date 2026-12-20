// A room owns this headless, networkless page. Only its two text fields can
// receive model data. No URL, executable, HTML, script or OS input API is exposed.
import {randomUUID} from 'node:crypto';
import {open, lstat, realpath, readFile, unlink} from 'node:fs/promises';
import {basename, isAbsolute, join, relative} from 'node:path';

const pageHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';script-src 'none';object-src 'none';form-action 'none';base-uri 'none'">
<title>工作文稿</title>
<style>
*{box-sizing:border-box}
html{color-scheme:dark;--ink:#f3f3fa;--muted:#aaaebe;--purple:#ad9fff;--line:#303343;--green:#6cdbb0}
body{margin:0;background:#12141b;color:var(--ink);font:18px/1.55 "Segoe UI","Microsoft YaHei UI",sans-serif}
header,.row,.brand,.save{display:flex;align-items:center;gap:12px}
header{height:86px;background:#191b24;border-bottom:1px solid var(--line);padding:0 38px}
h1,h2,p{margin:0}h1{font-size:22px;font-weight:600}h2{font-size:18px}
.row,header{justify-content:space-between}
svg{fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.symbol{width:41px;height:41px;background:#322f50;color:var(--purple);border-radius:12px;display:grid;place-items:center}
.badge{color:var(--muted);font-size:16px;padding-left:16px;border-left:1px solid #404251;margin-left:8px}
.save{border:1px solid #a391ff;background:#816cea;color:#fff;padding:10px 23px;border-radius:9px;font:600 16px "Microsoft YaHei UI";gap:8px}
.save:disabled{background:#2b2d3c;color:#aaaec5;border-color:#404353}
main{display:grid;grid-template-columns:minmax(0,1fr) 310px;gap:25px;padding:30px 38px 28px;height:634px}
article,aside{border-radius:17px;border:1px solid var(--line);background:#1b1e28;min-width:0;overflow:hidden}
article{display:flex;flex-direction:column;padding:28px 34px 18px}
label,small,.light{font-size:16px;color:var(--muted)}
label{display:flex;align-items:center;justify-content:space-between}
input,textarea{font:inherit;border:0;background:transparent;color:var(--ink);outline:none;resize:none;display:block;width:100%;padding:0}
input{font-size:30px;line-height:48px;font-weight:600;margin-top:6px;text-overflow:ellipsis}
textarea{flex:1;font-size:20px;line-height:1.78;color:#e0e3ee;overflow-wrap:anywhere;white-space:pre-wrap;padding-right:8px;margin:9px 0 16px}
input::placeholder,textarea::placeholder{color:#73788c}article:focus-within{border-color:#685f99}
hr{width:100%;border:none;border-top:1px solid var(--line);margin:21px 0}
footer{border-top:1px solid var(--line);padding-top:15px}
aside{display:flex;flex-direction:column;padding:25px 25px 21px}
aside h2{padding:0 0 17px;border-bottom:1px solid var(--line)}
#status{display:flex;gap:9px;align-items:center;font-size:16px;color:var(--purple);margin-top:22px}
#status:before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor}
#status.done{color:var(--green)}#status.error{color:#ffaca1}
ol{list-style:none;margin:16px 0 0;padding:0}
li{display:flex;align-items:center;gap:13px;height:54px;color:var(--muted);font-size:17px}
li i{font:15px/1 "Segoe UI";width:28px;height:28px;display:grid;place-items:center;border-radius:50%;border:1px solid #45495e;background:#252938;color:#abb0c8}
li.current{color:var(--purple)}li.current i{color:var(--purple);background:#322f50;border-color:#635a93}
li.complete{color:#d7deea}li.complete i{background:#1d3e39;color:var(--green);border-color:#315b51}
.details{margin-top:auto;padding:17px 0 0;border-top:1px solid var(--line)}
.details .row{margin-top:8px;font-size:16px}
code{color:var(--green);font:15px/1.6 Consolas,monospace;font-variant-numeric:tabular-nums}
::-webkit-scrollbar{width:6px}::-webkit-scrollbar-thumb{background:#4a4f65;border-radius:8px}
</style></head>
<body><header>
<div class="brand"><span class="symbol"><svg width="24" height="24" viewBox="0 0 24 24"><path d="M14 2H6Q4 2 4 4V20Q4 22 6 22H18Q20 22 20 20V8ZM14 2V8H20M8 13H16M8 17H14"/></svg></span><h1>工作文稿</h1><span class="badge">后台浏览器</span></div>
<button class="save" id="save" type="button" disabled><svg width="18" height="18" viewBox="0 0 24 24"><path d="M4 3H17L21 7V20H3V3ZM8 3V9H16V3M8 20V14H16V20"/></svg><span>保存文稿</span></button></header>
<main><article>
<label for="title">标题</label><input id="title" placeholder="未命名文稿" autocomplete="off" spellcheck="false">
<hr><label for="body">正文</label><textarea id="body" placeholder="等待接收 Agent 的工作结果" autocomplete="off" spellcheck="false"></textarea>
<footer class="row"><small id="count">0 字</small><small id="offset"></small><small>UTF-8　·　纯文本</small></footer>
</article><aside>
<h2>操作记录</h2><div id="status" role="status">等待任务</div>
<ol><li><i>1</i>填写标题</li><li><i>2</i>录入正文</li><li><i>3</i>保存到本地</li><li><i>4</i>回读并核对内容</li></ol>
<div class="details"><div class="row"><small>网络</small><span>离线</span></div>
<div class="row"><small>输入方式</small><span>页面控件</span></div>
<div class="row"><small>文稿编号</small><code id="id">—</code></div></div>
</aside></main></body></html>`;

function browserEnv(){
  return Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(?:SystemRoot|SystemDrive|windir|PATH|TEMP|TMP|TMPDIR|ProgramFiles(?:\(x86\))?|ProgramData|ProgramW6432|CommonProgramFiles(?:\(x86\))?|LOCALAPPDATA|APPDATA|UserProfile|Home|HomeDrive|HomePath|USERNAME|ComSpec|OS|PATHEXT|PROCESSOR_ARCHITECTURE|LANG)$/i.test(key)));
}
async function launch(signal){
  signal.throwIfAborted();
  const {offlineBrowser}=await import('./offline-browser.mjs');
  return offlineBrowser(browserEnv())
}

// Installed only through page.evaluate. UI writes use value/textContent exclusively.
function installPage(){
  const by=id=>document.getElementById(id);
  const title=by('title'),body=by('body'),save=by('save');
  window.showSection=ratio=>{
    const scrollable=body.scrollHeight-body.clientHeight;
    body.scrollTop=Math.round(ratio*scrollable);
    by('offset').textContent=scrollable>0?'阅读位置 '+Math.round(100*body.scrollTop/scrollable)+'%':'';
  };
  window.renderStep=(n,text,error=false)=>{
    const status=by('status');
    status.textContent=text;
    status.className=error?'error':n===4?'done':'';
    document.querySelectorAll('li').forEach((el,i)=>{
      el.className=i<n?'complete':i===n&&!error?'current':'';
      el.firstElementChild.textContent=i<n?'✓':String(i+1);
    });
    by('count').textContent=Array.from(body.value).length.toLocaleString('zh-CN')+' 字';
    save.disabled=n!==2||error;
    save.querySelector('span').textContent=n===4?'已保存':'保存文稿';
    title.scrollLeft=0;
    window.showSection(0);
  };
  window.newPage=()=>{
    title.value=''; body.value=''; by('id').textContent='—';
    window.snapshot=null;
    window.renderStep(0,'开始录入');
  };
  save.addEventListener('click',ev=>{
    if(!ev.isTrusted||save.disabled)return;
    window.snapshot={title:title.value,body:body.value};
    save.disabled=true;
  });
}

async function setup(browser){
  const context=await browser.newContext({offline:true,viewport:{width:1280,height:720},locale:'zh-CN',
    acceptDownloads:false,serviceWorkers:'block',permissions:[],reducedMotion:'reduce'});
  await context.route('**/*',route=>route.abort());
  const page=await context.newPage();
  page.setDefaultTimeout(4500);
  await page.setContent(pageHtml,{waitUntil:'load'});
  await page.evaluate(installPage);
  return page;
}
async function checkedDir(cwd){
  if(typeof cwd!=='string'||!isAbsolute(cwd)||/^[\\/]{2}/.test(cwd))
    throw new Error('文稿必须使用桌面分配的本机绝对路径');
  const path=await realpath(cwd);
  const stats=await lstat(cwd);
  if(!stats.isDirectory()||stats.isSymbolicLink()||relative(path,cwd)!=='')
    throw new Error('文稿目录不是当前桌面的普通目录');
  return path;
}
function normalize(str,limit,label){
  if(typeof str!=='string'||!str.trim()||str.length>limit||!str.isWellFormed()||str.includes('\0'))
    throw new Error(label+'为空、过长或包含不支持的字符');
  return str.replace(/\r\n?/g,'\n');
}

export async function openRoomBrowser({cwd,signal,keepOpen=true}={}){
  signal?.throwIfAborted();
  const root=await checkedDir(cwd);
  signal?.throwIfAborted();
  const owner=new AbortController(), lifetime=signal?AbortSignal.any([owner.signal,signal]):owner.signal;
  let browser,page,opening,closing,idleTimer,savedFrame,current=false,started=false;
  function isAlive(){
    return Boolean(!lifetime.aborted&&page&&!page.isClosed()&&browser?.isConnected());
  }
  const stop=async()=>{
    clearTimeout(idleTimer);
    const b=browser;browser=page=undefined;
    if(b)await b.close();
  };
  function close(){
    if(!closing)closing=(async()=>{
      owner.abort();
      signal?.removeEventListener('abort',onAbort);
      await opening?.catch(()=>{});
      await stop();
      savedFrame=undefined;
    })();
    return closing;
  }
  function onAbort(){void close().catch(()=>{})}
  signal?.addEventListener('abort',onAbort,{once:true});
  async function ready(){
    clearTimeout(idleTimer);lifetime.throwIfAborted();
    if(isAlive())return page;
    if(keepOpen&&started)throw new Error('文稿浏览器已断开，请重新打开该独立桌面');
    if(!opening){
      opening=(async()=>{
        await stop();
        browser=await launch(lifetime);
        lifetime.throwIfAborted();
        page=await setup(browser);
        lifetime.throwIfAborted();
        started=true;
        return page;
      })().catch(async e=>{await stop();throw e}).finally(()=>{opening=undefined});
    }
    return opening;
  }
  function scheduleIdle(){
    clearTimeout(idleTimer);
    if(!keepOpen&&!current&&savedFrame&&!lifetime.aborted){
      idleTimer=setTimeout(()=>{void stop().catch(()=>{})},25_000);
      idleTimer.unref();
    }
  }
  async function screenshot(scrollRatio){
    const view=await ready();
    if(scrollRatio!=null)await view.evaluate(ratio=>window.showSection(ratio),scrollRatio);
    const png=await view.screenshot({type:'png',caret:'hide',animations:'disabled',timeout:6000});
    lifetime.throwIfAborted();
    return png;
  }
  async function capture({scrollRatio}={}){
    lifetime.throwIfAborted();
    if(scrollRatio!=null&&(!Number.isFinite(scrollRatio)||scrollRatio<0||scrollRatio>1))
      throw new Error('滚动位置必须处于 0 到 1 之间');
    if(!keepOpen&&!current&&savedFrame){
      if(scrollRatio==null)return Buffer.from(savedFrame);
      if(!isAlive())throw new Error('后台文稿当前为已保存的静态预览');
    }
    const png=await screenshot(scrollRatio);
    if(!keepOpen&&!current){savedFrame=Buffer.from(png);scheduleIdle()}
    return png;
  }
  async function write({title,body,signal:jobSignal,onFrame}={}){
    const active=jobSignal?AbortSignal.any([lifetime,jobSignal]):lifetime;
    active.throwIfAborted();
    if(current)throw new Error('这个桌面正在写入文稿');
    const name=normalize(title,400,'标题').replace(/\n/g,' ');
    const text=normalize(body,128000,'正文');
    current=true;clearTimeout(idleTimer);
    const id=randomUUID(),file=join(root,'稿件-'+id+'.txt');
    let output,owned,view;
    const stage=async (step,n)=>{
      active.throwIfAborted();
      await view.evaluate(([done,status,key])=>{
        if(done===4)document.getElementById('id').textContent=key;
        window.renderStep(done,status);
      },[n,step,id.slice(0,8)]);
      active.throwIfAborted();
      if(onFrame){
        let cancel;
        const interrupted=new Promise((_,reject)=>{
          cancel=()=>reject(active.reason);
          active.addEventListener('abort',cancel,{once:true});
        });
        try{await Promise.race([interrupted,Promise.resolve().then(()=>onFrame({step}))])}
        finally{active.removeEventListener('abort',cancel)}
      }
      active.throwIfAborted();
    };
    try{
      view=await ready();
      active.throwIfAborted();
      await view.evaluate(()=>window.newPage());
      // Playwright call logs for failed fill operations can echo the text.
      // Surface only a safe action name to the parent process.
      await view.getByLabel('标题',{exact:true}).fill(name)
        .catch(()=>{throw new Error('文稿标题填写失败')});
      await stage('已填写标题',1);
      const editor=view.getByLabel('正文',{exact:true});
      try{
        if(text.length<=4096&&(text.match(/\n/g)?.length||0)<=96) await editor.fill(text);
        else {
          // Chromium's Input.insertText is expensive for thousands of lines.
          // Bulk-fill only the owned textarea. Use a separate data argument,
          // never interpolate document content into JavaScript or markup.
          await editor.evaluate((field,value)=>{
            field.value=value;
            field.dispatchEvent(new Event('input',{bubbles:true}));
            field.dispatchEvent(new Event('change',{bubbles:true}));
          },text);
        }
      }catch{ throw new Error('文稿正文填写失败') }
      await stage('正文已录入',2);
      await view.getByRole('button',{name:'保存文稿'}).click();
      const draft=await view.evaluate(()=>window.snapshot);
      if(draft?.title!==name||draft?.body!==text)throw new Error('控件回读与原文不一致，未写入文件');
      active.throwIfAborted();
      if(await checkedDir(root)!==root)throw new Error('文稿目录已变更');
      active.throwIfAborted();
      const serialized=draft.title+'\n\n'+draft.body;
      output=await open(file,'wx',0o600);
      owned=await output.stat({bigint:true});
      active.throwIfAborted();
      await output.writeFile(serialized,'utf8');
      await output.sync();
      await output.close();output=undefined;
      await stage('已保存，正在回读',3);
      const readback=await readFile(file,'utf8');
      if(readback!==serialized)throw new Error('文稿写入后回读校验失败');
      await stage('已保存并核对',4);
      const last=await screenshot();
      active.throwIfAborted();
      if(!keepOpen)savedFrame=last;
      return {verified:true,text:'已在后台浏览器完成文稿录入并核对 '+Array.from(text).length+' 字，保存为 '+basename(file),path:file};
    }catch(e){
      if(output)await output.close().catch(()=>{});
      if(owned){
        const now=await lstat(file,{bigint:true}).catch(()=>null);
        if(now&&now.dev===owned.dev&&now.ino===owned.ino)await unlink(file);
      }
      if(view&&!lifetime.aborted&&!view.isClosed()){
        try{
          await view.evaluate(aborted=>window.renderStep(0,aborted?'任务已取消':'写入未完成',true),active.aborted);
          if(!keepOpen)savedFrame=await screenshot();
        }catch{await stop().catch(()=>{})}
      }
      active.throwIfAborted();
      throw e;
    }finally{current=false;scheduleIdle()}
  }
  // Start the browser only when the desk actually needs a page. Persistent rooms
  // retain their real renderer and never substitute a cached screenshot.
  return {write,capture,close,isAlive};
}

