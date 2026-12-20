// Local, deterministic SDK peer. Deliberately does not initialize any model.
import {Readable,Writable} from 'node:stream';
import assert from 'node:assert/strict';
import {agent, methods as m, ndJsonStream, PROTOCOL_VERSION, RequestError} from '@agentclientprotocol/sdk/unstable';

const scenario=process.argv[2];
const S=m.agent.session;
const id = 'fixture-1';
const names = ['local:tiny','provider:large'];
let model=names[0], cancel;
const state=()=>scenario==='legacy'
  ? {models:{currentModelId:model,availableModels:names.map(modelId=>({modelId,name:modelId}))}}
  : {configOptions:[{
      type:'select',id:'main-selector',category:'model',name:'模型',currentValue:model,
      options:[{group:'all',name:'All',options:names.map(value=>({value,name:value}))}]
    }]};
const message=(client,text,sessionId=id,type='agent_message_chunk')=>
  client.notify(m.client.session.update,{sessionId,update:{sessionUpdate:type,content:{type:'text',text}}});
agent({name:'offline-test'})
 .onRequest(m.agent.initialize,({params})=>{
   assert.equal(params.protocolVersion,PROTOCOL_VERSION);
   assert.ok(!params.clientCapabilities.terminal && !params.clientCapabilities.fs?.readTextFile &&
     !params.clientCapabilities.fs?.writeTextFile);
   if(scenario==='exit')process.exit(12);
   if(scenario==='hang')return new Promise(()=>{});
   if(scenario==='login')throw RequestError.authRequired({private:'not-for-user'});
   return {protocolVersion:scenario==='mismatch'?99:1,
     agentCapabilities:{loadSession:scenario!=='no-load',sessionCapabilities:{list:{},resume:{},close:{},options:scenario==='light'?{}:undefined},
       promptCapabilities:{image:true},_meta:{private:'not-for-user'}},
     agentInfo:{name:'offline-test',version:'0.1'}};
 })
 .onRequest(S.options,({params})=>{
   assert.equal(scenario,'light');
   assert.equal(params.cwd,process.cwd());
   return state();
 })
 .onRequest(S.new,({params})=>{
   assert.equal(params.cwd,process.cwd());
   assert.deepEqual(params.mcpServers,[]);
   assert.notEqual(scenario,'only-probe');
   assert.notEqual(scenario,'light');
   return {sessionId:id,...state()};
 })
 .onRequest(S.load,async({params,client})=>{
   if(params.sessionId!==id)throw RequestError.sessionNotFound('missing');
   await message(client,'not-for-user');
   return state();
 })
 .onRequest(S.setConfigOption,({params})=>{
   assert.equal(params.configId,'main-selector');
   assert.ok(names.includes(params.value));
   if(scenario!=='reject-model')model=params.value;
   return state();
 })
 .onRequest('session/set_model',x=>x,()=>({}))
 .onRequest(S.close,()=>({}))
 .onRequest(S.prompt,async({params,client})=>{
   assert.equal(params.sessionId,id);
   assert.equal(params.prompt[0].type,'text');
   if(scenario==='cancel'){
     const ready=new Promise(resolve=>{cancel=resolve});
     await message(client,'开始。');
     await ready;
     return {stopReason:'cancelled'};
   }
   if(scenario==='denied'){
     const toolCall={toolCallId:'tool1',title:'not-for-user',rawInput:{secret:'not-for-user'}};
     const allow={optionId:'allow',kind:'allow_once',name:'Allow'};
     const deny={optionId:'deny',kind:'reject_once',name:'Deny'};
     const ask=options=>client.request(m.client.session.requestPermission,{sessionId:id,toolCall,options});
     assert.deepEqual((await ask([allow,deny])).outcome,{outcome:'selected',optionId:'deny'});
     assert.deepEqual((await ask([allow])).outcome,{outcome:'cancelled'});
     const path=process.cwd()+'/forbidden';
     await assert.rejects(client.request(m.client.fs.readTextFile,{sessionId:id,path}));
     await assert.rejects(client.request(m.client.fs.writeTextFile,{sessionId:id,path,content:'no'}));
     await assert.rejects(client.request(m.client.terminal.create,{sessionId:id,command:'no-command'}));
     await client.notify(m.client.session.update,{sessionId:id,update:{...toolCall,sessionUpdate:'tool_call',kind:'read'}});
   }
   await message(client,'not-for-user',id,'agent_thought_chunk');
   await message(client,'not-for-user','another');
   await message(client,'not-for-user',id,'user_message_chunk');
   if(scenario==='secrets'){
     for(const part of ['test api_k','ey=','sk-','secret',' Bearer ', 'secret','\n'])await message(client,part);
   }else{
     await message(client,'收到。');
     await message(client,params.prompt[0].text+' → '+model);
   }
   return {stopReason:scenario==='refusal'?'refusal':'end_turn'};
 })
 .onNotification(S.cancel,({params})=>{if(params.sessionId===id)cancel?.()})
 .connect(ndJsonStream(Writable.toWeb(process.stdout),Readable.toWeb(process.stdin)));

