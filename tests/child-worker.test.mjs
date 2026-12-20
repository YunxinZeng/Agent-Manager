// Deliberately negative desktop checks. Never start an RDP connection or send UI input.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposable,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {createServer} from 'node:net';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import koffi from 'koffi';

const execute=promisify(execFile);
const skip=process.platform!=='win32'||process.arch!=='x64';
const source=fileURLToPath(new URL('../server/child/ChildWorker.cs',import.meta.url));

test('Windows full desktop: screen worker rejects a main-session launch, forged ids and malformed channel before pipe admission',{skip,timeout:25000},async t=>{
  const root=await mkdtempDisposable(join(tmpdir(),'AM child safety '));
  const channel='am-win-'+randomBytes(24).toString('hex'),nonce=randomBytes(32).toString('hex');
  const connections=[];
  const pipe=createServer(client=>{connections.push(true);client.destroy()});
  t.after(async()=>{pipe.close();await root.remove()});
  pipe.listen('\\\\.\\pipe\\'+channel);await once(pipe,'listening');
  const k=koffi.load('kernel32.dll');
  const pidToSession=k.func('int __stdcall ProcessIdToSessionId(uint32_t,void *)');
  const consoleSession=k.func('uint32_t __stdcall WTSGetActiveConsoleSessionId()');
  const id=Buffer.alloc(4);assert(pidToSession(process.pid,id));
  const owner=String(id.readUInt32LE());
  const other=String(id.readUInt32LE()===100?101:100);
  const exe=join(root.path,'ChildWorker.exe');
  await execute(join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),[
    '/nologo','/optimize+','/platform:x64','/target:winexe','/codepage:65001','/r:System.Drawing.dll',
    '/r:System.Web.Extensions.dll','/out:'+exe,source
  ],{cwd:root.path,windowsHide:true,timeout:12000});
  async function reject(args,code){
    await assert.rejects(execute(exe,args,{cwd:root.path,windowsHide:true,timeout:2200}),error=>
      error.code===code&&!error.killed&&error.stdout===''&&error.stderr==='');
    assert.equal(connections.length,0);
  }
  await reject([],10);
  await reject([channel,other,owner,'not-a-nonce'],11);
  await reject(['unexpected-name',other,owner,nonce],11);
  await reject([channel,'0',owner,nonce],12);
  await reject([channel,owner,owner,nonce],12);
  await reject([channel,other,owner,nonce],12);
  await reject([channel,String(consoleSession()),other,nonce],12);
});

test('Windows worker: paired editor fields and fixed application process names are enforced offline',{skip,timeout:25000},async t=>{
  // Run only pure argument validators from the compiled worker. This alternate
  // test entry point has no connection to the actual session, windows or input.
  const tmp=await mkdtempDisposable(join(tmpdir(),'AM text policy '));
  t.after(()=>tmp.remove());
  const harness=join(tmp.path,'PolicyCheck.cs'),exe=join(tmp.path,'PolicyCheck.exe');
  await writeFile(harness,`
using System;
using System.Collections.Generic;
using System.Reflection;
using Q=System.Collections.Generic.Dictionary<string,object>;
class PolicyCheck {
    static object Check(string name,object q) {
        return typeof(ChildWorker).GetMethod(name, BindingFlags.NonPublic|BindingFlags.Static).Invoke(null,new[]{q});
    }
    static int Main() {
        if(Check("ExpectedEditor",new Q())!=null)return 1;
        var good=Check("ExpectedEditor",new Q{{"expectedEditor","1234"},{"expectedPid",42}});
        if((IntPtr)good.GetType().GetField("editor").GetValue(good)!=(IntPtr)1234||
           (uint)good.GetType().GetField("pid").GetValue(good)!=42)return 2;
        foreach(var q in new[]{
            new Q{{"expectedEditor","1234"}},new Q{{"expectedPid",42}},
            new Q{{"expectedEditor","0"},{"expectedPid",42}},new Q{{"expectedEditor",1234},{"expectedPid",42}},
            new Q{{"expectedEditor","1234"},{"expectedPid","42"}},new Q{{"expectedEditor","1234"},{"expectedPid",0}}
        }){
            try{Check("ExpectedEditor",q);return 3;}
            catch(TargetInvocationException e){if(e.InnerException.GetType().Name!="Deny")return 4;}
        }
        foreach(var alias in new[]{"calc","calculator","paint","mspaint","notepad"}){
            var names=(string[])Check("InstanceNames",alias);
            string expected=alias=="notepad"?"notepad":alias.StartsWith("calc")?"calc,Calculator,CalculatorApp":"mspaint,paint";
            if(String.Join(",",names)!=expected)return 5;
        }
        return 0;
    }
}`);
  const options={cwd:tmp.path,windowsHide:true,timeout:12000};
  await execute(join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),[
    '/nologo','/platform:x64','/target:exe','/main:PolicyCheck','/codepage:65001','/r:System.Drawing.dll',
    '/r:System.Web.Extensions.dll','/out:'+exe,source,harness
  ],options);
  await execute(exe,[],options);
});

