// No network, no auth. Validate arguments emitted by the real SDK with a local CLI double.
import assert from 'node:assert/strict';
import process from 'node:process';
const a = process.argv.slice(2);
if (a.includes('--version')) {
  process.stdout.write('test-fixture 0.179.0\n');
  process.exit(0);
}
let prompt='';
for await (const s of process.stdin) prompt+=s;
const send = msg => process.stdout.write(JSON.stringify(msg) + '\n');
const id = '01912111-aaaa-7acb-9111-222233334444';
const option = k => a[a.indexOf(k)+1];
assert.equal(option('--model'), 'requested-model');
assert.equal(process.env.NATIVE_PRIVATE_FIXTURE, undefined);
assert.ok(!a.includes(prompt));
if (prompt === 'rawError') {
  process.stderr.write('NETWORK_PRIVATE_FIXTURE: stderr\n');
  process.exit(1);
}
if (a[0] === 'exec') {
  for(const flag of ['--no-subagents','--ignore-user-config','--experimental-json','--skip-git-repo-check',
    'mcp_servers={}','plugins={}','web_search="disabled"','approval_policy="never"','features.hooks=false',
    'features.shell_tool=false','features.unified_exec=false','features.multi_agent_v2=false','features.apps=false',
    'features.computer_use=false','features.plugins=false']) assert.ok(a.includes(flag), flag);
  assert.equal(option('--sandbox'),'read-only');
  if(prompt === 'resume test') { assert.ok(a.includes('resume')); assert.ok(a.includes(id)); }
  send({type:'thread.started',thread_id:id});
  if(prompt === 'hang') await new Promise(resolve=>setTimeout(resolve,20_000));
  if(prompt === 'turnFail') { send({type:'turn.failed',error:{message:'NETWORK_PRIVATE_FIXTURE: fail'}}); process.exit(0); }
  send({type:'item.completed',item:{type:'reasoning',text:'NETWORK_PRIVATE_FIXTURE: reasoning'}});
  send({type:'item.completed',item:{type:'agent_message',phase:'commentary',text:'NETWORK_PRIVATE_FIXTURE: commentary'}});
  send({type:'item.started',item:{type:'mcp_tool_call',tool:'NETWORK_PRIVATE_FIXTURE',arguments:'NETWORK_PRIVATE_FIXTURE'}});
  send({type:'item.completed',item:{type:'agent_message',phase:'final_answer',text:'visible <think>NETWORK_PRIVATE_FIXTURE</think>text'}});
  if(prompt!=='incomplete') send({type:'turn.completed',usage:{input_tokens:3,output_tokens:4}});
} else {
  for(const flag of ['--bare','--strict-mcp-config','--print','--verbose']) assert.ok(a.includes(flag));
  assert.equal(option('--permission-mode'),'dontAsk');
  assert.equal(option('--tools'),'');
  assert.equal(option('--setting-sources'),'');
  assert.equal(option('--output-format'),'stream-json');
  if (prompt==='resume test')assert.equal(option('--resume'),id);
  send({type:'system',subtype:'init',session_id:id});
  if(prompt === 'hang') await new Promise(resolve=>setTimeout(resolve,20_000));
  send({type:'assistant',message:{content:[{type:'thinking',text:'NETWORK_PRIVATE_FIXTURE'},{type:'text',text:'visible text'}]}});
  if(prompt!=='incomplete')send({type:'result',subtype:'success',result:'visible text',is_error:false});
}
