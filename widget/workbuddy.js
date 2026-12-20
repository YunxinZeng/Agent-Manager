// A WorkBuddy MCP App. No task contents or model credentials enter the iframe.
// Authority is limited to a revocable wake-up lease, never the main UI token.
import {App} from '@modelcontextprotocol/ext-apps/app-with-deps';

const app=new App({name:'agent-manager-inbox',version:'0.2.1'}, {}, {autoResize:true});
const $=id=>document.getElementById(id);
const heartbeatMs=2000;
function viewId(){
  if(crypto.randomUUID)return crypto.randomUUID();
  // Some sandbox origins expose getRandomValues but not randomUUID.
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  bytes[6]=(bytes[6]&15)|64;
  bytes[8]=(bytes[8]&63)|128;
  return Array.from(bytes,(b,i)=>([4,6,8,10].includes(i)?'-':'')+b.toString(16).padStart(2,'0')).join('');
}
const clientId=viewId();
const seen=new Set();
const states={
  ready:['等待派单','在 Agent Manager 选择 WorkBuddy。请保留此会话。','ok'],
  paused:['已暂停','当前不发送领单请求。','idle'],
  waiting:['等待领取','已请求通知当前会话，正在等候领单。','idle'],
  busy:['处理中','等待 WorkBuddy 回填实际结果。','ok'],
  off:['自动接单已关闭','请在管理面板开启自动接单。','idle'],
  other:['另一会话正在接单','这张卡片不会重复通知。','idle'],
  unconfirmed:['待核对','请检查面板的执行记录。不会自动重发。','warn']
};
let cfg=null,ready=false,canMessage=false,ended=false,paused=false;
let pulseTimer,inFlight=false,again=false,sending=null,failures=0,bindTimer;
const lifecycle=new AbortController();
function display(title,detail,style='idle'){
  $('state').textContent=title;
  $('detail').textContent=detail;
  $('indicator').dataset.kind=style;
}
function reportNoHost(){
  display('当前客户端不支持自动领单','未提供文字消息通道，请使用手动领单。','warn');
}
function teardown(title='已断开',detail='请在 WorkBuddy 重新打开接单卡片。'){
  if(ended)return;
  ended=true;lifecycle.abort();
  clearTimeout(pulseTimer);clearTimeout(bindTimer);
  cfg=null;
  $('toggle').disabled=true;
  display(title,detail,'warn');
}
function bind(info){
  if(ended||info==null)return;
  const {origin,token}=info;
  if(typeof origin!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(origin)||
     +origin.split(':').at(-1)<1024||+origin.split(':').at(-1)>65535||
     typeof token!=='string'||!/^[0-9a-f]{64}$/.test(token)){
    teardown('连接信息无效');return;
  }
  if(cfg){
    if(cfg.origin!==origin||cfg.token!==token)teardown('连接信息已更换','请在原会话重新获取接单卡片。');
    return;
  }
  cfg=Object.freeze({origin,token});
  clearTimeout(bindTimer);
  if(ready)start();
}
function start(){
  if(ended||!cfg||!ready)return;
  $('toggle').disabled=!canMessage;
  if(!canMessage)reportNoHost();
  requestPulse();
}
async function post(path,body){
  const response=await fetch(cfg.origin+path,{
    method:'POST',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+cfg.token},
    body:JSON.stringify(body),signal:AbortSignal.any([lifecycle.signal,AbortSignal.timeout(4500)])
  });
  if([401,403,404,410].includes(response.status)){
    teardown('接单授权已失效','请确认管理器仍在运行，并重新打开接单卡片。');
    throw Error('expired');
  }
  if(!response.ok)throw Error('unavailable');
  return path==='/pulse'?response.json():null;
}
async function notify(dispatch){
  if(ended||paused||!canMessage||sending||seen.has(dispatch.toLowerCase()))return;
  seen.add(dispatch.toLowerCase());sending=dispatch;
  display('正在通知 WorkBuddy','仅发送这一次领单请求。');
  const text=`这是我在 Agent Manager 明确提交的工作。只用 agent_manager_workbuddy 的 take_workbuddy_job，code 为 ${dispatch}，读取任务。按要求处理，只可输出文本，不要调用文件、终端或其他工具。然后用 report_workbuddy_result 和同一个 code 提交实际答案，text 只填结果。不展示 code。`;
  let accepted=false;
  try{
    const ack=await app.sendMessage({role:'user',content:[{type:'text',text}]},{timeout:12000});
    accepted=ack!=null&&ack.isError!==true;
  }catch{ /* A timeout is ambiguous. The same dispatch is never replayed. */ }
  if(ended)return;
  try{await post('/receipt',{clientId,dispatch,accepted})}
  catch{accepted=false}
  sending=null;
  if(ended||paused)return;
  if(!accepted)display('消息未确认','请核对原会话和面板，不会自动重发。','warn');
  else display('等待领取','通知已送达，等待 WorkBuddy 从面板领单。');
}
function requestPulse(){
  clearTimeout(pulseTimer);
  if(ended||!ready||!cfg)return;
  if(inFlight){again=true;return}
  void pulse();
}
async function pulse(){
  inFlight=true;
  try{
    const data=await post('/pulse',{clientId,canMessage,paused});
    if(ended)return;
    if(data?.ok!==true||!Object.hasOwn(states,data.state))throw Error('invalid');
    failures=0;
    if(!canMessage){reportNoHost();return}
    if(paused){display('本卡片已暂停','不会发起新请求。已发出的请求仍需核对。');return}
    if(again)return;
    if(!sending)display(...states[data.state]);
    if(!['ready','waiting','busy'].includes(data.state)||data.dispatch==null)return;
    if(typeof data.dispatch!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.dispatch)){
      display('派单编号无效','本次未通知 WorkBuddy。','warn');return;
    }
    if(!seen.has(data.dispatch.toLowerCase())&&!sending)void notify(data.dispatch);
  }catch{
    if(ended)return;
    failures++;
    if(!canMessage)reportNoHost();
    else display('管理器未连接','检查本机服务或卡片访问限制。不会重发已处理的编号。','warn');
  }finally{
    inFlight=false;
    if(!ended)pulseTimer=setTimeout(requestPulse,again?0:(failures>3?6000:heartbeatMs));
    again=false;
  }
}
$('toggle').addEventListener('click',()=>{
  if(ended||!cfg||!canMessage)return;
  paused=!paused;
  $('toggle').textContent=paused?'恢复接单':'暂停接单';
  if(paused)display('本卡片已暂停','不会发起新请求。已发出的请求仍需核对。');
  else display('正在恢复','正在重新确认接单状态。');
  requestPulse();
});
window.addEventListener('pagehide',()=>teardown(),{once:true});
app.onteardown=async()=>{teardown();return {}};
app.ontoolcancelled=()=>teardown('工具调用已取消');
app.ontoolresult=r=>{
  if(r?.isError)return teardown('连接器未能创建接单卡片');
  bind(r?._meta?.agentManager);
};
function theme(ctx){
  if(ctx?.theme==='light'||ctx?.theme==='dark')document.documentElement.style.colorScheme=ctx.theme;
}
app.onhostcontextchanged=theme;
bind(window.__AM_BOOT__);
delete window.__AM_BOOT__;
async function connect(){
  if(ended)return;
  if(window.parent===window)return teardown('请在 WorkBuddy 中打开','此接单卡片需要原始 WorkBuddy 对话。');
  try{
    await app.connect(undefined,{timeout:12000});
    if(ended)return;
    const msg=app.getHostCapabilities()?.message;
    // Hosts may advertise generic message support with {}. If content types
    // are explicitly enumerated, a text block must be among them.
    canMessage=msg!=null&&typeof msg==='object'&&!Array.isArray(msg)&&
      (Object.keys(msg).length===0||!!msg.text);
    theme(app.getHostContext());ready=true;
    if(cfg)start();
    else{
      display('正在绑定当前会话','等待本机连接器提供接单授权。');
      bindTimer=setTimeout(()=>{if(!cfg&&!ended)display('未收到接单授权','请在当前会话重新打开接单卡片。','warn')},9000);
    }
  }catch{teardown('无法与 WorkBuddy 握手','请确认客户端支持 MCP Apps 并重新打开卡片。')}
}
void connect();
