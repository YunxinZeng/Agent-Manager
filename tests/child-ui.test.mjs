// Offline browser contract with a synthetic PNG. This never connects to a live session.
import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {offlineBrowser} from '../server/offline-browser.mjs';
import {PNG} from 'pngjs';
import {controlRoom,controlled,desktopAction} from '../server/child/control.mjs';

const origin='https://child-ui.test.invalid';
const read=name=>readFileSync(new URL('../前端/'+name,import.meta.url),'utf8');
const html='<!doctype html><meta charset="utf-8"><style>'+read('style.css')+read('live.css')+'</style>'+
 '<div id=app></div><div id=pop hidden></div><dialog id=modal></dialog><div id=toast></div>'+
 '<script>"use strict";const brands=[];'+read('shared.js')+'\n'+read('live.js')+'</script>';
const frame=new PNG({width:800,height:600});frame.data.fill(210);
const png=PNG.sync.write(frame);
let browser;
before(async()=>{browser=await offlineBrowser()});
after(async()=>browser?.close());
const testRoom=(data={})=>({id:randomUUID(),generation:randomUUID(),name:'Windows 桌面',mode:'windows',state:'idle',output:'activity',agent:null,...data});
// Use the production ownership and input validator. The only host is an in-memory stub.
const runtimes=new WeakMap();
function runtime(r){
 if(!runtimes.has(r))runtimes.set(r,{cfg:r,host:{input:async()=>({sent:true})}});
 return runtimes.get(r)
}
async function setup(t,rooms=[]){
 const leaseCalls=[];
 const manager={mgr:{version:0,schedule(){}},locked:new Set(),track:p=>p,busy:x=>x.cfg.state==='busy',
  get(id,generation){const r=rooms.find(x=>x.id===id&&x.generation===generation);if(!r)throw Error('stale');return runtime(r)}};
 // Firefox checks offline mode before request interception. The context-wide
 // handler below fulfills fixtures locally and aborts all other destinations.
 const ctx=await browser.newContext({serviceWorkers:'block',reducedMotion:'reduce'}),p=await ctx.newPage();
 p.setDefaultTimeout(4000);
 const errors=[],calls=[],state={version:1,windowsDesktop:true,rooms,jobs:[],workbuddy:{install:'installed',dispatch:{status:'ready',online:true}},
  settings:{game:true,paused:false,cap:2,roles:[],projects:['测试'],sender:{id:'direct',model:''},receiver:{id:'ollama',model:'tiny'},privateOllama:true},
  agents:[{id:'codex',name:'Codex',status:'checked',kind:'codex',models:[{id:'test'}]},
   {id:'claude',name:'Claude',status:'checked',kind:'claude',models:[{id:'sonnet'}]},
   {id:'workbuddy',name:'WorkBuddy',status:'connected',kind:'manual',bridge:true,manual:true,fixed:true,models:[]},
   {id:'ollama',name:'Ollama',status:'checked',kind:'ollama',models:[{id:'tiny'}]}]};
 p.on('pageerror',e=>errors.push(e.message));t.after(async()=>{await ctx.close();assert.deepEqual(errors,[])});
 await ctx.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin){errors.push(url.origin);return route.abort()}
  if(url.pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
  if(req.headers().authorization!=='Bearer test'){errors.push('auth');return route.abort()}
  if(url.pathname==='/api/state')return route.fulfill({json:{...state,rooms:rooms.map(x=>({...x,controlled:controlled(runtime(x))}))}});
  const [,,key,id,action]=url.pathname.split('/'),r=rooms.find(x=>x.id===id);
  if(key==='windows'&&id==='show-login'){
    assert.deepEqual(req.postDataJSON(),{});
    calls.push({action:'show-login'});
    if(state.covered)return route.fulfill({status:400,json:{error:'登录框仍被遮挡，请查看任务栏。'}});
    state.windowsConnect.prompt='foreground';
    return route.fulfill({json:{ok:true,state:'foreground'}})
  }
  if(key==='windows'&&id==='cancel'){
    calls.push({action:'cancel-login'});state.windowsConnect={opening:false,blocked:false,error:'已取消登录'};rooms.splice(0,1);
    return route.fulfill({json:{ok:true,cancelling:true}})
  }
  if(key==='windows'&&id==='open'){
   const data=req.postDataJSON();
   calls.push({action:'interactive',data});
   if(state.unavailable)return route.fulfill({status:400,json:{error:'已取消登录'}});
   const win=rooms.find(x=>x.mode==='windows')||testRoom(data);
   if(!rooms.includes(win))rooms.push(win);
   win.state='idle';state.version++;
   return route.fulfill({json:win})
  }
  if(key!=='rooms'){errors.push(url.pathname);return route.abort()}
  if(action==='frame'){
   if(!r||r.generation!==url.searchParams.get('generation'))return route.fulfill({status:409,json:{error:'stale'}});
   if(state.noFrame)return route.fulfill({status:503,json:{error:'Windows 画面已断开'}});
   return route.fulfill({contentType:'image/png',body:png})
  }
  const data=req.postDataJSON();
  try{
   if(action==='control'){
    leaseCalls.push(data);
    if(data.op==='renew'&&state.failRenew)return route.fulfill({status:409,json:{error:'接管到期'}});
    return route.fulfill({json:controlRoom(manager,id,data)})
   }
   if(action==='input'||action==='launch')await desktopAction(manager,id,action,data);
  }catch(e){return route.fulfill({status:400,json:{error:e.message}})}
  calls.push({action,data,id});
  if(!id){
   if(state.unavailable)return route.fulfill({status:503,json:{error:'Windows 子会话不可用'}});
   const created=testRoom(data);rooms.push(created);state.version++;return route.fulfill({json:created})
  }
  if(!r||r.generation!==data.generation)return route.fulfill({status:409,json:{error:'stale'}});
  if(data.op==='close')rooms.splice(rooms.indexOf(r),1);
  if(data.op==='bind')Object.assign(r,{agent:data.agent,generation:randomUUID()});
  return route.fulfill({json:r})
 });
 await p.goto(origin+'/#test');await p.locator('#quick').waitFor();await p.evaluate(()=>clearInterval(timer));
 const click=a=>p.locator((a==='roomView'?'#app ':a==='windowsOpen'||a==='roomCreate'?'main ':'dialog ')+'[data-a="'+a+'"]').first().click();
 const ready=()=>p.waitForFunction(()=>document.querySelector('dialog .roomBig img')?.naturalWidth===800);
 const send=()=>p.locator('dialog button[type=submit]').click();
 const sync=()=>p.evaluate(()=>sync(true));
 return {p,click,calls,state,ready,send,sync,leaseCalls}
}

test('locked account cannot start sign-in and a covered dialog can be shown without a second login',async t=>{
 const {p,state,sync,calls}=await setup(t);
 state.windowsConnect={opening:false,blocked:true,message:'Windows 账户已锁定。'};
 await sync();
 assert(await p.locator('main .windowsIntro').isDisabled());
 assert.match(await p.locator('.roomSection').innerText(),/账户已锁定/);
 assert.equal(calls.length,0);
 state.windowsConnect={opening:true,blocked:false,phase:'等待系统窗口',prompt:'covered'};
 state.rooms.push(testRoom({changing:true,state:'offline'}));await sync();
 await p.locator('main [data-a=windowsPrompt]').click();
 await p.waitForFunction(()=>!document.querySelector('main [data-working]'));
 assert.deepEqual(calls,[{action:'show-login'}]);
 assert.equal(await p.locator('main .roomTile').count(),0);
 assert.equal(await p.locator('input[type=password]').count(),0)
});

test('prompt states give feedback, cancellation and recovery without duplicate logins',async t=>{
 const {p,state,sync,calls}=await setup(t,[testRoom({state:'offline',changing:true}),testRoom({mode:'workspace',name:'工作 1'}),testRoom({mode:'workspace',name:'工作 2'})]);
 state.windowsConnect={opening:true,prompt:null,phase:'正在启动 Windows 桌面'};await sync();
 assert.equal(await p.locator('[data-a=windowsPrompt]').count(),0);
 assert.equal(await p.locator('main .roomTile').count(),2);
 state.windowsConnect.prompt='covered';state.covered=true;await sync();
 await p.locator('main [data-a=windowsPrompt]').click();
 await p.locator('.loginFeedback').waitFor();
 assert.match(await p.locator('.loginFeedback').innerText(),/仍被遮挡/);
 assert.deepEqual(calls,[{action:'show-login'}]);
 await p.locator('main [data-a=windowsCancel]').click();
 await p.locator('.windowsIntro').waitFor();
 assert.equal(calls[1].action,'cancel-login');
 assert.equal(calls.length,2)
});

test('panel sign-in opens the desktop, retries after cancellation and restores without another room',async t=>{
 const {p,click,calls,state,ready,sync}=await setup(t);
 state.windowsConnect={opening:false,error:''};await sync();
 assert.equal(calls.length,0);
 state.unavailable=true;
 await click('windowsOpen');await p.locator('.windowsIntro+div[role=alert]').waitFor();
 assert.match(await p.locator('.roomSection').innerText(),/已取消登录/);
 state.unavailable=false;
 await click('windowsOpen');await ready();
 assert.equal(state.rooms.length,1);
 await click('close');state.rooms[0].state='offline';await sync();
 await click('windowsOpen');await ready();
 assert.equal(calls.length,3);
 assert(calls.every(v=>v.action==='interactive'&&Object.keys(v.data).length===0));
 assert.equal(state.rooms.length,1);
 await click('close');await click('roomView');await ready();
 assert.equal(calls.length,3)
});

test('one click creates an empty Windows session, scoped launch, explicit logoff only',async t=>{
 const {p,click,calls,state,ready,send}=await setup(t);
 await click('windowsOpen');await ready();
 const r=state.rooms[0];
 assert.deepEqual(calls[0].data,{name:'Windows 桌面',mode:'windows',agent:null,output:'activity'});
 assert.equal(state.jobs.length,0);
 for(const app of ['explorer','notepad','mspaint','calc']){
  await p.locator('dialog [data-a=windowsLaunch][data-v='+app+']').click();
  await p.waitForFunction(()=>!document.querySelector('dialog [data-working]'));
  assert.deepEqual(calls.at(-1),{action:'launch',id:r.id,data:{generation:r.generation,app}})
 }
 await click('close');assert.equal(state.rooms.length,1);
 await click('roomCreate');assert.equal(await p.locator('#roomMode').inputValue(),'workspace');assert.equal(await p.locator('#roomMode option[value=windows]').getAttribute('disabled'),'');
 await click('close');await click('roomView');await ready();
 const popup=p.waitForEvent('popup');await click('roomDetach');const other=await popup;
 await other.locator('img').waitFor();await other.locator('img').click();await other.keyboard.press('A');await other.close();
 assert.equal(calls.length,5);
 await click('roomView');await click('roomClose');assert.match(await p.locator('#roomConfirm').innerText(),/未保存文件会丢失/);
 await send();await p.locator('#roomConfirm').waitFor({state:'detached'});
 assert.deepEqual(calls.at(-1).data,{op:'close',generation:r.generation,confirmLogoff:true});
 assert.equal(state.rooms.length,0)
});

test('Windows defaults to Codex and supports Claude and Ollama, other agents need a work window',async t=>{
 const {p,click,calls,ready,send}=await setup(t,[testRoom({mode:'workspace',name:'旧版'})]);
 await click('roomCreate');
 const mode=p.locator('#roomMode'),picker=p.locator('[data-picker=桌面绑定]');
 assert.equal(await mode.inputValue(),'windows');
 await p.locator('#bindOnCreate').check();
 assert.equal(await picker.inputValue(),'codex');
 for(const id of ['claude','ollama']){await picker.selectOption(id);assert.equal(await picker.inputValue(),id)}
 assert.match(await p.locator('#agentScope').innerText(),/暂缓 Ollama/);
 assert(await picker.locator('[value=workbuddy]').isDisabled());
 assert(!await p.locator('#roomForm [name=document]').isVisible());
 await mode.selectOption('workspace');await picker.selectOption('workbuddy');
 await mode.selectOption('windows');await send();await ready();
 assert.deepEqual(calls[0].data.agent,{id:'codex',model:''});assert.equal(calls[0].data.mode,'windows');
 await click('roomTask');assert.equal(await p.locator('#createForm [data-picker=接收]').inputValue(),'codex');
 assert(await p.locator('#createForm [data-picker=接收]').isDisabled());
 assert.match(await p.locator('#createForm .roomSelect').innerText(),/可查看并操作/);
 await click('close');await click('roomCreate');await send();await ready();
 assert.equal(calls.at(-1).data.mode,'workspace');
 assert.equal(await p.locator('dialog [data-a=windowsControl]').count(),0)
});

test('manual control requires preview focus, maps contain padding and stops on busy, stale and Escape',async t=>{
 const r=testRoom();
 const {p,click,calls,ready,sync}=await setup(t,[r]);
 await click('roomView');await ready();
 const surface=p.locator('dialog .roomBig');
 await surface.click();await p.keyboard.press('a');assert.equal(calls.length,0);
 await click('windowsControl');await p.locator('#windowsEntry').waitFor();await p.keyboard.press('b');
 await surface.click({position:{x:10,y:40}});await p.keyboard.press('c');assert.equal(calls.length,0);
 await surface.dblclick();await p.keyboard.press('Control+a');await p.keyboard.press('k');
 await p.locator('#windowsText').fill('你好');await click('windowsType');
 await p.waitForFunction(()=>!document.querySelector('dialog [data-working]'));
 await p.evaluate(()=>control.pending);
 assert.equal(calls.length,5,JSON.stringify(calls.map(c=>[c.data.op,c.data.keys||c.data.text||c.data.count])));
 const event=calls[0].data;
 assert.ok(Math.abs(event.x-400)<=2&&Math.abs(event.y-300)<=2);
 assert.equal(event.button,'left');assert.equal(event.count,1);assert.deepEqual(calls[1].data,event);
 assert.equal(calls[2].data.keys,'CTRL+A');assert.equal(calls[3].data.text,'k');assert.equal(calls[4].data.text,'你好');
 assert(calls.every(c=>c.action==='input'&&c.id===r.id&&c.data.generation===r.generation));
 await surface.click({button:'right'});await p.evaluate(()=>control.pending);assert.equal(calls.at(-1).data.button,'right');
 await p.keyboard.press('Escape');assert(!await p.locator('#windowsEntry').isVisible());assert(await surface.isVisible());
 await click('windowsControl');await p.locator('#windowsEntry').waitFor();r.state='busy';await sync();
 assert.equal(await p.locator('dialog [data-a=windowsControl],dialog [data-a=windowsLaunch]').count(),0);
 await surface.click();await p.keyboard.press('z');assert.equal(calls.length,6);
 r.state='idle';await sync();await ready();await click('windowsControl');await p.locator('#windowsEntry').waitFor();
 r.generation=randomUUID();await sync();assert(!await p.locator('dialog').isVisible());
 assert.equal(calls.length,6)
});

test('manual first click is submitted in the same event turn and frame polling has no 250 ms gate',async t=>{
 const r=testRoom();
 const {p,state,click,calls,ready,sync}=await setup(t,[r]);
 state.windowsConnect={opening:false,error:''};await sync();
 await click('roomView');await ready();await click('windowsControl');
 await p.locator('#windowsEntry').waitFor();
 const first=await p.evaluate(async()=>{
   let sent=false;
   const nativeFetch=window.fetch;
   window.fetch=(url,options)=>{if(String(url).endsWith('/input'))sent=true;return nativeFetch(url,options)};
   const el=document.querySelector('dialog .roomBig'),box=el.getBoundingClientRect();
   el.dispatchEvent(new MouseEvent('click',{clientX:box.left+box.width/2,clientY:box.top+box.height/2,bubbles:true,detail:1}));
   await Promise.resolve();
   const result=sent;await control.pending;
   window.fetch=nativeFetch;return result
 });
 assert.equal(first,true);
 assert.equal(calls.length,1);assert.equal(calls[0].data.count,1)
});

test('active job thumbnails share the full desktop feed and never expose it to stale bindings',async t=>{
 const agent={id:'codex',model:'test'},r=testRoom({agent,state:'busy'}),other=testRoom({agent,mode:'workspace',name:'旧窗口'});
 const {p,state,sync,calls}=await setup(t,[other,r]);
 await p.setViewportSize({width:1366,height:1800});
 state.settings.receiver=agent;
 state.jobs=[{id:randomUUID(),name:'工作中',project:'测试',state:'executing',sender:state.settings.sender,
  receiver:agent,roomId:r.id,roomName:r.name,roomGeneration:r.generation,created:1,updated:1,history:[],frames:[]}];
 await sync();
 assert.equal(await p.locator('#quick [name=roomId]').inputValue(),'');
 const feed=p.locator('.deskSection img[data-room-frame="'+r.id+'"]');
 await feed.waitFor();
 assert.equal(await p.locator('.roomSection img[data-room-frame="'+r.id+'"]').getAttribute('src'),await feed.getAttribute('src'));
 r.generation=randomUUID();await sync();assert.equal(await feed.count(),0);
 assert.equal(calls.length,0)
});

test('two panels cannot own the same Windows desktop, the owner renews and releases on close',async t=>{
 const r=testRoom({agent:{id:'claude',model:'sonnet'}}),rooms=[r];
 const a=await setup(t,rooms),b=await setup(t,rooms);
 for(const x of [a,b]){await x.click('roomView');await x.ready()}
 await a.click('windowsControl');await a.p.locator('#windowsEntry').waitFor();
 const key=a.leaseCalls[0].token,expiry=await a.p.evaluate(()=>control.expires);
 assert.match(key,/^[0-9a-f-]{36}$/);assert.equal(a.leaseCalls[0].generation,r.generation);
 await a.sync();
 assert(await a.p.locator('[data-a=roomTask]').last().isDisabled());
 await a.p.locator('dialog [data-v=notepad]').click();
 await a.p.waitForFunction(()=>!document.querySelector('dialog [data-working]'));
 assert.equal(a.calls.at(-1).data.token,key);
 await b.click('windowsControl');await b.p.locator('#issue').filter({hasText:'其他窗口接管'}).waitFor();
 assert.notEqual(b.leaseCalls[0].token,key);assert.equal(runtime(r).lease.token,key);
 await b.sync();assert.match(await b.p.locator('dialog').innerText(),/其他面板只能查看/);
 assert.equal(await b.p.locator('dialog [data-a=windowsControl],dialog [data-a=windowsLaunch],dialog [data-a=roomTask]').count(),0);
 await a.p.waitForFunction(first=>control?.expires>first,expiry,{timeout:6800});assert.equal(a.leaseCalls.at(-1).op,'renew');
 await a.click('close');await a.p.waitForFunction(()=>!control);
 await new Promise(resolve=>setTimeout(resolve,100));
 assert.equal(a.leaseCalls.at(-1).op,'release');assert.equal(controlled(runtime(r)),false);
 await b.sync();await b.ready();await b.click('windowsControl');await b.p.locator('#windowsEntry').waitFor();
 assert.notEqual(runtime(r).lease.token,key);
 b.state.failRenew=true;await b.p.evaluate(()=>renewControl(control));
 assert(!await b.p.locator('#windowsEntry').isVisible());
 await b.p.locator('#issue').filter({hasText:'接管到期'}).waitFor()
});

test('no workspace fallback on failure, stale frame is removed, no manual input without frame',async t=>{
 const {p,click,calls,ready,state}=await setup(t);
 state.unavailable=true;await click('windowsOpen');
 await p.locator('#toast').filter({hasText:'Windows 子会话不可用'}).waitFor();assert.equal(calls.length,1);assert.equal(state.rooms.length,0);
 assert.match(await p.locator('.roomSection').innerText(),/登录 Windows 桌面.vbs/);
 state.unavailable=false;await click('windowsOpen');await ready();await click('windowsControl');await p.locator('#windowsEntry').waitFor();
 state.noFrame=true;await click('roomRefresh');
 await p.locator('dialog .roomFallback').filter({hasText:'Windows 画面已断开'}).waitFor();
 assert(!await p.locator('dialog .roomBig img').isVisible());
 assert(!await p.locator('#windowsEntry').isVisible());await p.keyboard.press('z');assert.equal(calls.length,2)
});
