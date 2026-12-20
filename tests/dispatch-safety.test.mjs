// Source-only browser harness. Intercept the entire synthetic origin in an offline,
// isolated context. No server, user profile, model, connector or build output.
import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {offlineBrowser} from '../server/offline-browser.mjs';

const origin='https://agent-manager.test.invalid';
const source=name=>readFileSync(new URL('../前端/'+name,import.meta.url),'utf8');
const html='<!doctype html><meta charset=utf-8><style>'+source('style.css')+source('live.css')+
 '</style><div id=app></div><div id=pop hidden></div><dialog id=modal></dialog><div id=toast></div>'+
 '<script>"use strict";const brands=[];'+source('shared.js')+'\n'+source('live.js')+'</script>';
let browser;
before(async()=>{browser=await offlineBrowser()});
after(async()=>{await browser?.close()});
async function setup(t){
 // Firefox checks offline mode before request interception. The context-wide
 // handler below fulfills fixtures locally and aborts all other destinations.
 const ctx=await browser.newContext({serviceWorkers:'block',reducedMotion:'reduce'});
 const p=await ctx.newPage();p.setDefaultTimeout(4000);
 const posts=[],errors=[];
 const state={
  version:1,jobs:[],workbuddy:{install:'installed',dispatch:{status:'ready',online:true}},
  settings:{game:false,paused:false,cap:2,projects:['A','B'],sender:{id:'direct',model:''},receiver:{id:'workbuddy',model:''},roles:[],skills:[],privateOllama:false},
  agents:[
   {id:'codex',kind:'codex',name:'Codex',status:'checked',models:[{id:'test-one'},{id:'test-two'}]},
   {id:'workbuddy',kind:'manual',name:'WorkBuddy',status:'connected',models:[],bridge:true,manual:true,fixed:true},
   {id:'ollama',kind:'ollama',name:'Ollama',status:'checked',models:[{id:'tiny'}]}
  ]
 };
 const faults={post:false,state:false,detail:false};
 p.on('pageerror',e=>errors.push(e.message));
 t.after(async()=>{await ctx.close();assert.deepEqual(errors,[])});
 await ctx.route('**/*',async r=>{
  const request=r.request(),u=new URL(request.url());
  if(u.origin!==origin){errors.push('Unexpected origin');return r.abort()}
  const path=u.pathname;
  if(path==='/')return r.fulfill({contentType:'text/html; charset=utf-8',body:html});
  if(path==='/api/state'){
   if(faults.state){faults.state=false;return r.abort()}
   return r.fulfill({json:state});
  }
  if(path==='/api/jobs'&&request.method()==='POST'){
   const packet=request.postDataJSON();posts.push(packet);
   let job=state.jobs.find(j=>j.key===packet.key);
   if(!job){
    job={...packet,id:randomUUID(),created:1,updated:1,state:'manual',frames:[],history:[],manualPrompt:'manual',answer:''};
    state.jobs.unshift(job);state.version++
   }
   if(faults.post){faults.post=false;return r.abort()}
   return r.fulfill({json:job})
  }
  const item=state.jobs.find(j=>path==='/api/jobs/'+j.id);
  if(item){
   if(faults.detail){faults.detail=false;return r.abort()}
   return r.fulfill({json:item})
  }
  errors.push('Unexpected API call '+path);return r.abort()
 });
 const open=async()=>{
  await p.goto(origin+'/#test-only');
  await p.locator('#quick').waitFor();
  // Trigger the exact polling code deterministically from this harness.
  await p.evaluate(()=>clearInterval(timer));
 };
 await open();
 return {p,open,state,posts,faults,refresh:()=>p.evaluate(()=>sync())}
}

test('manual mode, selected models, project and form switches survive details and refresh',async t=>{
 const {p,state,refresh,posts}=await setup(t);
 const field=s=>p.locator(s);
 await field('#quick [data-picker=派单人]').selectOption('codex');
 await field('#quick [data-model=派单人]').selectOption('test-two');
 await field('#quick [name=automatic]').uncheck();
 await field('#quick textarea').fill('仅限手动');
 await field('#quick [data-a=more]').click();
 assert.equal(await field('#createForm [name=automatic]').isChecked(),false);
 assert.equal(await field('#createForm [data-model=派单]').inputValue(),'test-two');
 await field('#createForm [name=project]').selectOption('1');
 await field('#createForm [name=confirm]').uncheck();
 await field('#createForm [name=prompt]').fill('请保留草稿');
 await field('#createForm [data-a=wbhelp]').click();
 await field('#createForm #wbGuide').waitFor();
 state.workbuddy.dispatch={online:false,status:'off'};await refresh();
 assert.equal(await field('#createForm [name=automatic]').isChecked(),false);
 assert.equal(await field('#createForm [name=prompt]').inputValue(),'请保留草稿');
 await field('#createForm button[type=submit]').click();
 await field('#decision').waitFor({state:'attached'});
 assert.equal(posts.length,1);
 assert.deepEqual(posts[0].sender,{id:'codex',model:'test-two'});
 assert.equal(posts[0].receiver.id,'workbuddy');
 assert.equal(posts[0].project,'B');assert.equal(posts[0].wbAuto,false);
 assert.equal(posts[0].confirmPlan,false);assert.equal(posts[0].workbuddyQueue,true)
});

test('WorkBuddy heartbeat refresh keeps the active draft and approval selection',async t=>{
 const {p,state,refresh}=await setup(t);
 const draft=p.locator('#quick textarea');
 await draft.fill('测试任务输入');state.workbuddy.dispatch={status:'off',online:false};await refresh();
 assert.equal(await draft.inputValue(),'测试任务输入');
 assert.match(await p.locator('#quickWb .wbHealth').innerText(),/未连接/);
 const j={id:randomUUID(),name:'工作说明测试',project:'A',state:'plan',sender:{id:'codex',model:'test-one'},
  receiver:{id:'workbuddy',model:''},prompt:'测试',wbAuto:true,workbuddyQueue:true,
  created:123,updated:234,plan:'原始计划',frames:[],history:[],answer:''};
 state.jobs.push(j);state.version++;await refresh();
 await p.locator('.rowName').first().click();
 const el=p.locator('#decision');
 await el.fill('仅审批我的修改方案');await el.evaluate(x=>x.setSelectionRange(2,6));
 state.version++;state.workbuddy.dispatch={status:'ready',online:true};await refresh();
 assert.equal(await el.inputValue(),'仅审批我的修改方案');
 assert.deepEqual(await el.evaluate(x=>[document.activeElement===x,x.selectionStart,x.selectionEnd]),[true,2,6]);
 j.state='manual';j.updated++;state.version++;await refresh();
 await p.locator('#jobCardState').waitFor();
 assert.equal(await el.count(),0);
 state.workbuddy.dispatch={status:'paused',online:false};await refresh();
 assert.match(await p.locator('#jobCardState').innerText(),/暂停/)
});

test('a lost job response reconciles an existing id without repeating POST',async t=>{
 const {p,posts,state,faults}=await setup(t);
 await p.locator('#quick textarea').fill('模拟服务器已创建');
 faults.post=true;
 await p.locator('#quick button[type=submit]').click();
 await p.locator('#jobRevision').waitFor();
 assert.equal(posts.length,1);assert.equal(state.jobs.length,1);
 assert.equal(await p.locator('#quick textarea').inputValue(),'');
 await p.locator('#modal .mHead [data-a=close]').click();
 faults.detail=true;
 await p.locator('#quick textarea').fill('模拟详情不可读');
 await p.locator('#quick button[type=submit]').click();
 await p.waitForFunction(()=>document.getElementById('toast').textContent.includes('无需重新派单'));
 assert.equal(posts.length,2);assert.equal(state.jobs.length,2)
});

test('uncertain result: preserve id through reload, rotate only for a new submission',async t=>{
 const {p,posts,state,faults,open}=await setup(t);
 const title='未确认任务';
 const submit=async()=>{
  await p.locator('#quick textarea').fill(title);
  await p.locator('#quick button[type=submit]').click()
 };
 faults.post=true;faults.state=true;await submit();
 await p.waitForFunction(()=>document.getElementById('toast').textContent.includes('派单回执'));
 assert.equal(posts.length,1);
 assert(!JSON.stringify(await p.evaluate(()=>Object.entries(sessionStorage))).includes(title));
 await open();await submit();await p.locator('#jobRevision').waitFor();
 assert.equal(posts[0].key,posts[1].key);assert.equal(state.jobs.length,1);
 await p.locator('#modal .mHead [data-a=close]').click();await submit();await p.locator('#jobRevision').waitFor();
 assert.notEqual(posts[1].key,posts[2].key);assert.equal(state.jobs.length,2);
});
