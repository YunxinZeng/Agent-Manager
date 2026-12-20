/*
Adapted the COM declarations, event sink, prompt settings and hidden AxHost pattern
from https://github.com/skulitom/Anode (src/Anode/Daemon/RdpInterop.cs,
RdpViewer.cs, SeatWindow.cs). The original uses a pointer hook. This adapter
uses Microsoft's IgnoreServerGeneratedMouseMoves setting instead.
MIT License

Copyright (c) 2026 skulitom

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

*/
using System;
using System.ComponentModel;
using System.Drawing;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;

[ComImport]
[Guid("302D8188-0052-4807-806A-362B628F9AC5")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMsRdpExtendedSettings
{
    // This is an IUnknown vtable, with put before get and a VARIANT* input.
    // Declaring IDispatch instead can silently write the control's Server property.
    void SetProperty([MarshalAs(UnmanagedType.BStr)] string propertyName,
        [In, MarshalAs(UnmanagedType.Struct)] ref object value);

    [return: MarshalAs(UnmanagedType.Struct)]
    object GetProperty([MarshalAs(UnmanagedType.BStr)] string propertyName);
}

/// <summary>Only the credential-prompt properties of the immutable NS5 vtable.</summary>
[ComImport]
[Guid("4F6996D5-D7B1-412C-B0FF-063718566907")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMsRdpCredentialPrompt
{
    // Slot counts exclude IUnknown and match the installed mstscax type library.
    void Reserved1Slot0();
    void Reserved1Slot1();
    void Reserved1Slot2();
    void Reserved1Slot3();
    void Reserved1Slot4();
    void Reserved1Slot5();
    void Reserved1Slot6();
    void Reserved1Slot7();
    void Reserved1Slot8();
    void Reserved1Slot9();
    void Reserved1Slot10();
    void Reserved1Slot11();
    void Reserved1Slot12();
    void Reserved1Slot13();
    void Reserved1Slot14();
    void Reserved1Slot15();
    void SetPromptForCredentials([MarshalAs(UnmanagedType.VariantBool)] bool enabled);
    [return: MarshalAs(UnmanagedType.VariantBool)] bool GetPromptForCredentials();
    void Reserved2Slot0();
    void Reserved2Slot1();
    void Reserved2Slot2();
    void Reserved2Slot3();
    void Reserved2Slot4();
    void Reserved2Slot5();
    void Reserved2Slot6();
    void Reserved2Slot7();
    void Reserved2Slot8();
    void Reserved2Slot9();
    void Reserved2Slot10();
    void Reserved2Slot11();
    void Reserved2Slot12();
    void Reserved2Slot13();
    void Reserved2Slot14();
    void Reserved2Slot15();
    void Reserved2Slot16();
    void Reserved2Slot17();
    void Reserved2Slot18();
    void Reserved2Slot19();
    void Reserved2Slot20();
    void Reserved2Slot21();
    void Reserved2Slot22();
    void Reserved2Slot23();
    void SetAllowCredentialSaving([MarshalAs(UnmanagedType.VariantBool)] bool enabled);
    [return: MarshalAs(UnmanagedType.VariantBool)] bool GetAllowCredentialSaving();
    void SetPromptForCredsOnClient([MarshalAs(UnmanagedType.VariantBool)] bool enabled);
    [return: MarshalAs(UnmanagedType.VariantBool)] bool GetPromptForCredsOnClient();
    void Reserved3Slot0();
    void Reserved3Slot1();
    void Reserved3Slot2();
    void Reserved3Slot3();
    void Reserved3Slot4();
    void Reserved3Slot5();
    void Reserved3Slot6();
    void Reserved3Slot7();
    void Reserved3Slot8();
    void Reserved3Slot9();
    void Reserved3Slot10();
    void Reserved3Slot11();
    void Reserved3Slot12();
    void Reserved3Slot13();
    void SetAllowPromptingForCredentials([MarshalAs(UnmanagedType.VariantBool)] bool enabled);
    [return: MarshalAs(UnmanagedType.VariantBool)] bool GetAllowPromptingForCredentials();
}

/// <summary>Event dispinterface of the Remote Desktop ActiveX control.</summary>
[ComImport]
[Guid("336D5562-EFA8-482E-8CB3-C5C0FC7A7DB6")]
[InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
public interface IMsTscAxEvents
{
    [DispId(1)] void OnConnecting();
    [DispId(2)] void OnConnected();
    [DispId(3)] void OnLoginComplete();
    [DispId(4)] void OnDisconnected(int discReason);
    [DispId(5)] void OnEnterFullScreenMode();
    [DispId(6)] void OnLeaveFullScreenMode();
    [DispId(7)] void OnChannelReceivedData(string channelName, string data);
    [DispId(8)] void OnRequestGoFullScreen();
    [DispId(9)] void OnRequestLeaveFullScreen();
    [DispId(10)] void OnFatalError(int errorCode);
    [DispId(11)] void OnWarning(int warningCode);
    [DispId(12)] void OnRemoteDesktopSizeChange(int width, int height);
    [DispId(13)] void OnIdleTimeoutNotification();
    [DispId(14)] void OnRequestContainerMinimize();
    [DispId(15)] [return: MarshalAs(UnmanagedType.VariantBool)] bool OnConfirmClose();
    [DispId(16)] [return: MarshalAs(UnmanagedType.VariantBool)] bool OnReceivedTSPublicKey(string publicKey);
    [DispId(17)] int OnAutoReconnecting(int disconnectReason, int attemptCount);
    [DispId(18)] void OnAuthenticationWarningDisplayed();
    [DispId(19)] void OnAuthenticationWarningDismissed();
    [DispId(20)] void OnRemoteProgramResult(string remoteProgramName, int result, bool displayErrorDialog);
    [DispId(21)] void OnRemoteProgramDisplayed(bool displayed, uint exeStyle);
    [DispId(22)] void OnLogonError(int errorCode);
    [DispId(23)] void OnFocusReleased(int direction);
    [DispId(24)] void OnUserNameAcquired(string userName);
    [DispId(26)] void OnMouseInputModeChanged(bool absoluteMouseMode);
    [DispId(28)] void OnServiceMessageReceived(string serviceMessage);
    [DispId(29)] void OnRemoteWindowDisplayed(bool displayed, IntPtr hwnd, int windowState);
    [DispId(30)] void OnConnectionBarPullDown();
    [DispId(32)] void OnNetworkStatusChanged(uint quality, int bandwidth, int rtt);
    [DispId(33)] void OnAutoReconnected();
    [DispId(34)] void OnAutoReconnecting2(int disconnectReason, bool networkAvailable, int attemptCount, int maxAttempts);
    [DispId(35)] void OnDevicesButtonPressed();
}



// This window is visible only for an explicit user sign-in. The RDP viewer
// stays hidden and disabled throughout. A real taskbar owner keeps the Windows
// credential dialog above the panel and reachable through Alt+Tab.
internal sealed class SessionFrame:Form {
    internal readonly ChildAx Viewer;
    readonly bool interactive;
    bool presenting;
    protected override bool ShowWithoutActivation {get{return !interactive;}}
    protected override CreateParams CreateParams {
        get {var p=base.CreateParams;if(!interactive)p.ExStyle |= 0x08000080;return p;}
    }
    protected override void SetVisibleCore(bool value){base.SetVisibleCore(value&&presenting);}
    public SessionFrame(int w,int h,bool allowLogin){
        interactive=allowLogin;
        ShowInTaskbar=interactive;
        AutoScaleMode=AutoScaleMode.None;
        StartPosition=FormStartPosition.Manual;
        if(interactive){
            Text="Agent Manager  ·  Windows 桌面登录";
            FormBorderStyle=FormBorderStyle.FixedDialog;
            ControlBox=false;MaximizeBox=false;MinimizeBox=false;
            ClientSize=new Size(550,515);
            Rectangle area=Screen.FromPoint(Cursor.Position).WorkingArea;
            Location=new Point(area.Left+(area.Width-Width)/2,area.Top+(area.Height-Height)/2);
            BackColor=Color.FromArgb(33,34,44);
            var banner=new Label{Dock=DockStyle.Top,Height=55,ForeColor=Color.White,TextAlign=ContentAlignment.MiddleCenter,
                Font=new Font("Microsoft YaHei UI",11,FontStyle.Bold),Text="Agent Manager   /   Windows 桌面登录"};
            var note=new Label{Dock=DockStyle.Bottom,Height=58,ForeColor=Color.FromArgb(211,209,232),
                TextAlign=ContentAlignment.MiddleCenter,Font=new Font("Microsoft YaHei UI",9),
                Text="请在 Windows 安全窗口中登录。完成后本窗口自动收起。"};
            Controls.Add(banner);Controls.Add(note);
        }else{
            FormBorderStyle=FormBorderStyle.None;
            ClientSize=new Size(w,h);Location=new Point(-28000,-28000);
        }
        Viewer=new ChildAx();
        ((ISupportInitialize)Viewer).BeginInit();
        Viewer.TabStop=false;
        Viewer.Bounds=new Rectangle((ClientSize.Width-w)/2,(ClientSize.Height-h)/2,w,h);
        Controls.Add(Viewer);
        ((ISupportInitialize)Viewer).EndInit();
        IntPtr handle=Handle;
        Viewer.MakeHandle();
        Viewer.Protect();
    }
    [DllImport("user32")] static extern bool ShowWindow(IntPtr handle,int command);
    public void ShowLoginOwner(){
        if(!interactive)throw new InvalidOperationException("只允许本人主动请求登录");
        Viewer.Visible=false;
        presenting=true;
        TopMost=true;
        Show();
        // The Node launcher hides console startup (STARTF_USESHOWWINDOW).
        // Windows can consume the first ShowWindow as SW_HIDE. Retry only
        // this owner explicitly. The actual viewer must remain invisible.
        if(!LoginWindow.VisibleOwner(Handle)){
            ShowWindow(Handle,5);
            if(!Visible)Show();
        }
        LoginWindow.RaiseOwner(Handle);
        Update();
        Viewer.Protect();
        if(!Visible||!ShowInTaskbar||!LoginWindow.VisibleOwner(Handle))
            throw new InvalidOperationException("登录窗口没有显示，已停止本次连接");
    }
    public void Park(){
        presenting=false;
        Hide();TopMost=false;Location=new Point(-28000,-28000);
        Viewer.Protect();
    }
}
public sealed class ChildAx:AxHost {
    public ChildAx():base("A0C63C30-F08D-4AB4-907C-34905D770C7D") {}
    [DllImport("user32")] static extern bool EnableWindow(IntPtr h,bool enable);
    [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
    public void MakeHandle(){if(!IsHandleCreated)CreateHandle();}
    internal void Protect(){
        if(!IsHandleCreated)throw new Exception("ActiveX 控件未初始化");
        EnableWindow(Handle,false);
        if(IsWindowEnabled(Handle)||IsWindowVisible(Handle))throw new Exception("无法保证控件隐藏且不接收键鼠");
    }
    protected override void OnHandleCreated(EventArgs e){
        base.OnHandleCreated(e); EnableWindow(Handle,false);
    }
    ConnectionPointCookie cookie;
    EventSink sink;
    internal bool LoginCompleted;
    internal Action Connecting=delegate{};
    internal Action Connected=delegate{};
    internal Action LoginComplete=delegate{};
    internal Action<int> Disconnected=delegate{};
    internal Action<int> FatalError=delegate{};
    internal Action<int> Warning=delegate{};
    internal Action<int> LogonError=delegate{};
    internal Action<int,int> RemoteSizeChanged=delegate{};
    internal Action AuthenticationPrompt=delegate{};
    protected override void CreateSink(){
        base.CreateSink();
        sink=new EventSink(this);
        cookie=new ConnectionPointCookie(GetOcx(),sink,typeof(IMsTscAxEvents));
    }
    protected override void DetachSink(){
        try{if(cookie!=null)cookie.Disconnect();}catch{}
        cookie=null; sink=null;base.DetachSink();
    }
    static object InvokeCom(object obj,string name,BindingFlags flags,params object[] args){
        try{return obj.GetType().InvokeMember(name,flags,null,obj,args);}
        catch(Exception e){throw new Exception("远程桌面属性 "+name+" 不可用 ("+e.GetBaseException().HResult.ToString("X8")+")");}
    }
    static object Get(object obj,string name){return InvokeCom(obj,name,BindingFlags.GetProperty);}
    static void Set(object obj,string name,object value){InvokeCom(obj,name,BindingFlags.SetProperty,value);}
    static void Optional(object obj,string name,object value){try{Set(obj,name,value);}catch{}}
    static void Require(object obj,string name,object value){
        Set(obj,name,value);
        var actual=Get(obj,name);
        bool same=value is bool?Convert.ToBoolean(actual)==(bool)value:Convert.ToInt32(actual)==(int)value;
        if(!same||actual==null)throw new Exception("远程桌面未确认属性 "+name);
    }
    static void EnforcedFlag(IMsRdpExtendedSettings ext,string name){
        object value=true;
        try{ext.SetProperty(name,ref value);
            if(!Object.Equals(ext.GetProperty(name),true))throw new Exception();
        }catch{throw new Exception("此版本远程桌面不支持 "+name+"，不会连接");}
    }
    object OcxObject{get{return GetOcx();}}
    internal new int State{get{return Convert.ToInt32(Get(OcxObject,"Connected"));}}
    internal int Reason{get{try{return Convert.ToInt32(Get(OcxObject,"ExtendedDisconnectReason"));}catch{return -1;}}}
    internal void Prepare(int width,int height,bool interactive,string user,string domain){
        Protect();
        object ax=OcxObject;
        if(ax==null||cookie==null)throw new Exception("无法订阅本机远程桌面事件");
        Set(ax,"Server","localhost"); Set(ax,"DesktopWidth",width); Set(ax,"DesktopHeight",height);
        Set(ax,"ColorDepth",32);
        if(interactive||!String.IsNullOrWhiteSpace(user)){
            if(String.IsNullOrWhiteSpace(user))throw new Exception("无法核对当前 Windows 用户");
            Set(ax,"UserName",user);
            if(!String.IsNullOrEmpty(domain))Set(ax,"Domain",domain);
        }
        var adv=Get(ax,"AdvancedSettings9");
        Set(adv,"EnableCredSspSupport",true);
        // Keep the system authentication policy unchanged.
        Optional(adv,"SmartSizing",true);
        Optional(adv,"DisplayConnectionBar",false);Optional(adv,"PinConnectionBar",false);
        Optional(adv,"ContainerHandledFullScreen",1);
        Optional(adv,"EnableWindowsKey",0);
        Require(adv,"EnableAutoReconnect",false);
        Require(adv,"GrabFocusOnConnect",false);
        Require(adv,"RedirectClipboard",false);Require(adv,"RedirectDrives",false);
        Require(adv,"RedirectPrinters",false);Require(adv,"RedirectPorts",false);
        Require(adv,"RedirectSmartCards",false);Require(adv,"AudioCaptureRedirectionMode",false);
        Optional(adv,"RedirectDevices",false);Optional(adv,"RedirectPOSDevices",false);
        Optional(adv,"RedirectDirectX",false);Optional(adv,"RedirectWebAuthn",false);
        var secure=Get(ax,"SecuredSettings2");
        Require(secure,"AudioRedirectionMode",2);
        Require(secure,"KeyboardHookMode",0);
        var prompt=(IMsRdpCredentialPrompt)ax;
        prompt.SetAllowCredentialSaving(false);
        prompt.SetAllowPromptingForCredentials(interactive);
        prompt.SetPromptForCredsOnClient(interactive);
        prompt.SetPromptForCredentials(interactive);
        if(prompt.GetAllowCredentialSaving()||prompt.GetAllowPromptingForCredentials()!=interactive||
           prompt.GetPromptForCredsOnClient()!=interactive||prompt.GetPromptForCredentials()!=interactive)
            throw new Exception("无法核对 Windows 凭据提示与禁用保存设置");
        var ext=(IMsRdpExtendedSettings)ax;
        EnforcedFlag(ext,"ConnectToChildSession");
        EnforcedFlag(ext,"ManualClipboardSyncEnabled");
        EnforcedFlag(ext,"IgnoreServerGeneratedMouseMoves");
        object v=false;
        try{ext.SetProperty("EnableLocationRedirection",ref v);}catch{}
        object scale=(uint)100;
        try{ext.SetProperty("DesktopScaleFactor",ref scale);ext.SetProperty("DeviceScaleFactor",ref scale);}catch{}
        Protect();
    }
    internal void Verify(){
        Protect();
        var ext=(IMsRdpExtendedSettings)OcxObject;
        if(!Object.Equals(ext.GetProperty("ConnectToChildSession"),true)||
           !Object.Equals(ext.GetProperty("IgnoreServerGeneratedMouseMoves"),true))
            throw new Exception("远程桌面子会话或光标隔离失效");
    }
    internal void Start(){
        Verify();
        if(State!=0||!String.Equals(Get(OcxObject,"Server") as string,"localhost",StringComparison.OrdinalIgnoreCase))
            throw new Exception("拒绝使用非本机目标");
        InvokeCom(OcxObject,"Connect",BindingFlags.InvokeMethod);
    }
    internal void Stop(){
        try{if(IsHandleCreated&&State!=0)InvokeCom(OcxObject,"Disconnect",BindingFlags.InvokeMethod);}catch{}
    }
    [ComVisible(true)]
    [ClassInterface(ClassInterfaceType.None)]
    public sealed class EventSink : IMsTscAxEvents
    {
        private readonly ChildAx _owner;
        public EventSink(ChildAx owner) { _owner = owner; }

        public void OnConnecting()
        {
            _owner.LoginCompleted = false;
            _owner.Connecting();
        }
        public void OnConnected() { _owner.Connected(); }
        public void OnLoginComplete()
        {
            _owner.LoginCompleted = true;
            _owner.LoginComplete();
        }
        public void OnDisconnected(int discReason)
        {
            _owner.LoginCompleted = false;
            _owner.Disconnected(discReason);
        }
        public void OnEnterFullScreenMode() { }
        public void OnLeaveFullScreenMode() { }
        public void OnChannelReceivedData(string channelName, string data) { }
        public void OnRequestGoFullScreen() { }
        public void OnRequestLeaveFullScreen() { }
        public void OnFatalError(int errorCode) { _owner.FatalError(errorCode); }
        public void OnWarning(int warningCode) { _owner.Warning(warningCode); }
        public void OnRemoteDesktopSizeChange(int width, int height) { _owner.RemoteSizeChanged(width, height); }
        public void OnIdleTimeoutNotification() { }
        public void OnRequestContainerMinimize() { }
        public bool OnConfirmClose() { return true; }
        public bool OnReceivedTSPublicKey(string publicKey) { return true; }
        public int OnAutoReconnecting(int disconnectReason, int attemptCount) { return 1; }
        public void OnAuthenticationWarningDisplayed() { _owner.AuthenticationPrompt(); }
        public void OnAuthenticationWarningDismissed() { }
        public void OnRemoteProgramResult(string remoteProgramName, int result, bool displayErrorDialog) { }
        public void OnRemoteProgramDisplayed(bool displayed, uint exeStyle) { }
        public void OnLogonError(int errorCode) { _owner.LogonError(errorCode); }
        public void OnFocusReleased(int direction) { }
        public void OnUserNameAcquired(string userName) { }
        public void OnMouseInputModeChanged(bool absoluteMouseMode) { }
        public void OnServiceMessageReceived(string serviceMessage) { }
        public void OnRemoteWindowDisplayed(bool displayed, IntPtr hwnd, int windowState) { }
        public void OnConnectionBarPullDown() { }
        public void OnNetworkStatusChanged(uint quality, int bandwidth, int rtt) { }
        public void OnAutoReconnected() { _owner.FatalError(-9001); }
        public void OnAutoReconnecting2(int disconnectReason, bool networkAvailable, int attemptCount, int maxAttempts) { }
        public void OnDevicesButtonPressed() { }
    }
}
