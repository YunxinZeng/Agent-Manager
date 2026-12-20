import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID,randomBytes} from 'node:crypto';
import {mkdtempDisposable,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

const take='take_workbuddy_job',report='report_workbuddy_result';
const status='workbuddy_connection_status',next='take_next_workbuddy_job';
const open='open_workbuddy_dispatch',dispatch='ui://agent-manager/dispatch';
async function mockBridge(t,{online=false,name='local-workbuddy-fixture',version='0.1.0'}={}){
  const tmp=await mkdtempDisposable(join(tmpdir(),'am-workbuddy-'));
  const code=randomUUID(),workbuddyToken=randomUUID(),mcpToken=randomUUID(),uiToken=randomUUID();
  let state='manual',widgetPort;
  const widget={token:randomBytes(32).toString('hex')};
  const calls=[],beats=[];
  const connected=Promise.withResolvers();
  const http=createServer(async(req,res)=>{
    const parts=[];
    for await(const part of req)parts.push(part);
    const body=JSON.parse(Buffer.concat(parts).toString('utf8'));
    const send=(status,data)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data))};
    if(req.headers.authorization!=='Bearer '+workbuddyToken)return send(401,{error:'授权无效'});
    if(req.url==='/api/workbuddy/heartbeat'&&req.method==='POST'){
      beats.push(body);connected.resolve();
      return send(200,{ok:true,pending:state==='manual'?1:0,unrelated:uiToken});
    }
    calls.push({method:req.method,url:req.url,type:req.headers['content-type'],body});
    if(req.url==='/api/workbuddy/widget'){
      return send(widget.status||200,{origin:'http://127.0.0.1:'+widgetPort,unrelated:mcpToken,...widget});
    }
    if(req.url==='/api/workbuddy/next'){
      if(state!=='manual')return send(200,{found:false,code,name:'不能传出'});
      state='taken';
      return send(200,{found:true,code,name:'周报',instruction:'汇总离线演示数据',extra:mcpToken});
    }
    if(body.code!==code)return send(403,{error:'无效交接码 '+body.code+' '+workbuddyToken});
    if(req.url==='/api/workbuddy/take'&&state==='manual'){
      state='taken';
      return send(200,{name:'周报',instruction:'汇总离线演示数据',uiToken});
    }
    if(req.url==='/api/workbuddy/report'&&state==='taken'){
      state='review';
      return send(200,{state,extra:'not-visible'});
    }
    return send(409,{error:'已领取、未领取或已过期'});
  });
  http.listen(0,'127.0.0.1');await once(http,'listening');
  widgetPort=http.address().port===46081?46082:46081;
  const publish=values=>writeFile(join(tmp.path,'connection.json'),JSON.stringify({
    port:http.address().port,widgetPort,mcpToken,uiToken,workbuddyToken,...values
  }));
  if(online)await publish();
  const client=new Client({name,version});
  t.after(async()=>{await client.close();await new Promise(resolve=>http.close(resolve));await tmp.remove()});
  await client.connect(new StdioClientTransport({
    command:process.execPath,args:[fileURLToPath(new URL('../server/workbuddy-mcp.mjs',import.meta.url))],
    cwd:tmp.path,env:{AGENT_MANAGER_HOME:tmp.path},stderr:'pipe'
  }));
  async function invoke(name,args,error=false){
    const result=await client.callTool({name,arguments:args});
    const text=result.content[0].text;
    assert.equal(!!result.isError,error,text);
    for(const secret of [workbuddyToken,mcpToken,uiToken])assert(!text.includes(secret));
    if(name!==next||error)assert(!text.includes(code));
    if(error)return text;
    assert.deepEqual(JSON.parse(text),result.structuredContent);
    return result.structuredContent;
  }
  return {client,invoke,code,publish,calls,beats,initialized:connected.promise,
    widget,widgetPort,secrets:[workbuddyToken,mcpToken,uiToken],port:http.address().port};
}

test('WorkBuddy stdio exposes only per-ticket handoff and return for review',{timeout:10000},async t=>{
  const {client,invoke,code,publish,calls}=await mockBridge(t);
  await publish();
  assert.deepEqual((await client.listTools()).tools.map(t=>t.name).sort(),[report,take,status,next,open].sort());
  assert.match(await invoke(report,{code,text:'还未领取'},true),/409/);
  assert.deepEqual(await invoke(take,{code}),{name:'周报',instruction:'汇总离线演示数据'});
  assert.deepEqual(await invoke(report,{code,text:' 已完成。尚未发布。 '}),{state:'review'});
  assert.deepEqual(calls.slice(1),[
    {method:'POST',url:'/api/workbuddy/take',type:'application/json',body:{code}},
    {method:'POST',url:'/api/workbuddy/report',type:'application/json',body:{code,text:'已完成。尚未发布。'}}
  ]);
  assert.match(await invoke(report,{code,text:'重复回填'},true),/409/);
});

test('WorkBuddy rejects absent token, forbidden extras, malformed and unknown tickets',{timeout:10000},async t=>{
  const {invoke,code,publish,calls}=await mockBridge(t);
  assert.match(await invoke(take,{code},true),/Agent Manager/);
  await publish({workbuddyToken:undefined});
  assert.match(await invoke(take,{code},true),/授权/);
  assert.equal(calls.length,0);
  await publish();
  await invoke(take,{code,url:'https://example.invalid/'},true);
  await invoke(take,{code:'../agent-config'},true);
  await invoke(report,{code,text:'  '},true);
  await invoke(report,{code,text:'a'.repeat(8001)},true);
  await invoke(report,{code,text:'不能直接验收',state:'done'},true);
  assert.equal(calls.length,0);
  const wrong=randomUUID(),message=await invoke(take,{code:wrong},true);
  assert(!message.includes(wrong));assert.match(message,/403/);
  assert.equal(calls.length,1);
});

test('WorkBuddy announces initialized client, then takes one authorized job and reports it',{timeout:10000},async t=>{
  const {invoke,code,beats,initialized,calls}=await mockBridge(t,{online:true,name:'WorkBuddy Desktop',version:'2.1.0'});
  await initialized;
  assert.equal(calls.length,0,'a heartbeat must not reserve a job');
  assert.equal(beats.length,1);
  const {instance}=beats[0];
  assert.match(instance,/^[\da-f-]{36}$/);
  assert.deepEqual(beats[0],{client:'WorkBuddy Desktop',version:'2.1.0',instance});
  assert.deepEqual(await invoke(status,{}),{ok:true,pending:1});
  assert.deepEqual(beats[1],beats[0]);
  await invoke(next,{code},true);
  await invoke(status,{client:'other'},true);
  assert.equal(calls.length,0);
  assert.equal(beats.length,2);
  assert.deepEqual(await invoke(next,{}),{found:true,name:'周报',instruction:'汇总离线演示数据',code});
  assert.deepEqual(calls[0],{method:'POST',url:'/api/workbuddy/next',type:'application/json',body:{}});
  assert.deepEqual(await invoke(status,{}),{ok:true,pending:0});
  assert.deepEqual(await invoke(next,{}),{found:false});
  assert.deepEqual(await invoke(report,{code,text:'全部来自离线测试'}),{state:'review'});
});

test('WorkBuddy ignores sensitive client metadata and recovers after manager startup',{timeout:10000},async t=>{
  const {invoke,beats,publish}=await mockBridge(t,{name:'client sk-private',version:'1.0.1 credentials'});
  assert.match(await invoke(status,{},true),/Agent Manager/);
  assert.equal(beats.length,0);
  await publish();
  assert.deepEqual(await invoke(status,{}),{ok:true,pending:1});
  assert.equal(beats[0].client,'unknown');
  assert.equal(beats[0].version,'unknown');
});

test('WorkBuddy MCP App resource prefetch stays passive; only a tool result receives the dedicated token',{timeout:12000},async t=>{
  const {client,widget,widgetPort,secrets,calls,beats,initialized,publish,code}=await mockBridge(t,{online:true});
  await initialized;
  const listing=(await client.listTools()).tools.find(x=>x.name===open);
  assert.equal(listing._meta.ui.resourceUri,dispatch);
  const origin='http://127.0.0.1:'+widgetPort;
  const listed=(await client.listResources()).resources.find(x=>x.uri===dispatch);
  assert.equal(listed.mimeType,'text/html;profile=mcp-app');
  assert.deepEqual(listed._meta.ui.csp.connectDomains,[origin]);
  const read=async(expectedOrigin)=>{
    const {contents}=await client.readResource({uri:dispatch});
    assert.equal(contents.length,1);
    assert.equal(contents[0].mimeType,listed.mimeType);
    assert.match(contents[0].text,/<html|<!doctype/i);
    assert.deepEqual(contents[0]._meta.ui.csp,{connectDomains:expectedOrigin?[expectedOrigin]:[],resourceDomains:[]});
    for(const secret of [...secrets,widget.token,code])assert(!JSON.stringify(contents).includes(secret));
  };
  await read(origin);await read(origin);
  assert.equal(calls.length,0,'prefetch must not sign in, wake an agent or claim a job');
  const result=await client.callTool({name:open,arguments:{}});
  assert.notEqual(result.isError,true,result.content[0].text);
  assert.deepEqual(result.structuredContent,{opened:true});
  assert.equal(result._meta.ui.resourceUri,dispatch);
  assert.deepEqual(result._meta.agentManager,{origin,token:widget.token});
  const { _meta, ...visible }=result;
  assert(!JSON.stringify(visible).includes(widget.token));
  for(const secret of [...secrets,code])assert(!JSON.stringify(result).includes(secret));
  assert.deepEqual(calls,[{method:'POST',url:'/api/workbuddy/widget',type:'application/json',body:{instance:beats[0].instance}}]);
  await read(origin);
  await publish({widgetPort:46399});await read('http://127.0.0.1:46399');
  assert.deepEqual((await client.listResources()).resources.find(x=>x.uri===dispatch)._meta.ui.csp.connectDomains,['http://127.0.0.1:46399']);
  await publish({widgetPort:undefined});await read(null);
  assert.equal(calls.length,1,'resource reads must never repeat a wakeup or issue tickets');
});

test('WorkBuddy MCP App rejects non-loopback and mismatched ports, injected inputs, bad or reflected bearer values',{timeout:12000},async t=>{
  const {client,widget,secrets,calls,publish,port}=await mockBridge(t,{online:true});
  const token=widget.token;
  async function reject(args={}){
    const result=await client.callTool({name:open,arguments:args});
    assert.equal(result.isError,true);
    for(const secret of [...secrets,token])assert(!JSON.stringify(result).includes(secret));
  }
  await reject({url:'https://untrusted.invalid'});
  for(const widgetPort of [port,80,65536,'48000/anything',undefined]){
    await publish({widgetPort});await reject();
  }
  assert.equal(calls.length,0);
  await publish();
  for(const origin of ['https://untrusted.invalid','http://localhost:46081','http://127.0.0.1:'+port,'http://127.0.0.1:48123']){
    widget.origin=origin;await reject();
  }
  delete widget.origin;
  widget.token='bad';await reject();
  await publish({uiToken:token});widget.token=token;await reject();
  await publish();widget.status=403;widget.error=token;await reject();
  assert(calls.every(call=>call.url==='/api/workbuddy/widget'));
});
