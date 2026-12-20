// Never creates an RDP session. Calls are limited to the completely disconnected probe.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempDisposable} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {probeChildHost} from '../server/child/host.mjs';

const cwd=fileURLToPath(new URL('../',import.meta.url));
const skip=(process.platform!=='win32'||process.arch!=='x64') && 'Windows x64 required';
test('Child host verifies RDP ActiveX in a hidden and disabled window without connecting',{skip,timeout:40000},async()=>{
 const events=[];
 const info=await probeChildHost({cwd,onEvent:e=>events.push(e.type)});
 assert.deepEqual(events,['probe']);
 assert.equal(info.connected,0);
 assert(Number.isInteger(info.parentSessionId));
 assert.equal(typeof info.enabled,'boolean');
 assert.equal(typeof info.occupied,'boolean');
 for(const k of ['hidden','inputBlocked','childMode','pointerSuppressed'])assert.equal(info[k],true,k);
 for(const k of ['credentialPrompt','credentialSaving','grabFocus','clipboard','driveRedirection','audio'])assert.equal(info[k],false,k);
 assert.equal(typeof info.stale,'boolean');
 if(info.stale)assert.equal(info.occupied,false);
});
test('Interactive mode only enables Windows-owned sign-in settings, still offline',{skip,timeout:40000},async()=>{
 const info=await probeChildHost({cwd,interactive:true});
 assert.equal(info.connected,0);
 for(const k of ['credentialPrompt','hidden','inputBlocked','pointerSuppressed','childMode'])assert.equal(info[k],true,k);
 for(const k of ['credentialSaving','grabFocus','clipboard','driveRedirection','audio'])assert.equal(info[k],false,k);
});
test('native login owner: taskbar, hidden viewer, covered, raise and hide on an isolated Win32 desktop',{skip,timeout:25000},async t=>{
 const dir=await mkdtempDisposable(join(tmpdir(),'am-login-ui-'));
 t.after(async()=>dir.remove());
 const exe=join(dir.path,'probe.exe'),cmd=promisify(execFile);
 const opts={cwd,windowsHide:true,timeout:10000};
 await cmd(join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),[
  '/nologo','/codepage:65001','/target:exe','/platform:x64','/out:'+exe,'/r:System.Drawing.dll',
  '/r:System.Windows.Forms.dll',join(cwd,'tests/LoginOwnerProbe.cs'),join(cwd,'server/child/ChildHostControl.cs'),join(cwd,'server/child/LoginWindow.cs')],opts);
 const {stdout}=await cmd(exe,[],opts);
 assert.match(stdout,/restore and park verified/)
});
test('Child host rejects non-local parameters and pre-cancelled probes',{skip},async()=>{
 for(const params of [{width:0},{height:0},{width:1280.5},{width:'1920'},{height:8192},{cwd:'..'},{interactive:'false'},{interactive:1}]){
  await assert.rejects(probeChildHost({cwd,...params}),/无效/);
 }
 await assert.rejects(probeChildHost({cwd,signal:AbortSignal.abort()}),e=>e.name==='AbortError');
});
