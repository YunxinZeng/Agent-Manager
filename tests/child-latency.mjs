// Headless panel -> authenticated Fastify -> real ownership/route checks ->
// synthetic changing display -> decoded pixel inside the panel. This measures
// the panel, not Windows session logon, screen capture or RDP transport.
import {offlineBrowser} from '../server/offline-browser.mjs';
import {mkdtempDisposable,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {service} from '../server/http.mjs';
import assert from 'node:assert/strict';
const browser=await offlineBrowser();
const dist=a=>{
 const s=a.slice().sort((x,y)=>x-y);
 return {samples:s.length,median:s[Math.floor(s.length/2)],p95:s[Math.floor(s.length*.95)],max:s.at(-1)}
};
async function run(file){
 const html=await readFile(file,'utf8');
 const tmp=await mkdtempDisposable(join(tmpdir(),'am-perf-'));
 const engine=await service({html,home:tmp.path});
 const page=await browser.newPage({viewport:{width:1460,height:1010}});
 try{
  const frames=await page.evaluate(()=>{
    const c=document.createElement('canvas');c.width=1600;c.height=900;
    const g=c.getContext('2d');
    return ['#0022dd','#ee1122'].map(color=>{
      g.fillStyle=color;g.fillRect(0,0,1600,900);
      return [c.toDataURL('image/png'),c.toDataURL('image/jpeg')].map(x=>x.split(',')[1])
    })
  });
  const images=frames.map(pair=>pair.map(x=>Buffer.from(x,'base64')));
  let active=0,clicks=0;
  const mgr=engine.mgr;
  mgr.rooms.openWindows=async()=>({
    desktopName:'test only',workerPid:42,exited:new Promise(()=>{}),
    verify:async()=>({pid:42,inputIsDifferent:true,desktopName:'test only'}),
    close:async()=>{},update:async()=>{},
    capture:async()=>images[active][0],quickFrame:async()=>images[active][1],
    input:async(op,x)=>{assert.equal(op,'click');assert.equal(x.count,1);clicks++;active=1-active;return {ok:true}}
  });
  const r=await mgr.rooms.create({mode:'windows',name:'交互测试'});
  await page.goto(engine.origin+'/#'+engine.info.uiToken);
  await page.locator('[data-a="roomView"][data-v="'+r.id+'"]').first().click();
  const image=page.locator('dialog .roomBig img');
  await image.waitFor({state:'visible'});
  await page.locator('dialog [data-a=windowsControl]').click();
  await page.locator('#windowsEntry').waitFor();
  await delay(250);
  const observed=await page.evaluate(async()=>{
    const img=document.querySelector('dialog .roomBig img');
    const c=document.createElement('canvas');c.width=1;c.height=1;
    const g=c.getContext('2d',{willReadFrequently:true});
    const sample=()=>{
      if(!img.naturalWidth||!img.complete)return -1;
      g.drawImage(img,0,0,1,1);
      const a=g.getImageData(0,0,1,1).data;
      return a[0]>a[2]?1:0
    };
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const next=()=>new Promise(r=>requestAnimationFrame(r));
    const sent=[],render=[],f=window.fetch.bind(window);
    let start;
    window.fetch=(url,options)=>{
      if(String(url).endsWith('/input'))sent.push(Math.round(performance.now()-start));
      return f(url,options)
    };
    for(let i=0;i<14;i++){
      await sleep(120);
      const el=document.querySelector('dialog .roomBig'),b=el.getBoundingClientRect();
      start=performance.now();
      el.dispatchEvent(new MouseEvent('click',{detail:1,bubbles:true,clientX:b.left+b.width/2,clientY:b.top+b.height/2}));
      for(;;){
        await next();
        if(sample()===(i+1)%2)break;
        if(performance.now()-start>2400)throw Error('no updated pixel');
      }
      render.push(Math.round(performance.now()-start))
    }
    return {sent,render}
  });
  assert.equal(clicks,14);
  return {dispatchMs:dist(observed.sent),pixelMs:dist(observed.render),samples:observed}
 }finally{await page.close();await engine.app.close();await tmp.remove()}
}
try{
 const report={date:new Date(),scope:'Headless browser + local HTTP + simulated changing frames. Windows capture and input excluded.'};
 if(process.argv[2])report.before=await run(process.argv[2]);
 report.after=await run('前端/live.html');
 console.log(JSON.stringify(report));
 await writeFile(join(tmpdir(),'am-panel-latency.json'),JSON.stringify(report,null,2))
}finally{await browser.close()}
