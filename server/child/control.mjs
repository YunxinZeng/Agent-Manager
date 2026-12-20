import {z} from 'zod';

const base={generation:z.string().uuid(),token:z.string().uuid()};
const control=z.object({...base,op:z.enum(['acquire','renew','release'])}).strict();
const launch=z.object({...base,token:base.token.optional(),app:z.enum(['explorer','notepad','mspaint','paint','calc'])}).strict();
const pos=z.number().int().min(0).max(8191);
const point={...base,x:pos,y:pos};
const input=z.discriminatedUnion('op',[
 z.object({...point,op:z.literal('click'),button:z.enum(['left','right','middle']).default('left'),count:z.number().int().min(1).max(2).default(1)}).strict(),
 z.object({...point,op:z.literal('move')}).strict(),
 z.object({...point,op:z.literal('drag'),toX:pos,toY:pos,button:z.literal('left').default('left')}).strict(),
 z.object({...point,op:z.literal('scroll'),delta:z.number().int().min(-12000).max(12000)}).strict(),
 z.object({...base,op:z.literal('key'),keys:z.string().regex(/^[a-zA-Z0-9+]{1,30}$/)}).strict(),
 z.object({...base,op:z.literal('type'),text:z.string().min(1).max(32000)}).strict()
]);
const ttl=12000;
const inUse=()=>Error('此 Windows 桌面正由其他窗口接管，请先退出接管');
export function release(rooms,r){
 clearTimeout(r.lease?.timer);r.lease=null;rooms.mgr.version++;rooms.mgr.schedule()
}
export function controlled(r){return !!r.lease&&Date.now()<r.lease.expires}
function get(rooms,id,x){
 const r=rooms.get(id,x.generation);
 if(r.cfg.mode!=='windows'||!r.host)throw Error('仅可操作已连接的 Windows 子会话');
 if(controlled(r)&&x.token!==r.lease.token)throw inUse();
 return r
}
export function controlRoom(rooms,id,body){
 const x=control.parse(body);
 const r=get(rooms,id,x);
 if(x.op==='release'){
   if(r.lease?.token===x.token)release(rooms,r);
   return {ok:true}
 }
 if(!controlled(r)&&x.op!=='acquire')throw Error('手动接管已过期');
 if(rooms.closing||rooms.busy(r)||rooms.locked.has(id))throw Error('桌面有任务或正在变更，不能同时接管');
 if(!controlled(r))rooms.mgr.version++;
 clearTimeout(r.lease?.timer);
 const timer=setTimeout(()=>{if(r.lease?.timer===timer)release(rooms,r)},ttl);
 timer.unref();r.lease={token:x.token,timer,expires:Date.now()+ttl};
 return {ok:true,ttl}
}
export function desktopAction(rooms,id,kind,body){
 const x=(kind==='launch'?launch:input).parse(body);
 const r=get(rooms,id,x);
 if((kind==='input'||x.token)&&!controlled(r))throw Error('请先手动接管桌面');
 if(rooms.closing||rooms.busy(r)||rooms.locked.has(id)||r.manualBusy)throw Error('桌面正忙，不能同时操作');
 const {generation,token,op=kind,keys,...args}=x;
 if(keys)args.key=keys;
 r.manualBusy=true;
 const host=r.host;r.cache=null;
 return rooms.track(Promise.resolve().then(()=>{
  if(r.host!==host||r.cfg.generation!==generation||token&&(!controlled(r)||token!==r.lease.token))throw Error('桌面已变更或接管过期');
  return host.input(op,args)
 }).finally(()=>{r.manualBusy=false;r.cache=null;rooms.mgr.schedule()}))
}
export function checkWindowsRoute(cfg,agent=cfg.agent){
 if(cfg.mode!=='windows')return;
 if(cfg.output==='document')throw Error('完整 Windows 桌面不支持后台工作窗口的文稿模式');
 if(agent&&!['codex','claude','ollama'].includes(agent.id))throw Error('完整 Windows 桌面仅支持 Codex、Claude Code、Ollama，不会调用主屏客户端')
}
