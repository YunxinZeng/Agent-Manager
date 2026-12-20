// Run on an interactive Windows x64 machine. No model, provider calls, or
// synthetic host input. The passive sampler retains counts only.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempDisposable,mkdtemp,stat} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {PNG} from 'pngjs';
import {createRoomHost,verifyWorkerDesktop} from '../server/room-host.mjs';
import {startRoomSession} from '../server/room-session.mjs';
import {createRequire} from 'node:module';

const skip=(process.platform!=='win32'||process.arch!=='x64') && 'Windows x64 required';
import {hasOfflineBrowser} from '../server/offline-browser.mjs';

async function parent(t) {
  const tmp=await mkdtempDisposable(join(tmpdir(),'agent-manager 桌面验证-'));
  t.after(()=>tmp.remove());return tmp.path;
}
async function room(parent,id=randomUUID()) {
  return {id,name:'预留桌面 · '+id.substring(0,8),cwd:await mkdtemp(join(parent,'workspace ')),home:parent};
}
function inspect() {
  const user=createRequire(import.meta.url)('koffi').load('user32.dll');
  const open=user.func('void * __stdcall OpenDesktopW(str16,uint32_t,int,uint32_t)');
  const close=user.func('int __stdcall CloseDesktop(void *)');
  const active=user.func('void * __stdcall GetForegroundWindow()');
  const point=user.func('int __stdcall GetCursorPos(void *)');
  const clip=user.func('uint32_t __stdcall GetClipboardSequenceNumber()');
  function sample() {
    const b=Buffer.alloc(8),ok=point(b);
    return [active(),ok?b.readBigInt64LE():null,clip()];
  }
  return {
    exists(name) {
      assert.match(name,/^AM_[0-9a-f]{32}_[0-9a-f]{32}$/);
      const h=open(name,0,0,1);
      if(!h)return false;
      assert(close(h));return true
    },
    observe(){
      let last=sample(),changes=[0,0,0],samples=0,missing=0;
      const timer=setInterval(()=>{
        const next=sample();
        if(next[0]==null||next[1]==null)missing++;
        for(let i=0;i<3;++i)changes[i]+=Number(next[i]!==last[i]);
        samples++;last=next
      },5);
      timer.unref();
      return ()=>{clearInterval(timer);return {samples,foreground:changes[0],cursor:changes[1],clipboardSequence:changes[2],missing}}
    },
    async gone(h) {
      for(let i=0;i<80&&this.exists(h.desktopName);++i)await delay(50);
      assert(!this.exists(h.desktopName),'owned desktop handle remained open');
      for (const pid of [h.pid,h.workerPid,h.browserPid].filter(Boolean)) {
        assert.throws(()=>process.kill(pid,0),e=>e?.code==='ESRCH');
      }
    }
  };
}
function frame(bytes) {
  const png=PNG.sync.read(bytes,{checkCRC:true});
  assert.deepEqual([png.width,png.height],[1280,720]);
  // Check actual rendered content, not only byte length.
  const sampled=new Set();
  for(let i=0;i<png.data.length;i+=16*4)sampled.add(png.data.readUInt32BE(i));
  assert(sampled.size>32,'empty image')
}

test('Empty desktop survives preview/assignment, document paging, release and logical-ID reuse',{skip,timeout:36000},async t=>{
  const root=await parent(t),probe=inspect(),cfg=await room(root);
  const a=await createRoomHost(cfg);
  try{
    assert(a.pid>0);assert.equal(a.workerPid,0);assert(probe.exists(a.desktopName));
    assert.throws(()=>verifyWorkerDesktop(a.desktopName),/阻止操作/);
    const blank=await a.capture();frame(blank);
    const first=a.capture();
    const update=a.update({agent:'Codex',title:'文稿 A',status:'正在核对',body:'第一行\n保留全部中文\nWork item 735'});
    const second=a.capture();
    await update;
    assert.deepEqual(await first,blank);
    const active=await second;frame(active);assert(!active.equals(blank));
    await delay(100);assert.deepEqual(await a.capture(),active);
    await a.update({mode:'document',page:0,body:Array.from({length:90},(_,i)=>'第 '+i+' 行').join('\n')});
    const one=await a.capture();assert.match(a.pageLabel,/^1 \/ \d+$/);
    await a.update({page:1});const two=await a.capture();assert.match(a.pageLabel,/^2 \/ /);assert(!two.equals(one));
    // Assigning a new agent must never expose the previous document.
    await a.update({agent:'本地千问'});const reassigned=await a.capture();
    assert.equal(a.pageLabel,'');assert(!reassigned.equals(two));
    await a.update({agent:''});assert.deepEqual(await a.capture(),blank);
  }finally{await Promise.all([a.close(),a.close()])}
  const exit=await a.exited;assert.equal(exit.code,0);await probe.gone(a);
  await assert.rejects(a.capture(),/释放/);
  const b=await createRoomHost(cfg);
  try{assert.notEqual(b.desktopName,a.desktopName)}finally{await b.close()}
  await probe.gone(b);
});
test('Two simultaneously open native desktops have distinct actual worker threads, pictures and ownership',{skip,timeout:36000},async t=>{
  const root=await parent(t),probe=inspect(),stop=probe.observe();
  let a,b;
  try{
    a=await startRoomSession(await room(root));b=await startRoomSession(await room(root));
    for(const r of [a,b]){
      const proof=await r.verify();
      assert.equal(proof.pid,r.workerPid);
      assert.equal(proof.station.toLowerCase(),'winsta0');
      assert.equal(proof.desktopName,r.desktopName);
      assert(proof.inputIsDifferent&&probe.exists(proof.desktopName));assert.equal(r.uiRestrictions,0xde)
    }
    assert.equal(new Set([a.pid,a.workerPid,b.pid,b.workerPid]).size,4);
    assert.notEqual(a.desktopName,b.desktopName);
    await a.update({agent:'Codex',title:'操作 A',body:'第一个独立桌面'});
    await b.update({agent:'Ollama',title:'操作 B',body:'第二个独立桌面'});
    const [fa,fb]=await Promise.all([a.capture(),b.capture()]);frame(fa);frame(fb);
    assert(!fa.equals(fb));await a.close();await probe.gone(a);
    assert(probe.exists(b.desktopName));assert.deepEqual(await b.capture(),fb);assert.equal((await b.verify()).pid,b.workerPid)
  }finally{
    if(a)await a.close();if(b)await b.close();
    t.diagnostic('Passive samples (unattributed): '+JSON.stringify(stop()))
  }
  await probe.gone(b)
});
test('Real hidden desktop launches a sandboxed headless document worker; both jobs exit on close',{skip:skip||(!hasOfflineBrowser()&&'Requires Playwright Firefox'),timeout:54000},async t=>{
  const root=await parent(t),probe=inspect(),r=await startRoomSession(await room(root));
  try{
    assert.equal(r.browserPid,undefined);
    const events=[];
    const result=await r.write('文本核验','手动创建后再执行独立任务。\n本地验证 B-942',{signal:t.signal,onEvent:ev=>events.push(ev)});
    assert.equal(result.verified,true);
    const owned=events.find(ev=>ev.type==='isolation')?.proof;
    assert.equal(owned.desktopName,r.desktopName);assert.equal(owned.pid,r.browserPid);assert.notEqual(r.browserPid,r.workerPid);
    assert(owned.inputIsDifferent);
    const shown=await r.capture(true);assert(shown.length>5000);PNG.sync.read(shown,{checkCRC:true});
    assert.equal((await r.verify()).pid,r.workerPid)
  }finally{await r.close()}
  await probe.gone(r)
});
test('Reject forged worker paths; cancellation leaves no accessible desktop',{skip,timeout:18000},async t=>{
  const root=await parent(t),cfg=await room(root),probe=inspect();
  await assert.rejects(createRoomHost({...cfg,workerPath:process.execPath}),/内置/);
  await assert.rejects(createRoomHost({...cfg,id:'Default'}),/标识/);
  const ctrl=new AbortController();
  const host=await createRoomHost({...cfg,signal:ctrl.signal});
  try{
    assert(probe.exists(host.desktopName));
    await assert.rejects(host.startBrowserWorker({workerPath:process.execPath,workerArgs:[]}),/非法/);
    ctrl.abort();await host.exited
  }finally{await host.close()}
  await probe.gone(host)
});

