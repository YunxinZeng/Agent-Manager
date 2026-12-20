import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { probeNative,runNative } from '../server/native.mjs';
import { isolatedEnv,withPrivateOllama } from '../server/ollama-local.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const fixture=fileURLToPath(new URL('./fixtures/native-cli.mjs',import.meta.url));
const opts={command:process.execPath,args:[fixture],model:'requested-model',cwd:root,timeoutMs:6000};
const id='01912111-aaaa-7acb-9111-222233334444';
for (const kind of ['codex','claude']) {
  test(kind+' / isolated CLI arguments, user-visible messages only, session resume',async t=>{
    process.env.NATIVE_PRIVATE_FIXTURE='must not leak';
    t.after(()=>delete process.env.NATIVE_PRIVATE_FIXTURE);
    const check=await probeNative({...opts,kind});
    assert.equal(check.version,'0.179.0');
    assert.equal(check.capabilities.desktop,false);
    const events=[];
    const result=await runNative({...opts,kind,prompt:'测试只读消息',onEvent:ev=>events.push(ev)});
    assert.equal(result.text,'visible text');
    assert.equal(result.sessionId,id);
    assert.equal(events.find(e=>e.type==='session').sessionId,id);
    assert.equal(events.filter(e=>e.type==='text').map(e=>e.text).join(''),result.text);
    assert.ok(!JSON.stringify(events).includes('PRIVATE_FIXTURE'));
    const second=await runNative({...opts,kind,prompt:'resume test',sessionId:result.sessionId});
    assert.equal(second.text,'visible text');
  });
  test(kind+' / cancellation and timeout',async()=>{
    const aborter=new AbortController();
    await assert.rejects(runNative({...opts,kind,prompt:'hang',signal:aborter.signal,onEvent:e=>{
      if(e.type==='session')aborter.abort();
    }}),{name:'AbortError'});
    await assert.rejects(runNative({...opts,kind,prompt:'hang',timeoutMs:150}),{name:'TimeoutError'});
  });
  test(kind+' / no incomplete result or raw diagnostics',async()=>{
    for (const prompt of ['incomplete','rawError',...(kind==='codex'?['turnFail']:[])]) {
      await assert.rejects(runNative({...opts,kind,prompt}),err=>!err.message.includes('PRIVATE_FIXTURE'));
    }
    await assert.rejects(runNative({...opts,kind,prompt:'x',sessionId:'--last'}),/会话标识/);
    await assert.rejects(runNative({...opts,kind,prompt:'x',args:['--dangerously-skip-permissions']}),/命令行/);
    await assert.rejects(runNative({...opts,kind,prompt:'x',model:'--untrusted'}),/模型标识/);
    await assert.rejects(runNative({...opts,kind,prompt:'x',image:'x.png'}),/图片/);
  });
}

function fakeOllama(t,{cloud=false,vision=true,complete=true,credentials=false}={}){
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url.origin,'http://127.0.0.1:11434');
    assert.equal(init.redirect,'error');
    assert.equal(init.headers.has('authorization'),false);
    const body=init.body && JSON.parse(init.body);
    calls.push({path:url.pathname,body});
    const json=data=>Response.json(data);
    switch(url.pathname){
      case '/api/version': return json({version:'0.1'});
      case '/api/tags': return json({models:[{name:'embedding'},{name:'model:cloud'},{name:'local:tag'}]});
      case '/api/show': return json({capabilities:['completion',...(vision?['vision']:[])],remote_host:cloud?'cloud.invalid':''});
      case '/api/chat': return new Response([
        {message:{role:'assistant',content:credentials?'A sk-':'A<th',thinking:'private'}},
        {message:{role:'assistant',content:credentials?'secret':'ink>private'}},
        {message:{role:'assistant',content:credentials?'part B':'</think>B'},done:complete,done_reason:'stop'}
      ].map(x=>JSON.stringify(x)+'\n').join(''));
      default: throw Error('unexpected URL');
    }
  });
  return calls;
}
const q={kind:'ollama',model:'local:tag',prompt:'look',image:path.join(root,'tests/fixtures/pixel.png')};
test('Ollama / explicit image to local model, omit hidden fields and split tags',async t=>{
  const calls=fakeOllama(t);
  assert.deepEqual((await probeNative(q)).models,[{id:'local:tag',name:'local:tag'}]);
  const parts=[];
  const result=await runNative({...q,onEvent:e=>parts.push(e.text)});
  assert.equal(result.text,'AB');assert.equal(parts.join(''),'AB');
  assert.equal(calls.at(-1).body.model,q.model);
  assert.match(calls.at(-1).body.messages[0].images[0],/^iVBOR/);
  assert.equal(Object.hasOwn(calls.at(-1).body,'keep_alive'),false);
  await runNative({...q,image:null,keepAliveSeconds:0});
  assert.equal(calls.at(-1).body.keep_alive,0);
});
test('Ollama / no cloud or automatic model substitution',async t=>{
  const calls=fakeOllama(t,{cloud:true});
  for (const model of ['','model:cloud','missing','local:tag'])await assert.rejects(runNative({...q,model}));
  assert(!calls.some(x=>x.path==='/api/chat'));
});
test('Ollama / mask credentials across response deltas',async t=>{
  fakeOllama(t,{credentials:true});
  const parts=[];
  const result=await runNative({...q,onEvent:e=>parts.push(e.text)});
  assert.equal(result.text,'A [已隐藏] B');
  assert.equal(parts.join(''),result.text);
});
test('Ollama / reject unsupported vision and incomplete streams',async t=>{
  const calls=fakeOllama(t,{vision:false,complete:false});
  await assert.rejects(runNative(q),/视觉/);
  assert(!calls.some(x=>x.path==='/api/chat'));
  await assert.rejects(runNative({...q,image:null}),/中断/);
});
test('Ollama / reject mislabeled non-image files',async t=>{
  const calls=fakeOllama(t);
  await assert.rejects(runNative({...q,image:fixture}),/图片内容/);
  assert(!calls.some(x=>x.path==='/api/chat'));
});

test('Ollama / offline mode lists local model manifests without running the model',async t=>{
  const saved=process.env.OLLAMA_MODELS;
  const dir=await mkdtemp(path.join(tmpdir(),'agent-manager-native-test-'));
  t.after(async()=>{
    if(saved===undefined) delete process.env.OLLAMA_MODELS;
    else process.env.OLLAMA_MODELS=saved;
    assert.equal(path.dirname(path.resolve(dir)),path.resolve(tmpdir()));
    assert.ok(path.basename(dir).startsWith('agent-manager-native-test-'));
    await rm(dir,{recursive:true,force:true});
  });
  process.env.OLLAMA_MODELS=dir;
  const folder=path.join(dir,'manifests','registry.ollama.ai','library','test-model');
  await mkdir(folder,{recursive:true});
  const manifest={layers:[{mediaType:'application/vnd.ollama.image.model'}]};
  await writeFile(path.join(folder,'latest'),JSON.stringify(manifest));
  await writeFile(path.join(folder,'bad'),'partial');
  await writeFile(path.join(folder,'hosted'),JSON.stringify({...manifest,remote_host:'remote.invalid'}));
  await writeFile(path.join(folder,'cloud'),JSON.stringify(manifest));
  const calls=[];
  t.mock.method(globalThis,'fetch',async url=>{calls.push(url.pathname);throw new TypeError('fetch failed')});
  const probe=await probeNative({kind:'ollama'});
  assert.equal(probe.capabilities.offline,true);
  assert.deepEqual(probe.models,[{id:'test-model:latest',name:'test-model:latest'}]);
  await assert.rejects(runNative({...q,model:'test-model:latest'}),/未响应/);
  assert.deepEqual(calls,['/api/tags','/api/tags']);
});

test('Ollama / dedicated server launch is loopback-only with f16 and no global config changes',()=>{
  const previous = process.env.OLLAMA_KV_CACHE_TYPE;
  const env = isolatedEnv(45123);
  assert.equal(env.OLLAMA_HOST, '127.0.0.1:45123');
  assert.equal(env.OLLAMA_KV_CACHE_TYPE,'f16');
  assert.equal(env.OLLAMA_NO_CLOUD,'1');
  assert.equal(env.OLLAMA_NOPRUNE,'1');
  assert.equal(env.OLLAMA_MAX_LOADED_MODELS,'1');
  assert.equal(env.OLLAMA_CONTEXT_LENGTH,'4096');
  assert.equal(env.OLLAMA_API_KEY,undefined);
  assert.equal(env.ANTHROPIC_API_KEY,undefined);
  assert.equal(process.env.OLLAMA_KV_CACHE_TYPE,previous);
});

test('Ollama / private mode cannot fall back to the shared server or use a cloud alias',async t=>{
  const calls = fakeOllama(t);
  await assert.rejects(runNative({...q,privateOllama:true,command:process.execPath}),/不会回退/);
  await assert.rejects(runNative({...q,privateOllama:true,model:'missing'}),/未在本机找到/);
  await assert.rejects(runNative({...q,privateOllama:true,model:'local:cloud'}),/未在本机找到/);
  assert.ok(!calls.some(x=>x.path==='/api/chat'));
});

test('Ollama / abort before opening the private server',async()=>{
  await assert.rejects(withPrivateOllama({
    command:path.resolve('ollama.exe'),cwd:root,signal:AbortSignal.abort()
  },()=>assert.fail('should not launch')),{name:'AbortError'});
});

test('Ollama / v2 offline discovery, only loopback checks before private mode', async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'agent-manager-private-test-'));
  const old=process.env.OLLAMA_MODELS;
  t.after(async()=>{
    if(old===undefined) delete process.env.OLLAMA_MODELS;
    else process.env.OLLAMA_MODELS=old;
    assert.equal(path.dirname(path.resolve(dir)),path.resolve(tmpdir()));
    assert.ok(path.basename(dir).startsWith('agent-manager-private-test-'));
    await rm(dir,{recursive:true,force:true});
  });
  process.env.OLLAMA_MODELS=dir;
  const folder=path.join(dir,'manifests-v2','ollama.com','library','local');
  await mkdir(folder,{recursive:true});
  await writeFile(path.join(folder,'tag'),JSON.stringify({layers:[{mediaType:'application/vnd.ollama.image.model'}]}));
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url.href,'http://127.0.0.1:11434/api/tags');
    throw Object.assign(Error('fetch failed'),{code:'ECONNREFUSED'});
  });
  assert.deepEqual((await probeNative(q)).models,[{id:'local:tag',name:'local:tag'}]);
  await assert.rejects(runNative({...q,privateOllama:true,command:process.execPath}),/不会回退/);
});
