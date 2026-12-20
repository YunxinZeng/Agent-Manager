// Windows child-session transport. No listeners, external addresses, credentials or system setup.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;

internal static class ChildHost {
  [DllImport("wtsapi32.dll",SetLastError=true)] static extern bool WTSIsChildSessionsEnabled(out bool on);
  [DllImport("wtsapi32.dll",SetLastError=true)] static extern bool WTSGetChildSessionId(out uint id);
  [DllImport("wtsapi32.dll",SetLastError=true)] static extern bool WTSLogoffSession(IntPtr server,uint session,bool wait);
  [DllImport("wtsapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool WTSQuerySessionInformation(IntPtr server,uint id,int cls,out IntPtr data,out uint size);
  [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr p);
  [StructLayout(LayoutKind.Sequential)] struct SessionInfo {
    public uint Id; public IntPtr Station; public int State;
  }
  [DllImport("wtsapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern bool WTSEnumerateSessions(IntPtr server,uint reserved,uint version,out IntPtr sessions,out uint count);
  [DllImport("user32")] static extern bool SetProcessDPIAware();
  [DllImport("kernel32")] static extern uint SetErrorMode(uint mode);
  static uint parentId,child=uint.MaxValue;
  static bool interactive;
  static volatile bool prompted,showOwner;
  static volatile int requested;
  static IntPtr ownerWindow;
  static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
  static volatile int stop;
  static volatile bool abort;
  static ChildAx ax;
  static int missed=0;
  static volatile bool ready,running=true;static int reason=-1,logon=0;
  static string error=null;
  static readonly Stopwatch watch = new Stopwatch();
  static void Emit(object item) {
    try{lock(Json){Console.Out.WriteLine(Json.Serialize(item));Console.Out.Flush();}}catch {abort=true;}
  }
  static bool Enabled(){
    bool on;if(!WTSIsChildSessionsEnabled(out on)) throw new Exception("无法读取子会话状态，错误 "+Marshal.GetLastWin32Error());
    return on;
  }
  static uint GetId(){
    uint id;if(WTSGetChildSessionId(out id))return id;
    int code=Marshal.GetLastWin32Error();
    if(code==1168)return uint.MaxValue;
    throw new Exception("无法确认当前子会话，错误 "+code);
  }
  // Following an aborted Windows sign-in, the parent association may still
  // point to an ID that no longer exists. Never reuse, attach to, disconnect
  // or sign out a listed session, even if Windows reports it as disconnected.
  static bool Occupied(out bool stale){
    stale=false;
    uint id=GetId();
    if(id==uint.MaxValue)return false;
    if(id==0||id==parentId)return true;
    IntPtr list;uint count;
    if(!WTSEnumerateSessions(IntPtr.Zero,0,1,out list,out count))
      throw new Exception("无法枚举 Windows 会话，错误 "+Marshal.GetLastWin32Error());
    try{
      int size=Marshal.SizeOf(typeof(SessionInfo));
      if(list==IntPtr.Zero||count==0||count>65536)throw new Exception("无法确认现有 Windows 会话");
      bool foundParent=false;
      for(int i=0;i<count;i++){
        SessionInfo item=(SessionInfo)Marshal.PtrToStructure(IntPtr.Add(list,i*size),typeof(SessionInfo));
        if(item.Id==id)return true;
        if(item.Id==parentId)foundParent=true;
      }
      if(!foundParent||GetId()!=id)throw new Exception("会话列表已变化，请稍后重试");
      stale=true;return false;
    }finally{if(list!=IntPtr.Zero)WTSFreeMemory(list);}
  }
  static bool Active(uint id){
    IntPtr p;uint bytes;
    if(!WTSQuerySessionInformation(IntPtr.Zero,id,8,out p,out bytes))return false;
    try{return bytes>=4&&Marshal.ReadInt32(p)==0;}finally{WTSFreeMemory(p);}
  }
  static string Account(uint id,int field){
    IntPtr p;uint bytes;
    if(!WTSQuerySessionInformation(IntPtr.Zero,id,field,out p,out bytes))return "";
    try{return bytes<2?"":Marshal.PtrToStringUni(p)??"";}finally{WTSFreeMemory(p);}
  }
  static bool OurId(uint id){
    if(id==0||id==uint.MaxValue||id==parentId||id!=GetId())return false;
    string account=Account(id,5);
    return account.Length>0&&String.Equals(account,Account(parentId,5),StringComparison.OrdinalIgnoreCase)
      &&String.Equals(Account(id,7),Account(parentId,7),StringComparison.OrdinalIgnoreCase);
  }
  static void StopLoop(){
    if(!running)return;
    running=false;Application.ExitThread();
  }
  static void Fatal(string msg){if(error==null && stop==0&&!abort)error=msg;}
  static void Tick(){
    try{
      if(abort||stop!=0||error!=null){StopLoop();return;}
      if(reason>=0){
        if(reason==3335)Fatal("Windows 账户已锁定（3335）。请等待系统解除锁定，不要重复登录。");
        else if(!ready)Fatal("Windows 未完成登录，请检查系统登录窗口。错误 "+reason+"，扩展码 "+ax.Reason);
        else Fatal("Windows 桌面已断开，请重新连接。错误 "+reason+"，扩展码 "+ax.Reason);
        StopLoop();return;
      }
      if(!ready){
        if(watch.Elapsed.TotalSeconds>(interactive?180:55)){
          Fatal("Windows 子会话登录超时。请检查本机账户登录方式与系统策略。登录码 "+logon);
          StopLoop();return;
        }
        if(!ax.LoginCompleted||ax.State!=1)return;
        uint current=GetId();
        if(!OurId(current)||!Active(current))return;
        ax.Verify();
        child=current;ready=true;
        Emit(new {type="ready",sessionId=child,parentSessionId=parentId,pid=Process.GetCurrentProcess().Id,loginComplete=true,active=true,inputBlocked=true,pointerSuppressed=true,clipboard=false,audio=false});
      }else{
        ax.Verify();
        if(ax.State!=1||!ax.LoginCompleted||!OurId(child)||!Active(child)){
          // Remote desktop state notifications and WTS can briefly disagree.
          // The independent input worker still rejects every unverified call.
          if(++missed>=25)throw new Exception("子会话连接失效，请点重新连接");
        }else missed=0;
      }
    }catch(Exception e){Fatal(e.Message);StopLoop();}
  }
  static void WatchPrompt(){
    var elapsed=Stopwatch.StartNew();
    string previous=null;
    bool automatic=true;
    long releaseAt=3800;
    while(showOwner&&!ready&&!abort&&stop==0){
      try{
        string state=LoginWindow.Inspect(ownerWindow,false);
        bool clicked=Interlocked.Exchange(ref requested,0)==1;
        bool first=automatic&&state!="waiting";
        if(first||clicked){
          automatic=false;
          releaseAt=elapsed.ElapsedMilliseconds+2800;
          state=LoginWindow.Inspect(ownerWindow,true);
        }
        if(elapsed.ElapsedMilliseconds>=releaseAt){
          LoginWindow.ReleaseOwner(ownerWindow);releaseAt=Int64.MaxValue;
        }
        if(showOwner&&!ready&&(state!=previous||clicked)){
          Emit(new{type="prompt",state,reply=clicked});
          previous=state;
        }
      }catch{if(showOwner)Emit(new{type="prompt",state="unavailable",reply=true});return;}
      Thread.Sleep(180);
    }
  }
  static void OnInput(){
    try{
      for(;;){
        string s=Console.In.ReadLine();
        if(s==null){abort=true;return;}
        if(s=="show-login"&&interactive&&prompted&&!ready&&showOwner&&stop==0)
           Interlocked.Exchange(ref requested,1);
        if(s=="disconnect"){stop=1;return;}
        if(s=="logoff"){stop=2;return;}
      }
    }catch{abort=true;}
  }
  static void CheckAvailable(){
    if(parentId==0||!Active(parentId))throw new Exception("需要从当前已登录且活动的 Windows 会话启动");
    if(!Enabled())throw new Exception("Windows 子会话未启用，未修改任何系统配置");
    bool stale;
    if(Occupied(out stale))throw new Exception("本机已有子会话，拒绝抢占或注销现有会话");
  }
  static int Run(string[] args){
    int w,h;
    if(args.Length!=3||!Int32.TryParse(args[1],out w)||!Int32.TryParse(args[2],out h)||w<800||w>4096||h<600||h>2160||
        (args[0]!="probe"&&args[0]!="connect"&&args[0]!="probe-login"&&args[0]!="connect-login"))
      throw new Exception("启动参数不正确");
    parentId=(uint)Process.GetCurrentProcess().SessionId;
    bool probe=args[0]=="probe"||args[0]=="probe-login";
    interactive=args[0]=="connect-login"||args[0]=="probe-login";
    using(var mutex=new Mutex(false,@"Local\AgentManager.ChildSession.Holder.1")){
      if(!probe) {
        bool acquired=false;
        try{acquired=mutex.WaitOne(0);}catch(AbandonedMutexException){acquired=true;}
        if(!acquired)throw new Exception("当前用户已有一个 Agent Manager 会话连接，请等待其释放");
        CheckAvailable();
      }
      try{
        using(var frame=new SessionFrame(w,h,interactive)){
          ax=frame.Viewer;
          ax.Prepare(w,h,interactive,Account(parentId,5),Account(parentId,7));ax.Verify();
          if(probe){
            bool stale;bool occupied=Occupied(out stale);
            Emit(new{type="probe",enabled=Enabled(),occupied=occupied,stale=stale,connected=ax.State,
              parentSessionId=parentId,hidden=true,childMode=true,credentialPrompt=interactive,credentialSaving=false,inputBlocked=true,
              pointerSuppressed=true,grabFocus=false,clipboard=false,driveRedirection=false,audio=false});
            return 0;
          }
          ax.Connecting=delegate{Emit(new{type="connecting"});};
          ax.Connected=delegate{showOwner=false;frame.Park();Emit(new{type="connected"});};
          ax.LoginComplete=delegate{showOwner=false;frame.Park();Emit(new{type="login"});};
          ax.AuthenticationPrompt=delegate{
            if(interactive&&!ready&&!ax.LoginCompleted){
              Emit(new{type="authentication",pid=Process.GetCurrentProcess().Id});
              if(!prompted){
                prompted=true;
                new Thread(WatchPrompt){IsBackground=true}.Start();
              }
            }
            else Fatal("Windows 要求凭据，本次连接已停止，不自动输入或保存密码");
          };
          ax.Disconnected=delegate(int n){reason=n;};
          ax.LogonError=delegate(int n){logon=n;Emit(new{type="logon",code=n});};
          ax.FatalError=delegate(int n){Fatal("远程桌面内部错误 "+n);};
          ax.Warning=delegate(int n){Emit(new{type="warning",code=n});};
          using(var timer=new System.Windows.Forms.Timer()){
            timer.Interval=200;timer.Tick+=delegate{Tick();};
            new Thread(OnInput){IsBackground=true}.Start();
            try{
              CheckAvailable();if(stop==0&&!abort){
                if(interactive){
                  ownerWindow=frame.Handle;frame.ShowLoginOwner();showOwner=true;
                  Emit(new{type="interactive",timeout=180});
                }
                watch.Start();timer.Start();ax.Start();Application.Run();timer.Stop();
              }
              if(!abort&&stop==2){
                if(!ready||!ax.LoginCompleted||ax.State!=1||!OurId(child))throw new Exception("会话所有权已失效，拒绝注销");
                if(!WTSLogoffSession(IntPtr.Zero,child,false))throw new Exception("无法注销子会话，错误 "+Marshal.GetLastWin32Error());
                Emit(new{type="logoffRequested",sessionId=child});
                var limit=Stopwatch.StartNew();
                while(limit.Elapsed.TotalSeconds<10&&OurId(child)){Application.DoEvents();Thread.Sleep(100);}
                if(OurId(child))throw new Exception("Windows 仍在注销子会话，请先核实状态");
                Emit(new{type="logoff",sessionId=child});
              }
            }finally{showOwner=false;timer.Stop();ax.Stop();}
          }
          if(error!=null)throw new Exception(error);
          Emit(new{type="closed",logoff=stop==2});
          return 0;
        }
      }finally{if(!probe)mutex.ReleaseMutex();}
    }
  }
  [STAThread] public static int Main(string[] args){
    SetErrorMode(0x8003);SetProcessDPIAware();Console.OutputEncoding=new UTF8Encoding(false);
    Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
    try{return Run(args);}catch(Exception e){Emit(new{type="error",error=e.Message});return 1;}
  }
}
