// One-shot, standard-user startup into an already signed-in Windows child session.
// No password, elevated account, startup entry or persistent trigger.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;
class Placement {
 [DllImport("wtsapi32.dll",SetLastError=true)] static extern bool WTSGetChildSessionId(out uint id);
 [STAThread] static int Main(string[] a) {
  dynamic folder=null;string name=null;bool registered=false;
  try{
   Console.OutputEncoding=new System.Text.UTF8Encoding(false);
   uint child;
   if(a.Length!=4 || !WTSGetChildSessionId(out child)||child==uint.MaxValue||child==0||Process.GetCurrentProcess().SessionId==(int)child||
    a[0]!=child.ToString()||!Regex.IsMatch(a[1],"^am-win-[a-f0-9]{48}$")||!Regex.IsMatch(a[2],"^[a-f0-9]{64}$")||!Regex.IsMatch(a[3],"^[a-f0-9]{64}$"))throw new Exception("Invalid child session");
   string baseDir=AppDomain.CurrentDomain.BaseDirectory;
   string target=Path.Combine(baseDir,"StartChild.exe");
   if(!File.Exists(target))throw new Exception("Child launcher not found");
   dynamic sched=Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
   sched.Connect();folder=sched.GetFolder("\\");dynamic job=sched.NewTask(0);
   name="AgentManagerChild-"+Guid.NewGuid().ToString("N");
   string sid=WindowsIdentity.GetCurrent().User.Value;
   job.RegistrationInfo.Description="Agent Manager temporary child-session startup";
   job.Principal.UserId=sid;job.Principal.LogonType=3;job.Principal.RunLevel=0;
   job.Settings.Enabled=true;job.Settings.AllowDemandStart=true;
   job.Settings.DisallowStartIfOnBatteries=false;job.Settings.StopIfGoingOnBatteries=false;
   job.Settings.ExecutionTimeLimit="PT1M";
   dynamic run=job.Actions.Create(0);
   run.Path=target;run.WorkingDirectory=baseDir;
   run.Arguments=a[0]+" "+Process.GetCurrentProcess().SessionId+" "+a[1]+" "+a[2]+" "+a[3];
   dynamic t=folder.RegisterTaskDefinition(name,job,2,sid,null,3,null);
   registered=true;
   uint again;if(!WTSGetChildSessionId(out again)||again!=child)throw new Exception("Session changed");
   dynamic op=t.RunEx(null,4,(int)child,null);
   Thread.Sleep(350);
   for(int n=0;n<100;n++){
     try{
       op.Refresh();
       if((int)op.State!=2&&(int)op.State!=4)break;
     }catch(COMException e){
       // StartChild is short lived. SCHED_E_TASK_NOT_RUNNING is normal once
       // it exited; the two authenticated IPC handshakes remain mandatory.
       if(e.ErrorCode==unchecked((int)0x8004130B))break;
       throw;
     }
     Thread.Sleep(100);
   }
   Console.WriteLine("Launch result "+(int)t.LastTaskResult);
   return 0;
  }catch(Exception ex){Console.Error.WriteLine("Launch failed: "+ex.GetType().Name+" "+ex.Message);return 1;}
  finally{if(registered)try{folder.DeleteTask(name,0);}catch{Console.Error.WriteLine("Cannot delete temporary task "+name);}}
 }
}
