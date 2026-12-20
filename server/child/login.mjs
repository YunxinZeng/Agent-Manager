// Interactive only, never called from the service, a task, or an agent.
import {HOME} from '../paths.mjs';
import {getKeeper} from './keeper.mjs';
try{
 const state=await getKeeper(HOME,{interactive:true});
 if(state.sessionId===state.parentSessionId)throw Error('拒绝主桌面');
 await state.check();
}catch{process.exitCode=1}
