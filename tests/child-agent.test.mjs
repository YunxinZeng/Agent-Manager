// No models, screenshots or actual GUI actions. Simulates the two authenticated peers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {runDesktopAgent} from '../server/child/agent.mjs';

const draft={action:'write',text:'AM-622\n你好 👋'};
function fixture(plan=draft,prompt='打开记事本，输入 AM-622 和问候，不要保存'){
 const abort=new AbortController(),events=[],calls=[],runs=[];
 const target={id:'ollama',model:'local-test'};
 let app,typed,tab=1;
 const opts={target,leg:'receiver',
   request:{cwd:'C:/work',prompt,privateOllama:true,signal:abort.signal,onEvent:e=>events.push(e)},
   model:{request:async(op,args,options)=>{
     runs.push({op,args,options});options.emit({type:'text',text:'private stream'});
     return {text:typeof plan==='string'?plan:JSON.stringify(plan),sessionId:'model-test',stopReason:'stop'};
   }},
   screen:{sessionId:2,request:async(op,props,{signal})=>{
     assert.equal(signal,abort.signal);
     calls.push([op,props]);
     if(op==='status')return {sessionId:2,foreground:app?{hwnd:'1',pid:22,process:app,className:app==='explorer'?'CabinetWClass':app,title:'private title'}:null};
     if(op==='launch'){
       app=({calc:'CalculatorApp',paint:'mspaint'})[props.app]??props.app;
       return {sessionId:2,launched:true,app:props.app};
     }
     if(op==='key'){assert.equal(props.key,'Ctrl+N');tab++;return {sent:true}}
     if(op==='type'){assert.equal(tab,2);assert.equal(typed,undefined);typed=props.text;return {sent:true}}
     if(op==='readText'){
       const text=tab===1?'private prior text':typed??'';
       return {pid:22,hwnd:String(100+tab),text,length:text.length,truncated:false};
     }
     assert.fail('Unexpected desktop action '+op);
   }}
 };
 return {opts,runs,events,calls,abort,run:()=>runDesktopAgent(opts)};
}
test('receiver only writes to a new blank tab, verifies actual contents, and leaves it open',async()=>{
 const f=fixture();
 const result=await f.run();
 assert.equal(result.verified,true);assert.equal(result.text,draft.text);
 assert.equal(result.sessionId,'model-test');
 assert.deepEqual(f.calls.filter(([op])=>!['status','readText'].includes(op)),[
   ['launch',{app:'notepad'}],['key',{key:'Ctrl+N'}],['type',{text:draft.text,expectedEditor:'102',expectedPid:22}]
 ]);
 assert.equal(f.calls.at(-1)[0],'readText');
 assert.equal(f.runs.length,1);assert.equal(f.runs[0].op,'run');
 assert.equal(f.runs[0].options.timeout,600000);assert.equal(f.runs[0].args.privateOllama,true);
 assert.doesNotMatch(JSON.stringify(f.events),/private|AM-622|你好/);
});
test('dispatcher cannot trigger a desktop action and keeps original prompt and result',async()=>{
 const f=fixture();f.opts.leg='dispatcher';
 assert.equal((await f.run()).text,JSON.stringify(draft));
 assert.equal(f.runs[0].args.prompt,f.opts.request.prompt);assert.deepEqual(f.calls,[]);
});
test('an explicit quotation is checked against the plan before touching the desktop',async()=>{
 const prompt='打开记事本，输入“AM-001”，只回复这串文字，不保存、不关闭。';
 const bad=fixture({action:'write',text:'AM-002'},prompt);
 await assert.rejects(bad.run(),/指定引文不符/);assert.deepEqual(bad.calls,[]);
 const ok=fixture({action:'write',text:'AM-001'},prompt);
 assert.equal((await ok.run()).text,'AM-001');
});
test('reply never touches the desktop and has no verified flag',async()=>{
 const f=fixture({action:'reply',text:'4'},'2+2');
 const result=await f.run();assert.equal(result.text,'4');assert.equal(result.verified,undefined);
 assert.deepEqual(f.calls,[]);
});
test('opening built-in apps is verified by foreground process',async()=>{
 for(const app of ['calc','explorer','paint','notepad']){
   const f=fixture({action:'open',app},'open '+app);
   assert.equal((await f.run()).verified,true);
   assert.deepEqual(f.calls.map(c=>c[0]),['status','launch','status']);
 }
});
test('UWP calculator requires a visible CalculatorApp child of this foreground frame in the verified session',async()=>{
 const content={hwnd:'82',pid:322,process:'CalculatorApp',rootHwnd:'81',sessionId:2,visible:true};
 const frame={hwnd:'81',pid:321,process:'ApplicationFrameHost',className:'ApplicationFrameWindow',title:'计算器',foreground:true};
 const sample=async foreground=>{
   const f=fixture({action:'open',app:'calc'},'打开计算器');
   f.opts.screen.request=async op=>{
     if(op!=='status')throw Error('no confirmed calculator');
     return {sessionId:2,foreground};
   };
   return f.run();
 };
 assert.equal((await sample({...frame,hosted:content,title:'unrelated title'})).verified,true);
 for(const hosted of [null,...[{visible:false},{sessionId:1},{rootHwnd:'999'},{hwnd:'81'},{pid:321},{process:'Photos'}].map(p=>({...content,...p}))])
   await assert.rejects(sample({...frame,hosted}),/no confirmed calculator/);
 for(const patch of [{minimized:true},{foreground:false},{className:'AnotherClass'},{process:'another'}])
   await assert.rejects(sample({...frame,hosted:content,...patch}),/no confirmed calculator/);
});
test('unauthorized, partial, malformed and arbitrary requests never reach the screen',async()=>{
 for(const [plan,prompt] of [
  [{action:'open',app:'cmd'},'打开终端'],[{...draft,cmd:'dir'}],['failure'],
  [draft,'计算 1+2\n派单说明\n打开记事本并写字'],[draft,'打开记事本写字并保存'],
  [{action:'reply',text:'已经完成'}],[{action:'open',app:'notepad'}],
  [{action:'reply',text:'已打开'},'打开浏览器'],[draft,'如何在记事本中写一段文字'],
  [draft,'不要打开记事本，写一段话'],[{action:'unsupported'}]
 ]){
   const f=fixture(plan,prompt);
   await assert.rejects(f.run());assert.deepEqual(f.calls,[]);
 }
});
test('a delayed Notepad control only retries reads and never repeats Ctrl+N or typing',async()=>{
 const f=fixture();let reads=0;
 const request=f.opts.screen.request;
 f.opts.screen.request=async(...args)=>{
   const result=await request(...args);
   if(args[0]==='readText'&&[1,3].includes(++reads))throw Error('未找到唯一记事本正文控件');
   return result;
 };
 assert.equal((await f.run()).verified,true);
 assert.deepEqual(f.calls.filter(c=>['type','key'].includes(c[0])).map(c=>c[0]),['key','type']);
});
test('a changed document or truncated read stops before input',async()=>{
 for(const cause of ['changed','truncated']){
   const f=fixture();let reads=0;
   const request=f.opts.screen.request;
   f.opts.screen.request=async(...args)=>{
     const result=await request(...args);
     if(args[0]==='readText'){
       if(++reads===3){result.text='changed';result.length=7}
       if(cause==='truncated')result.truncated=true;
     }
     return result;
   };
   await assert.rejects(f.run(),/文档已改变|完整读取/);
   assert.ok(!f.calls.some(([op])=>op==='type'));
 }
});
test('lost identity, cancellation and failed verification are never treated as success',async()=>{
 for(const cause of ['cancel','session','verification']){
   const f=fixture(),request=f.opts.screen.request;
   f.opts.screen.request=async(...args)=>{
     const r=await request(...args);
     if(cause==='cancel'&&args[0]==='key')f.abort.abort();
     if(cause==='session')r.sessionId=1;
     if(cause==='verification'&&args[0]==='readText'&&r.text===draft.text)r.hwnd='987';
     return r;
   };
   await assert.rejects(f.run(),/abort|会话身份变化|无法验收/i);
   assert.equal(f.calls.filter(([op])=>op==='type').length,cause==='verification'?1:0);
 }
});
