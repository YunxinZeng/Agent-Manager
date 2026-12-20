import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtempDisposable, readdir, readFile, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, dirname, basename} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {PNG} from 'pngjs';
import {runDesktop} from '../server/desktop.mjs';

const windows = process.platform==='win32' && process.arch==='x64';
import {hasOfflineBrowser} from '../server/offline-browser.mjs';
const shellInstalled=hasOfflineBrowser();
async function isolated(t) {
  const dir=await mkdtempDisposable(join(tmpdir(),'agent-manager-表单 test-'));
  t.after(()=>dir.remove());
  return realpath(dir.path);
}

test('desktop service rejects arbitrary targets, invalid cwd and pre-cancelled runs', async t=>{
  const cwd=await isolated(t);
  await assert.rejects(runDesktop({mode:'notepad.exe',cwd}),/只支持/);
  await assert.rejects(runDesktop({mode:'browser',cwd:'./'}),/绝对路径/);
  await assert.rejects(runDesktop({mode:'win32',cwd,signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.deepEqual(await readdir(cwd),[]);
});

for(const mode of ['win32','browser']){
  const win=mode==='win32';
  const skip=win?(!windows && 'Requires Windows x64'):(!shellInstalled && 'Requires Playwright Firefox');
  const total=win?50:20;
  test(`${mode}: stream newly rendered PNGs and confirm the complete fixture`,{skip,timeout:60000},async t=>{
    const cwd=await isolated(t);
    const frames=[];
    const result=await runDesktop({mode,cwd,signal:t.signal,onEvent:async e=>{
      if(e.type!=='frame')return;
      assert.equal(dirname(dirname(e.path)),cwd);
      assert.equal(e.total,total);
      assert(e.current>(frames.at(-1)?.current??-1));
      const frame=PNG.sync.read(await readFile(e.path));
      assert.equal(frame.width,win?580:560);
      assert.equal(frame.height,268);
      frames.push(e);
    }});
    assert.equal(result.verified,true);
    assert(frames.length>=2);
    assert.equal(frames.at(-1).current,total);
    const first=await readFile(frames[0].path),last=await readFile(frames.at(-1).path);
    assert(!first.equals(last),'frame content did not update');
    const root=dirname(frames.at(-1).path);
    assert(basename(root).startsWith(mode+'-'));
    assert.deepEqual((await readdir(root)).filter(x=>x.endsWith('.exe')),[]);
    if(win){
      const log=await readFile(join(root,'results.txt'),'utf8');
      assert.match(log,/different_desktop=True different_pid=True/);
      assert.match(log,/submitted_verified=50/);
      assert.match(log,/fixture_exit=0/);
      assert.match(log,/closed=True/);
    }else{
      const log=JSON.parse(await readFile(join(root,'result.json'),'utf8'));
      assert(log.headless && log.offline);
      assert.deepEqual(log.entries,Array.from({length:total},(_,i)=>'TASK-A-'+String(i+1).padStart(3,'0')));
      assert.equal(log.last,'TASK-A-020');
    }
  });

  test(`${mode}: cancel after the first image without publishing success`,{skip,timeout:60000},async t=>{
    const cwd=await isolated(t);
    const ctrl=new AbortController();
    const frames=[];
    await assert.rejects(runDesktop({mode,cwd,signal:AbortSignal.any([t.signal,ctrl.signal]),onEvent:e=>{
      if(e.type==='frame'){frames.push(e);ctrl.abort()}
    }}),{name:'AbortError'});
    assert.equal(frames.length,1);
    const root=dirname(frames[0].path),initial=await readdir(root);
    await delay(600);
    assert.deepEqual(await readdir(root),initial,'worker continued writing after cancellation');
    assert(initial.every(file=>file.endsWith('.png')),'unexpected success log or executable left after cancellation');
  });
}
