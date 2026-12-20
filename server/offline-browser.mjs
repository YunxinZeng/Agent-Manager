// No installed Chrome/Edge channel, no user profile and no credential sync.
// All callers (including offline fixtures) share this one browser policy.
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {firefox} from 'playwright-core';

const require=createRequire(import.meta.url);
const revision=require(join(require.resolve('playwright-core/package.json'),'..','browsers.json')).browsers.find(x=>x.name==='firefox').revision;
function binary(){
 const candidate=firefox.executablePath();
 if(existsSync(candidate))return candidate;
 const local=process.env.LOCALAPPDATA;
 if(local&&process.platform==='win32'){
  const app=join(local,'AgentManager','playwright','firefox-'+revision,'firefox','firefox.exe');
  if(existsSync(app))return app
 }
 return ''
}
export const hasOfflineBrowser=()=>!!binary();
export async function offlineBrowser(env){
 const executablePath=binary();
 if(!executablePath)throw Error('缺少独立 Firefox 运行时，请运行 npm run setup:browser。未调用系统浏览器。');
 return firefox.launch({
   executablePath,headless:true,timeout:18000,env,
   firefoxUserPrefs:{
    'signon.rememberSignons':false,
    'browser.formfill.enable':false,
    'browser.shell.checkDefaultBrowser':false,
    'browser.newtabpage.enabled':false,
    'browser.startup.page':0,
    'datareporting.healthreport.uploadEnabled':false,
    'network.captive-portal-service.enabled':false
   }
 })
}
