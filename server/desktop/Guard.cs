// Local lifecycle guard for the existing DeskCheck fixture. Requires no service or driver.
// https://learn.microsoft.com/windows/win32/procthread/job-objects
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

internal static class Guard
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Limits
    {
        public long userTime, jobTime;
        public uint flags;
        public UIntPtr workingMin, workingMax;
        public uint activeLimit;
        public UIntPtr affinity;
        public uint priority, scheduling;
        public ulong readOps, writeOps, otherOps, readBytes, writeBytes, otherBytes;
        public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int type, ref Limits limits, int size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    private static int Main()
    {
        try
        {
            // The OS closes this non-inheritable handle when the guard exits. Neither
            // DeskCheck nor its test window can outlive the guard on a forced stop.
            var job = CreateJobObject(IntPtr.Zero, null);
            var limits = new Limits { flags = 0x2000 }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if (job == IntPtr.Zero ||
                !SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(Limits))) ||
                !AssignProcessToJobObject(job, GetCurrentProcess()))
                throw new Win32Exception(Marshal.GetLastWin32Error());

            // The manager holds this pipe open. EOF also handles manager crashes.
            new Thread(delegate()
            {
                try { Console.In.ReadLine(); } catch (IOException) {}
                Environment.Exit(2);
            }) { IsBackground = true }.Start();

            var fixture = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "DeskCheck.exe");
            var info = new ProcessStartInfo(fixture) {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true,
                RedirectStandardInput = true, WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory
            };
            using (var child = Process.Start(info))
            {
                child.StandardInput.Close();
                string line;
                while ((line = child.StandardOutput.ReadLine()) != null)
                    Console.WriteLine(line);
                child.WaitForExit();
                return child.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("Guard: " + error.Message);
            return 1;
        }
    }
}
