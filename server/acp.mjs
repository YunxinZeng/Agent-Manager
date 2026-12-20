/**
 * Managed stdio client for ACP v1. The registry supplies the executable and
 * constant arguments, never the model/prompt. This is not an OS sandbox.
 * Only resume sessions owned by this job, in their original working directory.
 */
import { spawn } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
// v1 including the optional session/options method. Only use that method if
// explicitly advertised, to discover models without creating a conversation.
import { client, methods, ndJsonStream, PROTOCOL_VERSION, RequestError } from '@agentclientprotocol/sdk/unstable';

const session = methods.agent.session;
const probeLimit = 30_000, discoveryLimit = 90_000, turnLimit = 600_000;
const maxText = 1_048_576;
const toolKinds = new Map(Object.entries({
  read:'读取', edit:'编辑', delete:'删除', move:'移动', search:'搜索',
  execute:'执行命令', think:'分析', fetch:'获取资料', switch_mode:'切换模式'
}));
const safeId = value => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value);
const sensitive = /(?:\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|eyJ[A-Za-z0-9_-]+\.)[A-Za-z0-9_.-]+|\b(?:bearer\s+|(?:api[-_]?key|password|access[-_]?token|refresh[-_]?token|secret|authorization)["']?\s*[:=]\s*["']?(?:bearer\s+)?)[^\s"']+)/ig;
const clean = text => text.replace(sensitive, '[已隐藏]');
export { clean as redactCredentials };

// Standard ACP thought messages never enter this path. Some models put
// private analysis tags in ordinary text, split across arbitrary chunks.
export function createTextFilter(write) {
  let pending = '', tail = '', depth = 0;
  return {
    push(delta) {
      if (typeof delta !== 'string' || !delta) return;
      const input = tail + delta;
      let start = 0, chunk = '';
      for (const match of input.matchAll(/<(\/?)(?:think|thinking|analysis|reasoning)(?:\s[^>]*)?>/gi)) {
        if (!depth) chunk += input.slice(start, match.index);
        depth = Math.max(0, depth + (match[1] ? -1 : 1));
        start = match.index + match[0].length;
      }
      const remaining = input.slice(start);
      const pos = remaining.lastIndexOf('<');
      const suffix = pos < 0 ? '' : remaining.slice(pos);
      const prefix = suffix.replace(/^<\/?/, '').toLowerCase();
      tail = suffix && !suffix.includes('>') &&
        ['think','thinking','analysis','reasoning'].some(t => t.startsWith(prefix) ||
          (prefix.startsWith(t) && /\s/.test(prefix[t.length]))) ? suffix : '';
      if (!depth) chunk += remaining.slice(0, remaining.length - tail.length);

      // Don't release partial secrets when a credential spans several deltas.
      // Suspect lines are held to newline; ordinary prose streams by token.
      if (!chunk) return;
      const offset = pending.length;
      pending += chunk;
      // pending never contains newlines between calls.
      const index = chunk.lastIndexOf('\n');
      const line = index < 0 ? 0 : offset + index + 1;
      let end = pending.length;
      if (end - line > 8192 || /api[-_]?key|password|secret|token|authorization|bearer|sk-|gh[pousr]_|github_pat_|xox[baprs]-|eyJ/i.test(pending.slice(line))) {
        end = line;
      } else {
        while (end > line && /[\w.~:\/+=-]/.test(pending[end - 1])) end--;
      }
      if (!end) return;
      const text = clean(pending.slice(0, end));
      pending = pending.slice(end);
      write(text);
    },
    end() {
      if (pending || (!depth && tail)) write(clean(pending + (depth ? '' : tail)));
      pending = tail = '';
    }
  };
}
const label = (value, fallback) => safeId(value) ? clean(value.slice(0, 160)) : fallback;
const fail = message => new Error('ACP · ' + message);

// Do not forward the panel's session, browser, MCP, or other providers'
// credentials to every executable. Agents use their own saved sign-in.
function adapterEnvironment() {
  const allowed = /^(APPDATA|LOCALAPPDATA|PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|USERDOMAIN|USERNAME|TMP|TEMP|TMPDIR|LANG|LC_ALL|ProgramFiles(?:\(x86\))?|ProgramData|SystemDrive|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS|HERMES_HOME|XDG_CONFIG_HOME|XDG_DATA_HOME|XDG_CACHE_HOME)$/i;
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key))),
    NO_COLOR:'1', PYTHONUTF8:'1'
  };
}

function describe(init) {
  const caps = init.agentCapabilities || {};
  const sessionCapabilities = {};
  for (const key of ['list','resume','load','fork','close','options']) {
    if (caps.sessionCapabilities?.[key]) sessionCapabilities[key] = {};
  }
  return {
    name: label(init.agentInfo?.name, 'ACP'),
    version: label(init.agentInfo?.version, ''),
    capabilities: {
      text:true, stream:true, cancel:true, readOnly:false, desktop:false, image:false,
      resume:caps.loadSession === true,
      loadSession: caps.loadSession === true,
      promptCapabilities: { image: caps.promptCapabilities?.image === true },
      sessionCapabilities
    }
  };
}

// Keep provider-qualified ids intact. Some agents group models by vendor.
function modelState(reply) {
  const config = Array.isArray(reply?.configOptions) ? reply.configOptions.find(
    c => c?.type === 'select' && (c.category === 'model' || c.id === 'model')
  ) : null;
  const legacy = reply?.models;
  const choices = config ? config.options : legacy?.availableModels;
  const current = config ? config.currentValue : legacy?.currentModelId;
  const list = new Map();
  function add(id, name) {
    if (safeId(id) && clean(id) === id && !list.has(id)) list.set(id, {id, name:label(name, id)});
  }
  if (Array.isArray(choices)) {
    for (const group of choices) {
      for (const item of (Array.isArray(group?.options) ? group.options : [group])) {
        add(item?.value ?? item?.modelId, item?.name);
      }
    }
  }
  add(current, current);
  return { configId:config?.id, current, list };
}

async function selectModel(request, sessionId, model, state) {
  if (!model || state.current === model) return;
  if (!state.list.has(model)) throw fail('目标实例没有列出所选模型，未投递任务');
  // Modern select pickers return the new state. A legacy empty
  // session/set_model acknowledgement alone cannot attest a switch.
  const reply = state.configId
    ? await request(session.setConfigOption, {sessionId, configId:state.configId, value:model})
    : await request('session/set_model', {sessionId, modelId:model});
  if (modelState(reply).current !== model) {
    throw fail('模型切换未得到匹配的回执，未投递任务');
  }
}

// Exit via stdin EOF first. Force only the adapter launched by this invocation
// if it ignores EOF; never select processes by name or kill a shared gateway.
function settlesWithin(promise, ms) {
  let timer;
  return Promise.race([promise.then(()=>true,()=>true),
    new Promise(resolve=>{timer=setTimeout(()=>resolve(false),ms)})]).finally(()=>clearTimeout(timer));
}
async function shutdown(child, closed) {
  child.stdin.end();
  if (await settlesWithin(closed, 1800)) return;
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    if (process.platform === 'win32') {
      const kill = spawn(join(process.env.SystemRoot, 'System32', 'taskkill.exe'),
        ['/T','/F','/PID',String(child.pid)], { windowsHide:true, stdio:'ignore', timeout:1500 });
      await new Promise(resolve=>{ kill.once('error', resolve);kill.once('close', resolve) });
    }
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
  child.stdout.destroy();
  child.stdin.destroy();
  if (!await settlesWithin(closed, 1200)) throw fail('未收到本地适配器退出回执');
}

async function exchange(options, mode) {
  const {command, args=[], cwd, signal, prompt, model, sessionId:previous, onEvent} = options;
  if (typeof command !== 'string' || !isAbsolute(command) || typeof cwd !== 'string' || !isAbsolute(cwd) ||
      (process.platform==='win32' && !/\.exe$/i.test(command)) ||
      !Array.isArray(args) || !args.every(a=>typeof a==='string')) {
    throw fail('需要可信的绝对程序路径、工作目录和固定参数');
  }
  if (mode==='turn') {
    if (options.image) throw fail('此适配器仅转发文本，无法随任务发送图片');
    if (typeof prompt!=='string' || !prompt.trim()) throw fail('任务不能为空');
    if (previous != null && previous !== '' && !safeId(previous)) throw fail('无效的会话标识');
    if (model != null && model !== '' && !safeId(model)) throw fail('无效的模型标识');
  }
  const timeout = options.timeoutMs ?? ({probe:probeLimit,models:discoveryLimit,turn:turnLimit})[mode];
  const deadline = AbortSignal.timeout(timeout);
  const stop = signal ? AbortSignal.any([signal,deadline]) : deadline;
  const stopped = () => new DOMException(
    deadline.aborted ? 'ACP 连接或任务超时' : 'ACP 请求已取消',
    deadline.aborted ? 'TimeoutError' : 'AbortError');
  if (stop.aborted) throw stopped();

  const child = spawn(command,args,{
    cwd,env:adapterEnvironment(),windowsHide:true,shell:false,stdio:['pipe','pipe','ignore']
  });
  const closed = new Promise(resolve=>child.once('close',resolve));
  let conn, currentId, pendingPrompt, phase='启动', text='', received=0, finished=false;
  const fatal = new AbortController();
  const abort = AbortSignal.any([stop,fatal.signal]);
  let breakRun, interruption;
  const interrupted = new Promise((_,reject)=>{
    breakRun=()=>{
      interruption=fatal.signal.reason??stopped();
      reject(interruption);
    };
  });
  abort.addEventListener('abort',breakRun,{once:true});
  child.once('error',()=>fatal.abort(fail('无法启动本地程序，请检查安装与工作目录')));
  child.stdin.on('error',()=>fatal.abort(fail('写入通道已断开')));
  function emit(event) {
    if (!onEvent || finished || abort.aborted) return;
    try {
      const result = onEvent(event);
      if (result?.then) result.catch(()=>fatal.abort(fail('无法记录任务事件')));
    } catch { fatal.abort(fail('无法记录任务事件')) }
  }
  const filter=createTextFilter(chunk=>{
    text+=chunk;
    emit({type:'text',text:chunk});
  });
  function receive({params}) {
    if (!pendingPrompt || params.sessionId!==currentId || abort.aborted || finished) return;
    const update=params.update;
    if (update.sessionUpdate==='agent_message_chunk' && update.content?.type==='text') {
      received+=update.content.text.length;
      if (received>maxText) {
        fatal.abort(fail('输出超过本地接收上限，已请求中止'));
        return;
      }
      filter.push(update.content.text);
    } else if (update.sessionUpdate==='tool_call') {
      emit({type:'tool',text:toolKinds.get(update.kind)||'工具调用'});
    }
  }
  function rejectAccess() { throw RequestError.invalidRequest(undefined,'Client access disabled') }
  function denyPermission({params}) {
    const deny = params.options.find(o=>o.kind==='reject_once');
    if (params.sessionId===currentId) emit({type:'info',text:'已拒绝外部权限请求'});
    return {outcome:deny ? {outcome:'selected',optionId:deny.optionId} : {outcome:'cancelled'}};
  }

  async function execute() {
    const stream = ndJsonStream(Writable.toWeb(child.stdin),Readable.toWeb(child.stdout),{maxMessageBytes:8*1024*1024});
    conn=client({name:'agent-manager'})
      .onRequest(methods.client.session.requestPermission,denyPermission)
      .onRequest(methods.client.fs.readTextFile,rejectAccess)
      .onRequest(methods.client.fs.writeTextFile,rejectAccess)
      .onRequest(methods.client.terminal.create,rejectAccess)
      .onNotification(methods.client.session.update,receive)
      .connect(stream);
    const request=async (method,params)=>{
      if(abort.aborted)throw fatal.signal.reason??stopped();
      try {return await conn.agent.request(method,params)}
      catch(e) {
        if(e?.code===-32000)throw fail('实例要求登录，请在原应用中完成授权');
        if(e?.code===-32002)throw fail('未找到指定会话，禁止改用新会话');
        const code=Number.isInteger(e?.code)?' ('+e.code+')':'';
        throw fail(phase+'失败，连接中断或对方拒绝请求'+code);
      }
    };
    phase='握手';
    const init=await request(methods.agent.initialize,{
      protocolVersion:PROTOCOL_VERSION, clientCapabilities:{},
      clientInfo:{name:'agent-manager',version:'0.2.0'}
    });
    if (init?.protocolVersion!==PROTOCOL_VERSION)throw fail('协议版本不兼容');
    if (mode==='probe') return describe(init);
    if (mode==='models' && init.agentCapabilities?.sessionCapabilities?.options) {
      phase='查询可用模型';
      const state=await request(session.options,{cwd});
      return [...modelState(state).list.values()];
    }
    const restore=mode==='turn'&&Boolean(previous);
    if (restore&&!init.agentCapabilities?.loadSession) throw fail('实例未声明支持加载已有会话');
    phase=restore?'加载会话':'创建会话';
    const params={cwd,mcpServers:[]};
    const state=restore ? await request(session.load,{...params,sessionId:previous}) : await request(session.new,params);
    currentId=restore?previous:state?.sessionId;
    if (!safeId(currentId) || (restore && state.sessionId!=null && state.sessionId!==previous)) throw fail('会话标识无效或不匹配');
    const models=modelState(state);
    if(mode==='models'){
      if(init.agentCapabilities?.sessionCapabilities?.close){
        phase='关闭模型查询会话';
        await request(session.close,{sessionId:currentId});
      }
      return [...models.list.values()];
    }
    phase='指定模型';
    await selectModel(request,currentId,model,models);
    const used=label(model||models.current, '实例默认');
    emit({type:'session',sessionId:currentId,text:(restore?'已续接会话':'已创建会话')+' · '+used});
    phase='任务执行';
    pendingPrompt=request(session.prompt,{sessionId:currentId,prompt:[{type:'text',text:prompt}]});
    const reply=await pendingPrompt;
    pendingPrompt=null;
    filter.end();
    if(!['end_turn','max_tokens','max_turn_requests','refusal','cancelled'].includes(reply?.stopReason))throw fail('未收到明确结束状态');
    return {text,sessionId:currentId,stopReason:reply.stopReason};
  }

  try {
    return await Promise.race([execute(),interrupted]);
  } finally {
    finished=true;
    abort.removeEventListener('abort',breakRun);
    if(abort.aborted && pendingPrompt && conn && !conn.signal.aborted){
      const turn=pendingPrompt;
      await settlesWithin(conn.agent.notify(session.cancel,{sessionId:currentId}),500);
      const settled=await settlesWithin(turn,1200);
      if(interruption) interruption.cancelConfirmed=settled &&
        await turn.then(reply=>reply?.stopReason==='cancelled',()=>false);
    }
    conn?.close();
    await shutdown(child,closed);
  }
}

export const probeACP = options=>exchange(options,'probe');
export const listACPModels = options=>exchange(options,'models');
export const runACP = options=>exchange(options,'turn');

