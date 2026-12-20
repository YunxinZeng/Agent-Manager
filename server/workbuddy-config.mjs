// Only the user-level named stdio entry is managed. Keep all other fields verbatim.
import fs from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import jsonc from 'jsonc-parser';
export const wbFile=path.join(homedir(),'.workbuddy','mcp.json');
export const wbName='agent_manager_workbuddy';
export const wbConfig={command:process.execPath,args:[fileURLToPath(new URL('./workbuddy-mcp.mjs',import.meta.url)),'--dispatch-card-v1']};
function parse(text){
 const errors=[];
 const o=jsonc.parse(text.replace(/^\uFEFF/,''),errors,{allowTrailingComma:true});
 if(errors.length||!o||typeof o.mcpServers!=='object'||!o.mcpServers||Array.isArray(o.mcpServers))throw Error('无法安全识别已有 mcp.json，已停止写入');
 return o
}
const installed=entry=>entry&&entry.command===wbConfig.command&&isDeepStrictEqual(entry.args,wbConfig.args)&&entry.disabled!==true&&entry.enabled!==false;
export function wbStatus(file=wbFile){
 try{
  const v=parse(fs.readFileSync(file,'utf8')).mcpServers[wbName];
  return installed(v)?'installed':v&&v.command===wbConfig.command&&isDeepStrictEqual(v.args,wbConfig.args)&&(v.disabled===true||v.enabled===false)?'disabled':v?'different':'absent'
 }catch(e){return e.code==='ENOENT'?'absent':'unavailable'}
}
export function configure(file=wbFile){
 if(!fs.existsSync(wbConfig.args[0])||!fs.existsSync(wbConfig.command))throw Error('连接器程序不存在');
 if(!fs.existsSync(file)||fs.lstatSync(file).isSymbolicLink()||fs.lstatSync(path.dirname(file)).isSymbolicLink())throw Error('请使用已初始化的本机 WorkBuddy 配置目录');
 const original=fs.readFileSync(file,'utf8'),previous=parse(original);
 const count=Object.keys(previous.mcpServers).length;
 if(installed(previous.mcpServers[wbName]))return {status:'installed',changed:false,count};
 const oldEntry={command:wbConfig.command,args:[wbConfig.args[0]]};
 const update=isDeepStrictEqual(previous.mcpServers[wbName],oldEntry);
 if(Object.hasOwn(previous.mcpServers,wbName)&&!update)throw Error('同名入口已存在或已停用，不会覆盖');
 const bom=original.startsWith('\uFEFF')?'\uFEFF':'',raw=original.slice(bom.length);
 const edits=jsonc.modify(raw,['mcpServers',wbName],wbConfig,{formattingOptions:{insertSpaces:true,tabSize:2,eol:raw.includes('\r\n')?'\r\n':'\n'}});
 const next=bom+jsonc.applyEdits(raw,edits);
 const desired=parse(original);desired.mcpServers[wbName]=wbConfig;
 if(!isDeepStrictEqual(parse(next),desired))throw Error('检测到额外配置变更，未写入');
 const suffix=Date.now()+'-'+randomUUID().slice(0,8),backup=file+'.bak-am-'+suffix,temp=file+'.am-'+suffix+'.tmp';
 fs.copyFileSync(file,backup,fs.constants.COPYFILE_EXCL);
 if(fs.readFileSync(backup,'utf8')!==original)throw Error('文件在备份期间发生变化，请重试');
 fs.writeFileSync(temp,next,{flag:'wx',mode:0o600});
 if(fs.readFileSync(file,'utf8')!==original)throw Error('检测到并行修改，未覆盖用户配置');
 fs.renameSync(temp,file);
 if(!isDeepStrictEqual(parse(fs.readFileSync(file,'utf8')),desired))throw Error('写入后复核失败，原配置保存在 '+backup);
 return {status:wbStatus(file),changed:true,count:update?count:count+1,preserved:update?count-1:count,backup:path.basename(backup)}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const info=process.argv.includes('--install')?configure():{status:wbStatus()};
 console.log(JSON.stringify(info))
}

