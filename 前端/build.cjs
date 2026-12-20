// Run with node build.cjs. All assets are bundled locally for double-click use.
const fs=require('node:fs'), path=require('node:path');
const here=__dirname, base=path.dirname(here);
const read=p=>fs.readFileSync(path.join(here,p),'utf8');
const b64=(p,type)=>'data:'+type+';base64,'+fs.readFileSync(path.join(here,p)).toString('base64');
const sprite=fs.readdirSync(path.join(here,'assets/icons')).map(f=>{
 const id=f.slice(0,-4);
 return '<symbol id="i-'+id+'" viewBox="0 0 24 24">'+read('assets/icons/'+f).split(/<svg[^>]*>/)[1].split('</svg>')[0].trim()+'</symbol>';
}).join('');
const brands=['codex-color','workbuddy-color','hermesagent','qwen-color'].map(k=>{
 let svg=read('assets/brands/'+k+'.svg').replace('width="1em"','width="96"').replace('height="1em"','height="96"');
 return 'data:image/svg+xml;base64,'+Buffer.from(svg).toString('base64');
});
const licenses=['Lucide','LobeIcons'].map(x=>x+'\n'+read('licenses/'+x+'.txt')).join('\n');
const dictionary=JSON.parse(read('en.json'));
const english=src=>src.split('\n').map(line=>{
 if(line.trim().startsWith('//'))return line;
 return line.replace(/[\p{Script=Han}「【][\p{Script=Han}。？：，、·「」【】（）！…；“”→\w +./%×-]*/gu,part=>{
   const key=part.trimEnd();
   if(!Object.hasOwn(dictionary,key))throw Error('Missing translation '+key);
   return dictionary[key]+part.slice(key.length)
 })
}).join('\n').replaceAll("toLocaleString('zh-CN'","toLocaleString('en-US'").replace('>English</button>','>中文</button>').replaceAll('（',' (').replaceAll('）',')').replaceAll('，',', ').replaceAll('」','”').replaceAll('。','. ');
function documentPage(en=false){
const source=read('shared.js')+'\n'+read('live.js');
const script=en?read('runtime.en.js')+'\n'+english(source):source;
new (require('node:vm').Script)(script);return `<!doctype html>
<html lang="${en?'en':'zh-CN'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark"><meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Agent Manager · ${en?'Dashboard':'工作台'}</title>
<style>${read('style.css')}${read('live.css')}</style></head>
<body>
<svg style="display:none" aria-hidden="true"><defs>${sprite}</defs></svg>
<div id="app"></div><div id="pop" hidden></div>
<dialog id="modal" aria-labelledby="modalTitle"></dialog>
<div id="toast" role="status" aria-live="polite"></div>
<!--\n${licenses.replaceAll('--','- -')}\n-->
<script>
'use strict';
const brands=${JSON.stringify(brands)};
${script}
</script>
</body></html>`;}
fs.writeFileSync(path.join(here,'live.html'),documentPage());
fs.writeFileSync(path.join(here,'live.en.html'),documentPage(true));
