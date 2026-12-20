// Fully intercepted browser. The preview assertions never use a live room, API, or Windows app.
import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {offlineBrowser} from '../server/offline-browser.mjs';
import {PNG} from 'pngjs';
const host='https://room-manager.test.invalid';
const source=n=>readFileSync(new URL('../前端/'+n,import.meta.url),'utf8');
const html='<!doctype html><meta charset="utf-8"><style>'+source('style.css')+source('live.css')+'</style>'+
 '<div id=app></div><div id=pop hidden></div><dialog id=modal></dialog><div id=toast></div>'+
 '<script>"use strict";const brands=[];'+source('shared.js')+'\n'+source('live.js')+'</script>';
const sample=new PNG({width:64,height:36});sample.data.fill(255);
const frame=PNG.sync.write(sample),pic={contentType:'image/png',body:frame};
let browser;
before(async()=>{browser=await offlineBrowser()});
after(async()=>browser?.close());
const primary={id:'codex',model:'m1'},other={id:'ollama',model:'tiny'};
function roomFixture(agent=null,name='桌面 01'){
 return {id:randomUUID(),generation:randomUUID(),name,agent,output:'activity',state:'idle',created:5,updated:6}
}
function jobFixture(r,opts={}){
 return {id:randomUUID(),sender:{id:'direct',model:''},name:'一份文稿',receiver:r.agent,project:'测试',state:'review',created:7,updated:8,
  history:[],frames:[],roomId:r.id,roomName:r.name,roomGeneration:r.generation,...opts}
}
async function harness(t,rooms=[]){
 // Firefox checks offline mode before request interception. The context-wide
 // handler below fulfills fixtures locally and aborts all other destinations.
 const ctx=await browser.newContext({serviceWorkers:'block',reducedMotion:'reduce'});
 const p=await ctx.newPage();p.setDefaultTimeout(3100);
 const errors=[],calls=[],captured=[],ratios=[];
 const state={version:0,rooms,jobs:[],workbuddy:{install:'installed',dispatch:{status:'ready',online:true}},
  settings:{game:false,paused:false,cap:2,roles:[],projects:['测试'],sender:{id:'direct',model:''},receiver:{...primary},privateOllama:true},
  agents:[{id:'codex',name:'Codex',status:'checked',kind:'codex',models:[{id:'m1'},{id:'m2'}]},
  {id:'ollama',name:'Ollama',status:'checked',kind:'ollama',models:[{id:'tiny'}]},
  {id:'workbuddy',name:'WorkBuddy',status:'connected',kind:'manual',models:[],bridge:true,manual:true,fixed:true}]};
 p.on('pageerror',e=>errors.push(e.message));t.after(async()=>{await ctx.close();assert.deepEqual(errors,[])});
 await ctx.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==host){errors.push('bad origin');return route.abort()}
  if(url.pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
  const [,api,key,id,extra]=url.pathname.split('/');
  if(api!=='api'||req.headers().authorization!=='Bearer test-only'){errors.push('auth');return route.abort()}
  if(key==='state')return route.fulfill({json:state});
  const record=rooms.find(r=>r.id===id);
  if(key==='rooms'&&extra==='frame'){
   if(!record||url.searchParams.get('generation')!==record.generation)return route.fulfill({status:409,json:{error:'stale frame'}});
   captured.push(id);ratios.push(url.searchParams.get('scrollRatio'));return route.fulfill(pic)
  }
  if(req.method()==='POST'){
   const d=req.postDataJSON();calls.push({key,id,d});state.version++;
   if(key==='rooms'){
    if(!id){const r=Object.assign(roomFixture(),d);rooms.push(r);return route.fulfill({json:r})}
    if(!record||record.generation!==d.generation)return route.fulfill({status:409,json:{error:'stale request'}});
    if(d.op==='rename')record.name=d.name;
    if(d.op==='bind')Object.assign(record,{generation:randomUUID(),agent:d.agent,output:d.output});
    if(d.op==='reopen')Object.assign(record,{generation:randomUUID(),state:'idle'});
    if(d.op==='close'){rooms.splice(rooms.indexOf(record),1);return route.fulfill({json:{ok:true}})}
    return route.fulfill({json:record})
   }
   if(key==='jobs'){
    const r=rooms.find(x=>x.id===d.roomId);
    if(r&&r.generation!==d.roomGeneration)return route.fulfill({status:409,json:{error:'wrong generation'}});
    const j=Object.assign(jobFixture(r||roomFixture()),d);if(!r){delete j.roomId;delete j.roomGeneration;delete j.roomName}
    state.jobs.unshift(j);return route.fulfill({json:j})
   }
  }
  if(key==='jobs'&&extra==='document')return route.fulfill({contentType:'text/plain; charset=utf-8',body:'已保存的结果'});
  if(key==='jobs'&&id)return route.fulfill({json:state.jobs.find(j=>j.id===id)});
  errors.push('unknown route '+url.pathname);return route.abort()
 });
 await p.goto(host+'/#test-only');await p.locator('#quick').waitFor();await p.evaluate(()=>clearInterval(timer));
 const l=s=>p.locator(s),click=async(a,v)=>{
  const root=await l('dialog[open]').count()?'dialog ':await l('#pop:not([hidden])').count()?'#pop ':'';
  await l(root+'[data-a="'+a+'"]'+(v==null?'':'[data-v="'+v+'"]')).first().click()
 };
 const sync=()=>p.evaluate(()=>sync());
 const send=async selector=>{await l(selector+' [type=submit]').click();await l(selector).waitFor({state:'detached'})};
 return {p,state,calls,l,click,sync,send,captured,ratios}
}
test('create with no task, allocate later, capture, rename, switch binding, unbind and confirm release',async t=>{
 const {state,calls,l,click,send,p}=await harness(t);
 await click('roomCreate');assert(await l('#emptyHint').isVisible());
 await l('#roomForm input[name=name]').fill('我的工作桌面');await send('#roomForm');
 await l('.roomBig img').waitFor();assert.equal(calls[0].d.agent,null);assert.equal(state.jobs.length,0);
 const r=state.rooms[0];assert.equal(r.name,'我的工作桌面');
 await click('roomRename');await l('#roomForm [name=name]').fill('第二屏');await send('#roomForm');
 assert.equal(r.name,'第二屏');
 await click('nav','desks');await click('roomBind',r.id);
 await l('[data-picker=桌面绑定]').selectOption('ollama');await l('[data-model=桌面绑定]').selectOption('tiny');await l('#roomForm [name=document]').check();await send('#roomForm');
 assert.deepEqual(r.agent,other);assert.equal(r.output,'document');
 // Wait for saveRoom's final modal to replace the editor. In Firefox the
 // backing card becomes clickable a frame before this dialog is displayed.
 await l('dialog[open] [data-a=roomTask]').waitFor();
 await click('roomTask');await l('#createForm').waitFor();
 assert.equal(await l('#createForm [name=roomId]').inputValue(),r.id);
 assert(await l('#createForm [data-picker=接收]').isDisabled());
 assert.equal(await l('#createForm [data-model=接收]').inputValue(),'tiny');
 await l('#createForm [data-picker=派单]').selectOption('codex');
 await l('#createForm [data-model=派单]').selectOption('m2');
 await l('#createForm [name=title]').fill('生成中文文稿');await send('#createForm');
 assert.equal(calls.at(-1).d.roomId,r.id);assert.equal(calls.at(-1).d.roomGeneration,r.generation);
 assert.equal(calls.at(-1).d.sender.model,'m2');
 await l('#jobRevision').waitFor();await click('roomView');
 await l('dialog .roomListHead').waitFor();assert.match(await l('dialog').innerText(),/生成中文文稿/);
 await click('roomBind');await l('[data-picker=桌面绑定]').selectOption('workbuddy');
 assert.match(await l('#agentScope').innerText(),/原客户端/);await send('#roomForm');
 await l('dialog[open] [data-a=roomUnbind]').waitFor();
 assert.doesNotMatch(await l('dialog').innerText(),/生成中文文稿/);
 await click('roomUnbind');await send('#roomConfirm');await l('dialog[open] [data-a=roomClose]').waitFor();assert.equal(r.agent,null);assert.equal(state.rooms.length,1);
 await click('roomClose');assert.equal(state.rooms.length,1);await click('roomView');assert.equal(state.rooms.length,1);
 await click('roomClose');await send('#roomConfirm');assert.equal(state.rooms.length,0);assert.equal(state.jobs.length,1);
 await l('.roomIntro').waitFor({state:'visible'});assert(await l('.roomIntro').isVisible())
});
test('pick by receiver, switch to no room, preserve selection and draft through refresh',async t=>{
 const a=roomFixture(primary),b=roomFixture(other,'文稿桌面');
 const {state,calls,l,p,click,sync}=await harness(t,[a,b]);
 const select=l('#quick [name=roomId]');
 assert.equal(await select.inputValue(),a.id);
 await l('#quick [data-picker=执行人]').selectOption('ollama');assert.equal(await select.inputValue(),b.id);
 assert.equal(await l('#quick [data-model=执行人]').inputValue(),'tiny');
 await l('#quick [name=request]').fill('草稿');a.updated++;state.version++;await sync();
 assert.equal(await select.inputValue(),b.id);assert.equal(await l('#quick [name=request]').inputValue(),'草稿');
 await select.selectOption('');await click('more');
 assert.equal(await l('dialog [name=roomId]').inputValue(),'');
 await click('close');await l('#quick [type=submit]').click();await l('#jobRevision').waitFor();
 assert.equal(calls[0].d.roomId,undefined);assert.equal(calls[0].d.roomGeneration,undefined);
 await click('close');await select.selectOption(a.id);await l('#quick [name=request]').fill('新要求');
 await l('#quick [type=submit]').click();await l('#jobRevision').waitFor();assert.equal(calls.at(-1).d.roomId,a.id);
 await click('close');await select.selectOption(b.id);await l('#quick [name=request]').fill('不得改派');
 b.generation=randomUUID();state.version++;await sync();
 await l('#quick [type=submit]').click();await l('#toast.show').waitFor();assert.equal(calls.length,2);
 assert.match(await l('#quick .roomSelect small').innerText(),/改变|重新分配/);
 await select.selectOption('');assert(!await l('#quick [data-picker=执行人]').isDisabled())
});
test('busy, waiting and client approval states protect the room; popup closes on rebind',async t=>{
 const r=roomFixture(primary);const {p,l,state,sync,click}=await harness(t,[r]);
 await click('roomView',r.id);
 for(const key of ['planning','manual','plan','requested','executing','queue','held']){
  state.jobs=[jobFixture(r,{state:key})];state.version++;await sync();
  assert.equal(await l('dialog [data-a=roomClose]').count(),0);assert(await l('dialog [data-a=job]').count()>0)
 }
 const popup=p.waitForEvent('popup');await click('roomDetach');const viewer=await popup;
 await viewer.locator('img').waitFor();await viewer.waitForFunction(()=>document.images[0]?.naturalWidth>0);
 assert.equal(await viewer.locator('button').count(),0);
 const ended=viewer.waitForEvent('close',{timeout:3500});
 r.generation=randomUUID();state.version++;await sync();await ended;assert.equal(viewer.isClosed(),true);
 await click('roomView',r.id);await l('.roomBig').waitFor();assert.doesNotMatch(await l('dialog').innerText(),/一份文稿/)
});
test('creating an assigned room needs no task; no extra capture on close or hidden page',async t=>{
 const {p,l,state,click,sync,captured,send}=await harness(t);
 await click('nav','desks');await click('roomCreate');await l('#bindOnCreate').check();
 await l('[data-model=桌面绑定]').selectOption('m2');await send('#roomForm');await l('.roomBig img').waitFor();
 assert.equal(state.rooms[0].agent.model,'m2');assert.equal(state.jobs.length,0);
 await p.waitForTimeout(950);assert(captured.length>=2);
 await p.evaluate(()=>{Object.defineProperty(document,'hidden',{value:true,configurable:true});document.dispatchEvent(new Event('visibilitychange'))});
 await p.waitForTimeout(95);let n=captured.length;await p.waitForTimeout(1000);assert.equal(captured.length,n);
 await p.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))});
 await click('close');await click('nav','tasks');await p.waitForTimeout(100);
 n=captured.length;await p.waitForTimeout(950);assert.equal(captured.length,n);assert.equal(state.rooms.length,1);
 state.rooms[0].state='offline';await click('nav','desks');await sync();
 await click('roomReopen');await l('.roomBig img').waitFor();assert.equal(state.rooms[0].state,'idle')
});

test('verified document range and download only in the current idle room, no document frames during a task',async t=>{
 const r=Object.assign(roomFixture(primary),{output:'document',browserPid:12001,browserActive:true});
 const {p,l,click,ratios,state,sync}=await harness(t,[r]);
 state.jobs=[jobFixture(r,{document:{file:'document.txt',verified:true},answer:'结果'})];
 await click('roomView',r.id);
 const seek=l('#roomScroll input');await seek.waitFor();
 await seek.focus();await seek.press('End');await p.waitForTimeout(920);
 assert.equal(ratios.at(-1),'1');assert.equal(await l('#roomScroll output').innerText(),'100%');
 const spawn=p.waitForEvent('popup');await click('roomDetach');const popup=await spawn;
 await popup.locator('[data-room-seek]').press('Home');await p.waitForTimeout(970);
 assert.equal(ratios.at(-1),'0');
 state.jobs[0].state='executing';state.version++;await sync();
 assert(!await popup.locator('[data-room-seek]').isVisible());
 await popup.close();state.jobs[0].state='review';state.version++;await sync();
 await click('roomView',r.id);await click('job',state.jobs[0].id);await l('#jobRevision').waitFor();
 const download=p.waitForEvent('download');await click('roomDownload');assert.equal((await download).suggestedFilename(),'一份文稿.txt');
});
test('offline desktops can be restored while no task exists, and app gracefully handles a pre-room server',async t=>{
 const {p,l,click,state,sync,calls}=await harness(t);
 delete state.rooms;state.version++;await sync();
 await click('roomCreate');await l('#toast.show').waitFor();
 assert.match(await l('#toast').innerText(),/新版启动器/);assert.equal(calls.length,0);
 assert.equal(await l('dialog[open]').count(),0);
});
test('selected desktop name, card actions and modal fields fit from 320px to full desktop',async t=>{
 const large=roomFixture(primary,'带护栏的独立桌面 · 由 Agent 操作结果文稿'.repeat(2));
 const {p}=await harness(t,[large,roomFixture(null,'待分配桌面')]);
 const errors=[];
 for(const width of [320,390,600,740,820,980,1024,1240,1440,1920]){
  await p.setViewportSize({width,height:890});
  const over=await p.evaluate(()=>{
   const collect=()=>[...document.querySelectorAll('main, dialog[open], .roomSelect,.roomTile,.dHead,.pageHead,.roomControls,.roomDialog,.roomFoot,.roomInfo,.roomIdentity,.roomForm,.roomTaskLink')].filter(el=>el.scrollWidth-el.clientWidth>2).map(el=>(el.className||el.tagName)+':'+(el.scrollWidth-el.clientWidth));
   const issues=[];for(const page of ['home','desks']){navigate(page);issues.push(...collect());viewRoom(rooms()[0].id);issues.push(...collect());roomDraft(rooms()[0].id);issues.push(...collect());roomEditor(rooms()[0].id,'bind');issues.push(...collect())}
   return [...new Set(issues)]
  });
  if(over.length)errors.push([width,over])
 }
 assert.deepEqual(errors,[])
});
