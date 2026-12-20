// Translate only manager-owned display fields. User data stays byte-for-byte intact.
const stringsEN = {
 'Ollama · 本地千问':'Ollama · Local models','本地助理 API':'Local assistant API','Windows 后台表单':'Windows form','Win32 独立桌面':'Win32 desktop','浏览器后台表单':'Browser form','手动交接':'Manual handoff','MCP 任务队列':'MCP queue','自定义 ACP':'Custom ACP',
 '正在检查已有桌面':'Checking for an existing desktop','正在启动 Windows 桌面':'Starting Windows desktop','正在登录 Windows':'Signing in to Windows','正在加载桌面和任务栏':'Loading desktop and taskbar','已连接':'Connected','未能连接':'Connection failed',
 '等待 Windows 子会话登录超时':'Windows sign-in timed out. Open the desktop again.',
 '没有正在等待的登录窗口，请刷新面板':'No sign-in window pending. Refresh the panel.',
 '登录框仍被遮挡，请从任务栏选择「Windows 桌面登录」':'Sign-in is still covered. Use the taskbar to find the login window.',
 '已取消本次 Windows 登录，未注销任何桌面':'Sign-in cancelled. Existing desktops are still running.',
 '连接失效，请重新运行启动器':'Session expired. Reopen the local launcher.',
 '桌面已关闭':'Desktop closed','桌面不存在或已关闭':'Desktop closed or unavailable.',
 '桌面绑定已变更，请刷新后重新选择':'Assignment changed. Refresh and select the desktop again.',
 '这个桌面名称已使用':'This desktop name is already in use.',
 '未找到该 Agent 的可执行程序':'Agent executable not found.',
 '此 Windows 桌面正由其他窗口接管，请先退出接管':'Another panel has control. Release it before continuing.',
 '已核对独立桌面和执行进程，未连接主屏输入':'Verified isolated desktop and worker. Main input is disconnected.',
 '任务已登记':'Task registered','收到 MCP 任务请求':'MCP task received','已请求取消，等待执行器退出':'Cancellation requested. Waiting for the worker.',
 '已取消本地任务':'Local task cancelled','用户已授权此次派单':'Dispatch approved','已暂缓':'On hold','已恢复排队':'Back in queue','派单说明已确认':'Plan approved',
 '结果已返回，等待验收':'Result ready for review','用户验收通过':'Accepted','等待同一桌面的上一个任务结束':'Waiting for the previous desktop task','等待实例释放':'Waiting for an available agent','并发数已满':'Concurrency limit reached','队列已暂停':'Queue paused',
 '接收模型正在分析任务':'Receiver is analyzing the task','派单模型正在整理要求':'Planner is preparing the instructions','仅返回文字，未操作桌面':'Text only. No desktop actions.',
 '已核对子会话的前台程序':'Verified the foreground app in the child session','正在新建记事本文档并检查正文是否为空':'Checking the new Notepad document','正在输入文字并逐字回读':'Typing and verifying the text','已逐字核对记事本文稿，保留窗口，尚未保存到磁盘':'Notepad text verified. Document left open and unsaved.',
 '输出与本地预期完全一致':'Output matches expected text','已完成':'Completed','执行任务':'Run task','拆解任务与验收条件':'Plan the task and acceptance checks','实例默认':'Default',
 '已交给自动接单队列，等待连接卡':'Waiting for the dispatch card','已分配给 WorkBuddy，等待客户端领取':'Waiting for WorkBuddy pickup','交接单已准备，尚未发送给第三方':'Handoff ready. Nothing has been sent.',
 '本地自检':'Local check','记事本':'Notepad','画图':'Paint','文件资源管理器':'File Explorer','计算器':'Calculator'
};
function englishStatus(text){
 if(typeof text!=='string')return text;
 if(Object.hasOwn(stringsEN,text))return stringsEN[text];
 if(text.startsWith('Windows 账户已锁定'))return 'Windows account locked. Keep your current session open and wait for Windows to unlock it. No automatic retries.';
 if(text.startsWith('Windows 账户已停用'))return 'Windows account disabled. No sign-in attempted.';
 if(text.startsWith('游戏模式'))return 'Game mode is holding this step until an isolated executor is available.';
 if(text.startsWith('正在子会话中打开'))return 'Opening '+englishStatus(text.slice('正在子会话中打开'.length))+' in the child session';
 return text.split(' · ').map(part=>Object.hasOwn(stringsEN,part)?stringsEN[part]:part).join(' · ')
}
function englishResponse(path,data){
 const fields=(item,keys)=>{for(const key of keys)if(item&&typeof item[key]==='string')item[key]=englishStatus(item[key])};
 if(path==='state'){
  for(const a of data.agents)fields(a,['label','name','error']);
  for(const r of data.rooms)fields(r,['agentLabel','error']);
  for(const j of data.jobs)fields(j,['blocked','error','last']);
  fields(data.windowsConnect,['message','phase','error'])
 }else if(path.startsWith('jobs/')){
  fields(data,['blocked','error','last']);
  for(const line of data.history||[])fields(line,['message'])
 }
 return data
}
