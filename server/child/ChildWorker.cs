// Agent Manager child-only interactive worker. No listeners, no credentials or desktop switching.
// Parent validates WTSGetChildSessionId (a parent-relative API) at admission and per request.
// The worker independently checks the actual WTS session, pipe server and active input desktop.
// Build as x64 /target:winexe, with System.Drawing.dll and System.Web.Extensions.dll.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using P = System.IntPtr;

internal static class ChildWorker {
    const string K="kernel32.dll", U="user32.dll", W="wtsapi32.dll";
    [DllImport(K)] static extern uint SetErrorMode(uint mode);
    [DllImport(K)] static extern uint GetCurrentThreadId();
    [DllImport(K)] static extern uint GetCurrentProcessId();
    [DllImport(K)] static extern uint WTSGetActiveConsoleSessionId();
    [DllImport(K)] static extern bool ProcessIdToSessionId(uint pid,out uint id);
    [DllImport(K)] static extern bool GetNamedPipeServerSessionId(P h,out uint sessionId);
    [DllImport(K)] static extern bool GetNamedPipeServerProcessId(P h,out uint pid);
    [DllImport(W)] static extern bool WTSIsChildSessionsEnabled(out bool enabled);
    [DllImport(W)] static extern bool WTSQuerySessionInformationW(P server,uint id,int type,out P buf,out uint len);
    [DllImport(W)] static extern void WTSFreeMemory(P p);
    [DllImport(U)] static extern bool SetProcessDpiAwarenessContext(P ctx);
    [DllImport(U)] static extern bool SetProcessDPIAware();
    [DllImport(U)] static extern P GetProcessWindowStation();
    [DllImport(U)] static extern P GetThreadDesktop(uint tid);
    [DllImport(U)] static extern P OpenInputDesktop(uint flags,bool inherit,uint access);
    [DllImport(U)] static extern bool CloseDesktop(P desktop);
    [DllImport(U)] static extern bool GetUserObjectInformationW(P h,int index,byte[] data,uint n,out uint count);
    [DllImport(U)] static extern int GetSystemMetrics(int n);
    [DllImport(U)] static extern bool GetCursorPos(out Point pt);
    [DllImport(U)] static extern P GetForegroundWindow();
    [DllImport(U)] static extern P GetShellWindow();
    [DllImport(U,CharSet=CharSet.Unicode)] static extern P FindWindow(string cls,string title);
    [DllImport(U)] static extern uint GetWindowThreadProcessId(P h,out uint pid);
    [DllImport(U,CharSet=CharSet.Unicode)] static extern int GetClassName(P h,StringBuilder name,int max);
    [DllImport(U,CharSet=CharSet.Unicode)] static extern int GetWindowText(P h,StringBuilder name,int max);
    [DllImport(U)] static extern bool GetWindowRect(P h,out Rect rc);
    [DllImport(U)] static extern bool IsWindowVisible(P h);
    [DllImport(U)] static extern bool IsIconic(P h);
    [DllImport(U)] static extern P WindowFromPoint(Point p);
    [DllImport(U)] static extern P GetAncestor(P h,uint flag);
    [DllImport(U)] static extern int GetWindowLongW(P h,int index);
    [DllImport(U)] static extern bool GetGUIThreadInfo(uint thread,ref GUI info);
    delegate bool Visit(P hwnd,P lparam);
    [DllImport(U)] static extern bool EnumWindows(Visit visit,P lparam);
    [DllImport(U)] static extern bool EnumChildWindows(P h,Visit visit,P lparam);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(P h,uint attr,out int value,int size);
    [DllImport(U)] static extern P GetDC(P wnd);
    [DllImport(U)] static extern int ReleaseDC(P wnd,P dc);
    [DllImport("gdi32.dll")] static extern bool BitBlt(P dst,int x,int y,int width,int height,P src,int srcX,int srcY,uint op);
    [DllImport(U,SetLastError=true)] static extern uint SendInput(uint count,INPUT[] inputs,int size);
    [DllImport(U,CharSet=CharSet.Unicode)] static extern P SendMessageTimeout(P h,uint msg,P wParam,StringBuilder lParam,uint flags,uint ms,out P result);
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int l,t,r,b; }
    [StructLayout(LayoutKind.Sequential)] struct GUI {
        public int cb; public uint flags;
        public P active,focus,capture,menu,move,caret; public Rect area;
    }
    [StructLayout(LayoutKind.Sequential)] struct Mouse {
        public int dx,dy; public uint data,flags,time; public P extra;
    }
    [StructLayout(LayoutKind.Sequential)] struct Key {
        public ushort vk,scan; public uint flags,time; public P extra;
    }
    [StructLayout(LayoutKind.Explicit)] struct Union {
        [FieldOffset(0)] public Mouse mouse; [FieldOffset(0)] public Key key;
    }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public Union ev; }

    sealed class Deny:Exception {public Deny(string reason):base(reason){}}
    static void Require(bool ok,string reason){if(!ok)throw new Deny(reason);}
    static readonly JavaScriptSerializer Json=new JavaScriptSerializer {MaxJsonLength=32*1024*1024, RecursionLimit=14};
    static readonly HashSet<string> Sensitive=new HashSet<string>(StringComparer.OrdinalIgnoreCase){
        "LogonUI","consent","CredentialUIBroker","CredentialUXHost","SecurityHealthSystray",
        "WindowsSecurity","SecHealthUI","Taskmgr","LockApp","winlogon","SystemSettings",
        "SecurityHealthHost","Microsoft.AAD.BrokerPlugin","Microsoft.AccountsControl","PasswordSafe",
        "1Password","KeePass","KeePassXC","Bitwarden","WindowsTerminal","cmd","powershell","pwsh","regedit",
        "SmartScreen","LogonController","UserAccountControlSettings","CredentialDialogHost","WindowsSecurityHealthHost"
    };
    static readonly HashSet<string> BlockedClasses=new HashSet<string>(StringComparer.OrdinalIgnoreCase){
        "Credential Dialog Xaml Host","Credential Dialog Host","ConsoleWindowClass","CASCADIA_HOSTING_WINDOW_CLASS"
    };
    static uint sid,parent,pipeServer;
    static NamedPipeClientStream pipe;
    static uint Id(P h){uint id;return h!=P.Zero&&GetWindowThreadProcessId(h,out id)!=0?id:0;}
    static bool Own(uint id){uint ses;return id!=0&&ProcessIdToSessionId(id,out ses)&&ses==sid;}
    static bool Same(string a,string b){return String.Equals(a,b,StringComparison.OrdinalIgnoreCase);}
    static string ObjectName(P h){
        uint count;byte[] data=new byte[1024];
        Require(h!=P.Zero,"无法读取交互桌面");
        Require(GetUserObjectInformationW(h,2,data,(uint)data.Length,out count)&&count>0&&count<=data.Length,"无法核对交互桌面名称");
        return Encoding.Unicode.GetString(data,0,(int)count).TrimEnd('\0');
    }
    [DllImport(K)] static extern P OpenProcess(uint access,bool inherit,uint id);
    [DllImport(K,CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern bool QueryFullProcessImageNameW(P process,uint flags,StringBuilder name,ref uint size);
    [DllImport(K)] static extern bool CloseHandle(P handle);
    // Query only the supplied window's owner. The .NET Framework ProcessName
    // path can enumerate every process on every cursor and frame validation.
    // Do not cache PIDs or weaken the pre/post input-session guards.
    static string Proc(uint id){
        if(!Own(id))return "";
        const uint QueryLimitedInformation=0x1000;
        var handle=OpenProcess(QueryLimitedInformation,false,id);
        if(handle==P.Zero)return "";
        try{
            var path=new StringBuilder(2048);uint count=(uint)path.Capacity;
            if(!QueryFullProcessImageNameW(handle,0,path,ref count)||count==0||!Own(id))return "";
            return Path.GetFileNameWithoutExtension(path.ToString());
        }catch{return "";}finally{CloseHandle(handle);}
    }
    static string Class(P hwnd){var b=new StringBuilder(256);GetClassName(hwnd,b,b.Capacity);return b.ToString();}
    static bool Password(P h){
        if(h==P.Zero)return false;
        var cls=Class(h);
        return BlockedClasses.Contains(cls)||((Same(cls,"Edit")||cls.StartsWith("RichEdit",StringComparison.OrdinalIgnoreCase))&&(GetWindowLongW(h,-16)&32)!=0);
    }
    static bool AllowedWindow(P h) {
        if(h==P.Zero)return false;
        string process=Proc(Id(h));
        return process.Length>0&&!Sensitive.Contains(process)&&!Password(h);
    }
    static void LocalSession(){
        uint actual,console=WTSGetActiveConsoleSessionId();
        Require(sid>0&&parent>0&&sid!=parent&&sid!=UInt32.MaxValue&&parent!=UInt32.MaxValue,"无效父子会话");
        Require(ProcessIdToSessionId(GetCurrentProcessId(),out actual)&&actual==sid&&sid!=console,"拒绝在主会话执行");
        Require(console==parent,"发起会话不是本机活动控制台");
    }
    static void PipeIdentity(){
        uint p,s;var h=pipe.SafePipeHandle.DangerousGetHandle();
        Require(pipe.IsConnected&&GetNamedPipeServerSessionId(h,out s)&&s==parent,"管道发起会话不匹配");
        Require(GetNamedPipeServerProcessId(h,out p)&&p>0&&(pipeServer==0||pipeServer==p),"管道身份已变化");
        Require(ProcessIdToSessionId(p,out s)&&s==parent,"管理进程所属会话已变化");
        pipeServer=p;
    }
    static int Wts(int field,int size){
        P p;uint len;
        Require(WTSQuerySessionInformationW(P.Zero,sid,field,out p,out len),"无法核对子会话连接状态");
        try{
            Require(len>=size&&p!=P.Zero,"会话属性不可用");
            return size==2?Marshal.ReadInt16(p):Marshal.ReadInt32(p);
        }finally{WTSFreeMemory(p);}
    }
    static void Session(){
        LocalSession();PipeIdentity();
        bool enabled;
        Require(WTSIsChildSessionsEnabled(out enabled)&&enabled,"本机子会话已停用");
        Require(Wts(8,4)==0,"子会话尚未就绪或已经断开");
        Require(Wts(16,2)==2,"未处于远程桌面交互会话");
    }
    static void Desktop(){
        Require(Same(ObjectName(GetProcessWindowStation()),"WinSta0"),"非交互窗口站");
        Require(Same(ObjectName(GetThreadDesktop(GetCurrentThreadId())),"Default"),"未处于普通用户桌面");
        var input=OpenInputDesktop(0,false,1);
        Require(input!=P.Zero,"安全桌面或登录锁定，停止画面和输入");
        try{Require(Same(ObjectName(input),"Default"),"检测到安全桌面，停止画面和输入");}
        finally{CloseDesktop(input);}
    }
    static void Guard(){
        Session();Desktop();
        var fg=GetForegroundWindow();
        if(fg!=P.Zero) {
            Require(AllowedWindow(fg),"子会话前台受保护或身份未知，停止操作");
            var gui=new GUI{cb=Marshal.SizeOf(typeof(GUI))};
            uint id;var tid=GetWindowThreadProcessId(fg,out id);
            Require(Own(id),"前台不属于当前子会话");
            if(GetGUIThreadInfo(tid,ref gui))Require(!Password(gui.focus),"敏感输入框，停止操作");
        }
    }
    static Rectangle Bounds(){
        var r=new Rectangle(GetSystemMetrics(76),GetSystemMetrics(77),GetSystemMetrics(78),GetSystemMetrics(79));
        Require(r.Width>0&&r.Height>0&&r.Width<=8192&&r.Height<=8192&&(long)r.Width*r.Height<=16777216,"子会话分辨率无效或过大");return r;
    }
    static bool VisibleUncloaked(P h){
        int cloaked;
        return IsWindowVisible(h)&&(DwmGetWindowAttribute(h,14,out cloaked,4)!=0||cloaked==0);
    }
    static object HostedCalculator(P frame,uint framePid,Rect area){
        // UWP Calculator can be displayed inside a generic system frame. A title,
        // or even an unrelated CalculatorApp process in this session, is not proof.
        if(IsIconic(frame)||!VisibleUncloaked(frame)||!Own(framePid))return null;
        object content=null;
        EnumChildWindows(frame,(child,l)=>{
            uint pid=Id(child);
            if(pid==framePid||GetAncestor(child,2)!=frame||!VisibleUncloaked(child)||!Own(pid))return true;
            Rect r;
            if(!GetWindowRect(child,out r)||Math.Max(area.l,r.l)>=Math.Min(area.r,r.r)||
               Math.Max(area.t,r.t)>=Math.Min(area.b,r.b))return true;
            string process=Proc(pid);
            if(!Same(process,"CalculatorApp")||Id(child)!=pid||!Own(pid)||GetAncestor(child,2)!=frame||
               !VisibleUncloaked(child))return true;
            content=new {hwnd=child.ToInt64().ToString(CultureInfo.InvariantCulture),pid,process,
                rootHwnd=frame.ToInt64().ToString(CultureInfo.InvariantCulture),sessionId=sid,visible=true};
            return false;
        },P.Zero);
        return Id(frame)==framePid&&Own(framePid)&&VisibleUncloaked(frame)&&!IsIconic(frame)?content:null;
    }
    static object Describe(P h){
        uint id=Id(h);string exe=Proc(id);
        if(exe==""||Sensitive.Contains(exe)||Password(h))return null;
        var title=new StringBuilder(480);GetWindowText(h,title,title.Capacity);
        Rect r;if(!GetWindowRect(h,out r))return null;
        string className=Class(h);
        var hosted=Same(exe,"ApplicationFrameHost")&&Same(className,"ApplicationFrameWindow")?HostedCalculator(h,id,r):null;
        return new {hwnd=h.ToInt64().ToString(CultureInfo.InvariantCulture),pid=id,process=exe,className,hosted,title=title.ToString(),
            x=r.l,y=r.t,width=r.r-r.l,height=r.b-r.t,minimized=IsIconic(h),foreground=h==GetForegroundWindow()};
    }
    static object Windows(){
        var list=new List<object>();
        EnumWindows((h,l)=>{
            if(!IsWindowVisible(h)||!Own(Id(h)))return true;
            int cloaked;if(DwmGetWindowAttribute(h,14,out cloaked,4)==0&&cloaked!=0)return true;
            var info=Describe(h);if(info!=null)list.Add(info);return list.Count<150;
        },P.Zero);
        Guard();return list;
    }
    static object Status(){
        var r=Bounds();Point pt;Require(GetCursorPos(out pt),"无法读取子会话光标");
        P shell=GetShellWindow(),tray=FindWindow("Shell_TrayWnd",null),fg=GetForegroundWindow();
        uint sp=Id(shell),tp=Id(tray);
        bool ready=Same(Proc(sp),"explorer"),taskbar=Same(Proc(tp),"explorer")&&IsWindowVisible(tray);
        return new {sessionId=sid,ownerSessionId=parent,pid=GetCurrentProcessId(),desktop="Default",
            width=r.Width,height=r.Height,x=pt.X-r.X,y=pt.Y-r.Y,cursor=new{x=pt.X-r.X,y=pt.Y-r.Y},
            windowsShell=ready,shellPid=sp,taskbar,taskbarPid=tp,foreground=Describe(fg),
            foregroundPid=Id(fg),foregroundProcess=Proc(Id(fg)),foregroundHwnd=fg.ToInt64().ToString(CultureInfo.InvariantCulture)};
    }
    [StructLayout(LayoutKind.Sequential)] struct CursorInfo {public int cb,flags;public P cursor;public Point location;}
    [StructLayout(LayoutKind.Sequential)] struct IconInfo {public int kind,hotX,hotY;public P mask,color;}
    [DllImport(U)] static extern bool GetCursorInfo(ref CursorInfo info);
    [DllImport(U)] static extern bool GetIconInfo(P cursor,out IconInfo info);
    [DllImport(U)] static extern bool DrawIconEx(P dc,int x,int y,P icon,int width,int height,int step,P brush,int flags);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(P handle);
    static void DrawChildPointer(P dc,Rectangle r){
        var ci=new CursorInfo{cb=Marshal.SizeOf(typeof(CursorInfo))};
        IconInfo ii;
        if(!GetCursorInfo(ref ci)||(ci.flags&1)==0||ci.cursor==P.Zero||!GetIconInfo(ci.cursor,out ii))return;
        try{DrawIconEx(dc,ci.location.X-r.X-ii.hotX,ci.location.Y-r.Y-ii.hotY,ci.cursor,0,0,0,P.Zero,3);}
        finally{if(ii.mask!=P.Zero)DeleteObject(ii.mask);if(ii.color!=P.Zero)DeleteObject(ii.color);}
    }
    static object Frame(bool fast=false){
        var r=Bounds();Point pt;
        using(var bmp=new Bitmap(r.Width,r.Height,PixelFormat.Format24bppRgb)){
            using(var g=Graphics.FromImage(bmp)){
                var dc=g.GetHdc();P src=GetDC(P.Zero);
                try{
                    Require(src!=P.Zero&&BitBlt(dc,0,0,r.Width,r.Height,src,r.X,r.Y,0x40CC0020),"系统桌面抓取失败");
                    DrawChildPointer(dc,r);
                }finally{if(src!=P.Zero)ReleaseDC(P.Zero,src);g.ReleaseHdc(dc);}
            }
            Require(GetCursorPos(out pt),"无法读取光标");
            using(var stream=new MemoryStream()){
                bmp.Save(stream,fast?ImageFormat.Jpeg:ImageFormat.Png);
                Guard();
                Require(stream.Length<15*1024*1024,"桌面帧超出上限");
                if(fast)return new {jpeg=Convert.ToBase64String(stream.GetBuffer(),0,(int)stream.Length),width=r.Width,height=r.Height};
                return new {png=Convert.ToBase64String(stream.GetBuffer(),0,(int)stream.Length),width=r.Width,height=r.Height,
                    x=pt.X-r.X,y=pt.Y-r.Y,cursor=new{x=pt.X-r.X,y=pt.Y-r.Y}};
            }
        }
    }
    static string Get(Dictionary<string,object> o,string k,string fallback){
        object v;if(!o.TryGetValue(k,out v))return fallback;Require(v is string,"无效文字参数");return (string)v;
    }
    static int Num(Dictionary<string,object> o,string k,int min,int max,int fallback){
        object v;if(!o.TryGetValue(k,out v)){Require(fallback>=min&&fallback<=max,"缺少参数 "+k);return fallback;}
        Require(v is int&&(int)v>=min&&(int)v<=max,"参数范围无效 "+k);return (int)v;
    }
    static string Relaunch(string app){
        switch(app){
            case "explorer":return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"explorer.exe");
            case "notepad":case "calc":case "paint":case "mspaint":case "calculator":
                string n=app=="notepad"?"notepad":app=="calc"||app=="calculator"?"calc":"mspaint";
                return Path.Combine(Environment.SystemDirectory,n+".exe");
            default:throw new Deny("仅支持 explorer、notepad、calc 或 paint");
        }
    }
    static string[] InstanceNames(string app){
        switch(app){
            case "notepad":return new[]{"notepad"};
            case "paint":case "mspaint":return new[]{"mspaint","paint"};
            case "calc":case "calculator":return new[]{"calc","Calculator","CalculatorApp"};
            default:throw new Deny("无此独立应用");
        }
    }
    static void CheckInstances(string app){
        foreach(var name in InstanceNames(app)){
            var others=Process.GetProcessesByName(name);
            try{foreach(var other in others)Require(Own((uint)other.Id),"检测到其他会话中的应用实例，拒绝跨会话复用");}
            finally{foreach(var other in others)other.Dispose();}
        }
    }
    static object Launch(string app){
        string program=Relaunch(app);Require(File.Exists(program),"系统程序未安装");
        if(app=="explorer"){
            // Explorer is already the shell in multiple sessions. Ask only this verified
            // child's shell to open a folder. Never start a second shell or use COM.
            var shell=GetShellWindow();uint shellPid=Id(shell);
            Require(Same(Proc(shellPid),"explorer")&&Id(FindWindow("Shell_TrayWnd",null))==shellPid,
                    "子会话资源管理器尚未就绪");
            Shortcut("Win+E");
            Require(GetShellWindow()==shell&&Own(shellPid),"子会话资源管理器已切换");
            return new {app,launched=true,pid=shellPid,sessionId=sid};
        }
        CheckInstances(app);
        Guard();
        using(var p=Process.Start(new ProcessStartInfo{FileName=program,UseShellExecute=false,WorkingDirectory=Environment.SystemDirectory,WindowStyle=ProcessWindowStyle.Normal})){
            Require(p!=null,"系统程序创建失败");
            uint id=(uint)p.Id;Require(Own(id),"无法验证程序位于子会话");
            return new {app,launched=true,pid=id,sessionId=sid};
        }
    }
    static P Editor(){
        P h=GetForegroundWindow();uint pid=Id(h);
        Require(Own(pid)&&Same(Proc(pid),"Notepad")&&Same(Class(h),"Notepad"),"仅可读取子会话前台记事本的正文");
        var choices=new List<P>();
        EnumChildWindows(h,(w,l)=>{
            string cls=Class(w);
            if(Id(w)==pid&&IsWindowVisible(w)&&!Password(w)&&(Same(cls,"Edit")||cls.StartsWith("RichEdit",StringComparison.OrdinalIgnoreCase)))choices.Add(w);
            return true;
        },P.Zero);
        Require(choices.Count==1,"未找到唯一记事本正文控件");
        return choices[0];
    }
    static object ReadText(){
        P h=Editor(),length,got;
        Require(SendMessageTimeout(h,14,P.Zero,null,2,1000,out length)!=P.Zero,"记事本无响应");
        int size=(int)Math.Min(150000,Math.Max(0,length.ToInt64()))+2;
        var value=new StringBuilder(size);
        Require(SendMessageTimeout(h,13,(P)size,value,2,1500,out got)!=P.Zero,"读取记事本正文失败");
        Guard();Require(Editor()==h,"记事本已切换");
        var text=value.ToString().Replace("\r\n","\n").Replace('\r','\n');
        return new {hwnd=h.ToInt64().ToString(CultureInfo.InvariantCulture),pid=Id(h),text,length=text.Length,truncated=length.ToInt64()>150000||got.ToInt64()>=size-1};
    }
    static INPUT MouseInput(uint mode,int dx=0,int dy=0,int delta=0){
        return new INPUT {ev=new Union{mouse=new Mouse{dx=dx,dy=dy,data=unchecked((uint)delta),flags=mode}}};
    }
    static INPUT KeyInput(ushort code,bool release,bool unicode=false){
        bool extended=(!unicode&&(code>=33&&code<=40||code==45||code==46||code==91));
        return new INPUT {type=1,ev=new Union{key=new Key{vk=unicode?(ushort)0:code,scan=unicode?code:(ushort)0,
             flags=(release?2u:0u)|(unicode?4u:0u)|(extended?1u:0u)}}};
    }
    static void Inject(params INPUT[] actions){
        Require(actions.Length>0&&SendInput((uint)actions.Length,actions,Marshal.SizeOf(typeof(INPUT)))==actions.Length,
            "子会话拒绝输入，可能为受保护窗口或权限不兼容");
    }
    static ushort KeyCode(string s){
        s=s.Trim().ToUpperInvariant();int n;
        if(s.Length==1&&(s[0]>='A'&&s[0]<='Z'||s[0]>='0'&&s[0]<='9'))return (ushort)s[0];
        if(s.StartsWith("F")&&Int32.TryParse(s.Substring(1),out n)&&n>0&&n<13)return (ushort)(111+n);
        switch(s){
            case "WIN":case "WINDOWS":case "META":return 91;
            case "CTRL":case "CONTROL":return 17;
            case "ALT":return 18;
            case "SHIFT":return 16;
            case "RETURN":case "ENTER":return 13;
            case "TAB":return 9;
            case "SPACE":return 32;
            case "BACKSPACE":return 8;
            case "ESCAPE":case "ESC":return 27;
            case "DELETE":case "DEL":return 46;
            case "HOME":return 36;
            case "END":return 35;
            case "LEFT":case "ARROWLEFT":return 37;
            case "UP":case "ARROWUP":return 38;
            case "RIGHT":case "ARROWRIGHT":return 39;
            case "DOWN":case "ARROWDOWN":return 40;
            case "PAGEUP":case "PGUP":return 33;
            case "PAGEDOWN":case "PGDN":return 34;
            default:throw new Deny("不支持的按键");
        }
    }
    static void Shortcut(string s){
        var codes=new List<ushort>();
        foreach(string raw in s.Split('+')){
            ushort v=KeyCode(raw);
            if(codes.Count>0){ushort prev=codes[codes.Count-1];Require(prev>=16&&prev<=18||prev==91,"快捷键格式无效");}
            Require(!codes.Contains(v)&&codes.Count<4,"快捷键格式无效");codes.Add(v);
        }
        ushort last=codes[codes.Count-1];
        Require(!codes.Contains(91)||codes.Count==1||codes.Count==2&&(last=='E'||last=='D'||last==9),"已拒绝系统级快捷键");
        Require(!(codes.Contains(17)&&codes.Contains(18))&&!(codes.Contains(17)&&codes.Contains(16)&&last==27),"已拒绝系统级快捷键");
        Require(!(codes.Contains(17)&&(last=='C'||last=='X'||last=='V'))&&!(codes.Contains(16)&&last==46),"已阻止剪贴板快捷键");
        var inputs=new List<INPUT>();foreach(ushort k in codes)inputs.Add(KeyInput(k,false));codes.Reverse();
        foreach(ushort k in codes)inputs.Add(KeyInput(k,true));
        Guard();var foreground=GetForegroundWindow();
        Require(AllowedWindow(foreground)||last==91||foreground==P.Zero&&codes.Contains(91)&&last=='E',
            "子会话内无已确认的前台窗口");
        if(codes.Contains(17)&&last=='N'&&Same(Proc(Id(foreground)),"notepad")){
            CheckInstances("notepad");
            Guard();Require(GetForegroundWindow()==foreground,"记事本窗口已切换，未新建文档");
        }
        Inject(inputs.ToArray());
    }
    sealed class TypeTarget {
        public P editor;
        public uint pid;
    }
    static TypeTarget ExpectedEditor(Dictionary<string,object> q){
        // Manual text entry intentionally has neither field. An automated request
        // with one malformed or missing field must never degrade to manual input.
        if(!q.ContainsKey("expectedEditor")&&!q.ContainsKey("expectedPid"))return null;
        long handle;
        Require(Int64.TryParse(Get(q,"expectedEditor",""),NumberStyles.None,CultureInfo.InvariantCulture,out handle)&&handle>0,
            "无效的记事本编辑器身份");
        return new TypeTarget {editor=(P)handle,pid=(uint)Num(q,"expectedPid",1,Int32.MaxValue,-1)};
    }
    static void SendTextBatch(P window,TypeTarget expected,bool first,List<INPUT> batch){
        Guard();Require(GetForegroundWindow()==window,"输入目标已变化");
        if(expected!=null){
            var editor=Editor();
            Require(editor==expected.editor&&Id(editor)==expected.pid&&Id(window)==expected.pid,"记事本文档已切换，停止写入");
            if(first){
                P length;
                Require(SendMessageTimeout(editor,14,P.Zero,null,2,1000,out length)!=P.Zero&&length==P.Zero,
                    "记事本文档已不是空白，停止写入");
            }
            var gui=new GUI{cb=Marshal.SizeOf(typeof(GUI))};
            Require(GetGUIThreadInfo(0,ref gui)&&gui.focus==editor&&GetForegroundWindow()==window&&Id(editor)==expected.pid,
                "记事本正文已失去焦点，停止写入");
        }
        Inject(batch.ToArray());
    }
    static void TypeText(Dictionary<string,object> q){
        string value=Get(q,"text","");
        var expected=ExpectedEditor(q);
        Require(!String.IsNullOrEmpty(value)&&value.Length<=32000,"文字需在 1 到 32000 个字符之间");
        var h=GetForegroundWindow();Require(AllowedWindow(h),"未找到可输入的普通窗口");
        // The shell address bar and Run dialog can turn typed content into commands.
        Require(!Same(Proc(Id(h)),"explorer")&&!Same(Class(h),"#32770"),"不支持向资源管理器地址栏或系统对话框写入文本");
        value=value.Replace("\r\n","\n").Replace('\r','\n');
        foreach(char c in value)Require(c=='\n'||c=='\t'||!Char.IsControl(c),"不允许控制字符");
        var inputs=new List<INPUT>();bool first=true;
        foreach(char c in value){
            var code=(ushort)(c=='\n'?13:c);
            inputs.Add(KeyInput(code,false,c!='\n'));inputs.Add(KeyInput(code,true,c!='\n'));
            if(inputs.Count>=96&&!Char.IsHighSurrogate(c)){
                SendTextBatch(h,expected,first,inputs);first=false;inputs.Clear();Thread.Sleep(8);
            }
        }
        if(inputs.Count>0)SendTextBatch(h,expected,first,inputs);
    }
    static Point PointOf(Dictionary<string,object> q,Rectangle area,string kx,string ky){
        int x=Num(q,kx,0,area.Width-1,-1),y=Num(q,ky,0,area.Height-1,-1);
        var pt=new Point(area.Left+x,area.Top+y);var w=WindowFromPoint(pt);
        Require(AllowedWindow(w)&&AllowedWindow(GetAncestor(w,2)),"目标不可操作或在受保护窗口中");return pt;
    }
    static void Move(Rectangle r,Point pt){
        int x=(int)(((long)(pt.X-r.X)*65536+32768)/r.Width),y=(int)(((long)(pt.Y-r.Y)*65536+32768)/r.Height);
        Inject(MouseInput(0xC001,x,y));
    }
    static object Pointer(Dictionary<string,object> q,string op){
        Rectangle r=Bounds();Point pt=PointOf(q,r,"x","y");Point end=op=="drag"?PointOf(q,r,"toX","toY"):pt;
        string button=Get(q,"button","left").ToLowerInvariant();
        uint down=button=="left"?2u:button=="right"?8u:button=="middle"?32u:0u;Require(down!=0,"不支持的鼠标按键");
        int count=Num(q,"count",1,2,1);
        int ticks=Num(q,"delta",-12000,12000,120);
        Guard();Move(r,pt);
        bool placed=false;
        for(int round=0;round<5;round++){
            Point actual;
            if(GetCursorPos(out actual)&&Math.Abs(actual.X-pt.X)<=1&&Math.Abs(actual.Y-pt.Y)<=1){placed=true;break;}
            Thread.Sleep(1);
        }
        Require(placed,"子会话光标位置核对失败");
        Guard();PointOf(q,r,"x","y");
        if(op=="click")for(int n=0;n<count;n++){
            if(n>0){Thread.Sleep(60);Guard();PointOf(q,r,"x","y");}
            Inject(MouseInput(down),MouseInput(down*2));
        }
        if(op=="scroll")Inject(MouseInput(0x800,0,0,ticks));
        if(op=="drag"){
            Inject(MouseInput(down));
            try{
                for(int n=1;n<=5;++n){
                    Guard();
                    Move(r,new Point(pt.X+(end.X-pt.X)*n/5,pt.Y+(end.Y-pt.Y)*n/5));
                }
            }finally{LocalSession();Desktop();Inject(MouseInput(down*2));}
        }
        return new {sent=true,x=end.X-r.Left,y=end.Y-r.Top,sessionId=sid};
    }
    static object Run(Dictionary<string,object> q,string op){
        if(op=="close")return new {closed=true};
        Guard();
        switch(op){
            case "status":return Status();
            case "windows":return Windows();
            case "frame":return Frame();
            case "quickFrame":return Frame(true);
            case "launch":return Launch(Get(q,"app","").ToLowerInvariant());
            case "readText":return ReadText();
            case "move":case "click":case "scroll":case "drag":return Pointer(q,op);
            case "type":TypeText(q);break;
            case "key":Shortcut(Get(q,"key",""));break;
            default:throw new Deny("未提供此操作");
        }
        return new {sent=true,sessionId=sid};
    }
    static int Start(string[] args){
        if(args.Length!=4||!UInt32.TryParse(args[1],out sid)||!UInt32.TryParse(args[2],out parent))return 10;
        string channel=args[0],token=args[3];
        const string prefix=@"\\.\pipe\";
        if(channel.StartsWith(prefix,StringComparison.OrdinalIgnoreCase))channel=channel.Substring(prefix.Length);
        if(!Regex.IsMatch(channel,@"\Aam-win-[0-9a-f]{48}\z")||!Regex.IsMatch(token,@"\A[0-9a-f]{64}\z"))return 11;
        LocalSession();
        pipe=new NamedPipeClientStream(".",channel,PipeDirection.InOut,PipeOptions.None,TokenImpersonationLevel.Identification);
        using(pipe){
            pipe.Connect(12000);PipeIdentity();
            // No screen, input, shell or app is touched until the parent has checked
            // this hello AND the subsequent per-command active RDP checks succeed.
            // The desktop itself may still be booting when the parent connects.
            using(var reader=new StreamReader(pipe,new UTF8Encoding(false,true),false,8192,true))
            using(var writer=new StreamWriter(pipe,new UTF8Encoding(false),8192,true)){
                writer.AutoFlush=true;writer.NewLine="\n";
                writer.WriteLine(Json.Serialize(new {op="hello",sessionId=sid,ownerSessionId=parent,nonce=token,pid=GetCurrentProcessId()}));
                while(true){
                    var line=reader.ReadLine();if(line==null)return 0;
                    object id=null;string op="";
                    try{
                        Require(line.Length<=300000,"请求过长");var q=Json.Deserialize<Dictionary<string,object>>(line);
                        Require(q.TryGetValue("id",out id)&&(id is int||id is string&&((string)id).Length<=96),"缺少请求 ID");
                        op=Get(q,"op","");var result=Run(q,op);
                        writer.WriteLine(Json.Serialize(new {id,ok=true,result}));if(op=="close")return 0;
                    }catch(Deny e){writer.WriteLine(Json.Serialize(new {id,ok=false,error=e.Message}));}
                    catch(IOException){return 14;}
                    catch{writer.WriteLine(Json.Serialize(new {id,ok=false,error="子会话操作失败，请检查桌面状态和权限"}));}
                }
            }
        }
    }
    static int Main(string[] args){
        SetErrorMode(0x8003);
        try{try{SetProcessDpiAwarenessContext((P)(-4));}catch(EntryPointNotFoundException){SetProcessDPIAware();}
            return Start(args);}
        catch(Deny){return 12;}
        catch{return 13;}
    }
}

