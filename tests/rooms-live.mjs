import {tmpdir} from 'node:os';
// Opt-in real inference. Only synthetic test prompts. No host input or desktop switching.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import koffi from 'koffi';
import {offlineBrowser} from '../server/offline-browser.mjs';
import {service} from '../server/http.mjs';
import {randomInt} from 'node:crypto';
if(!process.argv.includes('--codex'))throw Error('Runs two real read-only Codex requests. Explicit --codex required.');
const root=fileURLToPath(new URL('../',import.meta.url)),home=mkdtempSync(join(tmpdir(),'am-rooms-live-'));
const system=koffi.load('user32.dll');
const getPoint=system.func('int __stdcall GetCursorPos(void *)'),getFg=system.func('void * __stdcall GetForegroundWindow()'),clip=system.func('uint32_t __stdcall GetClipboardSequenceNumber()');
const input=system.func('int __stdcall GetLastInputInfo(void *)');
const getDesktop=system.func('void * __stdcall OpenDesktopW(str16,uint32_t,int,uint32_t)');
const closeDesktop=system.func('int __stdcall CloseDesktop(void *)');
function stillAlive(name){const h=getDesktop(name,0,0,1);if(!h)return false;closeDesktop(h);return true}
function check(){
 const pos=Buffer.alloc(8),end=Buffer.alloc(8);end.writeUInt32LE(8);
 return [getPoint(pos)?pos.readBigInt64LE():null,getFg(),clip(),input(end)?end.readUInt32LE(4):null]
}
const {mgr,app,origin,info}=await service({home});
const read=async endpoint=>{const r=await fetch(origin+'/api/'+endpoint,{headers:{Authorization:'Bearer '+info.uiToken}});if(!r.ok)throw Error('status '+r.status);return Buffer.from(await r.arrayBuffer())};
const browser=await offlineBrowser();
const p=await browser.newPage({viewport:{width:1540,height:1010},reducedMotion:'reduce'});p.setDefaultTimeout(12000);
const loc=s=>p.locator(s);
const shot=async (name)=>{await delay(450);await p.screenshot({path:join(home,name+'.png')})};
const clicks=async (v,key)=>{const a=await loc('dialog[open]').count()?'dialog ':'';await loc(a+'[data-a="'+v+'"]'+(key?'[data-v="'+key+'"]':'')).filter({visible:true}).first().click()};
const rows=()=>mgr.rooms.list(),timeout=async (fn,duration=16000)=>{
 const until=Date.now()+duration;
 while(!fn()){if(Date.now()>until)throw Error('wait timed out: '+fn.toString());await delay(150)}
};
const receipt={stamp:new Date().toISOString(),initial:[],markers:[],observations:[],tests:[]};
const logs=[];p.on('pageerror',e=>logs.push(e.name+': '+e.message.slice(0,150)));
let timer;
function startMonitor(name){
 const start=performance.now(),changes=[0,0,0,0];let prev=check(),samples=0,missing=0,last=start,maxGapMs=0;
 timer=setInterval(()=>{let a=check(),now=performance.now();maxGapMs=Math.max(now-last,maxGapMs);last=now;
   if(a.some(x=>x===null))missing++;
   else for(let i=0;i<4;i++)changes[i]+=Number(a[i]!==prev[i]);
   prev=a;samples++
 },5);
 return ()=>{clearInterval(timer);receipt.observations.push({name,durationMs:Math.round(performance.now()-start),samples,maxGapMs:Math.round(maxGapMs),missing,cursor:changes[0],foreground:changes[1],clipboardSequence:changes[2],lastInput:changes[3]})}
}
try{
 await mgr.connectors.probe('codex');mgr.set({game:true,cap:2});
 await p.goto(origin+'/#'+info.uiToken);await clicks('nav','desks');
 const setup=startMonitor('从零任务开始，建桌面并绑定');
 for(const [name,model] of [['开发一组','gpt-6.1-sol'],['核对二组','gpt-6.2-sol']]){
  await clicks('roomCreate');await loc('#roomForm input[name=name]').fill(name);assert(!(await loc('#bindOnCreate').isChecked()));
  await loc('#roomForm button[type=submit]').click();await loc('#roomForm').waitFor({state:'detached'});
  const r=rows().find(x=>x.name===name);assert(r?.desktopName&&stillAlive(r.desktopName));assert.equal(r.agent,null);assert.equal(mgr.jobs.size,0);
  receipt.initial.push({name,agent:r.agent,native:r.desktopName,pid:r.workerPid,taskCount:mgr.jobs.size});
  await loc('dialog .roomBig img').first().waitFor();if(rows().length===1)await shot('空白独立桌面');
  await clicks('roomBind',r.id);
  await loc('#roomForm [data-picker=桌面绑定]').selectOption('codex');
  await loc('#roomForm [data-model=桌面绑定]').selectOption(model);
  await loc('#roomForm [name=document]').check();
  if(rows().length===1)await shot('指定桌面分配Agent');
  await loc('#roomForm button[type=submit]').click();await loc('#roomForm').waitFor({state:'detached'});
  const bound=rows().find(x=>x.id===r.id);assert.equal(bound.desktopName,r.desktopName);assert.equal(bound.agent.model,model);assert.equal(bound.output,'document');
  await clicks('close')
 }
 assert.notEqual(rows()[0].workerPid,rows()[1].workerPid);
 await shot('桌面先于任务');setup();
 const end=startMonitor('游戏模式下两个独立桌面同时执行模型和浏览器实际操作');
 for(const [i,r] of rows().entries()){
   await clicks('roomTask',r.id);const f=loc('#createForm');
   assert.equal(await f.locator('[name=roomId]').inputValue(),r.id);
   assert.equal(await f.locator('[data-model=接收]').inputValue(),r.agent.model);
   const marker='DOC-'+String(randomInt(100000,1000000));
   receipt.markers.push(marker);
   await f.locator('[name=title]').fill(i?'整理验收编号':'整理开发编号');
   await f.locator('[name=prompt]').fill('只输出单号 '+marker+'。无额外文字、符号或换行。禁止工具调用。');
   await f.locator('details summary').click();await f.locator('input[name=expected]').fill(marker);
   await f.locator('button[type=submit]').click();
   await timeout(()=>mgr.jobs.size===i+1);
   await f.waitFor({state:'detached'});await clicks('close');
 }
 receipt.parallel=mgr.active.size===2;console.log('Submitted',mgr.list().length,'concurrent',receipt.parallel);
 await timeout(()=>mgr.active.size===0&&mgr.list().every(x=>!['queue','executing','planning'].includes(x.state)),105000);
 await delay(800);end();
 for(const [i,r] of rows().entries()){
   const j=mgr.get(mgr.list().find(x=>x.roomId===r.id).id);
   console.log(j.name,j.state,j.error,j.answer.slice(0,20));
   assert.equal(j.state,'review');assert(j.document.verified&&j.verified);
   assert.equal(j.desktopProof.desktopName,r.desktopName);assert(j.desktopProof.inputIsDifferent);
   assert.equal(j.documentProof.desktopName,r.desktopName);assert(j.documentProof.inputIsDifferent);
   assert.equal(r.state,'idle');assert.equal(r.desktopName,receipt.initial[i].native);
   const text=(await read('jobs/'+j.id+'/document')).toString('utf8');
   assert(text.includes(receipt.markers[i])&&!text.includes(receipt.markers[1-i]));
   const frame=await read('rooms/'+r.id+'/frame?generation='+r.generation);
   assert(frame.length>4000);writeFileSync(join(home,'desk-'+i+'.png'),frame);
   receipt.tests.push({desktop:r.name,model:r.agent.model,answer:j.answer,proof:j.desktopProof,documentProof:j.documentProof,hash:j.document.sha256,events:j.history,verified:j.verified});
 }
 await shot('双桌面独立执行');await clicks('roomView',rows()[0].id);await loc('dialog .roomBig img').first().waitFor();
 await shot('独立桌面文稿');
 await clicks('close');await p.reload();await loc('#quick').waitFor();await shot('工作台独立桌面');
 await p.close();const watch=startMonitor('关闭面板后保留文稿和两个桌面');
 await delay(30000);watch();
 assert.equal(rows().length,2);
 for(const [i,r] of rows().entries()){
  assert.equal(r.desktopName,receipt.initial[i].native);assert(stillAlive(r.desktopName));assert.equal(r.state,'idle');
  process.kill(r.workerPid,0);process.kill(r.browserPid,0);
  assert((await read('rooms/'+r.id+'/frame?generation='+r.generation)).length>4000)
 }
 receipt.afterPanelClosed=rows().map(({name,state,desktopName,workerPid,browserPid})=>({name,state,desktopName,workerPid,browserPid}));
 const [first,second]=rows();await mgr.rooms.modify(first.id,{op:'close',generation:first.generation});
 assert.equal(rows().length,1);assert(stillAlive(second.desktopName));assert(!stillAlive(first.desktopName));
 await mgr.rooms.modify(second.id,{op:'close',generation:second.generation});
 assert(!stillAlive(second.desktopName));assert.equal(rows().length,0);receipt.releasedByExplicitClose=true;assert.deepEqual(logs,[]);
 console.log(receipt.observations);receipt.pass=true
}catch(e){
 console.error(e.message.replaceAll(info.uiToken,'[redacted]').slice(0,480),logs);
 if(!p.isClosed())await p.screenshot({path:join(home,'error.png')}).catch(()=>{});
 console.log('desktop',rows().map(x=>[x.name,x.state,x.error]),'jobs',mgr.list().map(j=>[j.state,j.error,j.blocked]));process.exitCode=1
}finally{
 clearInterval(timer);
 await browser.close();await app.close();
 const dump=JSON.stringify(receipt,null,2);
 writeFileSync(join(home,'result.json'),dump);

 console.log(home)
}
