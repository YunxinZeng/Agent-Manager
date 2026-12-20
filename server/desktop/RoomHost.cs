// Private per-room Win32 desktop. All rendering and capture are confined to
// the manager's own window. The only launch target is its registered worker.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using P = System.IntPtr;

sealed class RoomWindow : Form {
    const int W = 1280, H = 720;
    string room, agent="", title="", status="", body="", mode="activity";
    readonly string label;
    int page;
    static Color C(int hex) { return Color.FromArgb(255,(hex>>16)&255,(hex>>8)&255,hex&255); }
    static RectangleF Rect(float x,float y,float w,float h) { return new RectangleF(x,y,w,h); }
    static void TextAt(Graphics g,string s,float left,float top,float width,float height,float size,int col,bool bold=false,bool center=false) {
        using(var font = new Font("Microsoft YaHei UI",size,bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel))
        using(var brush = new SolidBrush(C(col)))
        using(var fmt = new StringFormat()) {
            fmt.Trimming=StringTrimming.EllipsisCharacter;fmt.LineAlignment=StringAlignment.Center;
            fmt.FormatFlags=StringFormatFlags.NoWrap;
            fmt.Alignment=center ? StringAlignment.Center:StringAlignment.Near;
            g.DrawString(s,font,brush,Rect(left,top,width,height),fmt);
        }
    }
    static void Box(Graphics g,int x,int y,int w,int h,int radius,int fill,int border) {
        int r = radius*2;
        using(var p = new GraphicsPath())
        using(var pen = new Pen(C(border),1))
        using(var b = new SolidBrush(C(fill))) {
            p.AddArc(x,y,r,r,180,90); p.AddArc(x+w-r,y,r,r,270,90);
            p.AddArc(x+w-r,y+h-r,r,r,0,90); p.AddArc(x,y+h-r,r,r,90,90);
            p.CloseFigure();g.FillPath(b,p);g.DrawPath(pen,p);
        }
    }
    static void Dot(Graphics g,int x,int y,int d,int color) {
        using(var b = new SolidBrush(C(color))) g.FillEllipse(b,x,y,d,d);
    }

    public RoomWindow(string name,string id) {
        room=name; label=id.Substring(0,8).ToUpperInvariant();
        Text="Agent Manager · "+label;
        AutoScaleMode=AutoScaleMode.None;FormBorderStyle=FormBorderStyle.None;
        ClientSize=new Size(W,H); StartPosition=FormStartPosition.Manual;Location=new Point(0,0);
        ShowInTaskbar=false; BackColor=C(0x10111d);
        SetStyle(ControlStyles.AllPaintingInWmPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.UserPaint,true);
    }
    protected override bool ShowWithoutActivation {get{return true;}}
    public void Apply(RoomHost.Command c) {
        if(c.name!=null)room=c.name;
        if(c.agent!=null&&c.agent!=agent){agent=c.agent;body=title=status="";page=0;mode="activity";}
        if(c.status!=null)status=c.status;if(c.title!=null)title=c.title;if(c.body!=null)body=c.body;
        if(c.mode!=null)mode=c.mode;if(c.page.HasValue)page=Math.Max(0,c.page.Value);
        Invalidate();
    }
    public string PageLabel {get;private set;}
    void PaintPage(Graphics g) {
        // A single 1280x720 window in the real desktop; paint on invalidation or PrintWindow only.
        g.PageUnit=GraphicsUnit.Pixel;g.SmoothingMode=SmoothingMode.AntiAlias;
        g.TextRenderingHint=TextRenderingHint.AntiAliasGridFit;
        using(var bg=new LinearGradientBrush(new Rectangle(0,0,W,H),C(0x111323),C(0x1a1933),35f))g.FillRectangle(bg,0,0,W,H);
        using(var line=new Pen(Color.FromArgb(32,C(0x9383f7)),1.2f)){
            for(int n=0;n<34;n++){
                var path=new PointF[]{new PointF(-10,355+n*10),new PointF(310,75+n*16),new PointF(800,850-n*15),new PointF(1290,120+n*15)};
                g.DrawBezier(line,path[0],path[1],path[2],path[3]);
            }
        }
        using(var brand=new SolidBrush(C(0xaf9dfe)))g.FillPolygon(brand,new Point[]{new Point(43,59),new Point(59,26),new Point(66,41),new Point(57,59)});
        using(var brand=new SolidBrush(C(0x826af2)))g.FillPolygon(brand,new Point[]{new Point(61,59),new Point(69,44),new Point(77,59)});
        TextAt(g,"Agent Manager",89,21,228,42,24,0xfaf9fe,true);
        TextAt(g,"/   "+room,318,25,600,38,22,0xc4c4d7);
        Box(g,1033,23,201,40,20,0x1e2a35,0x31454d);Dot(g,1054,39,9,0x65ddb7);
        TextAt(g,"Win32 独立桌面",1071,25,156,36,18,0x90e7cf);
        bool doc=mode=="document";
        int fg=doc?0x26314b:0xe4e4ef, muted=doc?0x5b657d:0xa9acbc;
        Box(g,44,91,1190,544,19,doc?0xf3f5fa:0x1b1d2a,doc?0xe4e7ef:0x34364a);
        string state=status.Length==0?(agent.Length==0?"未分配":"就绪"):status;
        bool empty=agent.Length==0&&body.Length==0&&title.Length==0;
        PageLabel="";
        if(empty){
            using(var pen=new Pen(C(0xaa98ff),4)){
                Box(g,581,213,118,80,12,0x292743,0x4c4374);
                g.DrawLine(pen,619,308,661,308);g.DrawLine(pen,640,294,640,308);
                g.DrawLine(pen,626,253,654,253);g.DrawLine(pen,640,239,640,267);
            }
            TextAt(g,"等待分配 Agent",188,329,904,63,35,fg,true,true);
            TextAt(g,"桌面已就绪。回到管理面板选择执行者，随时开始任务。",135,394,1010,48,22,muted,false,true);
        } else {
            TextAt(g,agent.Length>0?agent:"未分配",78,114,540,44,24,doc?0x6049bb:0xb8acff,true);
            TextAt(g,state,629,113,564,44,20,muted,false,true);
            using(var p=new Pen(C(doc?0xd2d8e3:0x383a50),1))g.DrawLine(p,82,178,1196,178);
            TextAt(g,title.Length==0?(doc?"工作文稿":"等待任务"):title,79,196,1110,50,27,fg,true);
            string text=body.Length>0?body:"已关联此桌面，当前没有任务内容。";
            using(var font=new Font("Microsoft YaHei UI",21,FontStyle.Regular,GraphicsUnit.Pixel))
            using(var b=new SolidBrush(C(body.Length>0?fg:muted)))
            using(var fmt=new StringFormat()){
                fmt.FormatFlags=StringFormatFlags.LineLimit;fmt.Trimming=StringTrimming.None;
                var rect=Rect(81,262,1110,315);
                var starts=new List<int>{0};int n=0;
                while(n<text.Length&&starts.Count<=160){
                    int chars,lines;
                    g.MeasureString(text.Substring(n,Math.Min(6000,text.Length-n)),font,rect.Size,fmt,out chars,out lines);
                    if(chars<1)break;
                    n+=chars;if(n<text.Length)starts.Add(n);
                }
                int which=Math.Min(page,starts.Count-1);
                int end=which+1<starts.Count?starts[which+1]:Math.Min(text.Length,starts[which]+6000);
                g.DrawString(text.Substring(starts[which],end-starts[which]),font,b,rect,fmt);
                if(starts.Count>1){
                    PageLabel=(which+1)+" / "+starts.Count;
                    TextAt(g,"第 "+PageLabel+" 页",996,578,204,36,17,muted,false,true);
                }
            }
        }
        TextAt(g,"桌面   "+label+"     /     "+(doc?"文稿":"任务窗口"),46,655,573,40,18,0x9fa2bc);
        TextAt(g,"管理器工作窗口   ·   预览只读",902,655,350,40,18,0xaaaac3);
    }
    protected override void OnPaint(PaintEventArgs e){PaintPage(e.Graphics);}
    protected override void WndProc(ref Message m) {
        // PrintWindow delivers WM_PRINT or WM_PRINTCLIENT. Respond in the
        // window's owning thread, including when DWM is not presenting it.
        if((m.Msg==0x0317||m.Msg==0x0318)&&m.WParam!=P.Zero){
            using(var g=Graphics.FromHdc(m.WParam))PaintPage(g);
            m.Result=(P)1;return;
        }
        base.WndProc(ref m);
    }
}

static class RoomHost {
    const string User="user32.dll", Kernel="kernel32.dll";
    [StructLayout(LayoutKind.Sequential)] struct Limits{
        public long time1,time2; public uint flags;public UIntPtr min,max;public uint count;public UIntPtr affinity;
        public uint priority,scheduling;public ulong ro,wo,oo,rb,wb,ob;public UIntPtr pm,jm,pp,jp;
    }
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct SI {public int cb;public string reserved,desktop,title;public int x,y,w,h,cx,cy,fill,flags;public short show,extra;public P data,stdin,stdout,stderr;}
    [StructLayout(LayoutKind.Sequential)] struct PI{public P process,thread;public int pid,tid;}
    [DllImport(Kernel,SetLastError=true)] static extern P CreateJobObject(P attr,string name);
    [DllImport(Kernel,SetLastError=true)] static extern bool SetInformationJobObject(P j,int info,ref Limits data,int len);
    [DllImport(Kernel,SetLastError=true)] static extern bool SetInformationJobObject(P j,int info,ref uint data,int len);
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct SIEx{public SI startup;public P attributes;}
    [DllImport(Kernel,SetLastError=true)] static extern bool InitializeProcThreadAttributeList(P list,int count,uint flags,ref P size);
    [DllImport(Kernel,SetLastError=true)] static extern bool UpdateProcThreadAttribute(P list,int flags,P attribute,P value,P size,P previousValue,P resultSize);
    [DllImport(Kernel)] static extern void DeleteProcThreadAttributeList(P attributes);
    [DllImport(Kernel,SetLastError=true)] static extern bool IsProcessInJob(P process,P job,out bool result);
    [DllImport(Kernel,CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string app,StringBuilder cmd,P proc,P thread,bool inherit,int flags,P env,string cwd,ref SIEx si,out PI pi);
    [DllImport(Kernel)] static extern bool CloseHandle(P h);

    [DllImport(Kernel)] static extern uint GetCurrentThreadId();
    [DllImport(Kernel)] static extern uint GetCurrentProcessId();
    [DllImport(Kernel)] static extern uint WaitForSingleObject(P h,uint ms);
    [DllImport(Kernel)] static extern uint SetErrorMode(uint mode);
    [DllImport(User,CharSet=CharSet.Unicode,SetLastError=true)] static extern P CreateDesktop(string name,P device,P devmode,int flags,uint access,P sa);
    [DllImport(User,SetLastError=true)] static extern bool CloseDesktop(P d);
    [DllImport(User,SetLastError=true)] static extern bool SetThreadDesktop(P d);
    [DllImport(User)] static extern P GetThreadDesktop(uint tid);
    [DllImport(User)] static extern P GetProcessWindowStation();
    [DllImport(User,SetLastError=true)] static extern P OpenInputDesktop(int flags,bool inherit,uint access);
    [DllImport(User,CharSet=CharSet.Unicode,SetLastError=true)] static extern bool GetUserObjectInformation(P h,int idx,StringBuilder s,int len,out int count);
    [DllImport(User)] static extern uint GetWindowThreadProcessId(P hwnd,out uint pid);
    delegate bool EnumProc(P h,P state);
    [DllImport(User,SetLastError=true)] static extern bool EnumDesktopWindows(P d,EnumProc visit,P param);
    [DllImport(User,SetLastError=true)] static extern bool PrintWindow(P hwnd,P dc,uint flags);
    [DllImport(User)] static extern bool SetProcessDPIAware();
    static P desk,hwnd;
    const uint uiLimits=0xde;
    static readonly List<Slot> slots=new List<Slot>();
    class Slot {public P process; public P job;}
    static string desktop,original;
    static RoomWindow form;
    static Exception uiError;
    static ManualResetEvent ready=new ManualResetEvent(false);
    static volatile bool closing;
    public class Command{
        public string op,id,name,agent,title,status,body,mode,node,worker,cwd;
        public string[] args;
        public int? page;
    }
    static string Name(P h){
        var b=new StringBuilder(256);int count;
        if(h==P.Zero || !GetUserObjectInformation(h,2,b,b.Capacity*2,out count))throw new Win32Exception();
        return b.ToString();
    }
    static void Ensure(bool ok){if(!ok)throw new Win32Exception(Marshal.GetLastWin32Error());}
    static void CheckWindow(){
        if(Name(GetThreadDesktop(GetCurrentThreadId()))!=desktop||desktop==original)throw new Exception("desktop mismatch");
        uint pid;var tid=GetWindowThreadProcessId(hwnd,out pid);
        if(pid!=GetCurrentProcessId()||tid!=GetCurrentThreadId())throw new Exception("window mismatch");
        bool found=false;
        Ensure(EnumDesktopWindows(desk,(h,x)=>{if(h==hwnd)found=true;return true;},P.Zero));
        if(!found)throw new Exception("window moved");
        var input=OpenInputDesktop(0,false,1);
        if(input==P.Zero)throw new Exception("input desktop unavailable");
        try{if(Name(input)==desktop)throw new Exception("unexpected interactive desktop");}
        finally{CloseDesktop(input);}
    }
    static string Quote(string v){
        StringBuilder text=new StringBuilder("\"");int slashes=0;
        foreach(char c in v){
            if(c=='\\'){slashes++;continue;}
            if(c=='"')text.Append('\\',2*slashes+1);
            else text.Append('\\',slashes);
            text.Append(c);slashes=0;
        }
        return text.Append('\\',2*slashes).Append('"').ToString();
    }
    // Windows does not permit nested Chromium sandbox jobs under UI-restricted
    // parent jobs. Use two siblings on one desktop with an atomic JOB_LIST
    // assignment. Only the fixed browser worker gets its own lifecycle-only job.
    static P BrowserEnvironment(){
        // The browser-only process has no reason to see API credentials.
        var allowed=new SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        foreach(string key in new[]{"APPDATA","LOCALAPPDATA","PATH","PATHEXT","SYSTEMROOT","WINDIR","COMSPEC","HOME","HOMEDRIVE","HOMEPATH","USERPROFILE","USERDOMAIN","USERNAME","TMP","TEMP","TMPDIR","LANG","LC_ALL","ProgramFiles","ProgramFiles(x86)","ProgramW6432","CommonProgramFiles","CommonProgramFiles(x86)","CommonProgramW6432","ProgramData","SystemDrive","PROCESSOR_ARCHITECTURE","OS"}) {
            string value=Environment.GetEnvironmentVariable(key);
            if(value!=null)allowed[key]=value;
        }
        var block=new StringBuilder();
        foreach(var pair in allowed)block.Append(pair.Key).Append('=').Append(pair.Value).Append('\0');
        return Marshal.StringToHGlobalUni(block.Append('\0').ToString());
    }
    static PI CreateOwned(Command init, StringBuilder command, bool browser){
        var slot=new Slot{job=CreateJobObject(P.Zero,null)};Ensure(slot.job!=P.Zero);
        slots.Add(slot);var limits=new Limits{flags=0x2000}; // KILL_ON_JOB_CLOSE
        Ensure(SetInformationJobObject(slot.job,9,ref limits,Marshal.SizeOf(typeof(Limits))));
        if(!browser){
            uint ui=uiLimits;Ensure(SetInformationJobObject(slot.job,4,ref ui,4));
        }
        var size=P.Zero;InitializeProcThreadAttributeList(P.Zero,1,0,ref size);Ensure(size!=P.Zero);
        var list=Marshal.AllocHGlobal(size);var value=Marshal.AllocHGlobal(P.Size);bool valid=false;
        try{
            Marshal.WriteIntPtr(value,slot.job);
            valid=InitializeProcThreadAttributeList(list,1,0,ref size);Ensure(valid);
            Ensure(UpdateProcThreadAttribute(list,0,(P)0x2000D,value,(P)P.Size,P.Zero,P.Zero));
            var si=new SIEx{attributes=list,startup=new SI{cb=Marshal.SizeOf(typeof(SIEx)),desktop=@"WinSta0\"+desktop}};
            PI result;
            P env=browser?BrowserEnvironment():P.Zero;
            try{
                // CREATE_NO_WINDOW, EXTENDED_STARTUPINFO_PRESENT, CREATE_UNICODE_ENVIRONMENT
                Ensure(CreateProcess(init.node,command,P.Zero,P.Zero,false,0x08080400,env,init.cwd,ref si,out result));
            }finally{if(env!=P.Zero)Marshal.FreeHGlobal(env);}
            slot.process=result.process;
            CloseHandle(result.thread);
            bool owned;Ensure(IsProcessInJob(result.process,slot.job,out owned));Ensure(owned);
            return result;
        }finally{
            if(valid)DeleteProcThreadAttributeList(list);
            Marshal.FreeHGlobal(value);Marshal.FreeHGlobal(list);
        }
    }
    static void Reap(){
        foreach(var slot in slots){
            if(slot.process!=P.Zero)WaitForSingleObject(slot.process,500);
            CloseHandle(slot.job); // owner handle is never inherited
            if(slot.process!=P.Zero){ WaitForSingleObject(slot.process,1500); CloseHandle(slot.process); }
        }
    }
    static int Launch(Command init,bool browser){
        if(String.IsNullOrEmpty(init.worker))return 0;
        if(!String.Equals(init.worker,TrustedRoom.Worker,StringComparison.OrdinalIgnoreCase)||
           !String.Equals(init.node,TrustedRoom.Node,StringComparison.OrdinalIgnoreCase)||
           !Path.IsPathRooted(init.worker)||!Path.IsPathRooted(init.node)||
           !String.Equals(Path.GetFileName(init.node),"node.exe",StringComparison.OrdinalIgnoreCase)||
           Path.GetFileName(init.worker)!="room-worker.mjs"||
           Path.GetFileName(Path.GetDirectoryName(init.worker))!="server")
            throw new Exception("invalid worker");
        if(init.args==null||init.args.Length!=(browser?5:4)||init.args[0]!="__AM_DESKTOP__"||
           (browser&&init.args[4]!="browser")||!Path.IsPathRooted(init.args[3])||
           !System.Text.RegularExpressions.Regex.IsMatch(init.args[1],"^am-room-[0-9a-f]{48}$")||
           !System.Text.RegularExpressions.Regex.IsMatch(init.args[2],"^[0-9a-f]{64}$"))
            throw new Exception("invalid worker scope");
        var cmd=new StringBuilder(Quote(init.node)+" "+Quote(init.worker));
        foreach(string x in init.args??new string[0])cmd.Append(' ').Append(Quote(x=="__AM_DESKTOP__"?desktop:x));
        var pi=CreateOwned(init,cmd,browser);
        var monitor=new Thread(delegate(){
            uint result=WaitForSingleObject(pi.process,0xffffffff);
            Thread.Sleep(400);
            if(!closing)Environment.Exit(result==0?17:18);
        }){IsBackground=true};
        monitor.Start();
        return pi.pid;
    }
    static void DrawUI(Command init){
        try{
            Ensure(SetThreadDesktop(desk));
            if(Name(GetThreadDesktop(GetCurrentThreadId()))!=desktop)throw new Exception("desktop assignment failed");
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            Application.EnableVisualStyles();
            using(form=new RoomWindow(init.name,init.id)){
                form.Shown+=delegate{hwnd=form.Handle;CheckWindow();ready.Set();};
                Application.Run(form);
            }
        }catch(Exception e){uiError=e;ready.Set();}
        finally{if(!closing&&hwnd!=P.Zero)Environment.Exit(16);}
    }
    static object Execute(Command c){
        CheckWindow();
        if(c.op=="update"){form.Apply(c);return new {ok=true};}
        if(c.op!="capture")throw new Exception("unknown operation");
        form.Refresh();
        using(var bitmap=new Bitmap(1280,720,PixelFormat.Format24bppRgb)){
            using(var g=Graphics.FromImage(bitmap)){
                var dc=g.GetHdc();
                try{Ensure(PrintWindow(hwnd,dc,0));}
                finally{g.ReleaseHdc(dc);}
            }
            using(var stream=new MemoryStream()){
                bitmap.Save(stream,ImageFormat.Png);
                return new {ok=true,png=Convert.ToBase64String(stream.ToArray()),page=form.PageLabel};
            }
        }
    }
    static void Write(object message){Console.Out.WriteLine(json.Serialize(message));Console.Out.Flush();}
    static JavaScriptSerializer json=new JavaScriptSerializer();
    static Command Next(){
        string line=Console.In.ReadLine();
        return line==null?null:json.Deserialize<Command>(line);
    }
    static int Run(){
        SetErrorMode(0x8003);SetProcessDPIAware();
        Console.InputEncoding=new UTF8Encoding(false);Console.OutputEncoding=new UTF8Encoding(false);
        var c=Next(); Guid id;
        if(c==null||c.op!="init"||!Guid.TryParseExact(c.id,"D",out id))throw new Exception("invalid init");
        if(!String.Equals(Name(GetProcessWindowStation()),"WinSta0",StringComparison.OrdinalIgnoreCase))throw new Exception("interactive logon required");
        original=Name(GetThreadDesktop(GetCurrentThreadId()));
        desktop="AM_"+id.ToString("N")+"_"+Guid.NewGuid().ToString("N");
        desk=CreateDesktop(desktop,P.Zero,P.Zero,0,0xC7,P.Zero);
        Ensure(desk!=P.Zero);
        var ui=new Thread(()=>DrawUI(c)){IsBackground=true};ui.Start();
        try{
            if(!ready.WaitOne(9000))throw new Exception("desktop not responding");
            if(uiError!=null)throw uiError;
            int workerPid=Launch(c,false);
            Write(new{ok=true,desktopName=desktop,workerPid=workerPid,station="WinSta0",inputIsDifferent=true,uiRestrictions=uiLimits});
            Command next;
            while((next=Next())!=null&&next.op!="close"){
                try{
                    if(next.op=="browser"){
                        form.Invoke(new Action(CheckWindow));
                        if(slots.Count!=1||workerPid==0)throw new Exception("invalid worker count");
                        var settings=new Command{node=c.node,worker=c.worker,cwd=c.cwd,args=next.args};
                        Write(new{ok=true,workerPid=Launch(settings,true)});
                    }
                    else Write(form.Invoke(new Func<object>(()=>Execute(next))));
                }
                catch(Exception ex){Write(new{ok=false,error=ex.GetBaseException().Message});}
            }
        }finally{
            closing=true;Reap();
            if(ui.IsAlive&&form!=null&&form.IsHandleCreated)
                form.BeginInvoke(new Action(form.Close));
            if(!ui.Join(3000))throw new Exception("desktop thread did not exit");
            Ensure(CloseDesktop(desk));
        }
        Write(new{ok=true,closed=true});return 0;
    }
    static int Main(){
        try{return Run();}
        catch(Exception error){try{Console.Error.WriteLine(error.GetBaseException().Message);}catch{}return 1;}
    }
}

