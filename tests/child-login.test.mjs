import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {mkdtempDisposable} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {listenForLogin,showLogin,cancelLogin} from '../server/child/keeper.mjs';
import {service} from '../server/http.mjs';

test('login relay waits for native visibility, handles covered, deduplicates clicks and restricts cancellation',async t=>{
 const home='prompt-test',events=[],commands=[];
 const child={stdin:new PassThrough(),stdout:new PassThrough(),exitCode:null};
 child.stdin.on('data',b=>commands.push(b.toString().trim()));
 const notify=m=>child.stdout.write(JSON.stringify(m)+'\n');
 const finish=listenForLogin(home,child,v=>events.push(v));
 t.after(finish);
 assert.throws(()=>cancelLogin(home),/等待/);
 await assert.rejects(showLogin(home),/尚未创建/);
 notify({type:'prompt',state:'covered'});
 const a=showLogin(home),b=showLogin(home);
 assert.deepEqual(commands,['show-login']);
 notify({type:'prompt',state:'covered',reply:true});
 await Promise.all([a,b].map(p=>assert.rejects(p,/仍被遮挡/)));
 const c=showLogin(home);
 notify({type:'prompt',state:'foreground',reply:true});
 assert.deepEqual(await c,{ok:true,state:'foreground'});
 assert.deepEqual(events,['covered','covered','foreground']);
 assert.deepEqual(cancelLogin(home),{ok:true,cancelling:true});
 assert.throws(()=>cancelLogin(home),/等待/);
 notify({type:'connected'});
 assert.throws(()=>cancelLogin(home),/等待/);
 assert.deepEqual(commands,['show-login','show-login','cancel-login']);
 finish();await assert.rejects(showLogin(home),/没有正在等待/)
});

test('an authenticated shortcut can request exactly one connection, MCP cannot open, focus or cancel',async t=>{
 const tmp=await mkdtempDisposable(join(tmpdir(),'am-login-http-'));
 const api=await service({home:tmp.path,html:'panel'});
 t.after(async()=>{await api.app.close();await tmp.remove()});
 let requests=0;
 api.mgr.rooms.connectWindows=async body=>{requests++;assert.deepEqual(body,{});return {mode:'windows'}};
 const post=async (action,body={},auth=api.info.uiToken)=>{
   const res=await fetch(api.origin+'/api/windows/'+action,{method:'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify(body)});
   return [res.status,await res.json()]
 };
 for(const op of ['ticket','launch','open','cancel','show-login']){
   assert.equal((await post(op,{},api.info.mcpToken))[0],403);
   assert.equal((await post(op,{},'bad'))[0],401)
 }
 assert.equal((await post('cancel'))[0],400);
 assert.equal((await post('show-login'))[0],400);
 const [status,body]=await post('ticket');assert.equal(status,200);
 assert.equal(requests,0);
 assert.equal((await post('launch',{ticket:'fake'}))[0],400);
 assert.equal((await post('launch',body))[0],200);
 assert.equal((await post('launch',body))[0],400);
 assert.equal(requests,1)
});
