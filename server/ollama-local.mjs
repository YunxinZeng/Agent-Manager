// Ephemeral, loopback-only Ollama for one task. Never modifies service settings.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const host = '127.0.0.1';
const windows = process.platform === 'win32';
const execute = promisify(execFile);
export class PrivateOllamaError extends Error {}

export function localModelRoot() {
  const root = process.env.OLLAMA_MODELS || path.join(homedir(), '.ollama', 'models');
  if (!path.isAbsolute(root) || /^[\\/]{2}/.test(root))
    throw new PrivateOllamaError('Ollama 模型目录必须是本机绝对路径');
  return root;
}

export function isolatedEnv(port) {
  // No provider keys, custom origins, remote hosts or user prompt data.
  const allowed = /^(APPDATA|LOCALAPPDATA|PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|USERDOMAIN|USERNAME|TMP|TEMP|TMPDIR|LANG|LC_ALL|ProgramFiles(?:\(x86\))?|ProgramData|SystemDrive|CUDA_VISIBLE_DEVICES|HIP_VISIBLE_DEVICES|ROCR_VISIBLE_DEVICES|GGML_VK_VISIBLE_DEVICES|OLLAMA_LLM_LIBRARY)$/i;
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => allowed.test(k))),
    OLLAMA_HOST: host + ':' + port, OLLAMA_MODELS: localModelRoot(),
    OLLAMA_NO_CLOUD: '1', OLLAMA_NOPRUNE: '1', OLLAMA_KV_CACHE_TYPE: 'f16',
    OLLAMA_FLASH_ATTENTION: '1', OLLAMA_NUM_PARALLEL: '1', OLLAMA_MAX_LOADED_MODELS: '1',
    OLLAMA_CONTEXT_LENGTH: '4096', OLLAMA_KEEP_ALIVE: '0', OLLAMA_DEBUG: '0'
  };
}

async function newPort() {
  const socket = createServer();
  socket.listen({ host, port: 0, exclusive: true });
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise((resolve, reject) => socket.close(err => err ? reject(err) : resolve()));
  if (port === 11434) throw new PrivateOllamaError('临时端口与默认服务冲突');
  return port;
}

async function stopOwned(child, exited) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (windows) {
    // Scope termination to the exact server we spawned, including its runner.
    const exe = path.join(process.env.SystemRoot, 'System32', 'taskkill.exe');
    try {
      await execute(exe, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 4000 });
    } catch {
      if (child.exitCode === null && !child.killed) child.kill();
    }
  } else {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill(); }
  }
  if (!await Promise.race([exited.then(() => true), delay(2200, false, { ref: false })])) {
    if (!windows) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
    child.kill('SIGKILL');
    if (!await Promise.race([exited.then(() => true), delay(1500, false, { ref: false })]))
      throw new PrivateOllamaError('无法确认专用 Ollama 已退出，请核对进程状态');
  }
}

export async function withPrivateOllama({ command, cwd, signal }, run) {
  if (!command || !path.isAbsolute(command) || !/^ollama(?:\.exe)?$/i.test(path.basename(command)))
    throw new PrivateOllamaError('未找到已安装的 Ollama 原生程序，专用模式不会回退');
  signal.throwIfAborted();
  const port = await newPort();
  const endpoint = host + ':' + port;
  const env = isolatedEnv(port);
  signal.throwIfAborted();
  const child = spawn(command, ['serve'], {
    cwd, env, stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true, detached: !windows
  });
  const died = new AbortController();
  const exited = new Promise(resolve => {
    function onExit() {
      died.abort(new PrivateOllamaError('专用 Ollama 已退出，请检查模型目录和可用内存'));
      resolve();
    }
    child.once('error', onExit);
    child.once('exit', onExit);
  });
  // A random port by itself is not proof that the correct service bound it.
  // Require the listening announcement from our own child before sending data.
  let announced = false;
  for (const stream of [child.stderr, child.stdout]) {
    let tail = '';
    stream.on('data', data => {
      if (announced) return;
      tail = (tail + data.toString()).slice(-8192);
      if (tail.split(/\r?\n/).some(line => /listening on/i.test(line) && line.includes(endpoint))) {
        announced = true;
        tail = '';
      }
    });
  }
  const active = AbortSignal.any([signal, died.signal]);
  try {
    for (let n = 0; !announced; n++) {
      if (n >= 150) throw new PrivateOllamaError('未能确认专用 Ollama 端口，已取消本次推理');
      await delay(80, undefined, { signal: active });
    }
    active.throwIfAborted();
    return await run('http://' + endpoint, active);
  } catch (err) {
    active.throwIfAborted();
    throw err;
  } finally {
    await stopOwned(child, exited);
  }
}
