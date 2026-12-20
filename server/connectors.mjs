import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import which from 'which';
import {z} from 'zod';
import {setTimeout as delay} from 'node:timers/promises';

export const modelId=z.string().trim().max(180).refine(x=>!x.startsWith('-')&&!/[\x00-\x1f]/.test(x),'无效模型 ID');
export const route=z.object({id:z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),model:modelId.default('')}).strict();
export const direct={id:'direct',model:''};
const table=[
 ['codex','Codex','codex','Codex SDK','codex',[],0],
 ['hermes','Hermes','acp','ACP','hermes',['acp'],2],
 ['ollama','Ollama · 本地千问','ollama','Ollama SDK','ollama',[],3],
 ['workbuddy','WorkBuddy','workbuddy','本地助理 API','',[],1],
 ['claude','Claude Code','claude','CLI','claude',[]],
 ['copilot','GitHub Copilot','acp','ACP','copilot',['--acp','--stdio']],
 ['antigravity','Google Antigravity','acp','ACP','agy',['acp']],
 ['opencode','OpenCode','acp','ACP','opencode',['acp']],
 ['openclaw','OpenClaw','acp','ACP','openclaw',['acp']],
 ['manus','Manus','manual','手动交接','',[]],
 ['win32','Windows 后台表单','desktop','Win32 独立桌面','',[]],
 ['browser','浏览器后台表单','desktop','Playwright','',[]]
];
function workBuddyVersion(){
 const root=path.join(process.env.ProgramFiles||'C:/Program Files','WorkBuddy','versions');
 try{return fs.readdirSync(root).filter(v=>/^\d+\.\d+\.\d+$/.test(v)&&fs.existsSync(path.join(root,v,'WorkBuddy-app.exe'))).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}))[0]}catch{return undefined}
}
const extension=z.object({id:z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),name:z.string().min(1).max(45),command:z.string(),args:z.array(z.string()).max(18).default([]),models:z.array(modelId).max(100).default([])}).strict();
let bundledCodex;
function installedCodex(){
 if(bundledCodex!==undefined)return bundledCodex;
 bundledCodex='';
 try{
   const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
   const root=execFileSync(ps,['-NoProfile','-NonInteractive','-Command',
     'Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1 -ExpandProperty InstallLocation'],
     {encoding:'utf8',timeout:9000,windowsHide:true,stdio:['ignore','pipe','ignore']}).trim();
   if(path.isAbsolute(root)&&/^OpenAI\.Codex_[0-9.]+_(?:x64|arm64)__2p2nqsd0c76g0$/i.test(path.basename(root))){
     const file=path.join(root,'app','resources','codex.exe');
     if(fs.statSync(file,{throwIfNoEntry:false})?.isFile())bundledCodex=file
   }
 }catch{}
 return bundledCodex
}
function locate(bin){
 if(!bin)return '';
 const dirs=(process.env.PATH||'').split(path.delimiter).filter(dir=>path.isAbsolute(dir)&&path.resolve(dir)!==process.cwd()).join(path.delimiter);
 // Do not run shell wrappers, PATHEXT fallbacks, executables in a task's cwd, or rely on user input.
 if(process.platform==='win32'){
   for(const d of dirs.split(';')){if(!d)continue;const f=path.join(d,bin+'.exe');if(fs.statSync(f,{throwIfNoEntry:false})?.isFile())return f}
   return bin==='codex'?installedCodex():'';
 }
 return which.sync(bin,{nothrow:true,path:dirs})||'';
}
export function cleanModels(list=[]){
 return Array.from(new Map(list.map(x=>typeof x==='string'?{id:x,name:x}:x).filter(x=>x?.id&&modelId.safeParse(x.id).success)
 .map(x=>[x.id,{id:x.id,name:String(x.name||x.id).slice(0,120)}])).values())
}
export function safeError(e){
 let msg=String(e?.message||e).replace(/\b(?:sk-|ghp_|gho_|github_pat_)[\w.-]+|Bearer\s+\S+/gi,'[已隐藏]').replace(/[\r\n]+/g,' ');
 for(const key of ['WORKBUDDY_ACCESS_TOKEN','OPENAI_API_KEY','ANTHROPIC_API_KEY','MANUS_API_KEY'])if(process.env[key])msg=msg.replaceAll(process.env[key],'[已隐藏]');
 return msg.slice(0,420)
}
function wbToken(){return process.env.WORKBUDDY_ACCESS_TOKEN}
async function workbuddy(signal,suffix='',payload){
 const r=await fetch('https://www.workbuddy.cn/openapi/v2/localassistant'+suffix,{signal,redirect:'error',method:payload?'POST':'GET',headers:{'Authorization':'Bearer '+wbToken(),'Content-Type':'application/json'},body:payload?JSON.stringify(payload):undefined});
 if(!r.ok)throw Error('WorkBuddy 授权或网络错误 HTTP '+r.status);
 const json=await r.json();if(json.code!==0)throw Error('WorkBuddy 返回错误 '+json.code);return json.data;
}
async function runBuddy({signal,prompt,onEvent}){
 const {message_id}=await workbuddy(signal,'/message',{content:prompt,msg_type:'text'});
 if(!message_id)throw Error('未收到 WorkBuddy 消息回执');
 onEvent({type:'session',sessionId:message_id});
 for(;;){
   await delay(3000,undefined,{signal});
   const {messages}=await workbuddy(signal,'/message?message_id='+encodeURIComponent(message_id));
   const other=messages.some(x=>x.role==='user'&&x.message_id!==message_id);
   if(other)throw Error('检测到其他对话，无法核对回复归属，需在 WorkBuddy 检查');
   const replies=messages.filter(x=>x.role==='assistant'&&x.msg_type==='text').flatMap(x=>x.content).filter(x=>typeof x==='string');
   if(replies.length)return {text:replies.join('\n'),sessionId:message_id,stopReason:'reply'};
   if(messages.some(x=>x.role==='assistant'))throw Error('请到 WorkBuddy 核对权限请求或非文本回复');
 }
}
export class Connectors{
 constructor(home){
   this.home=home;this.map=new Map();this.busy=new Set();
   for(const [id,name,kind,label,bin,args,logo] of table){
     const command=locate(bin);
     const manual=kind==='manual'||(kind==='workbuddy'&&!wbToken());
     const available=!!command||kind==='desktop'||kind==='ollama'||(!manual&&kind==='workbuddy');
     this.map.set(id,{id,name,desktopVersion:id==='workbuddy'?workBuddyVersion():undefined,kind:manual?'manual':kind,label:manual?'手动交接':label,bin,command,args,logo,models:[],status:manual?'manual':kind==='desktop'?'ready':available?'found':'missing',capabilities:{}})
   }
   const cfg=path.join(home,'connectors.json');
   if(fs.existsSync(cfg)){
     const entries=z.array(extension).max(48).parse(JSON.parse(fs.readFileSync(cfg,'utf8')));
     for(const a of entries){
       if(this.map.has(a.id)||a.id==='direct'||!path.isAbsolute(a.command)||!fs.statSync(a.command).isFile()||(process.platform==='win32'&&!a.command.endsWith('.exe')))throw Error('请检查 connectors.json 中的 '+a.id);
       this.map.set(a.id,{...a,kind:'acp',label:'自定义 ACP',status:'found',capabilities:{},models:cleanModels(a.models)});
     }
   }
 }
 list(){return [...this.map.values()].map(({command,args,bin,...a})=>({...a,manual:a.kind==='manual',fixed:['desktop','manual','workbuddy'].includes(a.kind)}))}
 check(target,asSender=false){
   if(asSender&&target.id==='direct'&&!target.model)return;
   const a=this.map.get(target.id);
   if(!a||a.status==='missing')throw Error('未找到该 Agent 的可执行程序');
   if(['manual','desktop','workbuddy'].includes(a.kind)&&(target.model||asSender))throw Error('这个入口不支持指定模型或自动派单');
   if(a.kind==='ollama'&&!target.model)throw Error('请选择已安装的 Ollama 模型');
   if(target.model&&a.models.length&&!a.models.some(m=>m.id===target.model)&&['ollama','codex'].includes(a.kind))throw Error('未找到模型，请刷新模型列表');
   return a;
 }
 async probe(id,load=false){
   const a=this.map.get(id);if(!a||this.busy.has(id))throw Error('接入项不存在或正在检测');
   this.busy.add(id);
   try{
    if(a.bin&&!a.command)a.command=locate(a.bin);
    if(!a.command&&!['workbuddy','manual','desktop','ollama'].includes(a.kind)){a.status='missing';return}
    const o={command:a.command,args:a.args,cwd:this.home,kind:a.kind,signal:AbortSignal.timeout(load?60000:30000)};
    let info;
    if(a.kind==='acp'){
      const {probeACP,listACPModels}=await import('./acp.mjs');
      if(load){const models=cleanModels(await listACPModels(o));if(!models.length)throw Error('平台未报告可选模型，可使用默认模型');a.models=models;info={};a.modelChecked=true}
      else info=await probeACP(o)
    }else if(a.kind==='workbuddy'){
      if(!(await workbuddy(o.signal)).online)throw Error('本地助理不在线');info={};
    }else if(['codex','claude','ollama'].includes(a.kind)){
      const {probeNative}=await import('./native.mjs');info=await probeNative(o);
    }else return;
    if(info.models)a.models=cleanModels(info.models);
    a.status='checked';a.error='';a.version=info.version||a.version;
    if(info.capabilities)a.capabilities=info.capabilities;
    if(info.capabilities?.offline){a.status='offline';a.error='Ollama 服务未启动，仅列出磁盘候选模型'}
    if(info.capabilities?.apiKeyPresent===false){a.status='auth';a.error='Claude Code 受限模式需要 ANTHROPIC_API_KEY'}
    a.checkedAt=Date.now();
   }catch(e){a.error=safeError(e);if(!load||a.status!=='checked')a.status='error';throw e}
   finally{this.busy.delete(id)}
 }
 async run(target,request){
   const a=this.check(target);
   const o={...request,command:a.command,args:a.args,kind:a.kind,model:target.model};
   switch(a.kind){
    case 'acp':return (await import('./acp.mjs')).runACP(o);
    case 'desktop':return (await import('./desktop.mjs')).runDesktop({...o,mode:a.id});
    case 'manual':throw Error('需手动交接');
    case 'workbuddy':return runBuddy(o);
    default:return (await import('./native.mjs')).runNative(o);
   }
 }
}

