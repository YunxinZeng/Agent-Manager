import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposable} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Manager} from '../server/engine.mjs';
test('check results independently; keep comparison data private; never accept a mismatch',async t=>{
 const tmp=await mkdtempDisposable(path.join(os.tmpdir(),'am-exact-'));
 const q={id:'ollama',kind:'ollama',name:'Local test'};
 const inputs=[];
 const mgr=new Manager(tmp.path,{map:new Map([[q.id,q]]),check:r=>r.id==='direct'?null:q,
  run:async(r,o)=>{inputs.push([r.model,o.prompt,o.privateOllama]);return {text:r.model==='first'?'write down the sum':'1264',stopReason:'end_turn'}}});
 t.after(async()=>{await mgr.shutdown();await tmp.remove()});
 const job=mgr.submit({name:'1267 + 955',sender:{id:'ollama',model:'first'},receiver:{id:'ollama',model:'second'},expected:'2222',confirmPlan:false});
 for(let i=0;i<100&&job.state!=='failed';i++)await delay(10);
 assert.equal(inputs.length,2);assert.deepEqual(inputs.map(t=>t[0]),['first','second']);assert(inputs.every(([,prompt,b])=>!prompt.includes('2222')&&b));
 assert.equal(job.verified,false);assert.equal(job.answer,'1264');assert.equal(job.state,'failed');assert.throws(()=>mgr.action(job.id,{op:'accept'}))
});

