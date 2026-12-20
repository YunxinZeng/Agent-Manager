import test from 'node:test';
import assert from 'node:assert/strict';
import {logonWarning,localLogonState} from '../server/child/account-state.mjs';
import {showLogin} from '../server/child/keeper.mjs';
test('account guard reports only the current status and does not retry credentials',async()=>{
 assert.match(logonWarning({locked:true,duration:600}),/10 分钟/);
 assert.match(logonWarning({locked:true,duration:null}),/锁定/);
 assert.equal(logonWarning({known:true,locked:false,disabled:false}),'');
 assert.match(logonWarning({disabled:true}),/停用/);
 assert.deepEqual(Object.keys(localLogonState()).filter(k=>!['known','locked','disabled','duration'].includes(k)),[]);
 await assert.rejects(showLogin('absent'),/没有正在等待/)
});
