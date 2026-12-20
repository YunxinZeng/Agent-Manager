import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposable, readdir, readFile, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, dirname, basename} from 'node:path';
import {existsSync} from 'node:fs';
import {PNG} from 'pngjs';
import {openRoomBrowser} from '../server/room-browser.mjs';

import {hasOfflineBrowser} from '../server/offline-browser.mjs';
const opts={timeout:50000,skip:!hasOfflineBrowser()&&'Requires Playwright Firefox'};
async function room(t){
 const d=await mkdtempDisposable(join(tmpdir(),'am 文稿-'));
 const cwd=await realpath(d.path);
 const lifetime=new AbortController();
 const w=await openRoomBrowser({cwd,signal:lifetime.signal});
 t.after(async()=>{try{await w.close()}finally{await d.remove()}});
 return {cwd,w,lifetime};
}
function checkImage(png){
 const frame=PNG.sync.read(png,{checkCRC:true});
 assert.equal(frame.width,1280);assert.equal(frame.height,720);
 assert(png.length>7000);
}
// Chromium may rasterize the antialiased outer panel corners differently
// after a scroll. Compare all title, body and progress content, pixel by pixel.
function documentPixels(bytes){
 const {width,data}=PNG.sync.read(bytes);
 const slices=[];
 for(let y=135;y<675;y++)slices.push(data.subarray((y*width+69)*4,(y*width+1224)*4));
 return Buffer.concat(slices);
}
test('room editor rejects invalid locations, malformed input and pre-cancelled work',async t=>{
 await assert.rejects(openRoomBrowser({cwd:'relative'}),/绝对路径/);
 await assert.rejects(openRoomBrowser({cwd:process.cwd(),signal:AbortSignal.abort()}),{name:'AbortError'});
 const {cwd,w}=await room(t);
 await assert.rejects(w.write({title:'',body:'hello'}),/标题/);
 await assert.rejects(w.write({title:'test',body:'\0'}),/正文/);
 await assert.rejects(w.write({title:'test',body:'z'.repeat(128001)}),/正文/);
 await assert.rejects(w.write({title:'test',body:'plain',signal:AbortSignal.abort()}),{name:'AbortError'});
 await w.close();await assert.rejects(w.capture(),{name:'AbortError'});
 assert.deepEqual(await readdir(cwd),[]);
});
test('real editor: Unicode/untrusted text stays inert, all stages render, no name collisions',opts,async t=>{
 const {cwd,w}=await room(t);
 const title='../桌面 A：正文验证 & 📍',body='示例\r\n</textarea><script>throw 42</script><img src=https://example.invalid/>\n²\n\t表单';
 const initial=await w.capture();checkImage(initial);
 const stages=[];
 const first=await w.write({title,body,onFrame:async ({step})=>{
   const pnl=await w.capture();checkImage(pnl);
   assert(!pnl.equals(stages.at(-1)?.pnl??initial),step);stages.push({step,pnl});
   if(stages.length===1)await assert.rejects(w.write({title,body:'overlap'}),/正在写入/);
 }});
 assert.equal(stages.length,4);
 assert(first.verified);assert.equal(dirname(first.path),cwd);
 assert.match(basename(first.path),/^稿件-[a-f0-9-]{36}\.txt$/);
 assert.equal(await readFile(first.path,'utf8'),title+'\n\n'+body.replaceAll('\r\n','\n'));
 assert(documentPixels(await w.capture()).equals(documentPixels(stages[3].pnl)),'final working document did not match verified frame');
 const next=await w.write({title,body:'另一个版本'.repeat(200)});
 assert.notEqual(next.path,first.path);assert.equal((await readdir(cwd)).length,2);
 assert.equal(await readFile(first.path,'utf8'),title+'\n\n'+body.replaceAll('\r\n','\n'));
 assert.equal(await readFile(next.path,'utf8'),title+'\n\n'+'另一个版本'.repeat(200));
});
test('real editor: cancelling before save or before returning verification leaves no partial document',opts,async t=>{
 const {cwd,w,lifetime}=await room(t);
 for(const stopAt of [1,2,3,4]){
   const ctrl=new AbortController();let seen=0;
   await assert.rejects(w.write({title:'中止 '+stopAt,body:'停止前的内容',signal:ctrl.signal,
     onFrame:async()=>{if(++seen===stopAt){ctrl.abort();await new Promise(()=>{})}}}),{name:'AbortError'});
   assert.equal(seen,stopAt);assert.deepEqual(await readdir(cwd),[]);
 }
 const ok=await w.write({title:'恢复',body:'取消后独立保存'});
 assert(ok.verified);
 lifetime.abort();await w.close();
 await assert.rejects(w.capture(),{name:'AbortError'});
 assert.equal(await readFile(ok.path,'utf8'),'恢复\n\n取消后独立保存');
});
test('two room browsers operate in parallel; cancelling in one does not affect the other',opts,async t=>{
 const x=await room(t),y=await room(t);
 const cancel=new AbortController();
 const r=await Promise.allSettled([
  x.w.write({title:'同名文稿',body:'A',signal:cancel.signal,onFrame:()=>cancel.abort()}),
  y.w.write({title:'同名文稿',body:'B'})
 ]);
 assert.equal(r[0].reason?.name,'AbortError');
 assert.equal(r[1].status,'fulfilled');
 assert(r[1].value.verified);assert.equal(dirname(r[1].value.path),y.cwd);
 assert.equal(await readFile(r[1].value.path,'utf8'),'同名文稿\n\nB');
 assert.deepEqual(await readdir(x.cwd),[]);
 const [left,right]=await Promise.all([x.w.capture(),y.w.capture()]);
 checkImage(left);checkImage(right);assert(!left.equals(right));
});

test('real document: scrolling through long content never changes the stored text',opts,async t=>{
 const {cwd,w}=await room(t);
 const title='只读查看',body=Array.from({length:2500},(_,i)=>'第 '+(i+1)+' 行 · 长文核对和滚动预览。\n').join('');
 assert(!w.isAlive());
 const {path}=await w.write({title,body});
 assert(w.isAlive());
 const top=await w.capture(),bottom=await w.capture({scrollRatio:1}),middle=await w.capture({scrollRatio:0.5});
 for(const frame of [top,bottom,middle])checkImage(frame);
 assert(!documentPixels(top).equals(documentPixels(bottom)));
 assert(!documentPixels(bottom).equals(documentPixels(middle)));
 assert(documentPixels(await w.capture({scrollRatio:0})).equals(documentPixels(top)),'scrolling to the start did not restore the first view');
 for(const ratio of ['1',-0.1,1.01,Infinity,NaN])
  await assert.rejects(w.capture({scrollRatio:ratio}),/滚动位置/);
 assert.equal(await readFile(path,'utf8'),title+'\n\n'+body);
 assert.equal(dirname(path),cwd);
 await w.close();
 assert(!w.isAlive());
});

