// Rebuild with: node widget/build.mjs
import {build} from 'esbuild';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
const source=fileURLToPath(new URL('workbuddy.js',import.meta.url));
const license=fs.readFileSync(new URL('../node_modules/@modelcontextprotocol/ext-apps/LICENSE',import.meta.url),'utf8');
const result=await build({entryPoints:[source],write:false,platform:'browser',target:'chrome117',format:'iife',
  // The SDK logs whole JSON-RPC packets in debug mode. No tokens or codes in logs.
  bundle:true,minify:true,drop:['console'],legalComments:'inline',charset:'utf8',supported:{'inline-script':false}});
const body=result.outputFiles[0].text;
if(/<\/script/i.test(body))throw Error('unsafe script end');
const html=`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Agent Manager · WorkBuddy 接单</title>
<style>
:root{color-scheme:light dark;font:14px/1.5 "Segoe UI","Microsoft YaHei UI",sans-serif;--accent:light-dark(#5d46bb,#c2b6ff);--muted:light-dark(#566176,#b6bed0);--line:light-dark(#dfe0eb,#383947);--good:light-dark(#0a7259,#73dfb2);--warn:light-dark(#935017,#fac384)}
*{box-sizing:border-box}
body{margin:0;padding:6px;background:transparent;color:light-dark(#172039,#f0eff8)}
section{background:light-dark(#fafafe,#1b1c24);border:1px solid var(--line);border-radius:12px;padding:15px 17px}
header,main{display:flex;align-items:center;flex-wrap:wrap;gap:9px}
header{font:600 14px/1.4 "Segoe UI",sans-serif}
header span{color:var(--muted);font:12px/1.4 "Microsoft YaHei UI",sans-serif}
header svg{width:22px;height:22px;color:var(--accent)}
button{font:500 13px/1.5 system-ui;font-family:inherit;border-radius:7px;border:1px solid var(--line);color:var(--accent);background:light-dark(#f0edff,#312a4a);padding:7px 11px;cursor:pointer;margin-left:auto}
button:disabled{opacity:.52;cursor:default}button:hover:enabled{border-color:currentColor}
main{margin:10px 0 3px}#indicator{width:8px;height:8px;border-radius:100%;background:var(--muted)}#indicator[data-kind="ok"]{background:var(--good)}#indicator[data-kind="warn"]{background:var(--warn)}
strong{font-size:16px}p{font-size:13px;color:var(--muted);margin:0}
</style>
</head><body>
<section aria-label="Agent Manager 接单">
<header><svg viewBox="0 0 28 28" aria-hidden="true" fill="currentColor"><path d="M1 24 12 3q2-3 4 0l2 4L9 24z"/><path opacity=".72" d="M12 24l8-14 7 14z"/></svg>Agent Manager <span>自动接单</span><button id="toggle" type="button" disabled>暂停接单</button></header>
<div role="status" aria-live="polite"><main><i id="indicator"></i><strong id="state">正在连接 WorkBuddy</strong></main>
<p id="detail">仅响应管理器明确派发的任务，请保留这个会话。</p></div>
</section>
<!-- @modelcontextprotocol/ext-apps
${license.replaceAll('--','- -')}
-->
<script>window.__AM_BOOT__=null;</script>
<script>${body}</script>
</body></html>`;
fs.writeFileSync(new URL('workbuddy.html',import.meta.url),html);
console.log('WorkBuddy widget bytes:',Buffer.byteLength(html));
