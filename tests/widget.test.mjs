// Local mock host only; no WorkBuddy process, model or registered MCP connector.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {randomBytes,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {offlineBrowser} from '../server/offline-browser.mjs';
const widget=readFileSync(new URL('../widget/workbuddy.html',import.meta.url),'utf8');
let browser;
before(async()=>{browser=await offlineBrowser()});
after(async()=>browser?.close());
async function until(test,why,ms=6700){
  const deadline=Date.now()+ms;
  while(!test()&&Date.now()<deadline)await delay(45);
  assert.ok(test(),why);
}
async function setup(t,{mode='success',caps={message:{}},binding='meta'}={}){
  const token=randomBytes(32).toString('hex'),pulses=[],receipts=[],violations=[];
  let cfg,reply={ok:true,state:'ready'};
  const bridge=createServer(async(req,res)=>{
    // A synthetic route.fulfill top page doesn't have a loopback peer.
    // Use a real local peer, keeping browser network protections intact.
    if(req.method==='GET'&&req.url==='/host'){
      return res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><style>body{margin:0}iframe{display:block;width:100%;height:320px;border:0}</style><body></body>');
    }
    res.setHeader('Access-Control-Allow-Origin','*');
    res.setHeader('Access-Control-Allow-Methods','POST');
    res.setHeader('Access-Control-Allow-Headers','Content-Type, Authorization');
    if(req.method==='OPTIONS'){res.writeHead(204).end();return}
    if(req.headers.authorization!=='Bearer '+token||req.method!=='POST'||!['/receipt','/pulse'].includes(req.url)){
      violations.push('unauthorized');return res.writeHead(403).end()
    }
    let raw='';for await(const c of req)raw+=c;
    const body=JSON.parse(raw);
    (req.url==='/receipt'?receipts:pulses).push(body);
    if(reply.status)return res.writeHead(reply.status).end();
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify(req.url==='/receipt'?{ok:true}:reply));
  });
  bridge.listen(0,'127.0.0.1');await once(bridge,'listening');
  const origin='http://127.0.0.1:'+bridge.address().port;
  cfg={origin,token};
  const p=await browser.newPage({viewport:{width:390,height:330}});
  t.after(async()=>{await p.close();bridge.closeAllConnections();bridge.close()});
  p.on('pageerror',e=>violations.push(e.name));
  await p.route(url=>!url.href.startsWith(origin+'/'),route=>{
    violations.push('unexpected network');return route.abort()
  });
  await p.goto(origin+'/host');
  await p.evaluate(({body,caps,cfg,mode,binding})=>{
    const frame=document.createElement('iframe');frame.setAttribute('sandbox','allow-scripts');
    window.sent=[];window.notified=false;
    window.postCfg=info=>frame.contentWindow.postMessage({jsonrpc:'2.0',method:'ui/notifications/tool-result',params:{content:[{type:'text',text:'ready'}],_meta:{agentManager:info}}},'*');
    window.addEventListener('message',e=>{
      if(e.source!==frame.contentWindow)return;
      const req=e.data;const response=result=>e.source.postMessage({jsonrpc:'2.0',id:req.id,result},'*');
      if(req.method==='ui/initialize'){
        response({protocolVersion:req.params.protocolVersion,hostInfo:{name:'WorkBuddyMock',version:'0.1.0'},hostCapabilities:caps,hostContext:{theme:'dark'}});
      }else if(req.method==='ui/notifications/initialized'){
        window.notified=true;
        if(binding==='meta')window.postCfg(cfg);
        if(binding==='invalid')window.postCfg({...cfg,origin:cfg.origin+'/not-allowed'});
      }else if(req.method==='ui/message'){
        window.sent.push(req.params);
        if(mode!=='silent')response({isError:mode==='reject'});
      }
    });
    frame.srcdoc=binding==='boot'?body.replace('window.__AM_BOOT__=null;','window.__AM_BOOT__='+JSON.stringify(cfg)+';'):body;
    document.body.append(frame);
  },{body:widget,caps,cfg,mode,binding});
  const card=p.frameLocator('iframe');
  const status=()=>card.locator('#state').innerText({timeout:2500});
  await p.waitForFunction(()=>window.notified,null,{timeout:5000});
  return {p,card,pulses,receipts,violations,status,set:v=>{reply=v},sent:()=>p.evaluate(()=>window.sent),cfg}
}
test('WorkBuddy App / host metadata, idle, pause and one fixed prompt per dispatch',async t=>{
  const {p,card,pulses,receipts,violations,status,set,sent,cfg}=await setup(t);
  await until(()=>pulses.length>0,'pulse not received');
  const first=pulses[0];assert.equal(first.canMessage,true);assert.equal(first.paused,false);assert.match(first.clientId,/^[a-f0-9-]{36}$/);
  assert.equal((await sent()).length,0);
  await card.locator('button').click();
  await until(()=>pulses.at(-1).paused,'pause not applied');
  const dispatch=randomUUID();set({ok:true,state:'waiting',dispatch,content:'external text must not be injected'});
  await delay(2130);assert.equal((await sent()).length,0);
  await card.locator('button').click();
  await until(()=>receipts.length===1,'missing notification receipt');
  assert.deepEqual(receipts[0],{dispatch,clientId:first.clientId,accepted:true});
  await p.evaluate(cfg=>window.postCfg(cfg),cfg);
  await delay(2150);
  const msgs=await sent();
  assert.equal(msgs.length,1);
  assert.equal(msgs[0].role,'user');
  assert.equal(msgs[0].content[0].text,`这是我在 Agent Manager 明确提交的工作。只用 agent_manager_workbuddy 的 take_workbuddy_job，code 为 ${dispatch}，读取任务。按要求处理，只可输出文本，不要调用文件、终端或其他工具。然后用 report_workbuddy_result 和同一个 code 提交实际答案，text 只填结果。不展示 code。`);
  assert.match(await status(),/等待领取/);assert(!JSON.stringify(msgs).includes(cfg.token));
  assert.deepEqual(violations,[]);
  assert.equal(await card.locator('body').evaluate(x=>x.scrollWidth<=x.clientWidth),true);
});
test('WorkBuddy App / no message capability, reports unavailability without sending',async t=>{
  const {card,pulses,receipts,violations,status,set,sent}=await setup(t,{caps:{}});
  set({ok:true,state:'waiting',dispatch:randomUUID()});
  await until(()=>pulses.length>0,'host status missing');
  assert.equal(pulses[0].canMessage,false);assert.match(await status(),/不支持/);
  assert(await card.locator('button').isDisabled());
  assert.equal((await sent()).length,0);assert.equal(receipts.length,0);assert.deepEqual(violations,[]);
});
test('WorkBuddy App / inline bootstrap, reject invalid payloads, never replay rejected or expired grants',async t=>{
  const {p,card,pulses,receipts,violations,status,set,sent}=await setup(t,{caps:{message:{text:{}}},mode:'reject',binding:'boot'});
  await until(()=>pulses.length>0,'no bound widget');
  set({ok:true,state:'waiting',dispatch:'not a uuid'});await delay(2200);
  assert.equal((await sent()).length,0);
  const dispatch=randomUUID();set({ok:true,state:'waiting',dispatch});
  await until(()=>receipts.length===1,'missing negative receipt');
  assert.equal(receipts[0].accepted,false);
  await delay(2120);assert.equal((await sent()).length,1);
  set({status:403});await until(()=>pulses.length>=5,'no pulse after reject');
  await delay(140);assert.match(await status(),/失效/);assert(await card.locator('button').isDisabled());
  assert.deepEqual(violations,[]);assert(await p.evaluate(()=>window.notified));
});
test('WorkBuddy App / reject rebinding an existing card, no credentials or message contents logged',async t=>{
  assert(!widget.includes('console.debug('));
  assert.equal(widget.split('window.__AM_BOOT__=null;').length,2);
  const x=await setup(t);
  await until(()=>x.pulses.length>0,'missing first host');
  await x.p.evaluate(cfg=>window.postCfg({...cfg,token:'1'.repeat(64)}),x.cfg);
  await delay(130);
  assert.match(await x.status(),/更换/);assert.equal((await x.sent()).length,0);
  assert.deepEqual(x.violations,[]);
});
test('WorkBuddy App / invalid local URL rejected before network',async t=>{
  const x=await setup(t,{binding:'invalid'});await delay(150);
  assert.match(await x.status(),/无效/);assert.equal(x.pulses.length,0);assert.deepEqual(x.violations,[]);
});
