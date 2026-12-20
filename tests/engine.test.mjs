// Exercise the real scheduler and SQLite store, without registering user agents.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtempDisposable} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,basename} from 'node:path';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {Manager} from '../server/engine.mjs';

const sender = {id:'hermes',model:'fixture:planner'};
const receiver = {id:'hermes',model:'fixture:reader'};
const human = {id:'workbuddy',model:''};
const task = {name:'本地任务',prompt:'保持原始目标',receiver};
const planTask = {...task,sender};
const wait = async (check,msg)=>{
  const end=Date.now()+2500;
  while (!check() && Date.now()<end) await delay(5);
  assert.ok(check(),msg);
};

function registry(execute) {
  const map=new Map(['codex','hermes','ollama','workbuddy'].map(id=>[
    id, {id,name:id,kind:({codex:'codex',hermes:'acp',ollama:'ollama',workbuddy:'manual'})[id]}
  ]));
  const calls=[];
  return {
    map,calls,
    check(target,asSender=false) {
      if(asSender && target.id==='direct')return;
      assert(map.has(target.id),'unknown fixture');
      return map.get(target.id);
    },
    async run(target,r) {
      const leg=basename(r.cwd);
      calls.push({target,cwd:r.cwd,prompt:r.prompt,leg});
      assert.notEqual(target.id,'workbuddy','manual jobs must never be sent remotely');
      if(execute)return execute(target,r,leg);
      r.onEvent({type:'session',text:'created',sessionId:'private-'+leg});
      const text=leg==='sender'?'原定步骤':'已整理结果';
      r.onEvent({type:'text',text});
      return {text,stopReason:'end_turn'};
    }
  };
}

async function fixture(t,execute){
  const dir=await mkdtempDisposable(join(tmpdir(),'agent manager queue-'));
  const app={source:registry(execute),manager:undefined,home:dir.path};
  const open=()=>new Manager(app.home,app.source);
  t.after(async()=>{try{await app.manager?.shutdown()}finally{await dir.remove()}});
  app.manager=open();
  app.manager.set({game:false});
  app.reopen=async()=>{await app.manager.shutdown();app.manager=open();return app.manager};
  app.at=async(id,state)=>wait(()=>app.manager.get(id).state===state,'expected '+state);
  return app;
}

test('同平台分开选派单和接收模型，跨重启编辑计划并保留任务技能快照与人工验收',async t=>{
  const app=await fixture(t);
  const mgr=app.manager;
  mgr.set({skills:[{name:'文档',text:'初版检查规则',agents:['hermes']}]});
  const j=mgr.submit(planTask);
  await app.at(j.id,'plan');
  assert.equal(j.plan,'原定步骤');
  assert.throws(()=>mgr.action(j.id,{op:'accept'}));
  const m=await app.reopen();
  m.set({skills:[{name:'文档',text:'新版检查规则',agents:['hermes']}]});
  assert.equal(m.get(j.id).state,'plan');
  assert.equal(app.source.calls.length,1);
  m.action(j.id,{op:'approve',text:'修改后步骤'});
  await app.at(j.id,'review');
  const [first,last]=app.source.calls;
  assert.deepEqual(app.source.calls.map(x=>x.target),[sender,receiver]);
  assert.notEqual(first.cwd,last.cwd);
  assert.match(last.prompt,/保持原始目标/);
  assert.match(last.prompt,/修改后步骤/);
  assert.match(last.prompt,/初版检查规则/);
  assert.doesNotMatch(last.prompt,/原定步骤|新版检查规则/);
  assert.equal(m.get(j.id).answer,'已整理结果');
  assert.equal(m.get(j.id).approved,true);
  assert.doesNotMatch(JSON.stringify(m.detail(j.id)),/private-sender|private-receiver/);
  m.action(j.id,{op:'accept',text:'核实了交付物'});
  const restored=await app.reopen();
  assert.equal(restored.get(j.id).state,'done');
  assert.match(restored.get(j.id).history.at(-1).message,/核实了交付物/);
  assert.equal(app.source.calls.length,2);
});

test('自动派发遇到残缺计划、拒答或会话断线时不得交给接收方',async t=>{
  const app=await fixture(t,(target,r)=>{
    assert.equal(target.model,sender.model);
    if(r.prompt.includes('失联')){
      r.onEvent({type:'session',sessionId:'receipt',text:'received'});
      throw Error('transport lost');
    }
    r.onEvent({type:'text',text:'未完成步骤'});
    return {text:'未完成步骤',stopReason:'max_tokens'};
  });
  const m=app.manager;
  const bad=m.submit({...planTask,confirmPlan:false});
  const unknown=m.submit({...planTask,name:'失联',confirmPlan:false});
  await app.at(bad.id,'failed');
  await app.at(unknown.id,'unknown');
  assert.throws(()=>m.action(bad.id,{op:'approve'}));
  assert.throws(()=>m.action(unknown.id,{op:'accept'}));
  const m2=await app.reopen();
  assert.equal(m2.get(unknown.id).state,'unknown');
  assert.deepEqual(app.source.calls.map(x=>x.leg),['sender','sender']);
});

test('手动交接不触发外部调用，必须录入结果，退回保留历史和项目边界',async t=>{
  const app=await fixture(t);
  const m=app.manager;
  m.set({projects:['Agent Manager','外部项目']});
  const j=m.submit({...planTask,receiver:human,confirmPlan:false});
  await app.at(j.id,'manual');
  assert.equal(app.source.calls.length,1);
  assert.match(j.manualPrompt,/原定步骤/);
  assert.throws(()=>m.action(j.id,{op:'manual',text:' '}));
  assert.throws(()=>m.action(j.id,{op:'accept'}));
  m.action(j.id,{op:'manual',text:'经用户导入的原始内容'});
  assert.equal(j.state,'review');
  assert.throws(()=>m.submit({...task,parent:j.id,project:'外部项目'}));
  const child=m.action(j.id,{op:'return',text:'补上遗漏项',target:receiver});
  assert.equal(j.state,'rejected');
  assert.equal(child.parent,j.id);
  await app.at(child.id,'review');
  assert.match(app.source.calls[1].prompt,/经用户导入的原始内容/);
  assert.match(app.source.calls[1].prompt,/补上遗漏项/);
  assert.equal(j.answer,'经用户导入的原始内容');
  assert.notEqual(child.answer,j.answer);
});

test('游戏模式挂起模型任务，不阻止手动交接，重启后按用户选择恢复',async t=>{
  const app=await fixture(t);
  const m=app.manager;
  m.set({game:true});
  const j=m.submit(planTask);
  const manual=m.submit({...task,receiver:human});
  await app.at(manual.id,'manual');
  assert.equal(j.state,'queue');
  assert.match(j.blocked,/游戏模式/);
  assert.equal(app.source.calls.length,0);
  const m2=await app.reopen();
  assert.equal(m2.settings.game,true);
  assert.equal(m2.get(j.id).state,'queue');
  m2.action(j.id,{op:'hold'});
  m2.set({game:false});
  await delay(20);
  assert.equal(app.source.calls.length,0);
  m2.action(j.id,{op:'resume'});
  await app.at(j.id,'plan');
  m2.set({game:true});
  m2.action(j.id,{op:'approve'});
  await wait(()=>m2.get(j.id).blocked?.includes('游戏模式'),'second leg blocked');
  assert.equal(app.source.calls.length,1);
  m2.set({game:false});
  await app.at(j.id,'review');
  assert.deepEqual(app.source.calls.map(x=>x.leg),['sender','receiver']);
});

test('实际进程在发送和接收阶段退出后，SQLite 区分中断，禁止自动重派',async t=>{
  const app=await fixture(t);
  await app.manager.shutdown();
  app.manager=undefined;
  // Exit after real persistence and before any model acknowledgement.
  const child=[
    'import {Manager} from '+JSON.stringify(new URL('../server/engine.mjs',import.meta.url).href)+';',
    registry.toString(),
    'let started=0;',
    'const r=registry((target,req)=>{',
    '  req.onEvent({type:"text",text:"partial"});',
    '  if(++started===2)process.exit(0);',
    '  return new Promise(()=>{});',
    '});',
    'const m=new Manager(process.argv[1],r);',
    'm.submit({name:"a",sender:{id:"hermes"},receiver:{id:"codex"}});',
    'm.submit({name:"b",receiver:{id:"codex"}});',
    'setTimeout(()=>process.exit(1),2500);'
  ];
  child.splice(1,0,'import assert from "node:assert/strict";import {basename} from "node:path";');
  await promisify(execFile)(process.execPath,['--input-type=module','-e',child.join('\n'),app.home],
    {timeout:5500,windowsHide:true});
  const restored=app.manager=new Manager(app.home,app.source);
  await delay(35);
  const jobs=restored.list();
  assert.equal(jobs.length,2);
  assert(jobs.every(j=>j.state==='interrupted'));
  assert(jobs.every(j=>j.summary==='partial'));
  assert.equal(app.source.calls.length,0);
});

test('并发可跨实例，同一实例串行，取消需有执行器回执',async t=>{
  const app=await fixture(t,(_,r)=>new Promise((resolve,reject)=>{
    r.signal.addEventListener('abort',()=>{
      const e=new DOMException('the task stopped','AbortError');
      e.cancelConfirmed=r.prompt.includes('有回执');
      reject(e);
    },{once:true});
  }));
  const m=app.manager;
  m.set({cap:2});
  const a=m.submit({...task,name:'有回执'});
  const b=m.submit({...task,name:'第二个任务'});
  const c=m.submit({...task,name:'其他实例',receiver:{id:'codex'}});
  await app.at(a.id,'executing');
  await app.at(c.id,'executing');
  assert.equal(b.state,'queue');
  assert.equal(m.active.size,2);
  m.action(a.id,{op:'cancel'});
  await app.at(a.id,'cancelled');
  await app.at(b.id,'executing');
  m.action(b.id,{op:'cancel'});
  m.action(c.id,{op:'cancel'});
  await app.at(b.id,'unknown');
  await app.at(c.id,'unknown');
  assert.equal(app.source.calls.length,3);
});

