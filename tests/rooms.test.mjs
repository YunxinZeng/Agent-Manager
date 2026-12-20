import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempDisposable} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {service} from '../server/http.mjs';
const skip=process.platform!=='win32'||process.arch!=='x64';
const alice={id:'workbuddy',model:''},bob={id:'manus',model:''};
async function wait(pred){
 for(let i=0;i<150;i++){if(pred())return;await delay(100)}
 throw Error('Timeout: '+pred.toString())
}
async function start(t){
 const tmp=await mkdtempDisposable(join(tmpdir(),'am-rooms-'));
 const obj={};
 async function open(){
  const reg=new Map([alice,bob].map(a=>[a.id,{...a,kind:'manual',name:a.id}]));
  const runtime=await service({home:tmp.path,registry:{
    map:reg,check(route){if(route.id==='direct')return;if(reg.has(route.id))return reg.get(route.id);throw Error('not enabled')},
    list:()=>[...reg.values()],run(){throw Error('host execution not allowed')}
  },html:'test'});
  Object.assign(obj,runtime)
 }
 const fetchApi=(path,payload,slot='uiToken')=>fetch(obj.origin+'/api/'+path,{method:payload?'POST':'GET',
   headers:{authorization:'Bearer '+obj.info[slot],...(payload?{'content-type':'application/json'}:{})},
   body:payload?JSON.stringify(payload):undefined});
 obj.fetch=fetchApi;
 obj.req=async(path,body,slot)=>{let r=await fetchApi(path,body,slot);const data=await r.json();if(!r.ok)throw Error(data.error);return data};
 await open();obj.restart=async()=>{await obj.app.close();await open()};
 t.after(async()=>{await obj.app.close();await tmp.remove()});return obj
}
test('desktop created before tasks; two clients serialize their work, manual close only; saved document remains',{skip,timeout:45000},async t=>{
 const api=await start(t);
 const d=await api.req('rooms',{name:'预留一号'});
 assert(d.inputIsDifferent&&d.workerPid);assert.equal(d.agent,null);
 const route='rooms/'+d.id;
 assert.equal((await api.req('jobs')).length,0);
 assert.equal((await api.fetch(route+'/frame',null,'mcpToken')).status,403);
 assert.equal((await api.fetch('rooms',{name:'w'},'mcpToken')).status,403);
 const job={name:'后台任务',receiver:alice,roomId:d.id,roomGeneration:d.generation,workbuddyQueue:true};
 await assert.rejects(api.req('jobs',job),/先给空桌面/);
 const first=await api.req(route,{op:'bind',agent:alice,output:'document',generation:d.generation});
 assert.equal(first.workerPid,d.workerPid);assert.equal(first.desktopName,d.desktopName);
 await assert.rejects(api.req('jobs',{...job,receiver:bob,workbuddyQueue:false}),/不一致/);
 const j1=await api.req('jobs',job),j2=await api.req('jobs',{...job,name:'下一项'});
 const state=id=>api.mgr.get(id).state;
 await wait(()=>state(j1.id)==='manual');assert.equal(state(j2.id),'queue');
 await assert.rejects(api.req(route,{op:'bind',agent:bob}),/未结束/);
 await assert.rejects(api.req(route,{op:'close'}),/未结束/);
 const ticket=await api.req('workbuddy/next',{},'workbuddyToken');
 assert.equal(ticket.name,j1.name);
 const other=await api.req('workbuddy/next',{},'workbuddyToken');assert.equal(other.found,false);
 await api.req('workbuddy/report',{code:ticket.code,text:'自动回填到指定桌面。'},'workbuddyToken');
 await wait(()=>state(j1.id)==='review');await wait(()=>state(j2.id)==='manual');
 const ready=api.mgr.get(j1.id);
 assert.equal(ready.documentProof.desktopName,d.desktopName);assert.equal(ready.document.verified,true);assert.equal(ready.reportVia,'workbuddy');
 assert.equal(await(await api.fetch('jobs/'+j1.id+'/document')).text(),'后台任务\n\n自动回填到指定桌面。');
 await api.req('jobs/'+j2.id+'/action',{op:'cancel'});await delay(80);
 const one=(await api.req('rooms'))[0];assert.equal(one.state,'idle');assert.equal(one.workerPid,d.workerPid);
 const replaced=await api.req(route,{op:'bind',agent:bob,generation:first.generation});
 assert.notEqual(replaced.generation,first.generation);assert.notEqual(replaced.desktopName,first.desktopName);
 assert.equal((await api.fetch(route+'/frame?generation='+first.generation)).status,400);
 await assert.rejects(api.req('jobs',job),/变更/);
 const j3=await api.req('jobs',{roomId:d.id,name:'切换后新任务',receiver:bob});
 await wait(()=>state(j3.id)==='manual');await api.req('jobs/'+j3.id+'/action',{op:'manual',text:'示例'});
 await wait(()=>state(j3.id)==='review');
 const latest=await api.req(route,{op:'rename',name:'重命名之后'});
 assert.equal(latest.workerPid,replaced.workerPid);
 await api.restart();await wait(()=>api.mgr.rooms.list()[0].state==='idle');
 const after=(await api.req('rooms'))[0];
 assert.equal(after.name,latest.name);assert.equal(after.id,latest.id);assert.equal(after.agent.id,bob.id);
 assert.notEqual(after.desktopName,latest.desktopName);
 const cleared=await api.req(route,{op:'bind',agent:null,generation:after.generation});assert.equal(cleared.agent,null);
 assert.equal((await api.fetch(route+'/frame?generation='+cleared.generation)).status,200);
 await api.req(route,{op:'close',generation:cleared.generation});assert.equal((await api.req('rooms')).length,0);
 assert.equal((await api.fetch('jobs/'+j1.id+'/document')).status,200);
 await api.restart();assert.equal((await api.req('rooms')).length,0);
});
test('失联时受管任务不回退主屏，排队任务显式恢复后才运行',{skip,timeout:39000},async t=>{
 const a=await start(t);
 const room=await a.req('rooms',{name:'失联时保护',agent:bob});
 const j=await a.req('jobs',{roomId:room.id,name:'等待确认',receiver:bob});
 await wait(()=>a.mgr.get(j.id).state==='manual');
 const j2=await a.req('jobs',{roomId:room.id,name:'排队',receiver:bob});
 const owner=a.mgr.rooms.items.get(room.id);
 await owner.host.close();
 await wait(()=>a.mgr.get(j.id).state==='interrupted');
 assert.equal(a.mgr.get(j2.id).state,'queue');
 assert.equal(a.mgr.rooms.list()[0].state,'offline');
 await assert.rejects(a.req('jobs',{name:'不许走主机',roomId:room.id,receiver:bob}),/禁止转到主桌面/);
 await a.req('rooms/'+room.id,{op:'reopen'});
 await wait(()=>a.mgr.get(j2.id).state==='manual');
 assert.notEqual(a.mgr.rooms.list()[0].desktopName,room.desktopName);
 await a.req('jobs/'+j2.id+'/action',{op:'cancel'});
 await wait(()=>a.mgr.rooms.list()[0].state==='idle');await a.req('rooms/'+room.id,{op:'close'});
});

