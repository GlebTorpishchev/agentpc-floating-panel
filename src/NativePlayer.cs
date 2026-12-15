using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Owned Windows toolbar and an on-demand media client. No main window or installed service.
internal static partial class NativePlayer {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr SetWindowLongPtr(IntPtr window, int index, IntPtr value);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out RECT rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref POINT point);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action,uint parameter,out int value,uint flags);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window,int attribute,ref int value,int size);
    [DllImport("uxtheme.dll",CharSet=CharSet.Unicode)] static extern int SetWindowTheme(IntPtr window,string app,string sub);
    delegate bool EnumWindow(IntPtr window,IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindow callback,IntPtr data);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    delegate void WinEvent(IntPtr hook, uint eventType, IntPtr hwnd, int objectId, int childId, uint thread, uint time);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WinEvent callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    sealed class ToolbarForm : Form {
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams { get { var p=base.CreateParams;p.ExStyle|=0x08000000|0x80;return p; } }
        protected override bool ProcessDialogKey(Keys keyData) {
            // Enter belongs to VS Code's current Quick Pick, not to an
            // accidentally focused button on this non-activating toolbar.
            if((keyData&Keys.KeyCode)==Keys.Enter)return true;
            return base.ProcessDialogKey(keyData);
        }
    }
    enum VoiceMotion { Idle, Loading, Recording, Playing }
    sealed class VoiceButton : Button {
        public VoiceMotion Motion;
        public double Seconds;
        public Image Glyph,DisabledGlyph;
        protected override void OnPaint(PaintEventArgs e) {
            base.OnPaint(e);
            var graphics=e.Graphics;
            float cx=ClientSize.Width/2f,cy=ClientSize.Height/2f;
            graphics.SmoothingMode=SmoothingMode.AntiAlias;
            if(Motion==VoiceMotion.Loading) {
                var ring=new RectangleF(cx-7,cy-7,14,14);
                using(var track=new Pen(Color.FromArgb(70,ForeColor),1.8f))graphics.DrawEllipse(track,ring);
                using(var arc=new Pen(ForeColor,1.8f)) {
                    arc.StartCap=arc.EndCap=LineCap.Round;
                    double period=this==MicrophoneButton ? .8 : 1;
                    graphics.DrawArc(arc,ring,-90+(float)(360*(Seconds%period)/period),105);
                }
                return;
            }
            if(Motion==VoiceMotion.Recording) {
                float pulse=(float)(Seconds%1.35/1.35),radius=6+4*pulse;
                using(var ring=new Pen(Color.FromArgb((int)(135*(1-pulse)),ForeColor),1.3f))
                    graphics.DrawEllipse(ring,cx-radius,cy-radius,radius*2,radius*2);
                using(var stop=new SolidBrush(ForeColor))graphics.FillRectangle(stop,cx-3.5f,cy-3.5f,7,7);
                return;
            }
            var glyph=Enabled?Glyph:DisabledGlyph;
            bool playing=Motion==VoiceMotion.Playing;
            if(glyph!=null)graphics.DrawImageUnscaled(glyph,(int)(cx-glyph.Width/2f)-(playing?5:0),(int)(cy-glyph.Height/2f));
            if(playing)using(var bar=new Pen(ForeColor,1.5f)) {
                bar.StartCap=bar.EndCap=LineCap.Round;
                for(int index=0;index<3;index++) {
                    float x=cx+3+index*3,half=1.5f+2.25f*(float)Math.Abs(Math.Sin(Seconds*6+index));
                    graphics.DrawLine(bar,x,cy-half,x,cy+half);
                }
            }
        }
    }
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 12 * 1024 * 1024 };
    static readonly object OutputLock = new object();
    static StreamWriter Output;
    static Control Dispatch;
    static object Player, Session, Source, RandomStream;
    static Type PlayerType, SessionType;
    static MemoryStream Audio;
    static ToolStripDropDown Popup;
    static ToolbarForm Toolbar;
    static VoiceButton SpeakButton,MicrophoneButton;
    static Button StopButton, SpeedButton, AccountsButton;
    static Image SpeakerIcon, DimSpeakerIcon, PlayIcon, PauseIcon, StopIcon, OpenIcon;
    static ToolTip Tips;
    static ToolTip SpeechErrors;
    static IntPtr Owner, LocationHook;
    static WinEvent LocationCallback;
    static System.Windows.Forms.Timer MonitorTimer;
    static System.Windows.Forms.Timer PopupDelay, PopupAnimation;
    static System.Windows.Forms.Timer VoiceTimer;
    static readonly Stopwatch VoiceClock=Stopwatch.StartNew();
    const double SpeedHighlightDuration=.24;
    static double SpeedHighlightUntil;
    static bool ShowStop;
    static bool SelectingAnswer;
    static double[] SpeedPresets={.85,1,1.1,1.15,1.25,1.35,1.5,1.75,2};
    static string ReadHint="";
    static bool HintShown;
    static double ToolbarX=1,ToolbarY=1;
    static bool Dragging;
    static Point DragCursor,DragLocation;
    static double Speed = 1.15;
    static int Clip = -1, Run;
    static bool Active, SeenPlaying, Paused;
    static DateTime Opened;
    static string LastState = "idle";
    static int ProgressTick;
    [STAThread] static void Main() {
        Output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        SetProcessDpiAwarenessContext(new IntPtr(-4)); Application.EnableVisualStyles();
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException+=delegate{ReleaseAudio();Send(new{type="error",run=Run,index=Clip,code="WINDOWS_UI"});};
        Dispatch = new Control(); Dispatch.CreateControl();
        IntPtr handle = Dispatch.Handle;
        MonitorTimer = new System.Windows.Forms.Timer { Interval = 100 };
        MonitorTimer.Tick += delegate { Monitor(); };
        VoiceTimer=new System.Windows.Forms.Timer{Interval=40};
        VoiceTimer.Tick+=delegate{
            PaintVoiceFrame(SpeakButton);PaintVoiceFrame(MicrophoneButton);
            if(SpeedHighlightUntil<=0)return;
            SpeedButton.Invalidate();
            if(VoiceClock.Elapsed.TotalSeconds>=SpeedHighlightUntil){
                SpeedHighlightUntil=0;RefreshMotionTimer();
            }
        };
        var input = new Thread(ReadInput) { IsBackground = true }; input.Start();
        Send(new { type = "ready", pid = Process.GetCurrentProcess().Id });
        Application.Run();
        MonitorTimer.Dispose();VoiceTimer.Dispose(); ReleaseAudio();LocalDictation.Dispose();
        if(PopupDelay!=null)PopupDelay.Dispose();if(PopupAnimation!=null)PopupAnimation.Dispose();
        if(LocationHook!=IntPtr.Zero)UnhookWinEvent(LocationHook);
        if(Toolbar!=null)Toolbar.Dispose();if(Tips!=null)Tips.Dispose();
        if (Player is IDisposable) ((IDisposable)Player).Dispose();
        Dispatch.Dispose();
    }
    static void Send(object message) {
        try { lock(OutputLock) Output.WriteLine(Json.Serialize(message)); } catch { }
    }
    static object Get(object value, Type type, string name) { return type.GetProperty(name).GetValue(value, null); }
    static void Set(object value, Type type, string name, object data) { type.GetProperty(name).SetValue(value, data, null); }
    static void InvokePlayer(string method) { PlayerType.GetMethod(method, Type.EmptyTypes).Invoke(Player, null); }
    static double Number(Dictionary<string, object> data, string key, double fallback) {
        object value; return data.TryGetValue(key, out value) ? Convert.ToDouble(value, CultureInfo.InvariantCulture) : fallback;
    }
    static void ReadInput() {
        try {
            using(var reader = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8)) {
                string line;
                while((line = reader.ReadLine()) != null) {
                    var data = Json.Deserialize<Dictionary<string, object>>(line);
                    Dispatch.BeginInvoke((Action)(() => Command(data)));
                }
            }
        } catch { }
        try { Dispatch.BeginInvoke((Action)(() => Application.ExitThread())); } catch { }
    }
    static void EnsurePlayer() {
        if(Player != null) return;
        PlayerType = Type.GetType("Windows.Media.Playback.MediaPlayer, Windows.Media.Playback, ContentType=WindowsRuntime", true);
        Player = Activator.CreateInstance(PlayerType);
        Set(Player, PlayerType, "AutoPlay", false);
        var sessionProperty = PlayerType.GetProperty("PlaybackSession");
        SessionType = sessionProperty.PropertyType; Session = sessionProperty.GetValue(Player, null);
    }
    static void Command(Dictionary<string, object> data) {
        try {
            var type = (string)data["type"];
            if(type == "dictationToggle") { if(Toolbar==null)BuildToolbar();LocalDictation.Toggle();
            } else if(type == "dictationMode") { LocalDictation.SetGroq(AccountFlag(data,"groq"));
            } else if(type == "dictationInline") { LocalDictation.SetInline(data.ContainsKey("visible")&&(bool)data["visible"]);
            } else if(type == "dictationInsert") { LocalDictation.Insert(data.ContainsKey("text")?data["text"] as string:null);
            } else if(type == "dictationReady") { LocalDictation.Start();
            } else if(type == "dictationResult") { LocalDictation.Result(data.ContainsKey("text")?data["text"] as string:null,data.ContainsKey("error")?data["error"] as string:null,data.ContainsKey("cancelled")&&data["cancelled"] is bool&&(bool)data["cancelled"]);
            } else if(type == "appearance") { SetAccountAppearance(data);ApplyVoicePalette(SpeakButton);ApplyVoicePalette(MicrophoneButton);
            } else if(type == "accountsOpen") { ShowAccounts();
            } else if(type == "openrouter") { OpenRouterValue=data["value"] as Dictionary<string,object>;RenderOpenRouter();
            } else if(type == "accounts") { AccountsValue=data["value"] as Dictionary<string,object>;UpdateAccountToolbarGlyph();RenderAccounts();
            } else if(type == "accountsBusy") {
                AccountsBusy=AccountFlag(data,"busy");AccountsProgress=AccountText(data,"message");
                if(AccountFlag(data,"clearFeedback")){AccountsError="";AccountsNotice="";}
                RenderAccountsStatus();
            } else if(type == "accountsError") { AccountsError=AccountText(data,"message");AccountsNotice="";RenderAccountsStatus();
            } else if(type == "accountsNotice") { AccountsNotice=AccountText(data,"message");AccountsError="";RenderAccountsStatus();
            } else if(type == "play") {
                EnsurePlayer(); ReleaseAudio();
                Run = (int)Number(data, "run", 0); Clip = (int)Number(data, "index", 0);
                Speed = Number(data, "speed", Speed);
                Audio = new MemoryStream(Convert.FromBase64String((string)data["audio"]));
                var assembly = Assembly.Load("System.Runtime.WindowsRuntime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089");
                var extensions = assembly.GetType("System.IO.WindowsRuntimeStreamExtensions", true);
                RandomStream = extensions.GetMethod("AsRandomAccessStream", new Type[] { typeof(Stream) }).Invoke(null, new object[] { Audio });
                var sourceType = Type.GetType("Windows.Media.Core.MediaSource, Windows.Media.Core, ContentType=WindowsRuntime", true);
                string mime=data.ContainsKey("mime")&&Convert.ToString(data["mime"])=="audio/wav"?"audio/wav":"audio/mpeg";
                Source = sourceType.GetMethod("CreateFromStream").Invoke(null, new object[] { RandomStream, mime });
                Set(Player, PlayerType, "Source", Source);
                Set(Player, PlayerType, "Volume", Math.Max(0,Math.Min(1,Number(data,"volume",1))));
                Set(Session, SessionType, "PlaybackRate", Speed);
                Active = true; SeenPlaying = false; Paused = false; Opened = DateTime.UtcNow; LastState = "loading";
                InvokePlayer("Play");MonitorTimer.Start();
            } else if(type == "speed") {
                Speed = Math.Max(.5, Math.Min(2, Number(data, "value", 1.15)));
                if(Session != null) Set(Session, SessionType, "PlaybackRate", Speed);
            } else if(type == "pause" && Active) {
                Paused = !Paused; InvokePlayer(Paused ? "Pause" : "Play");
                State(Paused ? "paused" : "playing");
            } else if(type == "seek" && Active) {
                Set(Session, SessionType, "Position", TimeSpan.FromSeconds(Math.Max(0, Number(data, "seconds", 0))));
            } else if(type == "popup") {
                Speed = Number(data, "speed", Speed); ShowPopup();
            } else if(type == "speedPresets") {
                var values=data["values"] as System.Collections.IEnumerable;
                var presets=new SortedSet<double>();
                if(values!=null)foreach(var value in values) {
                    if(!(value is double||value is decimal||value is int))continue;
                    double candidate=Convert.ToDouble(value,CultureInfo.InvariantCulture);
                    if(candidate>=.5&&candidate<=2&&Math.Abs(candidate*20-Math.Round(candidate*20))<.001)presets.Add(candidate);
                }
                if(presets.Count>0){SpeedPresets=new List<double>(presets).ToArray();if(Popup!=null)Popup.Close();}
            } else if(type == "toolbar") {
                Speed = Number(data, "speed", Speed);ToolbarX=Number(data,"x",ToolbarX);ToolbarY=Number(data,"y",ToolbarY);AttachToolbar(new IntPtr((long)Number(data,"owner",0)),(uint)Number(data,"parentPid",0));
            } else if(type == "position") {
                ToolbarX=Math.Max(0,Math.Min(1,Number(data,"x",1)));ToolbarY=Math.Max(0,Math.Min(1,Number(data,"y",1)));RepositionToolbar();Send(new{type="toolbarPosition",x=ToolbarX,y=ToolbarY});
            } else if(type == "dismissPopup") {
                if(Popup!=null)Popup.Close();
            } else if(type == "speechError") {
                string message=data.ContainsKey("message")?data["message"] as string:null;
                if(Toolbar!=null&&Toolbar.Visible&&!String.IsNullOrEmpty(message))
                    SpeechErrors.Show(message,SpeakButton,0,SpeakButton.Height+4,8500);
            } else if(type == "ui") {
                Speed = Number(data, "speed", Speed);
                string phase = data.ContainsKey("phase") ? (string)data["phase"] : "idle";
                SelectingAnswer=phase=="choosing";
                if(SelectingAnswer&&Popup!=null&&Popup.Visible)ReturnToEditor();
                if(Toolbar!=null){
                    bool loading=phase=="preparing"||phase=="buffering";
                    ShowStop=data.ContainsKey("canStop")&&(bool)data["canStop"];
                    UpdateSpeedButton();
                    StopButton.Visible=ShowStop;StopButton.Enabled=ShowStop;
                    SpeakButton.Enabled=data.ContainsKey("readEnabled")?(bool)data["readEnabled"]:!loading;
                    SpeakButton.Glyph=loading?null:phase=="playing"?PauseIcon:phase=="paused"?PlayIcon:SpeakerIcon;
                    SpeakButton.AccessibleName=loading?"Создаётся звук":phase=="playing"?"Приостановить озвучку":phase=="paused"?"Продолжить озвучку":"Озвучить ответ";
                    ReadHint=data.ContainsKey("readHint")?(string)data["readHint"]:"";
                    if(string.IsNullOrEmpty(ReadHint))ReadHint=SpeakButton.AccessibleName;
                    SpeakButton.AccessibleDescription=ReadHint;Tips.SetToolTip(SpeakButton,ReadHint);
                    if(HintShown&&!SpeakButton.Enabled)Tips.Show(ReadHint,SpeakButton.Parent,SpeakButton.Left,SpeakButton.Top-36,5000);
                    if(SpeakButton.Enabled&&HintShown){Tips.Hide(SpeakButton.Parent);HintShown=false;}
                    SetVoiceMotion(SpeakButton,loading?VoiceMotion.Loading:phase=="playing"?VoiceMotion.Playing:VoiceMotion.Idle);
                    ResizeToolbar();
                }
            } else if(type == "stop") {
                ReleaseAudio(); State("idle");
            } else if(type == "quit") {
                Application.ExitThread();
            }
        } catch {
            ReleaseAudio(); Send(new { type = "error", run = Run, index = Clip, code = "WINDOWS_AUDIO" });
        }
    }
    static void ReleaseAudio() {
        Active = false;
        if(MonitorTimer!=null)MonitorTimer.Stop();
        try { if(Player != null) Set(Player, PlayerType, "Source", null); } catch { }
        if(Source is IDisposable) ((IDisposable)Source).Dispose(); Source = null;
        if(RandomStream is IDisposable) ((IDisposable)RandomStream).Dispose(); RandomStream = null;
        if(Audio != null) Audio.Dispose(); Audio = null;
    }
    static void State(string state) {
        if(LastState == state) return;
        LastState = state; Send(new { type = "state", run = Run, index = Clip, state = state });
    }
    static void Monitor() {
        if(!Active) return;
        try {
            var state = Get(Session, SessionType, "PlaybackState").ToString();
            var duration = (TimeSpan)Get(Session, SessionType, "NaturalDuration");
            var position = (TimeSpan)Get(Session, SessionType, "Position");
            if(state == "Playing") { SeenPlaying = true; State("playing"); }
            else if(state == "Paused" && Paused) State("paused");
            bool ended = SeenPlaying && !Paused && (state == "None" || (state == "Paused" && duration.TotalSeconds > 0 && position >= duration - TimeSpan.FromMilliseconds(100)));
            if(ended) {
                Active = false; LastState = "ended";
                Send(new { type = "ended", run = Run, index = Clip }); ReleaseAudio();
            } else if(!SeenPlaying && (DateTime.UtcNow - Opened).TotalSeconds > 20) {
                ReleaseAudio(); Send(new { type = "error", run = Run, index = Clip, code = "AUDIO_TIMEOUT" });
            } else if(++ProgressTick % 5 == 0) {
                Send(new { type = "progress", run = Run, index = Clip, position = position.TotalSeconds, duration = duration.TotalSeconds });
            }
        } catch {
            ReleaseAudio(); Send(new { type = "error", run = Run, index = Clip, code = "AUDIO_STATE" });
        }
    }
    static Button Button(string text, int width) {
        var button=new Button { Text = text, Width = width, Height = 32, FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(47,47,47), ForeColor = Color.White, Margin = new Padding(3), Font = new Font("Segoe UI", 10), Cursor = Cursors.Hand, AccessibleName = text,UseVisualStyleBackColor=false };
        button.FlatAppearance.BorderColor=Color.FromArgb(85,85,85);return button;
    }
    static void PaintVoiceFrame(VoiceButton button) {
        if(button==null||!button.Visible||button.Motion==VoiceMotion.Idle)return;
        button.Seconds=VoiceClock.Elapsed.TotalSeconds;
        button.Invalidate();
    }
    static void ApplyVoicePalette(VoiceButton button) {
        if(button==null)return;
        // The pause glyph stays white on its neutral button. The accent fill
        // is used for recording and preparation, with the same ink as the webview.
        bool accented=button.Motion==VoiceMotion.Loading||button.Motion==VoiceMotion.Recording;
        button.BackColor=accented?AccountAccent:Color.FromArgb(47,47,47);
        button.ForeColor=accented?AccountInk:Color.White;
        button.FlatAppearance.MouseOverBackColor=accented?AccountAccent:Color.Empty;
        button.FlatAppearance.MouseDownBackColor=accented?AccountAccent:Color.Empty;
        button.Invalidate();
    }
    static void SetVoiceMotion(VoiceButton button,VoiceMotion motion) {
        if(button.Motion!=motion) {
            button.Motion=motion;
            button.Seconds=0;
            ApplyVoicePalette(button);
        } else button.Invalidate();
        RefreshMotionTimer();
    }
    static void RefreshMotionTimer() {
        bool active=Toolbar!=null&&Toolbar.Visible&&(SpeakButton.Motion!=VoiceMotion.Idle||MicrophoneButton.Motion!=VoiceMotion.Idle||SpeedHighlightUntil>0);
        int enable;
        VoiceTimer.Enabled=active&&SystemParametersInfo(0x1042,0,out enable,0)&&enable!=0;
    }
    static void ChangeSpeed(double value, Label label) {
        double newSpeed=Math.Round(Math.Max(.5, Math.Min(2, value)) * 20) / 20;
        int motionEnabled;
        if(Speed!=newSpeed&&SpeedButton!=null&&SystemParametersInfo(0x1042,0,out motionEnabled,0)&&motionEnabled!=0) {
            SpeedHighlightUntil=VoiceClock.Elapsed.TotalSeconds+SpeedHighlightDuration;
        }
        Speed=newSpeed;
        if(Session != null) Set(Session, SessionType, "PlaybackRate", Speed);
        if(SpeedButton!=null){UpdateSpeedButton();ResizeToolbar();RefreshMotionTimer();}
        label.Text = Speed.ToString("0.##", CultureInfo.GetCultureInfo("ru-RU")) + "×";
        foreach(Control control in label.Parent.Controls){var button=control as Button;if(button!=null&&button.Tag is double){bool selected=Math.Abs((double)button.Tag-Speed)<.001;button.BackColor=selected?AccountAccent:Color.FromArgb(47,47,47);button.ForeColor=selected?AccountInk:Color.White;}}
        Send(new { type = "speed", value = Speed });
    }
    static Image Icon(string name){return Icon(name,Color.White);}
    static Image Icon(string name,Color color){
        var image=new Bitmap(16,16);using(var g=Graphics.FromImage(image))using(var pen=new Pen(color,1.4f))using(var brush=new SolidBrush(color)){
            g.SmoothingMode=System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            if(name=="speaker"){g.FillPolygon(brush,new Point[]{new Point(1,6),new Point(4,6),new Point(8,2),new Point(8,14),new Point(4,10),new Point(1,10)});g.DrawArc(pen,6.5f,4.5f,5,7,-60,120);g.DrawArc(pen,6.5f,1.5f,8,13,-58,116);}
            if(name=="pause"){g.FillRectangle(brush,4,3,3,10);g.FillRectangle(brush,10,3,3,10);}
            if(name=="play")g.FillPolygon(brush,new Point[]{new Point(5,2),new Point(13,8),new Point(5,14)});
            if(name=="stop")g.FillRectangle(brush,4,4,9,9);
            if(name=="open"){g.DrawLines(pen,new Point[]{new Point(7,3),new Point(3,3),new Point(3,13),new Point(13,13),new Point(13,9)});g.DrawLine(pen,7,9,13,3);g.DrawLines(pen,new Point[]{new Point(9,3),new Point(13,3),new Point(13,7)});}
            if(name=="add"){pen.StartCap=pen.EndCap=LineCap.Round;g.DrawLine(pen,3,8,13,8);g.DrawLine(pen,8,3,8,13);}
            if(name=="refresh"){
                pen.StartCap=pen.EndCap=LineCap.Round;pen.LineJoin=LineJoin.Round;
                g.DrawLines(pen,new[]{new PointF(13.3f,2.7f),new PointF(13.3f,6),new PointF(10,6)});
                g.DrawLines(pen,new[]{new PointF(2.7f,13.3f),new PointF(2.7f,10),new PointF(6,10)});
                g.DrawBezier(pen,3.3f,6,4.7f,2.6f,8.9f,2.1f,11.5f,4.1f);g.DrawLine(pen,11.5f,4.1f,13.3f,6);
                g.DrawLine(pen,2.7f,10,4.5f,11.9f);g.DrawBezier(pen,4.5f,11.9f,7.1f,13.9f,11.3f,13.4f,12.7f,10);
            }
            if(name=="microphone"){g.DrawArc(pen,5,1,6,6,180,180);g.DrawLine(pen,5,4,5,7);g.DrawLine(pen,11,4,11,7);g.DrawArc(pen,5,4,6,6,0,180);g.DrawArc(pen,2,4,12,9,0,180);g.DrawLine(pen,8,13,8,15);g.DrawLine(pen,5,15,11,15);}
        }return image;
    }
    static void AttachToolbar(IntPtr hint,uint parentPid) {
        IntPtr candidate=hint!=IntPtr.Zero?hint:GetForegroundWindow();
        if(candidate==IntPtr.Zero)return;
        uint process;GetWindowThreadProcessId(candidate,out process);
        string name;try{name=Process.GetProcessById((int)process).ProcessName;}catch{return;}
        if((!name.StartsWith("Code",StringComparison.OrdinalIgnoreCase)||parentPid!=0&&process!=parentPid)&&parentPid!=0){
            IntPtr found=IntPtr.Zero;
            EnumWindows(delegate(IntPtr h,IntPtr data){uint p;GetWindowThreadProcessId(h,out p);if(p==parentPid&&IsWindowVisible(h)){found=h;return false;}return true;},IntPtr.Zero);
            if(found!=IntPtr.Zero){candidate=found;process=parentPid;name=Process.GetProcessById((int)process).ProcessName;}
        }
        if(!name.StartsWith("Code",StringComparison.OrdinalIgnoreCase))return;
        Owner=candidate;
        if(Toolbar==null)BuildToolbar();
        ResizeToolbar();
        IntPtr toolbarHandle=Toolbar.Handle;SetWindowLongPtr(toolbarHandle,-8,Owner);
        RepositionToolbar();Toolbar.Show();
        if(LocationHook!=IntPtr.Zero)UnhookWinEvent(LocationHook);
        LocationCallback=delegate(IntPtr hook,uint kind,IntPtr hwnd,int objectId,int childId,uint thread,uint time){if(hwnd==Owner&&objectId==0)RepositionToolbar();};
        LocationHook=SetWinEventHook(0x800B,0x800B,IntPtr.Zero,LocationCallback,process,0,2);
        Send(new{type="toolbarAttached",owner=Owner.ToInt64(),ownerPid=process,width=Toolbar.Width,height=Toolbar.Height});
    }
    static void BuildToolbar() {
        Toolbar=new ToolbarForm { FormBorderStyle=FormBorderStyle.None, ShowInTaskbar=false, BackColor=Color.FromArgb(40,40,40), StartPosition=FormStartPosition.Manual, AutoScaleMode=AutoScaleMode.None };
        Tips=new ToolTip();
        SpeechErrors=new ToolTip{ToolTipTitle="Озвучка ответов",ToolTipIcon=ToolTipIcon.Warning,IsBalloon=true,ShowAlways=true};
        Toolbar.Disposed+=delegate{SpeechErrors.Dispose();};
        SpeakerIcon=Icon("speaker");DimSpeakerIcon=Icon("speaker",Color.FromArgb(125,125,125));PlayIcon=Icon("play");PauseIcon=Icon("pause");StopIcon=Icon("stop");OpenIcon=Icon("open");
        SpeakButton=new VoiceButton{Width=32,FlatStyle=FlatStyle.Flat,BackColor=Color.FromArgb(47,47,47),ForeColor=Color.White,Cursor=Cursors.Hand,UseVisualStyleBackColor=false};
        MicrophoneButton=new VoiceButton{Width=32,FlatStyle=FlatStyle.Flat,BackColor=Color.FromArgb(47,47,47),ForeColor=Color.White,Cursor=Cursors.Hand,UseVisualStyleBackColor=false};
        MicrophoneButton.Glyph=Icon("microphone");
        StopButton=Button("",32);SpeedButton=Button("",48);var open=Button("",32);AccountsButton=Button("",32);
        SpeakButton.Glyph=SpeakerIcon;SpeakButton.DisabledGlyph=DimSpeakerIcon;StopButton.Image=StopIcon;open.Image=OpenIcon;
        var row=new FlowLayoutPanel { Dock=DockStyle.Fill,Padding=new Padding(3),WrapContents=false,BackColor=Toolbar.BackColor };
        // Disabled buttons do not receive WinForms hover events; use their
        // parent's mouse events so the wait hint remains available.
        row.MouseMove+=delegate(object sender,MouseEventArgs e){
            if(!SpeakButton.Enabled&&SpeakButton.Bounds.Contains(e.Location)){
                if(!HintShown){Tips.Show(ReadHint,row,SpeakButton.Left,SpeakButton.Top-36,5000);HintShown=true;}
            }else if(HintShown){Tips.Hide(row);HintShown=false;}
        };
        row.MouseLeave+=delegate{if(HintShown){Tips.Hide(row);HintShown=false;}};
        foreach(var button in new Button[]{MicrophoneButton,SpeakButton,StopButton,SpeedButton,AccountsButton,open}){button.Height=28;button.Margin=new Padding(1);button.FlatAppearance.BorderSize=0;row.Controls.Add(button);}
        LocalDictation.Setup(MicrophoneButton,Tips,Dispatch,Send,()=>Owner,phase=>{
            var motion=phase=="recording"?VoiceMotion.Recording:
                phase=="preparing"||phase=="transcribing"?VoiceMotion.Loading:VoiceMotion.Idle;
            if(MicrophoneButton.Motion!=motion)SetVoiceMotion(MicrophoneButton,motion);
        });
        foreach(var button in new Button[]{SpeedButton,AccountsButton,open})button.FlatAppearance.MouseDownBackColor=Color.FromArgb(64,64,69);
        AccountsButton.AccessibleName="Аккаунты и лимиты";AccountsButton.Paint+=PaintAccountToolbarGlyph;
        AccountsButton.Disposed+=delegate{if(AccountToolbarGlyph!=null)AccountToolbarGlyph.Dispose();AccountToolbarGlyph=null;};
        UpdateAccountToolbarGlyph();AccountsButton.Click+=delegate{Send(new{type="button",command="accounts"});};
        SpeakButton.AccessibleName="Озвучить ответ";StopButton.AccessibleName="Остановить озвучку";SpeedButton.AccessibleName="Выбрать скорость озвучки";open.AccessibleName="Открыть центр управления";
        SpeedButton.Paint+=delegate(object sender,PaintEventArgs e){
            TextRenderer.DrawText(e.Graphics,SpeedCaption(),SpeedButton.Font,SpeedButton.ClientRectangle,SpeedButton.ForeColor,
                TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter|TextFormatFlags.NoPadding|TextFormatFlags.NoPrefix|TextFormatFlags.SingleLine);
            double fade=(SpeedHighlightUntil-VoiceClock.Elapsed.TotalSeconds)/SpeedHighlightDuration;
            if(fade>0)using(var ink=new SolidBrush(Color.FromArgb((int)(220*fade),AccountAccent)))
                e.Graphics.FillRectangle(ink,5,SpeedButton.ClientSize.Height-3,SpeedButton.ClientSize.Width-10,2);
        };
        UpdateSpeedButton();
        Tips.SetToolTip(SpeakButton,"Озвучить последний ответ");Tips.SetToolTip(StopButton,"Остановить озвучку");Tips.SetToolTip(SpeedButton,"Скорость озвучки");Tips.SetToolTip(open,"Центр управления · диктовка, озвучка, аккаунты и API");
        SpeakButton.Click+=delegate{SpeechErrors.Hide(SpeakButton);ReturnToEditor();Send(new{type="button",command="read"});};StopButton.Click+=delegate{Send(new{type="button",command="stop"});};SpeedButton.Click+=delegate{ShowPopup();};open.Click+=delegate{Send(new{type="button",command="open"});};
        var grip=new Panel{Width=12,Height=28,Margin=new Padding(4,1,1,1),Cursor=Cursors.SizeAll,AccessibleName="Перетащить панель озвучки"};
        grip.Paint+=delegate(object sender,PaintEventArgs e){using(var brush=new SolidBrush(Color.FromArgb(150,150,150))){for(int y=8;y<=18;y+=5){e.Graphics.FillEllipse(brush,3,y,2,2);e.Graphics.FillEllipse(brush,8,y,2,2);}}};
        Tips.SetToolTip(grip,"Перетащить панель. Положение запоминается.");
        grip.MouseDown+=delegate(object sender,MouseEventArgs e){if(e.Button==MouseButtons.Left){if(Popup!=null)Popup.Close();Dragging=true;DragCursor=Cursor.Position;DragLocation=Toolbar.Location;grip.Capture=true;}};
        grip.MouseMove+=delegate{if(Dragging){Point cursor=Cursor.Position;Toolbar.Location=ClampToolbar(new Point(DragLocation.X+cursor.X-DragCursor.X,DragLocation.Y+cursor.Y-DragCursor.Y));}};
        grip.MouseUp+=delegate{if(Dragging){Dragging=false;grip.Capture=false;RememberPosition();}};
        grip.MouseCaptureChanged+=delegate{if(Dragging){Dragging=false;RememberPosition();}};
        row.Controls.Add(grip);
        StopButton.Enabled=false;StopButton.Visible=false;Toolbar.Controls.Add(row);
    }
    static string SpeedCaption(){return Speed.ToString("0.##",CultureInfo.GetCultureInfo("ru-RU"))+"×";}
    static void UpdateSpeedButton(){SpeedButton.AccessibleDescription=SpeedCaption();SpeedButton.Invalidate();}
    static void ResizeToolbar(){
        if(Toolbar==null)return;
        using(var graphics=SpeedButton.CreateGraphics()) {
            int measured=TextRenderer.MeasureText(graphics,SpeedCaption(),SpeedButton.Font,Size.Empty,
                TextFormatFlags.NoPadding|TextFormatFlags.NoPrefix|TextFormatFlags.SingleLine).Width;
            SpeedButton.Width=Math.Max(48,measured+10);
        }
        var row=Toolbar.Controls[0];int width=row.Padding.Horizontal,height=0;
        foreach(Control child in row.Controls){if(child==StopButton&&!ShowStop)continue;width+=child.Width+child.Margin.Horizontal;height=Math.Max(height,child.Height+child.Margin.Vertical);}
        Toolbar.ClientSize=new Size(width,height+row.Padding.Vertical);RepositionToolbar();
    }
    static void RepositionToolbar(){
        if(Dragging||Toolbar==null||Owner==IntPtr.Zero||!IsWindow(Owner))return;
        RECT rect;if(!GetClientRect(Owner,out rect))return;
        POINT point=new POINT{X=12+(int)(Math.Max(0,rect.Right-Toolbar.Width-24)*ToolbarX),Y=12+(int)(Math.Max(0,rect.Bottom-Toolbar.Height-24)*ToolbarY)};
        ClientToScreen(Owner,ref point);Toolbar.Location=new Point(point.X,point.Y);
    }
    static Point ClampToolbar(Point point){
        RECT r;if(!GetClientRect(Owner,out r))return point;POINT origin=new POINT();ClientToScreen(Owner,ref origin);
        return new Point(Math.Max(origin.X+12,Math.Min(origin.X+Math.Max(12,r.Right-Toolbar.Width-12),point.X)),Math.Max(origin.Y+12,Math.Min(origin.Y+Math.Max(12,r.Bottom-Toolbar.Height-12),point.Y)));
    }
    static void RememberPosition(){
        RECT r;if(!GetClientRect(Owner,out r))return;POINT origin=new POINT();ClientToScreen(Owner,ref origin);
        ToolbarX=Math.Max(0,Math.Min(1,(Toolbar.Left-origin.X-12)/(double)Math.Max(1,r.Right-Toolbar.Width-24)));
        ToolbarY=Math.Max(0,Math.Min(1,(Toolbar.Top-origin.Y-12)/(double)Math.Max(1,r.Bottom-Toolbar.Height-24)));
        Send(new{type="toolbarPosition",x=ToolbarX,y=ToolbarY});
    }
    static void DelayPopupClose(){
        if(PopupDelay==null){PopupDelay=new System.Windows.Forms.Timer{Interval=5000};PopupDelay.Tick+=delegate{PopupDelay.Stop();if(Popup!=null)Popup.Close();};}
        PopupDelay.Stop();PopupDelay.Start();
    }
    static void ReturnToEditor() {
        if(Popup!=null&&Popup.Visible)Popup.Close();
        if(Owner!=IntPtr.Zero&&GetForegroundWindow()!=Owner&&IsWindow(Owner))SetForegroundWindow(Owner);
    }
    static void ShowPopup() {
        if(SelectingAnswer)return;
        if(Popup!=null&&Popup.Visible){Popup.Close();return;}
        if(Popup != null) { Popup.Dispose(); }
        IntPtr owner = Owner!=IntPtr.Zero?Owner:GetForegroundWindow();
        var cursor=Toolbar!=null&&Toolbar.Visible?SpeedButton.PointToScreen(new Point(SpeedButton.Width/2,0)):Cursor.Position;
        var area=Screen.FromPoint(cursor).WorkingArea;
        int menuHeight=84+((SpeedPresets.Length+2)/3)*38;
        int height=Math.Min(menuHeight,area.Height-24);
        var panel=new FlowLayoutPanel { Width=264+(height<menuHeight?SystemInformation.VerticalScrollBarWidth:0), Height=height,
            AutoScroll=height<menuHeight, Padding=new Padding(7), BackColor=Color.FromArgb(32,32,32), FlowDirection=FlowDirection.LeftToRight };
        var heading = new Label { Text = "Скорость озвучки", Width = 244, Height = 26, ForeColor = Color.White, Font = new Font("Segoe UI", 10), TextAlign = ContentAlignment.MiddleLeft, Margin = new Padding(3) };
        panel.Controls.Add(heading);
        var valueLabel = new Label { Width = 158, Height = 32, ForeColor = Color.White, TextAlign = ContentAlignment.MiddleCenter, Font = new Font("Segoe UI", 11), Margin = new Padding(3) };
        var minus = Button("−", 36); var plus = Button("+", 36);
        minus.Click += delegate { ChangeSpeed(Speed - .05, valueLabel);DelayPopupClose(); };
        plus.Click += delegate { ChangeSpeed(Speed + .05, valueLabel);DelayPopupClose(); };
        panel.Controls.Add(minus); panel.Controls.Add(valueLabel); panel.Controls.Add(plus);
        valueLabel.Text = Speed.ToString("0.##", CultureInfo.GetCultureInfo("ru-RU")) + "×";
        foreach(double number in SpeedPresets) {
            double preset = number;
            var button = Button(number.ToString("0.##", CultureInfo.GetCultureInfo("ru-RU")) + "×", 76);
            button.FlatAppearance.BorderSize=0;
            button.Tag=number;
            if(Math.Abs(number - Speed) < .001) { button.BackColor=AccountAccent;button.ForeColor=AccountInk; }
            button.Click += delegate { ChangeSpeed(preset, valueLabel); Popup.Close(); };
            panel.Controls.Add(button);
        }
        var host = new ToolStripControlHost(panel) { Margin = Padding.Empty, Padding = Padding.Empty, AutoSize = false, Size = panel.Size };
        Popup = new ToolStripDropDown { Padding = new Padding(1), AutoClose = true, BackColor = Color.FromArgb(85,85,85), DropShadowEnabled = true };
        Popup.Items.Add(host);
        // A hosted button can briefly change WinForms' active control even though
        // the foreground window still belongs to this popup. Keep +/- usable.
        Popup.Closing+=delegate(object sender,ToolStripDropDownClosingEventArgs e){
            if(e.CloseReason==ToolStripDropDownCloseReason.AppFocusChange){uint p;GetWindowThreadProcessId(GetForegroundWindow(),out p);if(p==(uint)Process.GetCurrentProcess().Id)e.Cancel=true;}
        };
        Popup.Closed += delegate(object sender,ToolStripDropDownClosedEventArgs e) { if(PopupDelay!=null)PopupDelay.Stop();if(PopupAnimation!=null)PopupAnimation.Stop();Send(new { type = "popupClosed",reason=e.CloseReason.ToString() }); };
        int x = Math.Min(Math.Max(area.Left, cursor.X - panel.Width/2), area.Right - panel.Width - 4);
        int y = cursor.Y - panel.Height - 10;
        if(y < area.Top) y = Math.Min(cursor.Y + 24, area.Bottom - panel.Height);
        int motionEnabled;
        bool animate=SystemParametersInfo(0x1042,0,out motionEnabled,0)&&motionEnabled!=0;
        if(animate)Popup.Opacity=0;
        Popup.Show(new Point(x,y+(animate?7:0)));
        if(owner != IntPtr.Zero) SetWindowLongPtr(Popup.Handle, -8, owner);
        SetForegroundWindow(Popup.Handle);
        if(PopupAnimation!=null)PopupAnimation.Dispose();
        PopupAnimation=null;
        if(animate){
            PopupAnimation=new System.Windows.Forms.Timer{Interval=16};var watch=Stopwatch.StartNew();
            PopupAnimation.Tick+=delegate{if(Popup==null||!Popup.Visible){PopupAnimation.Stop();return;}double t=Math.Min(1,watch.Elapsed.TotalMilliseconds/180),ease=1-Math.Pow(1-t,3);Popup.Opacity=ease;Popup.Location=new Point(x,y+(int)Math.Round(7*(1-ease)));if(t>=1)PopupAnimation.Stop();};PopupAnimation.Start();
        }
        Send(new { type = "popupOpened", x = x, y = y, width = panel.Width, height = panel.Height });
    }
}
