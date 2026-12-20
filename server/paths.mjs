import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
export const HOME=path.resolve(process.env.AGENT_MANAGER_HOME||path.join(process.env.LOCALAPPDATA||os.homedir(),'AgentManager','workspace'));
export const file=path.join(HOME,'connection.json');
export function readConnection(){
 const info=JSON.parse(fs.readFileSync(file,'utf8'));
 if(!Number.isInteger(info.port)||info.port<1024||info.port>65535||!info.mcpToken)throw Error('连接文件无效');
 return info
}
