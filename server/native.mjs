// Agent Manager: prompt-only adapters. Executable paths come from the trusted
// server registry, never from an HTTP request. No secrets or raw CLI diagnostics
// belong in a task event.
import childProcess, { execFile, spawn } from 'node:child_process';
import { readFile, open, readdir, lstat } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { Ollama } from 'ollama';
import { localModelRoot, PrivateOllamaError, withPrivateOllama } from './ollama-local.mjs';

const exec = promisify(execFile);
const OLLAMA = 'http://127.0.0.1:11434';
const MAX_IMAGE = 10 * 1024 * 1024;
const CODEX_WORKER = 'agent-manager:native-codex-v1';
const MAX_TEXT = 2 * 1024 * 1024;
const names = { codex: 'Codex', claude: 'Claude Code', ollama: 'Ollama' };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const modelId = /^[A-Za-z0-9][A-Za-z0-9_.:+/\[\]-]{0,185}$/;

class AdapterError extends Error {}
function fail(s) { throw new AdapterError(s); }
function childEnv(kind) {
  const vars = /^(?:APPDATA|LOCALAPPDATA|PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|USERDOMAIN|USERNAME|TMP|TEMP|TMPDIR|LANG|LC_ALL|ProgramFiles(?:\(x86\))?|ProgramData|SystemDrive|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS)$/i;
  const auth = kind === 'codex' ? ['CODEX_HOME', 'CODEX_API_KEY', 'OPENAI_API_KEY'] : ['ANTHROPIC_API_KEY'];
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => vars.test(key) || auth.includes(key))),
    NO_COLOR: '1', CI: '1', ...(kind === 'claude' ? { DISABLE_AUTOUPDATER: '1' } : {}) };
}

function options(o, probe = false) {
  const { kind, command, args = [], model = '', cwd = process.cwd() } = o;
  if (!Object.hasOwn(names, kind)) fail('未知的 Agent 类型');
  if (kind !== 'ollama') {
    if (!command) fail(names[kind] + ' 未安装或未在 PATH 中找到');
    if (/\.(cmd|bat|ps1)$/i.test(command)) fail('请使用原生可执行文件，或 Node.js 与可信 CLI 入口');
    if (args.length && !(args.length === 1 && /^node(?:\.exe)?$/i.test(path.basename(command))
        && path.isAbsolute(args[0]) && /\.[cm]?js$/i.test(args[0]))) fail('不允许附加未受管的命令行选项');
  }
  if (model && !modelId.test(model)) fail('模型标识不合法');
  if (o.sessionId && !uuid.test(o.sessionId)) fail('会话标识不合法');
  if (o.image && kind !== 'ollama') fail('此连接器不支持图片输入');
  const timeout = AbortSignal.timeout(o.timeoutMs ?? (probe ? 10_000 : 600_000));
  const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
  signal.throwIfAborted();
  return { ...o, args, model: model || '', cwd, signal };
}

function asPublicError(err, o, probe = false) {
  if (o.signal.aborted) throw o.signal.reason;
  if (err instanceof AdapterError || err instanceof PrivateOllamaError) throw err;
  const detail = String(err?.message || '');
  if (err?.code === 'ENOENT') fail('未找到 ' + names[o.kind] + ' 命令或工作目录');
  if (err?.code === 'EACCES' || err?.code === 'EPERM') fail('当前账户无法访问该程序或工作目录');
  if (/unauthorized|not authenticated|authentication|log.?in|api.key|\b401\b/i.test(detail)) fail('请检查 ' + names[o.kind] + ' 登录状态或 API 凭据');
  if (/quota|rate.limit|\b429\b/i.test(detail)) fail('服务端额度不足或请求频率超限');
  if (o.kind === 'ollama') {
    if (/did not receive done/i.test(detail)) fail('Ollama 输出流中断');
    if (probe || /fetch failed|ECONNREFUSED/i.test(detail)) fail('本机 Ollama 未响应，请检查 127.0.0.1:11434 服务');
    if (/memory|VRAM/i.test(detail)) fail('本地模型内存不足，请释放资源或改选较小模型');
    fail('本机 Ollama 推理失败，请检查所选模型和运行状态');
  }
  fail(names[o.kind] + (probe ? ' 版本检测失败' : ' 未正常返回，检查 CLI 版本、授权和模型可用性'));
}

async function cachedModels() {
  const root = process.env.CODEX_HOME || path.join(homedir(), '.codex');
  try {
    const data = JSON.parse(await readFile(path.join(root, 'models_cache.json'), 'utf8'));
    return data.models.filter(m => m.visibility === 'list' && modelId.test(m.slug))
      .map(m => ({ id: m.slug, name: m.display_name || m.slug }));
  } catch { return []; }
}

function localClient(signal, host = OLLAMA) {
  return new Ollama({ host, fetch: (url, init = {}) => {
    const u = new URL(url);
    if (u.origin !== host || !['/api/version', '/api/tags', '/api/show', '/api/chat'].includes(u.pathname))
      fail('仅允许访问本机 Ollama 的模型和对话接口');
    const headers = new Headers(init.headers);
    headers.delete('authorization');
    return fetch(u, { ...init, headers, redirect: 'error',
      signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal });
  } });
}
const remote = item => Boolean(item.remote_model || item.remote_host || item.details?.remote_host
  || /(?:^|[-:/])cloud(?:[:/-]|$)/i.test(item.name || item.model || ''));
async function installedModels(client, withDigest = false) {
  const { models } = await client.list();
  return models.filter(m => !remote(m) && !/embed|bert|bge-m3/i.test((m.details?.family || '') + ' ' + m.name))
    .map(m => ({ id: m.name || m.model, name: m.name || m.model, ...(withDigest ? {digest:m.digest} : {}) }))
    .filter(m => m.id && modelId.test(m.id));
}

// If Ollama is shut down, list candidates by name only. Never read template,
// system, weight or credential blobs. A running daemon must confirm the model
// and its capabilities again before a real task is dispatched.
async function offlineOllamaModels(signal) {
  const dir = localModelRoot();
  const registries = [path.join(dir,'manifests-v2','ollama.com'), path.join(dir,'manifests','registry.ollama.ai')];
  const found = new Map();
  for(const registry of registries) {
    for(const item of await readRegistry(registry, signal)) found.set(item.id,item);
  }
  return [...found.values()];
}
async function readRegistry(registry, signal) {
  const list = async p => (await readdir(p, { withFileTypes: true }).catch(() => []))
    .filter(x => !x.isSymbolicLink() && /^[A-Za-z0-9][A-Za-z0-9_.+-]*$/.test(x.name));
  const found = [];
  for (const namespace of await list(registry)) {
    if (!namespace.isDirectory()) continue;
    const prefix = namespace.name === 'library' ? '' : namespace.name + '/';
    for (const entry of await list(path.join(registry, namespace.name))) {
      if (!entry.isDirectory()) continue;
      const folder = path.join(registry, namespace.name, entry.name);
      for (const tag of await list(folder)) {
        signal.throwIfAborted();
        const id = prefix + entry.name + ':' + tag.name;
        if (!tag.isFile() || !modelId.test(id) || /embed|bert|bge-m3/i.test(id) || remote({ name: id })) continue;
        const filename = path.join(folder, tag.name);
        try {
          const stat = await lstat(filename);
          if (!stat.isFile() || stat.size > 512 * 1024) continue;
          const manifest = JSON.parse(await readFile(filename, { encoding: 'utf8', signal }));
          if (!remote(manifest) && manifest.layers?.some(layer => layer.mediaType === 'application/vnd.ollama.image.model'))
            found.push({ id, name: id });
          if (found.length >= 100) return found;
        } catch { signal.throwIfAborted(); /* Skip corrupt, incomplete and transient files. */ }
      }
    }
  }
  return found;
}

export async function probeNative(input) {
  const o = options(input, true);
  const { command, args, kind, signal, cwd } = o;
  const capabilities = { text: true, stream: true, cancel: true, readOnly: true, desktop: false,
    resume: kind !== 'ollama', image: kind === 'ollama' };
  try {
    if (kind === 'ollama') {
      const client = localClient(signal);
      try {
        const models = await installedModels(client);
        const { version } = await client.version();
        return { name: names[kind], version, capabilities, models };
      } catch (err) {
        signal.throwIfAborted();
        if (!/fetch failed|ECONNREFUSED/i.test(err?.message || '')) throw err;
        return { name: names[kind], version: '', capabilities: { ...capabilities, offline: true },
          models: await offlineOllamaModels(signal) };
      }
    }
    const { stdout } = await exec(command, [...args, '--version'], {
      signal, cwd, env: childEnv(kind), windowsHide: true, maxBuffer: 65536
    });
    const version = stdout.match(/\b\d+\.\d+(?:\.\d+)?[\w.+-]*/)?.[0];
    if (!version) fail(names[kind] + ' 未返回版本号');
    if (kind === 'codex') return { name: names[kind], version, capabilities, models: await cachedModels() };
    return { name: names[kind], version, capabilities: { ...capabilities, apiKeyPresent: !!process.env.ANTHROPIC_API_KEY },
      models: ['opus', 'sonnet', 'haiku'].map(id => ({ id, name: id })) };
  } catch (err) { asPublicError(err, o, true); }
}

async function imageBytes(file, signal) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || /^[\\/]{2}/.test(file)) fail('只接受本地图片的绝对路径');
  const handle = await open(file, 'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size < 12 || stats.size > MAX_IMAGE) fail('图片须为不超过 10 MiB 的普通文件');
    const buf = await handle.readFile({ signal });
    if (buf.length !== stats.size) fail('图片在读取时被修改');
    if (buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ||
        buf.subarray(0, 3).toString('hex') === 'ffd8ff' ||
        (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP')) return buf;
    fail('图片内容不是 PNG、JPEG 或 WebP');
  } finally { await handle.close(); }
}

async function runOllama(o) {
  if (o.sessionId) fail('Ollama 单次任务没有可恢复的会话');
  if (!o.model) fail('请明确选择已安装的本地模型');
  const client = localClient(o.signal);
  if (o.privateOllama !== true) return chatLocal(o, client);
  let match;
  try {
    const list = await installedModels(client, true);
    match = list.find(m => m.id === o.model);
    if (match && remote(await client.show({model:o.model}))) fail('专用实例拒绝云端模型');
  } catch (err) {
    o.signal.throwIfAborted();
    if (err?.cause?.code !== 'ECONNREFUSED' && err?.code !== 'ECONNREFUSED') throw err;
    match = (await offlineOllamaModels(o.signal)).find(m => m.id === o.model);
  }
  if (!match) fail('未在本机找到所选模型，专用模式不会下载或替换模型');
  o.emit({ type:'info', text:'正在启动本机专用 Ollama · f16 缓存' });
  return withPrivateOllama(o, async (host, signal) => {
    const isolated = localClient(signal, host);
    return chatLocal(o, isolated, match);
  });
}

async function chatLocal(o, client, expected) {
  const list = await installedModels(client, true);
  const choice = list.find(m => m.id === o.model);
  if (!choice) fail('未找到所选本地模型，禁止自动下载或使用云端模型');
  if (expected?.digest && choice.digest !== expected.digest) fail('专用实例模型与所选模型摘要不符，已拒绝推理');
  const meta = await client.show({ model: o.model });
  if (remote(meta)) fail('禁止在本地连接器使用云端模型');
  if (meta.capabilities?.length && !meta.capabilities.includes('completion')) fail('所选模型不支持文本生成');
  if (o.image && !meta.capabilities?.includes('vision')) fail('所选模型未声明支持视觉输入');
  const user = { role: 'user', content: o.prompt };
  if (o.image) user.images = [await imageBytes(o.image, o.signal)];
  // A private process owns its runner. Never unload a shared model by default.
  const stream = await client.chat({ model: o.model, messages: [user], stream: true,
    ...(expected ? { keep_alive: 0, options: { num_ctx:4096, temperature:0, seed:42, num_predict:1024 } }
      : o.keepAliveSeconds === 0 ? { keep_alive: 0 } : {}) });
  let completed = false;
  try {
    for await (const chunk of stream) {
      if (expected && (remote(chunk) || (chunk.model && chunk.model !== o.model))) fail('专用实例未返回所选本地模型的结果');
      // The SDK exposes model thinking separately. It is never forwarded.
      if (chunk.message?.role === 'assistant' && chunk.message.content) o.answer(chunk.message.content);
      if (chunk.done) {
        if ((expected || chunk.done_reason) && chunk.done_reason !== 'stop') fail('本地模型输出未完成，请检查上下文和长度限制');
        completed = true;
      }
    }
    if (!completed) fail('Ollama 输出流中断');
  } finally { client.abort(); }
}


// codex-sdk 0.179 delegates to codex exec. It does not expose windowsHide,
// --ignore-user-config or --no-subagents. The child process adapter is installed
// only in a separate Worker for this call. It never mutates the server's spawn,
// disk dependencies or the user's global configuration.
async function codexWorker() {
  const { command, args, cwd, model, prompt, sessionId } = workerData;
  const controller = new AbortController();
  const abort = () => controller.abort();
  parentPort.once('message', abort);
  const original = childProcess.spawn;
  let subprocess;
  childProcess.spawn = (exe, argv, opts) => {
    if (exe !== command || argv?.[0] !== 'exec' || subprocess) throw new Error('Unexpected SDK subprocess');
    subprocess = original(exe, [...args, 'exec', '--ignore-user-config', '--no-subagents', ...argv.slice(1)],
      { ...opts, cwd, windowsHide: true, shell: false });
    subprocess.stdin.on('error', abort);
    return subprocess;
  };
  syncBuiltinESMExports();
  try {
    const { Codex } = await import('@openai/codex-sdk');
    const codex = new Codex({
      codexPathOverride: command,
      config: {
        mcp_servers: {}, plugins: {}, notify: [],
        features: {
          apps: false, plugins: false, hooks: false, computer_use: false,
          browser_use: false, in_app_browser: false, shell_tool: false,
          unified_exec: false, multi_agent: false, multi_agent_v2: false,
          memories: false, skill_mcp_dependency_install: false
        }
      }
    });
    const flags = { workingDirectory: cwd, approvalPolicy: 'never', sandboxMode: 'read-only',
      webSearchMode: 'disabled', networkAccessEnabled: false, skipGitRepoCheck: true,
      ...(model ? { model } : {}) };
    const thread = sessionId ? codex.resumeThread(sessionId, flags) : codex.startThread(flags);
    const { events } = await thread.runStreamed(prompt, { signal: controller.signal });
    let completed = false;
    for await (const event of events) {
      if (event.type === 'thread.started' && uuid.test(event.thread_id))
        parentPort.postMessage({ type: 'session', sessionId: event.thread_id, text: 'Codex 会话就绪' });
      if (event.type === 'turn.failed') throw new Error(event.error?.message || 'Codex turn failed');
      if (event.type === 'turn.completed') completed = true;
      const item = event.item;
      if (event.type === 'item.started' && ['tool_call', 'mcp_tool_call', 'command_execution', 'web_search'].includes(item?.type)) {
        const label = { tool_call: '工具调用', mcp_tool_call: 'MCP 调用', command_execution: '命令请求', web_search: '搜索请求' };
        parentPort.postMessage({ type: 'tool', text: label[item.type] });
      }
      if (event.type === 'item.completed' && item?.type === 'agent_message' && (!item.phase || item.phase === 'final_answer'))
        parentPort.postMessage({ type: 'text', text: item.text });
    }
    if (!completed) throw new Error('Codex incomplete');
    parentPort.postMessage({ type: 'complete' });
  } catch (err) {
    try { asPublicError(err, { kind: 'codex', signal: controller.signal }); }
    catch (safe) { parentPort.postMessage({ type: 'failure', text: safe.message }); }
  } finally {
    childProcess.spawn = original;
    syncBuiltinESMExports();
    parentPort.off('message', abort);
    if (subprocess && subprocess.exitCode === null && !subprocess.killed) subprocess.kill();
    parentPort.close();
  }
}
if (!isMainThread && workerData?.kind === CODEX_WORKER) await codexWorker();

async function runCodex(o) {
  const { command, args, cwd, model, signal, prompt, sessionId } = o;
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { kind: CODEX_WORKER, command, args, cwd, model, prompt, sessionId },
    env: childEnv('codex'), execArgv: []
  });
  await new Promise((resolve, reject) => {
    let failure, complete = false, timer;
    function cancel() {
      if (timer) return;
      worker.postMessage('cancel');
      timer = setTimeout(() => worker.terminate(), 3000);
      timer.unref();
    }
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    worker.on('message', msg => {
      if (failure || signal.aborted) return;
      try {
        if (msg.type === 'complete') complete = true;
        else if (msg.type === 'failure') failure = new AdapterError(msg.text);
        else if (msg.type === 'text') o.answer(msg.text);
        else if (msg.type === 'session') o.session(msg.sessionId);
        else if (msg.type === 'tool') o.emit(msg);
      } catch (err) { failure = err; cancel(); }
    });
    worker.on('error', err => { failure ??= err; });
    worker.once('exit', code => {
      signal.removeEventListener('abort', cancel);
      clearTimeout(timer);
      if (signal.aborted) reject(signal.reason);
      else if (failure) reject(failure);
      else if (complete && code === 0) resolve();
      else reject(new AdapterError('Codex 会话意外退出'));
    });
  });
}

async function runClaude(o) {
  const opts = ['--bare', '--print', '--verbose', '--output-format', 'stream-json',
    '--permission-mode', 'dontAsk', '--tools', '', '--strict-mcp-config', '--setting-sources', ''];
  if (o.model) opts.push('--model', o.model);
  if (o.sessionId) opts.push('--resume', o.sessionId);
  const child = spawn(o.command, [...o.args, ...opts], {
    cwd: o.cwd, signal: o.signal, windowsHide: true, shell: false, env: childEnv('claude')
  });
  let childError, received = false, success = false, diagnostic = '';
  const finished = new Promise(resolve => {
    child.once('error', e => { childError = e; });
    child.once('close', resolve);
  });
  child.stdin.on('error', e => { childError ??= e; });
  child.stderr.on('data', chunk => { if (diagnostic.length < 4000) diagnostic += chunk.toString().slice(0, 4000); });
  child.stdin.end(o.prompt);
  try {
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.type === 'system' && msg.subtype === 'init' && uuid.test(msg.session_id)) o.session(msg.session_id);
      if (msg.type === 'assistant') {
        for (const block of msg.message?.content ?? []) {
          if (block.type === 'text' && block.text) { o.answer(block.text); received = true; }
          if (block.type === 'tool_use') o.emit({ type: 'tool', text: '工具请求' });
        }
      }
      if (msg.type === 'result') {
        if (msg.is_error || msg.subtype !== 'success') throw new Error(msg.result || 'Claude Code failed');
        if (!received && msg.result) o.answer(msg.result);
        success = true;
      }
    }
    const code = await finished;
    if (childError) throw childError;
    if (code !== 0 || !success) throw new Error(diagnostic || 'Claude Code failed');
  } finally {
    if (child.exitCode === null && !child.killed) child.kill();
    await finished;
  }
}

// Use the same streaming privacy filter as ACP, including split tags and credentials.
function visibleOutput(emit, createTextFilter) {
  let text = '', size = 0;
  const filter = createTextFilter(chunk => {
    text += chunk;
    emit({ type: 'text', text: chunk });
  });
  function answer(delta) {
    if (typeof delta !== 'string' || !delta) return;
    size += delta.length;
    if (size > MAX_TEXT) fail('回答超过容量限制，已停止接收');
    filter.push(delta);
  }
  return { answer, finish() {
    filter.end();
    if (!text.trim()) fail('模型没有返回可见回答');
    return text;
  } };
}

export async function runNative(input) {
  const o = options(input);
  if (typeof o.prompt !== 'string' || !o.prompt.trim()) fail('任务说明不能为空');
  let sessionId = o.sessionId || null;
  o.emit = event => { o.signal.throwIfAborted(); o.onEvent?.(event); };
  o.session = id => {
    if (sessionId && sessionId !== id) fail('平台返回的会话与指定会话不匹配');
    sessionId = id;
    o.emit({ type: 'session', text: names[o.kind] + ' 会话就绪', sessionId });
  };
  const { createTextFilter } = await import('./acp.mjs');
  o.signal.throwIfAborted();
  const output = visibleOutput(o.emit, createTextFilter);
  o.answer = output.answer;
  try {
    await ({ codex: runCodex, claude: runClaude, ollama: runOllama })[o.kind](o);
    o.signal.throwIfAborted();
    return { text: output.finish(), sessionId, stopReason: 'end_turn' };
  } catch (err) { asPublicError(err, o); }
}


