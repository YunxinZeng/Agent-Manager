// Only examine our own explicit sign-in and its Windows-owned modal.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

internal static class LoginWindow {
 delegate bool Visitor(IntPtr hwnd,IntPtr data);
 [DllImport("user32")] static extern bool EnumWindows(Visitor visit,IntPtr data);
 [DllImport("user32")] static extern IntPtr GetWindow(IntPtr hwnd,int flag);
 [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out int pid);
 [DllImport("user32")] static extern bool IsWindowVisible(IntPtr hwnd);
 [DllImport("user32")] static extern bool IsIconic(IntPtr hwnd);
 [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr hwnd);
 [DllImport("user32")] static extern IntPtr GetForegroundWindow();
 [DllImport("user32")] static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int w,int h,uint flags);
 [DllImport("user32")] static extern bool ShowWindowAsync(IntPtr hwnd,int flag);
 [DllImport("user32")] static extern bool FlashWindow(IntPtr hwnd,bool invert);
 [DllImport("user32")] static extern bool GetWindowRect(IntPtr h,out RECT rect);
 [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr h,int kind);
 [DllImport("user32")] static extern IntPtr WindowFromPoint(POINT p);
 [DllImport("user32")] static extern IntPtr MonitorFromWindow(IntPtr h,int flags);
 [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr h,int a,out int val,int len);
 [StructLayout(LayoutKind.Sequential)] struct RECT { public int l,t,r,b; }
 [StructLayout(LayoutKind.Sequential)] struct POINT { public int x,y; }
 static int Pid(IntPtr h){int p=0;if(h!=IntPtr.Zero)GetWindowThreadProcessId(h,out p);return p;}
 static readonly int self=Process.GetCurrentProcess().Id;
 const uint KeepBounds=0x0001|0x0002|0x0010|0x4000;
 internal static bool VisibleOwner(IntPtr h){
   return h!=IntPtr.Zero&&Pid(h)==self&&IsWindowVisible(h)&&!IsIconic(h)&&MonitorFromWindow(h,0)!=IntPtr.Zero;
 }
 // Change only the manager's own owner. Windows maintains its own popup
 // ordering. No keystrokes, hook, thread attachment or credential access.
 internal static void RaiseOwner(IntPtr owner){
   if(Pid(owner)!=self)return;
   if(IsIconic(owner))ShowWindowAsync(owner,9);
   SetWindowPos(owner,new IntPtr(-1),0,0,0,0,KeepBounds);
   SetForegroundWindow(owner);
 }
 internal static void ReleaseOwner(IntPtr owner){
   if(Pid(owner)==self)SetWindowPos(owner,new IntPtr(-2),0,0,0,0,KeepBounds);
 }
 static IntPtr Dialog(IntPtr owner){
   IntPtr found=IntPtr.Zero;
   if(Pid(owner)!=self)return found;
   EnumWindows(delegate(IntPtr w,IntPtr data){
     if(!IsWindowVisible(w))return true;
     IntPtr parent=GetWindow(w,4);
     if(Pid(parent)!=self||(parent!=owner&&GetAncestor(parent,2)!=owner))return true;
     try{
       using(var p=Process.GetProcessById(Pid(w))){
        if(p.SessionId!=Process.GetCurrentProcess().SessionId||
          !String.Equals(p.ProcessName,"CredentialUIBroker",StringComparison.OrdinalIgnoreCase))return true;
        found=w;return false;
       }
     }catch{return true;}
   },IntPtr.Zero);
   return found;
 }
 internal static string Measure(IntPtr w){
   if(w==IntPtr.Zero||!IsWindowVisible(w))return "waiting";
   RECT r;int cloaked;
   if(IsIconic(w)||MonitorFromWindow(w,0)==IntPtr.Zero||!GetWindowRect(w,out r)||
      (DwmGetWindowAttribute(w,14,out cloaked,4)==0&&cloaked!=0))return "covered";
   for(int x=1;x<=3;x++)for(int y=1;y<=3;y++){
     var p=new POINT{x=r.l+(r.r-r.l)*x/4,y=r.t+(r.b-r.t)*y/4};
     if(GetAncestor(WindowFromPoint(p),2)!=w)return "covered";
   }
   return GetForegroundWindow()==w?"foreground":"visible";
 }
 internal static string Inspect(IntPtr owner,bool reveal){
   IntPtr w=Dialog(owner);
   if(reveal&&VisibleOwner(owner)&&Measure(w)!="foreground"){
     RaiseOwner(owner);
     if(w!=IntPtr.Zero)SetForegroundWindow(w);
     Thread.Sleep(140);
     w=Dialog(owner);
   }
   var state=Measure(w);
   if(reveal&&state!="foreground"&&VisibleOwner(owner))FlashWindow(owner,true);
   return state;
 }

}
