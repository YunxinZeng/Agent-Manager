using System;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using System.Runtime.InteropServices;
class StartChild {
 [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
 static void Launch(string exe,string args,string cwd){
    var si=new ProcessStartInfo(exe,args);
    si.UseShellExecute=false;si.CreateNoWindow=true;si.WorkingDirectory=cwd;
    si.EnvironmentVariables.Remove("NODE_OPTIONS");
    using(var child=Process.Start(si)){if(child==null)throw new Exception();}
 }
 [STAThread] static int Main(string[] a) {
   try{
    int actual=Process.GetCurrentProcess().SessionId;
    if(a.Length!=5||actual<=0||a[0]!=actual.ToString()||a[1]==a[0]||actual==(int)WTSGetActiveConsoleSessionId()
     ||!Regex.IsMatch(a[1],"^[0-9]+$")||!Regex.IsMatch(a[2],"^am-win-[a-f0-9]{48}$")||
      !Regex.IsMatch(a[3],"^[a-f0-9]{64}$")||!Regex.IsMatch(a[4],"^[a-f0-9]{64}$"))return 11;
    string root=AppDomain.CurrentDomain.BaseDirectory;
    string node=@"__NODE__";
    string model=@"__WORKER__";
    Launch(Path.Combine(root,"ChildWorker.exe"),a[2]+" "+a[0]+" "+a[1]+" "+a[3],root);
    Launch(node,"\""+model+"\" "+a[2]+" "+a[0]+" "+a[1]+" "+a[4],root);
    return 0;
   }catch{return 13;}
 }
}
