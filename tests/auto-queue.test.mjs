import test from 'node:test';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {mkdtempDisposable,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {service} from '../server/http.mjs';
import {setTimeout as delay} from 'node:timers/promises';
const wb={id:'workbuddy',kind:'manual',name:'WorkBuddy'};
async function setup(t){
 const dir=await mkdtempDisposable(join(tmpdir(),'am-ready-'));
 const registry={map:new Map([[wb.id,wb],...['hermes','codex','ollama'].map(id=>[id,{id}])]),check:r=>r.id==='direct'?null:wb,list:()=>[wb]};
 const {app,info,mgr,origin}=await service({home:dir.path,registry,html:'test'});
 await writeFile(join(dir.path,'connection.json'),JSON.stringify(info));
 const client=new Client({name:'fixture.workbuddy',version:'1.0'});
 t.after(async()=>{await client.close();await app.close();await dir.remove()});
 await client.connect(new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../server/workbuddy-mcp.mjs',import.meta.url))],env:{AGENT_MANAGER_HOME:dir.path}}));
 const call=(name,args={})=>client.callTool({name,arguments:args});
 const link=async()=>{
  const r=await call('open_workbuddy_dispatch');assert(!r.isError);
  const {token,origin}=r._meta.agentManager;
  const clientId=randomUUID();
  const req=(path,fields,key=token,from='null')=>fetch(origin+'/'+path,{method:'POST',headers:{Authorization:'Bearer '+key,Origin:from,'Content-Type':'application/json'},body:JSON.stringify({clientId,...fields})});
  return {clientId,req,pulse:async(fields={})=>(await req('pulse',{canMessage:true,paused:false,...fields})).json()};
 };
 return {call,link,info,mgr,origin};
}
test('WorkBuddy: one UI submission, unique wake, scope-limited reply, review and no replay',async t=>{
 const {call,link,mgr,info}=await setup(t);
 const {req,pulse}=await link();
 // WorkBuddy 5.13.2 on Windows sent the preflight without an Origin.
 const endpoint='http://127.0.0.1:'+info.widgetPort+'/pulse';
 const preflight=await fetch(endpoint,{method:'OPTIONS',headers:{'Access-Control-Request-Headers':'authorization,content-type','Access-Control-Request-Method':'POST'}});
 assert.equal(preflight.status,204);assert.equal(preflight.headers.get('access-control-allow-origin'),'*');
 assert.match(preflight.headers.get('access-control-allow-headers'),/authorization/);
 const denied=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
 assert.equal(denied.status,403);
 const x={name:'AM-TEST',prompt:'出站测试 77',receiver:{id:'workbuddy'},workbuddyQueue:true,wbAuto:true};
 assert.throws(()=>mgr.submit(x,'mcp'));
 const job=mgr.submit(x);await delay(40);
 assert.equal((await req('pulse',{},info.uiToken)).status,403);
 assert.equal((await req('pulse',{},undefined,'https://unknown.invalid')).status,403);
 assert.equal((await pulse({canMessage:false})).state,'off');
 assert.equal((await pulse()).state,'ready');
 const other=await link();
 assert.equal((await other.pulse()).state,'other');
 assert.equal((await call('take_next_workbuddy_job')).structuredContent.found,false);
 mgr.set({paused:true});await delay(5100);
 assert.equal((await pulse()).state,'paused');assert(!job.wbWake);
 mgr.set({paused:false,game:true});assert.equal((await pulse()).state,'paused');
 mgr.set({game:false});
 const pulses=await Promise.all([pulse(),pulse(),pulse()]);
 const keys=pulses.filter(r=>r.dispatch);
 assert.equal(keys.length,1);assert(!JSON.stringify(keys).includes('出站测试'));
 const dispatch=keys[0].dispatch;
 assert.equal((await other.req('receipt',{dispatch,accepted:true})).status,409);
 assert.equal((await req('receipt',{dispatch,accepted:true})).status,200);
 assert.equal(job.wbWake,'submitted');assert.equal(job.state,'manual');
 assert(!job.wbClaimed);
 const picked=await call('take_workbuddy_job',{code:dispatch});
 assert.equal(picked.structuredContent.name,x.name);assert(job.wbClaimed);
 assert.throws(()=>mgr.action(job.id,{op:'manual',text:'not the connector'}));
 assert((await call('take_workbuddy_job',{code:dispatch})).isError);
 assert.equal((await pulse()).state,'busy');
 const reply={code:dispatch,text:'77'};
 assert.equal((await call('report_workbuddy_result',reply)).structuredContent.state,'review');
 assert((await call('report_workbuddy_result',reply)).isError);
 assert.equal(job.answer,'77');assert.equal(job.wbWake,'reported');
 assert.equal((await pulse()).dispatch,undefined);assert.equal(job.reportVia,'workbuddy')
});

