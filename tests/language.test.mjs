import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposable} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {offlineBrowser} from '../server/offline-browser.mjs';
import {service} from '../server/http.mjs';
test('language switch, all pages, MCP controls and persistence', {timeout:70000},async t=>{
 const tmp=await mkdtempDisposable(join(tmpdir(),'am-i18n-'));
 let s=await service({home:tmp.path});
 const b=await offlineBrowser();
 t.after(async()=>{await b.close();await s.app.close();await tmp.remove()});
 const page=await b.newPage({viewport:{width:1440,height:950}}),errors=[];
 page.setDefaultTimeout(5000);
 page.on('pageerror',e=>errors.push(e.message));
 const get=async(url,token=s.info.mcpToken)=>fetch(s.origin+'/api/'+url,{headers:{Authorization:'Bearer '+token}});
 const l=x=>page.locator(x);
 await page.goto(s.origin+'/#'+s.info.uiToken);
 await l('#quick').waitFor();await l('.localeBtn').click();
 await l('html[lang=en] #quick').waitFor();
 assert.equal(await l('h1').first().innerText(),'Dashboard');
 for(const id of ['home','tasks','projects','desks','roles','skills','review','resources','settings','agents']){
  await l('aside [data-a=nav][data-v='+id+']').first().click();
  const body=await l('main').innerText();
  if(process.env.AM_SHOTS){
   console.log(id,body.match(/[\u4e00-\u9fff]+/g));
   if(id==='home'||id==='agents')await page.screenshot({path:join(process.env.AM_SHOTS,id+'.png')});
  }
  assert.doesNotMatch(body,/[\u4e00-\u9fff]/,id);
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:930});
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),id+' overflow '+width)
  }
  await page.setViewportSize({width:1440,height:950})
 }
 await l('aside [data-v=projects]').click();await l('[data-a=newProject]').first().click();
 await l('#projectForm [name=name]').fill('工作台');await l('#projectForm [type=submit]').click();
 await l('#projectForm').waitFor({state:'detached'});assert(s.mgr.settings.projects.includes('工作台'));
 await l('aside [data-v=skills]').click();await l('[data-a=addSkill]').first().click();
 await l('#skillForm [name=name]').fill('Review');await l('#skillForm [name=body]').fill('保留用户输入');
 await l('#skillForm [type=submit]').click();await l('#skillForm').waitFor({state:'detached'});
 assert.equal(s.mgr.settings.skills.at(-1).text,'保留用户输入');
 await l('aside [data-v=agents]').click();
 await l('[data-a=connections]').click();
 const toggle=l('dialog [data-a=mcpToggle][data-v=mcp]');
 await toggle.waitFor();assert.equal((await get('connections')).status,403);
 assert.equal((await get('agents')).status,200);
 await toggle.click();await l('dialog [data-v=mcp][aria-checked=false]').waitFor();
 assert.equal((await get('agents')).status,401);
 await toggle.click();await l('dialog [data-v=mcp][aria-checked=true]').waitFor();
 assert.equal((await get('agents')).status,200);
 await l('dialog [data-a=close]').first().click();
 await l('dialog [data-a=mcpToggle][data-v=workbuddy]').waitFor({state:'hidden'});
 const update=enabled=>fetch(s.origin+'/api/connections',{method:'POST',headers:{authorization:'Bearer '+s.info.uiToken,'content-type':'application/json'},body:JSON.stringify({id:'workbuddy',enabled})});
 assert.equal((await update(false)).status,200);
 assert.equal((await get('state')).status,403);
 assert.equal((await get('connections',s.info.uiToken)).status,200);
 await s.app.close();s=await service({home:tmp.path});
 assert.equal((await (await get('connections',s.info.uiToken)).json()).preferences.workbuddy,false);
 await page.goto(s.origin+'/#'+s.info.uiToken);
 await l('html[lang=en] #quick').waitFor();
 await l('.localeBtn').click();await l('html[lang=zh-CN] #quick').waitFor();
 assert.deepEqual(errors,[])
});
