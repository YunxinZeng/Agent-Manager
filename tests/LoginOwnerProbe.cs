// Isolated Windows test. Never calls Connect or opens any credential dialog.
using System;
using System.Diagnostics;
using System.Threading;
using System.Windows.Forms;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
class LoginOwnerProbe {
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr mode,int flags,int access,IntPtr security);
 [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desk);
 [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(int tid);
 [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(int flags,bool inherit,int access);
 [DllImport("user32.dll")] static extern bool SetThreadDesktop(IntPtr desk);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr handle,int n,StringBuilder buf,int size,out int need);
 [DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
 static string NameOf(IntPtr desk){
    int n;var buf=new StringBuilder(256);if(desk==IntPtr.Zero||!GetUserObjectInformation(desk,2,buf,512,out n))throw new Exception("desktop unavailable");
    return buf.ToString();
 }
 static void Require(bool ok,string why){if(!ok)throw new Exception(why);}
 static void Pump(){for(int i=0;i<8;i++){Application.DoEvents();Thread.Sleep(12);}}
 static void Test(){
   using(var owner=new SessionFrame(1600,900,true)){
     var ax=owner.Viewer;ax.Prepare(1600,900,true,"test","");ax.Verify();
     Require(!owner.Visible&&ax.State==0,"unexpected startup");
     owner.ShowLoginOwner();Pump();ax.Verify();
     Require(owner.Visible&&owner.ShowInTaskbar&&!ax.Visible&&ax.State==0,"owner unavailable");
     Require(LoginWindow.Inspect(owner.Handle,false)=="waiting","unrelated windows misidentified");
     using(var sample=new Form()){
       sample.StartPosition=FormStartPosition.Manual;
       sample.Bounds=new Rectangle(owner.Left+85,owner.Top+90,280,210);
       sample.Show(owner);Pump();
       string displayed=LoginWindow.Measure(sample.Handle);
       Require(displayed=="visible"||displayed=="foreground","native child not visible: "+displayed);
       Require(LoginWindow.Inspect(owner.Handle,false)=="waiting","unrelated own popup matched");
       LoginWindow.ReleaseOwner(owner.Handle);
       using(var covering=new Form()){
         covering.StartPosition=FormStartPosition.Manual;covering.Bounds=sample.Bounds;
         covering.TopMost=true;covering.Show();Pump();
         Require(LoginWindow.Measure(sample.Handle)=="covered","occlusion not detected");
         covering.TopMost=false;
         LoginWindow.RaiseOwner(owner.Handle);Pump();
         Require(LoginWindow.Measure(sample.Handle)!="covered","owner restore failed");
       }
     }
     owner.Park();Pump();ax.Verify();
     Require(!owner.Visible&&!ax.Visible&&ax.State==0,"did not hide");
   }
 }
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
 struct STARTUPINFO{
   public int cb; public string reserved,desktop,title;
   public int x,y,cx,cy,countX,countY,fill,flags;
   public short show,pad; public IntPtr reservedptr,input,output,error;
 }
 [StructLayout(LayoutKind.Sequential)] struct PI{public IntPtr process,thread;public int pid,tid;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 static extern bool CreateProcess(string app,StringBuilder cmd,IntPtr p,IntPtr t,bool inherit,int flags,IntPtr env,string cwd,ref STARTUPINFO info,out PI pi);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h,int timeout);
 [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h,out int code);
 [STAThread] static int Main(string[] args){
   var exe=System.Reflection.Assembly.GetExecutingAssembly().Location;
   string note=exe+".log";
   if(args.Length==1){
     try{
       IntPtr current=OpenInputDesktop(0,false,1);
       try{
         Require(args[0].StartsWith("AM_Login_Test_")&&NameOf(GetThreadDesktop(GetCurrentThreadId()))==args[0]&&NameOf(current)!=args[0],"refusing active desktop");
       }finally{CloseDesktop(current);}
       Test();return 0;
     }catch(Exception e){System.IO.File.WriteAllText(note,e.ToString());return 7;}
   }
   string name="AM_Login_Test_"+Guid.NewGuid().ToString("N");
   IntPtr test=CreateDesktop(name,IntPtr.Zero,IntPtr.Zero,0,0x1ff,IntPtr.Zero);
   if(test==IntPtr.Zero)return 3;
   try{
     var si=new STARTUPINFO{cb=Marshal.SizeOf(typeof(STARTUPINFO)),desktop=@"WinSta0\"+name,flags=1,show=0};
     PI process;
     Require(CreateProcess(exe,new StringBuilder("\""+exe+"\" "+name),IntPtr.Zero,IntPtr.Zero,false,0x08000000,IntPtr.Zero,null,ref si,out process),"create probe failed");
     int code=15;
     try{if(WaitForSingleObject(process.process,8500)==0)GetExitCodeProcess(process.process,out code);}
     finally{CloseHandle(process.thread);CloseHandle(process.process);}
     if(code==0)Console.WriteLine("isolated owner, overlap, restore and park verified");
     else if(System.IO.File.Exists(note))Console.Error.WriteLine(System.IO.File.ReadAllText(note));
     return code;
   }finally{CloseDesktop(test);}
 }
}
