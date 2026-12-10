using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

// Explicit microphone capture, finite local processing, and reviewed draft input.
// No clipboard, global hooks, automatic submission, or cloud fallback.
internal static class LocalDictation {
    static Button Button;
    static ToolTip Tips;
    static Control Dispatch;
    static Action<object> Send;
    static Action<string> ShowPhase;
    static Func<IntPtr> Owner;
    static Recorder Capture;
    static string Recording;
    static bool Processing;
    static DateTime Began;
    static System.Windows.Forms.Timer Timer;
    static Form Review;
    static TextBox Transcript;
    static Label Status;
    static string ReviewError;
    static bool Inline;
    static bool Groq;
    static string EngineLabel {get{return Groq?"Groq · отправка аудио":"Whisper · локально";}}
    static void SetIdleHint(){if(Button!=null)Tips.SetToolTip(Button,EngineLabel+" · начать запись. Повторное нажатие — распознать.");}
    public static void SetGroq(bool value){Groq=value;if(!Processing&&Capture==null)SetIdleHint();}
    static void State(string phase,string text=null,string error=null){
        if(ShowPhase!=null)ShowPhase(phase);
        Send(new{type="dictationState",phase=phase,seconds=phase=="recording"?(int)(DateTime.UtcNow-Began).TotalSeconds:0,text=text,error=error});
    }
    public static void SetInline(bool value){
        Inline=value;
        if(value&&Review!=null){
            State(ReviewError!=null?"error":String.IsNullOrWhiteSpace(Transcript.Text)?"empty":"ready",Transcript.Text,ReviewError);
            Review.Close();
        }
    }

    public static void Setup(Button button,ToolTip tips,Control dispatch,Action<object> send,Func<IntPtr> owner,Action<string> showPhase){
        Button=button;Tips=tips;Dispatch=dispatch;Send=send;Owner=owner;ShowPhase=showPhase;
        Button.AccessibleName="Диктовка";
        SetIdleHint();
        Button.Click+=delegate{Toggle();};
        Timer=new System.Windows.Forms.Timer{Interval=1000};
        Timer.Tick+=delegate{if(Capture!=null){Tips.SetToolTip(Button,"Идёт запись · "+(int)(DateTime.UtcNow-Began).TotalSeconds+" с. Нажмите для остановки.");State("recording");if((DateTime.UtcNow-Began).TotalMinutes>=10)Toggle();}};
    }

    public static void Toggle(){
        if(Button==null||!Button.Enabled)return;
        if(Capture!=null){
            Timer.Stop();var recorder=Capture;Capture=null;Processing=true;Button.Enabled=false;Tips.SetToolTip(Button,EngineLabel+" · нажмите для отмены.");
            State("transcribing");
            ThreadPool.QueueUserWorkItem(delegate{
                try{recorder.Stop();Dispatch.BeginInvoke((Action)(()=>{Button.Enabled=true;Send(new{type="dictationRecorded",path=Recording});}));}
                catch{DeleteRecording();try{Dispatch.BeginInvoke((Action)(()=>{Button.Enabled=true;Result(null,"Не удалось завершить запись микрофона.",false);}));}catch{}}
            });
            return;
        }
        if(Processing){Send(new{type="dictationCancel"});return;}
        Processing=true;Tips.SetToolTip(Button,"Подготавливаю диктовку. Нажмите для отмены.");
        State("preparing");
        Send(new{type="dictationPrepare"});
    }
    public static void Start(){
        Processing=false;
        try{
            var directory=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AgentPC","dictation-v1");
            if(Directory.Exists(directory)&&(File.GetAttributes(directory)&FileAttributes.ReparsePoint)!=0)throw new IOException();
            Directory.CreateDirectory(directory);
            var security=new DirectorySecurity();security.SetAccessRuleProtection(true,false);
            foreach(var sid in new SecurityIdentifier[]{WindowsIdentity.GetCurrent().User,new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null)})security.AddAccessRule(new FileSystemAccessRule(sid,FileSystemRights.FullControl,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
            Directory.SetAccessControl(directory,security);
            Recording=Path.Combine(directory,"recording-"+Guid.NewGuid().ToString("N")+".wav");
            Capture=new Recorder(Recording);Began=DateTime.UtcNow;Tips.SetToolTip(Button,"Идёт запись. Нажмите, чтобы остановить и распознать.");Timer.Start();
            State("recording");
            Send(new{type="dictationStarted"});
        }catch{Capture=null;DeleteRecording();Result(null,"Микрофон недоступен. Проверьте разрешение Windows и устройство ввода по умолчанию.",false);}
    }

    static void DeleteRecording(){try{if(Recording!=null)File.Delete(Recording);}catch{}Recording=null;}
    public static void Result(string text,string error,bool cancelled){
        Processing=false;Recording=null;
        SetIdleHint();
        State(cancelled?"idle":error!=null?"error":String.IsNullOrWhiteSpace(text)?"empty":"ready",text,error);
        if(!cancelled&&!Inline)ShowReview(text,error);
    }
    static void ShowReview(string text,string error){
        if(Review!=null)Review.Close();
        ReviewError=error;
        Review=new Form{Text="Диктовка · "+EngineLabel,ClientSize=new Size(520,300),MinimumSize=new Size(400,260),StartPosition=FormStartPosition.CenterScreen,BackColor=Color.FromArgb(32,32,32),ForeColor=Color.White,Font=new Font("Segoe UI",10),ShowInTaskbar=false};
        Transcript=new TextBox{Multiline=true,AcceptsReturn=true,ScrollBars=ScrollBars.Vertical,Dock=DockStyle.Fill,BackColor=Color.FromArgb(40,40,40),ForeColor=Color.White,BorderStyle=BorderStyle.FixedSingle,Text=text??"",MaxLength=50000};
        var bottom=new Panel{Dock=DockStyle.Bottom,Height=92,Padding=new Padding(10)};
        Status=new Label{Text=error??(String.IsNullOrWhiteSpace(text)?"Речь не распознана. Попробуйте ещё раз.":"Проверьте текст. Вставка добавит его в текущий видимый чат без отправки."),Dock=DockStyle.Top,Height=42,ForeColor=Color.FromArgb(187,187,187)};
        var insert=new Button{Text="Вставить в текущий чат",Width=230,Height=30,FlatStyle=FlatStyle.Flat,BackColor=Color.FromArgb(55,55,55),ForeColor=Color.White,Left=10,Top=54,Enabled=!String.IsNullOrWhiteSpace(text)};
        insert.Click+=delegate{InsertReviewed();};bottom.Controls.Add(insert);bottom.Controls.Add(Status);Review.Controls.Add(Transcript);Review.Controls.Add(bottom);
        Review.FormClosed+=delegate{Review=null;Transcript=null;Status=null;ReviewError=null;};
        var owner=Owner();if(owner!=IntPtr.Zero)SetWindowLongPtr(Review.Handle,-8,owner);
        int dark=1;DwmSetWindowAttribute(Review.Handle,20,ref dark,4);Review.Show();Review.Activate();Transcript.SelectionStart=Transcript.TextLength;
    }

    static bool IsChatInput(AutomationElement element){
        var node=element;
        for(int depth=0;depth<8&&node!=null;depth++,node=TreeWalker.RawViewWalker.GetParent(node)){
            var classes=" "+(node.Current.ClassName??"")+" ";
            if(classes.Contains(" chat-input-container "))return true;
        }
        return false;
    }
    static AutomationElement FindInput(IntPtr owner){
        uint pid;GetWindowThreadProcessId(owner,out pid);
        if(Process.GetProcessById((int)pid).ProcessName!="Code")throw new InvalidOperationException();
        var root=AutomationElement.FromHandle(owner);var edits=root.FindAll(TreeScope.Descendants,new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Edit));
        AutomationElement target=null;
        foreach(AutomationElement element in edits){
            if(!element.Current.IsEnabled||element.Current.IsOffscreen||!IsChatInput(element))continue;
            if(target!=null)throw new InvalidOperationException();target=element;
        }
        if(target==null)throw new InvalidOperationException();return target;
    }
    static void InsertReviewed(){
        Insert(Transcript.Text);
    }
    public static void Insert(string reviewed){
        if(String.IsNullOrWhiteSpace(reviewed)||reviewed.Length>50000||Owner==null)return;
        var owner=Owner();var characters=reviewed.ToCharArray();for(int index=0;index<characters.Length;index++)if(Char.IsControl(characters[index]))characters[index]=' ';var text=new String(characters);
        try{
            FindInput(owner);if(Review!=null)Review.Hide();SetForegroundWindow(owner);Thread.Sleep(80);
            var input=FindInput(owner);input.SetFocus();Thread.Sleep(60);
            for(int start=0;start<text.Length;start+=128){
                if(GetForegroundWindow()!=owner||!Automation.Compare(AutomationElement.FocusedElement,input)||!IsChatInput(AutomationElement.FocusedElement))throw new InvalidOperationException();
                var count=Math.Min(128,text.Length-start);var keys=new INPUT[count*2];
                for(int index=0;index<count;index++){
                    keys[index*2].type=1;keys[index*2].data.keyboard.scan=text[start+index];keys[index*2].data.keyboard.flags=4;
                    keys[index*2+1]=keys[index*2];keys[index*2+1].data.keyboard.flags=6;
                }
                if(SendInput((uint)keys.Length,keys,Marshal.SizeOf(typeof(INPUT)))!=keys.Length)throw new InvalidOperationException();
                Thread.Sleep(5);
            }
            if(Review!=null)Review.Close();Send(new{type="dictationInserted",ok=true});
        }catch{const string error="Вставка остановлена. Откройте один нужный чат, поставьте курсор и повторите. Проверьте черновик на частично вставленный текст.";if(Review!=null){Review.Show();Review.Activate();Status.Text=error;}Send(new{type="dictationInserted",ok=false,error=error});}
    }
    public static void Dispose(){if(Timer!=null)Timer.Dispose();if(Capture!=null){try{Capture.Stop();}catch{}Capture=null;DeleteRecording();}if(Review!=null)Review.Close();}

    [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")]static extern IntPtr SetWindowLongPtr(IntPtr window,int index,IntPtr value);
    [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr window,out uint process);
    [DllImport("user32.dll")]static extern uint SendInput(uint count,INPUT[] input,int size);
    [DllImport("dwmapi.dll")]static extern int DwmSetWindowAttribute(IntPtr window,int attribute,ref int value,int size);
    [StructLayout(LayoutKind.Sequential)]struct INPUT{public uint type;public INPUTDATA data;}
    [StructLayout(LayoutKind.Explicit)]struct INPUTDATA{[FieldOffset(0)]public KEYBOARD keyboard;[FieldOffset(0)]public MOUSE mouse;}
    [StructLayout(LayoutKind.Sequential)]struct KEYBOARD{public ushort vk,scan;public uint flags,time;public UIntPtr extra;}
    [StructLayout(LayoutKind.Sequential)]struct MOUSE{public int x,y;public uint data,flags,time;public UIntPtr extra;}

    sealed class Recorder {
        [StructLayout(LayoutKind.Sequential,Pack=2)]struct FORMAT{public ushort tag,channels;public uint rate,bytesPerSecond;public ushort align,bits,extra;}
        [StructLayout(LayoutKind.Sequential)]struct HEADER{public IntPtr data;public uint length,recorded;public UIntPtr user;public uint flags,loops;public IntPtr next;public UIntPtr reserved;}
        [DllImport("winmm.dll")]static extern uint waveInOpen(out IntPtr handle,uint device,ref FORMAT format,IntPtr callback,IntPtr instance,uint flags);
        [DllImport("winmm.dll")]static extern uint waveInPrepareHeader(IntPtr handle,IntPtr header,uint size);
        [DllImport("winmm.dll")]static extern uint waveInUnprepareHeader(IntPtr handle,IntPtr header,uint size);
        [DllImport("winmm.dll")]static extern uint waveInAddBuffer(IntPtr handle,IntPtr header,uint size);
        [DllImport("winmm.dll")]static extern uint waveInStart(IntPtr handle);
        [DllImport("winmm.dll")]static extern uint waveInStop(IntPtr handle);
        [DllImport("winmm.dll")]static extern uint waveInReset(IntPtr handle);
        [DllImport("winmm.dll")]static extern uint waveInClose(IntPtr handle);
        IntPtr handle;readonly AutoResetEvent signal=new AutoResetEvent(false);readonly List<IntPtr> headers=new List<IntPtr>();
        readonly BinaryWriter writer;readonly Thread worker;readonly object sync=new object();volatile bool running;Exception failure;
        public Recorder(string path){
            writer=new BinaryWriter(new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None));writer.Write(new byte[44]);
            try{
                var format=new FORMAT{tag=1,channels=1,rate=16000,bytesPerSecond=32000,align=2,bits=16};
                if(waveInOpen(out handle,UInt32.MaxValue,ref format,signal.SafeWaitHandle.DangerousGetHandle(),IntPtr.Zero,0x50000)!=0)throw new IOException();
                for(int index=0;index<4;index++){
                    var header=new HEADER{data=Marshal.AllocHGlobal(16000),length=16000};var pointer=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(HEADER)));Marshal.StructureToPtr(header,pointer,false);headers.Add(pointer);
                    if(waveInPrepareHeader(handle,pointer,(uint)Marshal.SizeOf(typeof(HEADER)))!=0||waveInAddBuffer(handle,pointer,(uint)Marshal.SizeOf(typeof(HEADER)))!=0)throw new IOException();
                }
                running=true;worker=new Thread(Read){IsBackground=true};worker.Start();if(waveInStart(handle)!=0)throw new IOException();
            }catch{running=false;if(handle!=IntPtr.Zero)waveInReset(handle);signal.Set();if(worker!=null)worker.Join(2000);Release();writer.Dispose();signal.Dispose();throw;}
        }
        void Read(){try{while(running){signal.WaitOne(100);Drain();}Drain();}catch(Exception error){failure=error;running=false;}}
        void Drain(){lock(sync){foreach(var pointer in headers){var header=(HEADER)Marshal.PtrToStructure(pointer,typeof(HEADER));if((header.flags&1)==0)continue;if(header.recorded>0){var data=new byte[header.recorded];Marshal.Copy(header.data,data,0,data.Length);writer.Write(data);header.recorded=0;Marshal.StructureToPtr(header,pointer,false);}if(running&&waveInAddBuffer(handle,pointer,(uint)Marshal.SizeOf(typeof(HEADER)))!=0)throw new IOException();}}}
        public void Stop(){lock(sync){waveInStop(handle);running=false;waveInReset(handle);}signal.Set();if(!worker.Join(3000))throw new IOException();Release();var length=writer.BaseStream.Length;writer.Seek(0,SeekOrigin.Begin);writer.Write(System.Text.Encoding.ASCII.GetBytes("RIFF"));writer.Write((uint)(length-8));writer.Write(System.Text.Encoding.ASCII.GetBytes("WAVEfmt "));writer.Write(16);writer.Write((ushort)1);writer.Write((ushort)1);writer.Write(16000);writer.Write(32000);writer.Write((ushort)2);writer.Write((ushort)16);writer.Write(System.Text.Encoding.ASCII.GetBytes("data"));writer.Write((uint)(length-44));writer.Dispose();signal.Dispose();if(failure!=null)throw new IOException();}
        void Release(){if(handle==IntPtr.Zero)return;foreach(var pointer in headers){var header=(HEADER)Marshal.PtrToStructure(pointer,typeof(HEADER));waveInUnprepareHeader(handle,pointer,(uint)Marshal.SizeOf(typeof(HEADER)));Marshal.FreeHGlobal(header.data);Marshal.FreeHGlobal(pointer);}headers.Clear();waveInClose(handle);handle=IntPtr.Zero;}
    }
}
