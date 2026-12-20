import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposable} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {Manager} from '../server/engine.mjs';
import {controlRoom,desktopAction} from '../server/child/control.mjs';

async function setup(t){
 const tmp=await mkdtempDisposable(join(tmpdir(),'windows-room-'));
 const map=new Map(['codex','claude','workbuddy','hermes','ollama'].map(id=>[id,{id,kind:id,name:id}]));
 const mgr=new Manager(tmp.path,{map,check:a=>map.get(a.id),run:()=>assert.fail('parent must never execute')});
 mgr.set({cap:4,game:true});
 const rooms=mgr.rooms;
 const count={logoff:0,workers:0,running:0,peak:0,steps:[]};
 rooms.openSession=()=>assert.fail('unexpected workspace fallback');
 rooms.openWindows=async()=>{
   count.workers++;
   return {
     exited:new Promise(()=>{}),desktopName:'session test',workerPid:3,update:async()=>{},
     async verify(){return {pid:3,inputIsDifferent:true,desktopName:'session test'}},
     async close(){count.workers--},async logoff(){count.logoff++},
     async input(op,props){count.steps.push([op,props]);return {ok:true}},
     async run(target,id,leg){
       count.peak=Math.max(count.peak,++count.running);count.steps.push([target.id,leg]);
       try{await wait(60);return {text:'test',stopReason:'end_turn'}}finally{count.running--}
     }
   }
 };
 t.after(async()=>{await mgr.shutdown();await tmp.remove()});
 const d=await rooms.create({name:'Windows',mode:'windows'});
 assert.equal(d.agent,null);
 const receiver={id:'codex',model:''};
 const r=await rooms.modify(d.id,{op:'bind',agent:receiver,generation:d.generation});
 const job={roomId:r.id,roomGeneration:r.generation,name:'测试',receiver};
 return {r,job,rooms,mgr,count}
}
test('login is explicit, deduplicated, and a broken worker reattaches without credentials or logoff',async t=>{
 const tmp=await mkdtempDisposable(join(tmpdir(),'windows-open-'));
 const mgr=new Manager(tmp.path,{map:new Map(),check:()=>{}});
 t.after(async()=>{await mgr.shutdown();await tmp.remove()});
 const rooms=mgr.rooms,attempts=[];
 let terminate,logoff=0;
 rooms.openWindows=async opts=>{
  attempts.push({interactive:opts.interactive,existingOnly:opts.existingOnly});
  if(attempts.length===1)throw Error('取消登录');
  opts.onReady();
  await wait(20);
  return {
    exited:new Promise(r=>{terminate=r}),desktopName:'session test',workerPid:3,update:async()=>{},
    verify:async()=>({pid:3,inputIsDifferent:true,desktopName:'session test'}),
    close:async()=>{},logoff:async()=>{logoff++},
    quickFrame:async()=>Buffer.from('image')
  }
 };
 await assert.rejects(rooms.connectWindows(),/取消登录/);
 assert.equal(rooms.windowsStatus.opening,false);assert.equal(rooms.list().length,0);
 const [a,b]=await Promise.all([rooms.connectWindows(),rooms.connectWindows()]);
 assert.equal(a.id,b.id);assert.equal(attempts.length,2);
 assert.deepEqual(attempts,[{interactive:true,existingOnly:false},{interactive:true,existingOnly:false}]);
 const again=await rooms.connectWindows();assert.equal(again.id,a.id);assert.equal(attempts.length,2);
 assert.equal(String(await rooms.quickFrame(a.id,a.generation)),'image');
 await assert.rejects(rooms.quickFrame(a.id,'old'),/变更/);
 terminate(Error('模拟断线'));await wait(40);assert.equal(rooms.list()[0].state,'offline');
 for(let i=0;i<50&&rooms.list()[0].state!=='idle';i++)await wait(60);
 assert.equal(rooms.list()[0].state,'idle');
 assert.deepEqual(attempts.at(-1),{interactive:false,existingOnly:true});
 assert.equal(attempts.length,3);assert.equal(logoff,0)
});

test('concurrent desktop jobs serialize sender and receiver across agents, preserving Windows until confirmed logoff',async t=>{
 const {r,job,rooms,mgr,count}=await setup(t);
 assert.throws(()=>rooms.create({name:'second',mode:'windows'}),/已有完整/);
 const a=mgr.submit({...job,sender:{id:'claude',model:''},confirmPlan:false});
 const b=mgr.submit(job);
 assert.throws(()=>controlRoom(rooms,r.id,{op:'acquire',token:randomUUID(),generation:r.generation}),/任务/);
 await assert.rejects(rooms.modify(r.id,{op:'close',generation:r.generation,confirmLogoff:true}),/任务/);
 for(let i=0;i<100&&b.state!=='review';i++)await wait(25);
 assert.deepEqual([a.state,b.state],['review','review']);
 assert.equal(count.peak,1);assert.equal(count.workers,1);assert.equal(count.logoff,0);
 assert.deepEqual(count.steps,[['claude','sender'],['codex','receiver'],['codex','receiver']]);
 const d=await rooms.modify(r.id,{op:'bind',generation:r.generation,agent:{id:'claude',model:''}});
 assert.notEqual(d.generation,r.generation);assert.throws(()=>mgr.submit(job),/变更/);
 assert.equal(count.workers,1);assert.equal(count.logoff,0);
 await assert.rejects(rooms.modify(r.id,{op:'close',generation:d.generation}),/确认注销/);
 await rooms.modify(r.id,{op:'close',generation:d.generation,confirmLogoff:true});
 assert.equal(count.logoff,1);assert.equal(count.workers,0)
});
test('manual owner excludes jobs and a second controller, unsupported bridges cannot run on parent',async t=>{
 const {r,job,rooms,mgr,count}=await setup(t);
 const owner={generation:r.generation,token:randomUUID()};
 controlRoom(rooms,r.id,{...owner,op:'acquire'});
 assert.equal(rooms.list()[0].controlled,true);
 assert.throws(()=>mgr.submit(job),/接管/);
 assert.throws(()=>controlRoom(rooms,r.id,{...owner,token:randomUUID(),op:'acquire'}),/其他窗口/);
 assert.throws(()=>desktopAction(rooms,r.id,'input',{...owner,op:'key',token:randomUUID(),keys:'WIN'}),/其他窗口/);
 await desktopAction(rooms,r.id,'input',{...owner,op:'key',keys:'WIN'});
 assert.deepEqual(count.steps,[['key',{key:'WIN'}]]);
 controlRoom(rooms,r.id,{...owner,op:'release'});
 assert.throws(()=>desktopAction(rooms,r.id,'input',{...owner,op:'key',keys:'WIN'}),/接管/);
 assert.throws(()=>mgr.submit({...job,sender:{id:'workbuddy'}}),/Windows/);
 await assert.rejects(rooms.modify(r.id,{op:'bind',generation:r.generation,agent:{id:'workbuddy'}}),/Windows/);
 assert.equal(count.logoff,0)
});
