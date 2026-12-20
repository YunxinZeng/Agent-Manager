// MCP stdio -> HTTP -> real local queue and SQLite with an offline executor.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposable, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {service} from '../server/http.mjs';

async function fixture(t){
  const dir=await mkdtempDisposable(join(tmpdir(),'agent-manager-mcp test-'));
  const path=join(dir.path,'connection.json');
  const calls=[];
  const registry={
    map:new Map(['planner','helper','browser'].map(id=>[id,{
      id,name:'Offline '+id,kind:id==='browser'?'desktop':'acp',fixed:id==='browser',
      status:'ready',models:id==='browser'?[]:[{id:id+'-model',name:'Offline model'}],
      command:'never-forward-this-command'
    }])),
    list(){return [...this.map.values()]},
    check(t,asSender){
      if(asSender&&t.id==='direct')return;
      const a=this.map.get(t.id);if(!a)throw Error('未登记的实例');return a;
    },
    async run(target,{signal,prompt}){
      calls.push({target,prompt});
      await delay(70,undefined,{signal});
      return {text:target.id==='planner'?'测试计划':'结果✅完成',verified:target.id==='browser'?true:undefined};
    }
  };
  const {app,mgr,info}=await service({home:dir.path,registry,html:'offline'});
  mgr.set({receiver:{id:'helper'},roles:mgr.settings.roles.map(()=>({id:'helper'}))});
  const client=new Client({name:'local-check',version:'0.1.0'});
  const transport=new StdioClientTransport({
    command:process.execPath,args:[fileURLToPath(new URL('../server/mcp.mjs',import.meta.url))],
    cwd:dir.path,env:{AGENT_MANAGER_HOME:dir.path},stderr:'pipe'
  });
  t.after(async()=>{await client.close();await app.close();await dir.remove()});
  await client.connect(transport);
  const publish=(values={})=>writeFile(path,JSON.stringify({...info,...values}));
  async function call(name,args={},error=false){
    const response=await client.callTool({name,arguments:args});
    const content=response.content[0].text;
    assert(!content.includes(info.uiToken)&&!content.includes(info.mcpToken)&&!content.includes('never-forward-this-command'));
    assert.equal(!!response.isError,error,content);
    if(error)return content;
    assert.deepEqual(JSON.parse(content),response.structuredContent);
    return response.structuredContent;
  }
  return {client,call,publish,mgr,calls};
}

test('MCP client discovery, restricted token, schema validation and task visibility',{timeout:16000},async t=>{
  const {client,publish,call,mgr}=await fixture(t);
  const tools=(await client.listTools()).tools;
  assert.deepEqual(tools.map(t=>t.name).sort(),['cancel_job','get_job','list_agents','list_jobs','submit_job']);
  assert.equal(tools.find(t=>t.name==='get_job').annotations.readOnlyHint,true);
  assert.match(await call('list_agents',{},true),/请先启动/);
  await publish({mcpToken:'invalid-token-for-test'});
  assert.match(await call('list_agents',{},true),/401/);
  await publish();
  const list=await call('list_agents');
  assert.equal(list.agents.length,3);
  assert.equal(list.agents[0].models[0].id,'planner-model');
  assert.equal((await call('list_agents',{id:'helper'})).agents.length,1);
  await call('list_agents',{url:'https://example.invalid/'},true);
  await call('get_job',{id:'../settings'},true);
  await call('get_job',{id:randomUUID(),waitSeconds:21},true);
  await call('submit_job',{name:'不允许附带外部目标',receiver:{id:'browser'},prompt:'external'},true);
  mgr.set({paused:true});
  const ui=mgr.submit({name:'仅面板可见',receiver:{id:'helper'}});
  assert.equal((await call('list_jobs')).total,0);
  assert.match(await call('get_job',{id:ui.id},true),/无权/);
  assert.match(await call('cancel_job',{id:ui.id},true),/无权/);
  assert.equal(mgr.get(ui.id).state,'queue');
});

test('MCP submits once, requires UI approval, supports both model routes and result paging',{timeout:16000},async t=>{
  const {publish,call,mgr,calls}=await fixture(t);
  await publish();
  mgr.set({game:false});
  const sender={id:'planner',model:'planner-model'},receiver={id:'helper',model:'helper-model'};
  const job={name:'离线流程测试',prompt:'检查例子',sender,receiver};
  const ack=await call('submit_job',job);
  assert.equal(ack.state,'requested');
  assert.equal((await call('submit_job',{...job,key:ack.key})).id,ack.id);
  assert.equal((await call('list_jobs')).total,1);
  await call('cancel_job',{id:ack.id,op:'start'},true);
  assert.equal(calls.length,0);
  mgr.action(ack.id,{op:'start'});
  const plan=await call('get_job',{id:ack.id,waitSeconds:3});
  assert.equal(plan.state,'plan');assert.equal(plan.plan,'测试计划');
  assert.equal(calls.length,1);assert.deepEqual(calls[0].target,sender);
  mgr.action(ack.id,{op:'approve'});
  const first=await call('get_job',{id:ack.id,waitSeconds:3,limit:3});
  assert.equal(first.state,'review');assert.equal(first.answer,'结果✅');assert.equal(first.nextOffset,3);
  assert.equal(calls.length,2);assert.deepEqual(calls[1].target,receiver);
  assert.match(calls[1].prompt,/测试计划/);
  const second=await call('get_job',{id:ack.id,offset:first.nextOffset});
  assert.equal(second.answer,'完成');assert.equal(second.nextOffset,null);
  const other=await call('submit_job',{name:'默认直接发送',receiver});
  assert.deepEqual(other.sender,{id:'direct',model:''});
  assert.equal((await call('cancel_job',{id:other.id})).state,'cancelled');
  assert.equal(calls.length,2);
  const local=await call('submit_job',{name:'离线固定表单',receiver:{id:'browser'}});
  assert.equal((await call('get_job',{id:local.id,waitSeconds:3})).verified,true);
  assert.equal((await call('list_jobs',{offset:1,limit:1})).jobs[0].id,other.id);
});
