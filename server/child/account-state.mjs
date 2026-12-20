// Read-only status of the signed-in local account. Level 20 has no password.
// Never authenticate, enumerate users, change settings or retry a logon here.
import koffi from 'koffi';
import {userInfo} from 'node:os';

let native;
function api(){
 if(!native){
  const net=koffi.load('netapi32.dll');
  native={
   info:net.func('uint32_t __stdcall NetUserGetInfo(void *, str16, uint32_t, _Out_ void **)'),
   policy:net.func('uint32_t __stdcall NetUserModalsGet(void *, uint32_t, _Out_ void **)'),
   free:net.func('uint32_t __stdcall NetApiBufferFree(void *)')
  }
 }
 return native
}
export function localLogonState(){
 if(process.platform!=='win32'||process.arch!=='x64'||!process.env.COMPUTERNAME||
    process.env.COMPUTERNAME.toLowerCase()!==process.env.USERDOMAIN?.toLowerCase())return {known:false};
 const info=[null],policy=[null];
 try{
  const {info:query,policy:modal}=api();
  if(query(null,userInfo().username,20,info)!==0||!info[0])return {known:false};
  const flags=koffi.decode(info[0],3*koffi.sizeof('void *'),'uint32_t');
  const locked=(flags&0x10)!==0,disabled=(flags&2)!==0;
  let seconds;
  if(locked&&modal(null,3,policy)===0&&policy[0])seconds=koffi.decode(policy[0],0,'uint32_t');
  return {known:true,locked,disabled,duration:seconds===0xffffffff?null:seconds}
 }catch{return {known:false}}
 finally{
  if(info[0])api().free(info[0]);
  if(policy[0])api().free(policy[0])
 }
}
export function logonWarning(state){
 if(state.disabled)return 'Windows 账户已停用，未发起登录。请保留主屏会话。';
 if(!state.locked)return '';
 return 'Windows 账户已锁定。'+(state.duration?'本机锁定时长 '+Math.ceil(state.duration/60)+' 分钟。':'')+
   '请保留主屏登录，等待系统解锁。管理器不会自动重试。'
}
export function requireAvailable(){
 const warning=logonWarning(localLogonState());
 if(warning)throw Error(warning)
}
let checkedAt=0,cached;
export function panelLogonState(){
 if(!cached||Date.now()-checkedAt>=4000){
  const s=localLogonState();
  cached={blocked:!!(s.disabled||s.locked),message:logonWarning(s)};checkedAt=Date.now()
 }
 return cached
}
