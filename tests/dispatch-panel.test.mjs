// Real local app, protocols and browser widget; only the WorkBuddy host/model is simulated.
// No production account, existing database, model API or installed WorkBuddy required.
import test from 'node:test';
import {strict as assert} from 'node:assert';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtempDisposable,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {offlineBrowser} from '../server/offline-browser.mjs';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {service} from '../server/http.mjs';
test('panel to MCP App, single wake and inbox round-trip under a simulated desktop host',async t=>{
 const dir=await mkdtempDisposable(join(tmpdir(),'am-dispatch-'));
 const a={id:'workbuddy',kind:'manual',name:'WorkBuddy',label:'MCP',status:'registered',fixed:true,manual:true,bridge:true,models:[]};
 const registry={map:new Map([[a.id,a]]),check:r=>r.id==='direct'?null:a,list:()=>[a]};
 const {app,mgr,info,origin}=await service({home:dir.path,registry});
 const host=createServer((req,res)=>res.writeHead(200,{'Content-Type':'text/html'}).end('<body></body>'));
 const b=await offlineBrowser();
 const client=new Client({name:'local-test-wb',version:'1'});
 t.after(async()=>{await b.close();await client.close();await app.close();host.close();await dir.remove()});
 host.listen(0,'127.0.0.1');await once(host,'listening');
 await writeFile(join(dir.path,'connection.json'),JSON.stringify(info));
 await client.connect(new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../server/workbuddy-mcp.mjs',import.meta.url))],env:{AGENT_MANAGER_HOME:dir.path}}));
 const call=(name,args={})=>client.callTool({name,arguments:args});
 const resp=await call('open_workbuddy_dispatch');
 const uri=resp._meta.ui.resourceUri;
 const contents=(await client.readResource({uri})).contents[0];
 const h=await b.newPage(),p=await b.newPage();
 await h.goto('http://127.0.0.1:'+host.address().port+'/');
 const missing=[];
 p.on('pageerror',e=>missing.push(e.message));h.on('pageerror',e=>missing.push(e.message));
 await h.evaluate(({html,meta})=>{
   const frame=document.createElement('iframe');frame.sandbox='allow-scripts';window.notices=[];
   window.addEventListener('message',e=>{
    const req=e.data;
    if(e.source!==frame.contentWindow)return;
    const reply=result=>e.source.postMessage({jsonrpc:'2.0',id:req.id,result},'*');
    if(req.method==='ui/initialize')reply({protocolVersion:'2026-01-26',hostInfo:{name:'testhost',version:'1.0'},hostCapabilities:{message:{text:{}}},hostContext:{theme:'light'}});
    if(req.method==='ui/notifications/initialized')e.source.postMessage({jsonrpc:'2.0',method:'ui/notifications/tool-result',params:{content:[{type:'text',text:'card'}],_meta:meta}},'*');
    if(req.method==='ui/message'){window.notices.push(req.params.content[0].text);reply({isError:false})}
   });
   frame.srcdoc=html;document.body.append(frame);
 },{html:contents.text,meta:resp._meta});
 await p.goto(origin+'/#'+info.uiToken);
 await p.locator('#quick [data-v=workbuddy]').click();
 assert(await p.locator('#quickWb input').isChecked());
 await p.locator('#quick textarea').fill('Return TEST-5178');
 await p.locator('#quick button[type=submit]').click();
 await h.waitForFunction(()=>window.notices.length,null,{timeout:14000});
 const msg=await h.evaluate(()=>window.notices[0]);
 assert(!msg.includes('TEST-5178'));
 const code=msg.match(/[a-f0-9-]{36}/)[0];
 const ask=await call('take_workbuddy_job',{code});
 assert.equal(ask.structuredContent.name,'Return TEST-5178');
 const text=ask.structuredContent.name.split(' ')[1];
 assert.equal((await call('report_workbuddy_result',{code,text})).structuredContent.state,'review');
 await p.locator('dialog .response').waitFor({timeout:4000});
 assert.equal(await p.locator('dialog .response').innerText(),text);
 assert.equal(mgr.list()[0].wbWake,'reported');assert.deepEqual(missing,[]);
 await p.waitForTimeout(2150);assert.equal(await h.evaluate(()=>window.notices.length),1);
});

