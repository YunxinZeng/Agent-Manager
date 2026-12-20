// Negative-only checks. Do not request RDP, credentials or a real model.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';

const run=promisify(execFile);
const file=fileURLToPath(new URL('../server/child/model-worker.mjs',import.meta.url));
const skip=process.platform!=='win32'||process.arch!=='x64';
test('Windows model worker rejects invalid arguments and wrong or console session before opening IPC',{skip,timeout:15000},async t=>{
  const {sessionOf}=await import('../server/child/placement.mjs');
  const {default:koffi}=await import('koffi');
  const current=sessionOf(process.pid);
  const consoleId=koffi.load('kernel32.dll').func('uint32_t __stdcall WTSGetActiveConsoleSessionId()')();
  const owner=current||1,other=owner===1?2:1;
  const pipe='am-win-'+randomBytes(24).toString('hex');
  const nonce=randomBytes(32).toString('hex');
  let admitted=false;
  const server=createServer(socket=>{admitted=true;socket.destroy()});
  t.after(()=>server.close());
  server.listen('\\\\.\\pipe\\'+pipe);
  await once(server,'listening');
  async function rejected(args,code){
    await assert.rejects(run(process.execPath,[file,...args.map(String)],{windowsHide:true,timeout:2300}),
      e=>e.code===code&&e.stdout===''&&e.stderr==='');
    assert.equal(admitted,false);
  }
  await rejected([pipe,other,owner,'bad'],2);
  await rejected(['am-win-unexpected',other,owner,nonce],2);
  await rejected([pipe,0,owner,nonce],2);
  await rejected([pipe,owner,owner,nonce],2);
  await rejected([pipe,other,owner,nonce],3);
  if(consoleId>0&&consoleId<0xffffffff)await rejected([pipe,consoleId,consoleId===1?2:1,nonce],3);
});
