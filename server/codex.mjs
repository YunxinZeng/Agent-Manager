// Scoped MCP registration for this CLI invocation only. No changes to ~/.codex.
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import which from 'which';
import {readConnection} from './paths.mjs';
const {port}=readConnection();
const health=await fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(3000),redirect:'error'});
if((await health.json()).app!=='AgentManager')throw Error('请先启动 Agent Manager');
const quote=s=>JSON.stringify(s.replaceAll('\\','/'));
const exe=which.sync('codex.exe');
const params=['-c','mcp_servers.agent_manager.command='+quote(process.execPath),'-c','mcp_servers.agent_manager.args=['+quote(fileURLToPath(new URL('./mcp.mjs',import.meta.url)))+']'];
const sub=spawn(exe,[...params,...process.argv.slice(2)],{stdio:'inherit',shell:false});
sub.on('exit',code=>{process.exitCode=code??1});

