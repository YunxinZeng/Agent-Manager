// UTF-8. Local test fixture. No network, global hotkeys, input hooks, desktop switching or external application access.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using P = System.IntPtr;

static class DeskCheck {
  const string dll="user32.dll";
  [DllImport(dll,CharSet=CharSet.Unicode,SetLastError=true)] static extern P CreateDesktop(string name,P a,P b,int flags,uint access,P sa);
  [DllImport(dll)] static extern bool CloseDesktop(P desktop);
  [DllImport(dll,SetLastError=true)] static extern bool SetThreadDesktop(P desktop);
  [DllImport(dll)] static extern P GetThreadDesktop(uint tid);
  [DllImport("kernel32")] static extern uint GetCurrentThreadId();
  [DllImport(dll,CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(P h,int index,StringBuilder name,int length,out int bytes);
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
  struct SI { public int cb; public string r,desktop,title; public int x,y,w,h,xc,yc,fill,flags; public short show,unused; public P reserved,stdin,stdout,stderr; }
  [StructLayout(LayoutKind.Sequential)] struct PI { public P proc,thread; public int pid,tid; }
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string exe,StringBuilder cmd,P a,P b,bool inherit,int flags,P env,string dir,ref SI si,out PI pi);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(P h);
  [DllImport(dll,CharSet=CharSet.Unicode)] static extern P FindWindow(string cls,string name);
  [DllImport(dll)] static extern uint GetWindowThreadProcessId(P h,out int pid);
  [DllImport(dll,CharSet=CharSet.Unicode)] static extern int GetClassName(P h,StringBuilder buffer,int n);
  delegate bool EnumProc(P h,P state);
  [DllImport(dll)] static extern bool EnumChildWindows(P h,EnumProc callback,P state);
  [DllImport(dll)] static extern bool EnumDesktopWindows(P d,EnumProc callback,P state);
  [DllImport(dll)] static extern P GetAncestor(P h,uint flag);
  [DllImport(dll,CharSet=CharSet.Unicode)] static extern P SendMessageTimeout(P h,uint msg,P w,StringBuilder l,uint flags,uint ms,out P result);
  [DllImport(dll)] static extern bool PrintWindow(P h,P dc,uint flags);
  [DllImport(dll)] static extern bool RedrawWindow(P h, P rect, P region, uint flags);
  [DllImport(dll)] static extern P GetForegroundWindow();
  [DllImport(dll)] static extern uint GetClipboardSequenceNumber();
  [DllImport(dll)] static extern bool GetCursorPos(out Point p);
  [DllImport(dll)] static extern bool GetWindowRect(P h,out Rectangle bounds);
  [DllImport(dll)] static extern bool SetProcessDPIAware();
  static string Name(P d) {
    int n; var s=new StringBuilder(256);
    if(d==P.Zero || !GetUserObjectInformation(d,2,s,512,out n))throw new Exception("desktop unavailable");
    return s.ToString();
  }
  static string Desktop() {return Name(GetThreadDesktop(GetCurrentThreadId()));}
  static string token,host;
  static volatile bool done;
  static Exception failure;
  static int owner;
  static P desk;
  static string preview;
  static int captures;
  static P Checked(P h) {
    int pid; var tid=GetWindowThreadProcessId(h,out pid);
    if(h==P.Zero || tid==0 || owner!=pid || Desktop()!=token)throw new Exception("window outside fixture");
    P top=GetAncestor(h,2);bool found=false;
    EnumDesktopWindows(desk,(w,unused)=>{if(w==top){found=true;return false;}return true;},P.Zero);
    if(!found)throw new Exception("target not in private desktop");
    return h;
  }
  static P Send(P h,uint msg,int w,StringBuilder data) {
    P result;
    if(SendMessageTimeout(Checked(h),msg,(P)w,data,2,1200,out result)==P.Zero) throw new Exception("message timeout");
    return result;
  }
  static string TextOf(P h) {
    var s=new StringBuilder(256);
    Send(h,13,256,s);return s.ToString();
  }
  static void Grab(P h,int step) {
    if(preview=="off")return;
    if(!RedrawWindow(Checked(h),P.Zero,P.Zero,0x181))throw new Exception("redraw failed");
    Thread.Sleep(55);
    Rectangle r;
    if(!GetWindowRect(Checked(h),out r))throw new Exception("no window bounds");
    using(var bitmap=new Bitmap(r.Width-r.X,r.Height-r.Y,PixelFormat.Format24bppRgb)) {
      using(var g=Graphics.FromImage(bitmap)){
        var dc=g.GetHdc();
        try{if(!PrintWindow(Checked(h),dc,2))throw new Exception("cannot capture fixture");}
        finally{g.ReleaseHdc(dc);}
      }
      bitmap.Save("form-"+step+".png",ImageFormat.Png);
      captures++;
    }
  }
  static void Fixture() {
    if(!token.StartsWith("Study_") || token.Length!=38 || Desktop()!=token)return;
    Application.EnableVisualStyles();
    using(var f=new Form()){
      f.Text=token; f.AutoScaleMode=AutoScaleMode.None; f.FormBorderStyle=FormBorderStyle.None;
      f.ClientSize=new Size(580,268); f.BackColor=Color.FromArgb(243,248,247); f.ForeColor=Color.FromArgb(19,43,61);
      f.StartPosition=FormStartPosition.Manual;f.Location=new Point(18,18);
      f.ShowInTaskbar=false;
      f.Font=new Font("Microsoft YaHei UI",12);
      var title=new Label{Text="后台表单   /   控件操作验证",Font=new Font(f.Font.FontFamily,17,FontStyle.Bold),Left=28,Top=23,Width=520,Height=46};
      var field=new TextBox{Left=30,Top=98,Width=365,Font=new Font("Consolas",17)};
      var btn=new Button{Text="确认录入",Left=412,Top=94,Width=138,Height=43,FlatStyle=FlatStyle.Flat,BackColor=Color.FromArgb(20,105,91),ForeColor=Color.White};
      var status=new TextBox{Left=30,Top=176,Width=525,ReadOnly=true,BorderStyle=BorderStyle.None,BackColor=f.BackColor,ForeColor=f.ForeColor,Text="等待录入"};
      var foot=new Label{Text="Windows Forms     /     本地测试窗口",Left=28,Top=219,Width=520,Height=32,ForeColor=Color.FromArgb(63,93,110),Font=new Font(f.Font.FontFamily,10)};
      int n=0;
      btn.Click+=delegate {status.Text="已提交 "+(++n)+" 笔     "+field.Text;};
      f.Controls.AddRange(new Control[]{title,field,btn,status,foot});
      using(var timeout=new System.Windows.Forms.Timer()){timeout.Interval=25000;timeout.Tick+=delegate{f.Close();};timeout.Start();Application.Run(f);}
    }
  }
  static void Usage(Process a,Process b,string phase){
    a.Refresh();b.Refresh();
    Console.WriteLine(phase+" private_bytes(controller,app)="+a.PrivateMemorySize64+","+b.PrivateMemorySize64+" working_set_bytes="+a.WorkingSet64+","+b.WorkingSet64+" total_cpu_ms="+(a.TotalProcessorTime+b.TotalProcessorTime).TotalMilliseconds);
  }
  static void Exercise(){
    Process child=null; P top=P.Zero;
    try{
      if(!SetThreadDesktop(desk) || Desktop()!=token || token==host)throw new Exception("invalid desktop");
      var si=new SI{cb=Marshal.SizeOf(typeof(SI)),desktop=@"WinSta0\"+token};
      PI pi;
      string exe=System.Reflection.Assembly.GetExecutingAssembly().Location;
      if(!CreateProcess(exe,new StringBuilder("\""+exe+"\" "+token),P.Zero,P.Zero,false,0x08000000,P.Zero,null,ref si,out pi))throw new Exception("fixture launch failed");
      owner=pi.pid; CloseHandle(pi.thread);child=Process.GetProcessById(owner);
      var procHandle=child.Handle;CloseHandle(pi.proc);
      var timer=Stopwatch.StartNew();
      while(timer.ElapsedMilliseconds<4000 && (top=FindWindow(null,token))==P.Zero) Thread.Sleep(20);
      Checked(top);Thread.Sleep(350);
      P field=P.Zero,button=P.Zero,status=P.Zero;
      EnumChildWindows(top,(h,unused)=>{
        var name=new StringBuilder(150);GetClassName(Checked(h),name,150);
        var cls=name.ToString().ToUpperInvariant();
        if(cls.Contains(".BUTTON."))button=h;
        if(cls.Contains(".EDIT.")){if(TextOf(h)=="等待录入")status=h;else field=h;}
        return true;
      },P.Zero);
      Checked(field);Checked(status);Checked(button);
      Console.WriteLine("different_desktop=True different_pid=True");
      var parent=Process.GetCurrentProcess();
      Console.WriteLine("preview="+preview);
      Usage(parent,child,"ready");
      Grab(top,0);
      var t=Stopwatch.StartNew();
      long next=0;
      for(int i=1;i<=50;i++){
        string v="DESK-"+i.ToString("000");
        Send(field,12,0,new StringBuilder(v));
        if(TextOf(field)!=v)throw new Exception("field mismatch "+i);
        Send(button,0xF5,0,null);
        if(TextOf(status)!="已提交 "+i+" 笔     "+v)throw new Exception("result mismatch "+i);
        if(i==1 || i==25 || i==50 || (preview=="watch" && t.ElapsedMilliseconds>=next)){next=t.ElapsedMilliseconds+125;Grab(top,i);}
        int wait=(int)(i*60-t.ElapsedMilliseconds);
        if(wait>0)Thread.Sleep(wait);
      }
      Console.WriteLine("submitted_verified=50 snapshots="+captures+" workload_ms="+t.ElapsedMilliseconds);
      Usage(parent,child,"after");
      Thread.Sleep(3000);
      Usage(parent,child,"idle3s");
    }catch(Exception ex){failure=ex;Console.WriteLine(ex.Message+" "+ex.StackTrace);}
    finally{
      if(child!=null){
        try{ if(top!=P.Zero && !child.HasExited) Send(top,0x10,0,null); }catch{}
        if(!child.WaitForExit(2200)){child.Kill();child.WaitForExit();failure=new Exception("fixture timed out");}
        try {Console.WriteLine("fixture_exit="+child.ExitCode);}catch(InvalidOperationException){Console.WriteLine("fixture_exited");}
        child.Dispose();
      }
      done=true;
    }
  }
  [STAThread] static int Main(string[] args) {
    SetProcessDPIAware();Thread.CurrentThread.CurrentCulture=CultureInfo.InvariantCulture;
    if(args.Length==1){token=args[0];try{Fixture();return 0;}catch(Exception e){File.WriteAllText("fault.txt",e.ToString());return 2;}}
    preview=Environment.GetEnvironmentVariable("DESK_CHECK_PREVIEW")??"samples";
    host=Desktop();token="Study_"+Guid.NewGuid().ToString("N");
    desk=CreateDesktop(token,P.Zero,P.Zero,0,0xC7,P.Zero);
    if(desk==P.Zero){Console.WriteLine("CreateDesktop failed "+Marshal.GetLastWin32Error());return 1;}
    var worker=new Thread(Exercise){IsBackground=true};
    P fg=GetForegroundWindow();uint seq=GetClipboardSequenceNumber();
    Point last;bool ok=GetCursorPos(out last);int f=0,c=0,p=0,samples=0,missing=0;
    var clock=Stopwatch.StartNew();worker.Start();
    while(!done){
      var now=GetForegroundWindow(); if(now!=fg)f++;fg=now;
      var clip=GetClipboardSequenceNumber();if(clip!=seq)c++;seq=clip;
      Point pos;bool sample=GetCursorPos(out pos);
      if(!sample || now==P.Zero)missing++;
      if(sample && ok && pos!=last)p++;last=pos;ok=sample;
      samples++; Thread.Sleep(5);
    }
    worker.Join();
    bool closed=CloseDesktop(desk);
    Console.WriteLine("duration_ms="+clock.ElapsedMilliseconds+" samples="+samples+" foreground_changes="+f+" clipboard_changes="+c+" cursor_changes="+p+" incomplete_samples="+missing+" closed="+closed);
    if(failure!=null){Console.WriteLine(failure);return 1;}
    return closed?0:1;
  }
}
