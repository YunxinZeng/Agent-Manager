// Only a verified child-session peer can execute these fixed actions. No model output is
// passed through as a pipe command. Window titles and prior documents stay local.
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';

const apps={
 notepad:{name:'记事本',process:/^notepad$/i,mention:/记事本|\bnotepad\b/i},
 explorer:{name:'文件资源管理器',process:/^explorer$/i,mention:/资源管理器|文件管理器|\bexplorer\b/i},
 paint:{name:'画图',process:/^(?:mspaint|paint)$/i,mention:/画图|\b(?:ms)?paint\b/i},
 calc:{name:'计算器',process:/^(?:calculatorapp|calculator|calc)$/i,mention:/计算器|\bcalc(?:ulator)?\b/i}
};
const answer=z.discriminatedUnion('action',[
 z.object({action:z.literal('write'),text:z.string().min(1).max(32000)}).strict(),
 z.object({action:z.literal('open'),app:z.enum(['notepad','explorer','paint','calc'])}).strict(),
 z.object({action:z.literal('reply'),text:z.string().min(1).max(100000)}).strict(),
 z.object({action:z.literal('unsupported')}).strict()
]);

const instructions=[
 '你负责选择一个操作。由本地执行器执行并验收，你不能调用工具、执行命令或声称已经完成。',
 '严格只返回一个 JSON 对象，不要解释或代码块。只能用以下四种格式。',
 '{"action":"write","text":"正文"} 仅当用户要求在记事本新文档中写字。text 只放完整正文，保留指定文字与换行，不添加说明。执行器自动打开记事本和新建，不会保存到磁盘。',
 '{"action":"open","app":"notepad"} 只打开指定程序，app 只能是 notepad 记事本、explorer 文件资源管理器、paint 画图或 calc 计算器。',
 '{"action":"reply","text":"回答"} 仅限纯文字问题，不执行任何桌面操作。',
 '{"action":"unsupported"} 其他需求，包括修改旧文档、保存、打开文件、操作其他应用、多项任务和不能完整执行的操作。',
 '以下是用户任务，历史和派单说明仅作参考。'
].join('\n');

function parse(text){
 const value=String(text??'').trim();
 const fenced=value.match(/^\x60{3}(?:json)?\s*([\s\S]+?)\s*\x60{3}$/i);
 try{return answer.parse(JSON.parse(fenced?.[1]??value))}
 catch{throw Error('接收模型未给出可验证的单个操作，未执行桌面动作')}
}

function authorize(action,prompt){
 // Supplementary material cannot authorize a desktop action.
 const user=prompt.split(/\n(?:上次任务和产物|派单说明|项目技能说明)/,1)[0];
 const open=/打开|启动|调出|唤起|运行|新建|\b(?:open|start|launch)\b/i.test(user);
 const write=/写|输入|键入|打字|录入|填入|粘贴|敲入|\b(?:write|type|enter|paste)\b/i.test(user);
 const mentioned=Object.values(apps).filter(a=>a.mention.test(user));
 const wanted=action.action==='write'?'notepad':action.app;
 const unsupported=()=>{throw Error('暂不支持完整执行该任务。当前支持打开记事本、画图、计算器、文件资源管理器，或在记事本新文档中写入文字。未操作桌面')};
 if(action.action==='unsupported')unsupported();
 const question=/如何|怎么|怎样|能否|是否|不要操作|\bhow (?:to|do|can)\b/i.test(user);
 if(action.action==='reply'){
   if(!question&&(open||write&&mentioned.length||/双击|点击|切换窗口|截屏|截图|粘贴|保存到|另存为|安装软件|\b(?:click|screenshot|save as)\b/i.test(user)))unsupported();
   return;
 }
 if(question)unsupported();
 if(mentioned.length!==1||!apps[wanted].mention.test(user))unsupported();
 if(/(?:不要|禁止|无需|别|不许|不用|不需要)\s*(?:在[^，。\n]{1,12})?(?:打开|启动|运行|操作|写|输入)|\b(?:do not|don't|never)\s+(?:open|type|write|launch)\b/i.test(user))unsupported();
 const required=user.replace(/(?:无需|不必|不用|不要|不需要|不|别)\s*(?:保存|另存为|存盘|关闭)|\b(?:without|don't|never|do not)\s+(?:sav(?:e|ing)|clos(?:e|ing))\b/gi,'');
 if(/保存|另存为|存盘|覆盖|追加|替换|修改已有|继续写|原文末尾|关闭|删除|运行命令|执行命令|\b(?:save|overwrite|append|delete|close)\b/i.test(required))unsupported();
 if(action.action==='open'&&(!open||write)||action.action==='write'&&!write)unsupported();
 if(action.action==='write'){
   const quoted=user.match(/(?:写入|输入|键入|录入|填入|\bwrite|\btype)\s*[：:]?\s*(?:“([^”]+)”|"([^"]+)"|「([^」]+)」)/i);
   if(quoted&&normalize(quoted[1]??quoted[2]??quoted[3])!==normalize(action.text))
     throw Error('模型生成的正文与指定引文不符，未输入文字');
 }
}

const same=(a,b)=>a&&b&&a.hwnd===b.hwnd&&a.pid===b.pid;
const normalize=s=>s.replace(/\r\n?/g,'\n');
function valid(w){return Number.isInteger(w?.pid)&&w.pid>0&&!!w.hwnd}
function matches(w,app,sessionId){
 if(!valid(w)||w.minimized||w.foreground===false)return false;
 if(app==='calc'&&/^ApplicationFrameHost$/i.test(w.process)){
   const c=w.hosted;
   return /^ApplicationFrameWindow$/i.test(w.className)&&w.foreground===true&&
     valid(c)&&c.visible===true&&c.rootHwnd===w.hwnd&&c.hwnd!==w.hwnd&&c.pid!==w.pid&&
     Number.isInteger(sessionId)&&sessionId>0&&c.sessionId===sessionId&&/^CalculatorApp$/i.test(c.process);
 }
 if(!apps[app].process.test(w.process))return false;
 // Explorer also owns the taskbar and desktop. Never count the desktop as a folder.
 return app!=='explorer'||/^(?:CabinetWClass|ExploreWClass)$/i.test(w.className);
}
async function until(check,signal,error,ms){
 const end=Date.now()+ms;
 do{
   signal?.throwIfAborted();
   const result=await check();
   if(result)return result;
   await delay(120,undefined,{signal});
 }while(Date.now()<end);
 throw Error(error);
}

export async function runDesktopAgent({target,leg,screen,model,request}){
 const {prompt,signal,onEvent}=request;
 const progress=text=>{signal?.throwIfAborted();onEvent?.({type:'info',text})};
 if(!['receiver','dispatcher','sender'].includes(leg))throw Error('无效的执行角色');
 if(request.image)throw Error('此 Windows 子会话尚未接入图片附件');
 const receiver=leg==='receiver';
 progress(receiver?'接收模型正在分析任务':'派单模型正在整理要求');
 // Secret, prior window and model streaming content are not progress messages.
 const result=await model.request('run',{target,prompt:receiver?instructions+'\n'+prompt:prompt,
   cwd:request.cwd,privateOllama:!!request.privateOllama},{signal,emit:()=>{},timeout:600000});
 signal?.throwIfAborted();
 if(!receiver)return result;
 if(result.stopReason==='cancelled')return {stopReason:'cancelled'};
 if(result.stopReason&&!['stop','completed','end_turn','reply'].includes(result.stopReason))throw Error('接收模型没有正常结束，未操作桌面');
 const plan=parse(result.text);
 authorize(plan,prompt);
 const meta={sessionId:result.sessionId,stopReason:result.stopReason};
 if(plan.action==='reply'){
   progress('仅返回文字，未操作桌面');
   return {...meta,text:plan.text};
 }
 const app=plan.action==='write'?'notepad':plan.app;
 const name=apps[app].name;
 async function call(op,props={}){
   signal?.throwIfAborted();
   const response=await screen.request(op,props,{signal,timeout:17000});
   signal?.throwIfAborted();
   if(response?.sessionId!=null&&screen.sessionId!=null&&response.sessionId!==screen.sessionId)throw Error('子会话身份变化，停止操作');
   return response;
 }
 const foreground=async()=>(await call('status')).foreground;
 progress('正在子会话中打开'+name);
 const current=await foreground();
 if(!matches(current,app,screen.sessionId)){
   const launched=await call('launch',{app});
   if(!launched?.launched||launched.app!==app)throw Error('无法确认'+name+'启动成功');
 }
 const waitFront=async()=>{const fg=await foreground();return matches(fg,app,screen.sessionId)&&fg};
 const window=await until(waitFront,signal,'未能确认'+name+'已在子会话前台打开',12000);
 if(plan.action==='open'){
   progress('已核对子会话的前台程序');
   return {...meta,text:'已确认'+name+'位于 Windows 子会话前台。',verified:true};
 }

 const text=normalize(plan.text);
 if(!text.trim()||!text.isWellFormed()||/[\0-\x08\x0b-\x1f\x7f-\x9f]/.test(text))throw Error('文字为空或包含不支持的控制字符');
 async function read(win){
   if(!same(await foreground(),win))throw Error('记事本前台窗口已切换，停止操作');
   const doc=await call('readText');
   if(!valid(doc)||doc.pid!==win.pid||typeof doc.text!=='string'||doc.truncated!==false||doc.length!==doc.text.length)
     throw Error('无法完整读取记事本正文，停止操作');
   return doc;
 }
 // A newly opened Notepad may restore existing tabs. Always create a separate document.
 async function readyEditor(win){
   // Startup and tab creation may expose the Notepad frame before its RichEdit.
   // Only a missing editor is transient. Never hide a protected, untrusted or changed window.
   try{return await read(win)}
   catch(error){
     if(error.message!=='未找到唯一记事本正文控件')throw error;
   }
 }
 const prior=await until(()=>readyEditor(window),signal,'记事本尚未准备好唯一的正文控件，未输入文字',3500);
 progress('正在新建记事本文档并检查正文是否为空');
 if(!same(await foreground(),window))throw Error('记事本焦点已变化，未新建文档');
 if(!(await call('key',{key:'Ctrl+N'}))?.sent)throw Error('新建文档的按键未获确认');
 const fresh=await until(async()=>{
   const win=await waitFront();
   if(!win)return;
   const doc=await readyEditor(win);
   if(doc&&!same(doc,prior)&&doc.text==='')return {win,doc};
 },signal,'无法确认独立的空白新文档，未写入任何文字',5000);
 await delay(150,undefined,{signal});
 const empty=await read(fresh.win);
 if(!same(empty,fresh.doc)||empty.text!=='')throw Error('记事本文档已改变，未写入任何文字');
 progress('正在输入文字并逐字回读');
 if(!(await call('type',{text,expectedEditor:empty.hwnd,expectedPid:empty.pid}))?.sent)
   throw Error('输入未获确认，请检查子会话中的文稿');
 const actual=await until(async()=>{
   const doc=await read(fresh.win);
   if(!same(doc,empty))throw Error('记事本正文控件已切换，无法验收');
   if(normalize(doc.text)===text)return doc;
 },signal,'记事本回读与计划写入的正文不一致，未重复输入，请检查子会话',3500);
 progress('已逐字核对记事本文稿，保留窗口，尚未保存到磁盘');
 return {...meta,text:normalize(actual.text),verified:true};
}
