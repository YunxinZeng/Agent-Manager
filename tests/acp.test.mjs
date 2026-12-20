import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createTextFilter,listACPModels,probeACP,runACP} from '../server/acp.mjs';
const fixture=fileURLToPath(new URL('./fixtures/acp-agent.mjs',import.meta.url));
const peer=scenario=>({command:process.execPath,args:[fixture,scenario],cwd:process.cwd(),timeoutMs:5000});
const models=['local:tiny','provider:large'].map(id=>({id,name:id}));
const turn=(scenario,options={})=>runACP({...peer(scenario),prompt:'本地只读样例',...options});

test('ACP 只探测握手，过滤元数据并检查协议版本',async()=>{
  const p=await probeACP(peer('only-probe'));
  assert.equal(p.name,'offline-test');
  assert.equal(p.capabilities.loadSession,true);
  assert.equal(p.capabilities.promptCapabilities.image,true);
  assert.doesNotMatch(JSON.stringify(p),/not-for-user/);
  await assert.rejects(probeACP(peer('mismatch')),/版本/);
  await assert.rejects(probeACP(peer('login')),/登录/);
});
test('ACP 支持分组选择器和旧版模型列表，必须核对模型切换回执',async()=>{
  assert.deepEqual(await listACPModels(peer('light')),models);
  assert.deepEqual(await listACPModels(peer('normal')),models);
  assert.deepEqual(await listACPModels(peer('legacy')),models);
  assert.equal((await turn('normal',{model:models[1].id})).text,'收到。本地只读样例 → provider:large');
  assert.equal((await turn('legacy',{model:models[0].id})).text,'收到。本地只读样例 → local:tiny');
  await assert.rejects(turn('reject-model',{model:models[1].id}),/切换未得到/);
  await assert.rejects(turn('legacy',{model:models[1].id}),/切换未得到/);
  await assert.rejects(turn('normal',{model:'unlisted'}),/没有列出/);
});
test('ACP 只续接受管会话，忽略历史重放和其他会话，已知会话丢失时不新建',async()=>{
  const events=[];
  const r=await turn('normal',{sessionId:'fixture-1',onEvent:e=>events.push(e)});
  assert.equal(r.sessionId,'fixture-1');
  assert.equal(r.stopReason,'end_turn');
  assert.equal(r.text,'收到。本地只读样例 → local:tiny');
  assert.equal(events.filter(e=>e.type==='text').map(e=>e.text).join(''),r.text);
  assert.equal(events[0].sessionId,r.sessionId);
  assert.doesNotMatch(JSON.stringify(events),/not-for-user/);
  await assert.rejects(turn('normal',{sessionId:'missing'}),/未找到/);
  await assert.rejects(turn('no-load',{sessionId:'fixture-1'}),/加载/);
});
test('ACP 拒绝权限、文件和终端请求，只公布工具类型，不转发命令和思维',async()=>{
  const events=[];
  const r=await turn('denied',{onEvent:e=>events.push(e)});
  assert.equal(r.stopReason,'end_turn');
  assert.equal(events.filter(e=>e.type==='info').length,2);
  assert.equal(events.find(e=>e.type==='tool').text,'读取');
  assert.doesNotMatch(JSON.stringify(events),/not-for-user/);
  assert.equal((await turn('refusal')).stopReason,'refusal');
});
test('共享输出过滤器隐藏分块嵌套的分析与凭据，保留正常代码',()=>{
  let output='';
  const stream=createTextFilter(chunk=>output+=chunk);
  const fixture='Result<think>private<analysis id="1">content</analysis>hidden</think> <b>OK</b> Bearer sensitive\n1 < 2';
  for(const part of fixture)stream.push(part);
  stream.end();
  assert.equal(output,'Result <b>OK</b> [已隐藏]\n1 < 2');
});
test('ACP 输出隐藏常见凭据，包括分段的内容',async()=>{
  const events=[];
  const r=await turn('secrets',{onEvent:e=>events.push(e)});
  assert.doesNotMatch(r.text,/secret/);
  assert.doesNotMatch(JSON.stringify(events),/secret/);
  assert.match(r.text,/已隐藏/);
});
test('ACP 超时、断开与取消均释放通信进程',async()=>{
  await assert.rejects(probeACP(peer('exit')),/握手失败/);
  await assert.rejects(probeACP({...peer('hang'),timeoutMs:300}),{name:'TimeoutError'});
  const c=new AbortController();
  await assert.rejects(turn('cancel',{signal:c.signal,onEvent:e=>{if(e.type==='text')c.abort()}}),{name:'AbortError',cancelConfirmed:true});
  await assert.rejects(probeACP({...peer('hello'),signal:c.signal}),{name:'AbortError'});
});
test('ACP 禁止交给 shell，路径无效或程序缺失时拒绝启动',async()=>{
  await assert.rejects(probeACP({...peer('test'),command:'agent.cmd'}),/绝对/);
  await assert.rejects(probeACP({...peer('test'),command:fixture+'.missing.exe'}),/无法启动/);
  await assert.rejects(turn('normal',{image:'not-supported.png'}),/无法随任务发送图片/);
});

