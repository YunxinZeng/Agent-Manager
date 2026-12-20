import {tmpdir} from 'node:os';
// Real headless panel against a temporary SQLite store. Paid model runs require --codex.
import {offlineBrowser} from '../server/offline-browser.mjs';
import {service} from '../server/http.mjs';
import {mkdtempSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('../',import.meta.url));
const temp=tmpdir();mkdirSync(temp,{recursive:true});
const home=mkdtempSync(join(temp,'面板回归-'));
const withLocal=process.argv.includes('--ollama'),withCodex=process.argv.includes('--codex');
const {app,mgr,origin,info}=await service({home});
const browser=await offlineBrowser();
try{
 const p=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});p.setDefaultTimeout(5500);
 const errors=[];p.on('pageerror',err=>errors.push(err.message));const loc=s=>p.locator(s);
 const open=async()=>{await p.goto(origin+'/#'+info.uiToken);await loc('#quick').waitFor()};
 const click=async(a,v)=>{const scope=await loc('dialog[open]').count()?'dialog ':'';
  await loc(scope+'[data-a="'+a+'"]'+(v==null?'':'[data-v="'+v+'"]')).first().click()};
 const nav=async v=>click('nav',v);
 const shot=async name=>{await p.waitForTimeout(300);await p.screenshot({path:join(home,name+'.png'),fullPage:true})};
 const step=async expected=>p.waitForFunction(s=>document.querySelector('dialog .status')?.textContent.trim()===s,expected,{timeout:95000});
 const last=()=>mgr.detail(mgr.list()[0].id);
 await mgr.connectors.probe('codex');await mgr.connectors.probe('ollama');
 await open();assert.equal(await loc('#quick').count(),1);assert.equal(await loc('main .screen').count(),0);
 await click('preset','pair');await loc('[data-model=派单人]').selectOption('gpt-6.1-sol');
 if(withLocal)assert.equal(await loc('[data-model=执行人]').inputValue(),'qwen2.5:7b-instruct');
 await loc('#quick textarea').fill('请从通知中只提取工单号。通知内容为「工单 AM-7319 已受理」。请只返回编号，不要解释。');
 if(withLocal&&withCodex){
  await shot('派单示例');await click('more');
  await loc('dialog details summary').click();await loc('dialog [name=expected]').fill('AM-7319');await loc('#createForm [type=submit]').click();
  await step('待确认派单');assert(last().plan);await shot('确认派单');
  assert.equal(last().answer,'');await click('op','approve');
  await step('待验收');assert.equal(last().verified,true);assert.equal(last().answer,'AM-7319');
  console.log('PASS Codex → Ollama',last().sender,last().receiver,last().answer);
  await shot('千问返回结果');await click('op','accept');await step('已验收');await click('close')
 }
 if(withLocal){
  await click('new');await loc('dialog [name=title]').fill('单据核对');
  await loc('dialog [data-picker=接收]').selectOption('ollama');await loc('dialog [data-model=接收]').selectOption('qwen2.5:7b-instruct');
  await loc('dialog [name=prompt]').fill('只返回这个编号：INV-2026-711。不要加任何解释或标点。');
  await loc('dialog details summary').click();await loc('dialog [name=expected]').fill('INV-2026-711');
  await loc('#createForm [type=submit]').click();await step('待验收');assert.equal(last().answer,'INV-2026-711');console.log('PASS Ollama 直接接收',last().answer);await click('close')
 }
 await nav('roles');await loc('[data-picker=派单]').selectOption('codex');await loc('[data-model=派单]').selectOption('gpt-6.1-sol');
 await loc('[data-model=接收]').selectOption('gpt-6.2-sol');
 await click('saveRoles');await p.waitForTimeout(360);
 await p.reload();await loc('#quick').waitFor();
 assert.equal(await loc('[data-model=派单人]').inputValue(),'gpt-6.1-sol');assert.equal(await loc('[data-model=执行人]').inputValue(),'gpt-6.2-sol');
 await click('preset','direct');await loc('[data-picker=执行人]').selectOption('workbuddy');
 if(await loc('#quickWb').isVisible())await loc('#quickWb [name=automatic]').uncheck();
 await loc('#quick textarea').fill('仅测试本机交接，不向外发送');await loc('#quick [type=submit]').click();
 await p.waitForFunction(()=>document.querySelector('dialog #decision'));if(!await loc('#decision').isVisible())await loc('#decision').evaluate(x=>x.closest('details').open=true);await loc('#decision').fill('手工结果');await click('op','manual');await step('待验收');await click('op','accept');await step('已验收');await click('close');
 await nav('skills');await click('addSkill');await loc('#skillForm input').fill('精简输出');await loc('#skillForm textarea').fill('按证据回答');await loc('#skillForm [type=submit]').click();await loc('#skillForm').waitFor({state:'detached'});await click('skill','0,codex');await p.waitForTimeout(320);assert(mgr.settings.skills[0].agents.includes('codex'));
 console.log('PASS 双模型默认分工、刷新保留、手动交接、验收、技能分配');
 await nav('desks');assert(!(await loc('details').getAttribute('open')));await loc('details summary').click();
 const bad=[];
 for(const width of [360,390,768,980,1024,1200,1440,1920]){
   await p.setViewportSize({width,height:840});
   const row=await p.evaluate(()=>nav.map(([id])=>{navigate(id);return [id,document.documentElement.scrollWidth-innerWidth]}).filter(x=>x[1]>2));if(row.length)bad.push([width,row])
 }
 assert.deepEqual(bad,[]);assert.deepEqual(errors,[]);console.log('PASS 80 个页面与窗口尺寸组合。');
} catch(e){
 const j=mgr.list()[0];console.log('latest',j?.state,j?.last,j?.summary);
 console.error(String(e.message).replaceAll(info.uiToken,'[hidden]').slice(0,460));process.exitCode=1;
}finally{
 await browser.close();await app.close();
 if(withLocal)writeFileSync(join(home,'run.json'),JSON.stringify({ok:!process.exitCode,withLocal,withCodex}),{mode:0o600});
 console.log('test folder:',home);
}

