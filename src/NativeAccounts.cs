using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Windows.Forms;
using System.Xml;

// The compact accounts window shares the webview's saved palette and provider assets.
internal static partial class NativePlayer {
    static Form AccountsWindow;
    static FlowLayoutPanel AccountsRows;
    static Label AccountsStatus;
    static Button AccountsRefresh, AccountsAvailable, AccountsAdd, AccountsCancel, AccountsBrowser;
    static CheckBox AccountsRemoved;
    static Dictionary<string,object> AccountsValue;
    static Dictionary<string,object> OpenRouterValue;
    static Label RouterModel, RouterNotice;
    static Button RouterKey, RouterPick, RouterChat, RouterDetails;
    static bool AccountsBusy, AccountsSizing;
    static string AccountsError="", AccountsNotice="", AccountsProgress="";
    static Color AccountAccent=Color.FromArgb(120,167,237), AccountInk=Color.FromArgb(25,21,34);
    static readonly Color AccountMuted=Color.FromArgb(187,187,193);
    static Color QuotaDanger=Color.FromArgb(255,117,134);
    static bool QuotaMonochrome;
    const double LowQuotaUsed=90;
    static Bitmap AccountToolbarGlyph;

    static void PaintAccountToolbarGlyph(object sender,PaintEventArgs e) {
        var button=(Control)sender;
        var glyph=AccountToolbarGlyph;
        if(glyph!=null)e.Graphics.DrawImageUnscaled(glyph,
            (button.ClientSize.Width-glyph.Width)/2,(button.ClientSize.Height-glyph.Height)/2);
    }

    static void UpdateAccountToolbarGlyph() {
        if(AccountsButton==null||AccountsButton.IsDisposed)return;
        double five=double.NaN,week=double.NaN;
        string active=AccountText(AccountsValue,"activeId");
        string name="";
        var rows=AccountsValue!=null&&AccountsValue.ContainsKey("accounts")?AccountsValue["accounts"] as System.Collections.IEnumerable:null;
        if(rows!=null&&AccountFlag(AccountsValue,"nativeReady"))foreach(var item in rows) {
            var row=item as Dictionary<string,object>;
            if(row==null||active.Length==0||AccountText(row,"id")!=active)continue;
            name=AccountText(row,"name");
            var windows=row.ContainsKey("windows")?row["windows"] as Dictionary<string,object>:null;
            five=QuotaUsed(windows,"fiveHour");
            week=QuotaUsed(windows,"weekly");
            break;
        }
        var image=new Bitmap(24,24);
        using(var graphics=Graphics.FromImage(image)) {
            graphics.SmoothingMode=SmoothingMode.AntiAlias;
            graphics.TranslateTransform(-.5f,-.5f);
            // Same two tracks as the Mini App. Both start on the left.
            DrawQuotaArc(graphics,-150,120,five);
            DrawQuotaArc(graphics,196,-212,week);
            bool warning=five>=LowQuotaUsed||week>=LowQuotaUsed;
            using(var person=new Pen(warning&&!QuotaMonochrome?QuotaDanger:Color.White,1.3f)) {
                person.StartCap=person.EndCap=LineCap.Round;
                if(warning) {
                    using(var mark=new SolidBrush(person.Color)) {
                        graphics.FillRectangle(mark,10.7f,7.5f,2.6f,6.1f);
                        graphics.FillEllipse(mark,10.6f,14.4f,2.8f,2.8f);
                    }
                } else {
                    graphics.DrawEllipse(person,10.55f,8.55f,2.9f,2.9f);
                    graphics.DrawArc(person,8.8f,12.6f,6.4f,4.8f,180,180);
                }
            }
        }
        var previous=AccountToolbarGlyph;AccountToolbarGlyph=image;AccountsButton.Invalidate();
        if(previous!=null)previous.Dispose();
        if(Tips!=null)Tips.SetToolTip(AccountsButton,
            (name.Length>0?name:"Аккаунты и лимиты")+" · 5 часов: "+QuotaLabel(five)+" · неделя: "+QuotaLabel(week));
    }
    static double QuotaUsed(Dictionary<string,object> windows,string key) {
        var window=windows!=null&&windows.ContainsKey(key)?windows[key] as Dictionary<string,object>:null;
        if(window==null||AccountText(window,"usedPercent").Length==0)return double.NaN;
        double reset=Number(window,"resetsAt",0);
        if(reset<=DateTimeOffset.UtcNow.ToUnixTimeSeconds())return double.NaN;
        double used=Number(window,"usedPercent",double.NaN);
        return used>=0&&used<=100?used:double.NaN;
    }
    static string QuotaLabel(double used) {
        return double.IsNaN(used)?"нет показаний":used==100?"лимит исчерпан":Math.Round(100-used,1)+"% осталось";
    }
    static Color QuotaFill(double used) {return QuotaMonochrome?Color.White:used>=LowQuotaUsed?QuotaDanger:AccountAccent;}
    static void DrawQuotaArc(Graphics graphics,float start,float sweep,double used) {
        var bounds=new RectangleF(2.5f,2.5f,19,19);
        using(var track=new Pen(Color.FromArgb(120,120,125),1.55f))
        using(var remaining=new Pen(QuotaFill(used),1.55f)) {
            track.StartCap=track.EndCap=remaining.StartCap=remaining.EndCap=LineCap.Round;
            if(double.IsNaN(used)) {
                int count=Math.Abs(sweep)>180?9:5;
                for(int index=0;index<count;index++)graphics.DrawArc(track,bounds,start+sweep*(index+.33f)/count,sweep*.30f/count);
                return;
            }
            graphics.DrawArc(track,bounds,start,sweep);
            if(used<100)graphics.DrawArc(remaining,bounds,start,sweep*(float)(1-used/100));
        }
    }

    sealed class QuotaTrack : Control {
        readonly double used;
        public QuotaTrack(string label,double usedPercent) {
            used=usedPercent;Height=5;Margin=new Padding(0,3,0,7);DoubleBuffered=true;
            AccessibleName=label+" · "+QuotaLabel(used);
        }
        protected override void OnPaint(PaintEventArgs e) {
            using(var track=new SolidBrush(Color.FromArgb(66,66,72)))
            using(var fill=new SolidBrush(QuotaFill(used))) {
                if(double.IsNaN(used)) {
                    for(int x=0;x<Width;x+=9)e.Graphics.FillRectangle(track,x,0,Math.Min(5,Width-x),Height);
                } else {
                    e.Graphics.FillRectangle(track,ClientRectangle);
                    int remaining=(int)Math.Round(Width*(100-used)/100);
                    if(remaining>0)e.Graphics.FillRectangle(fill,0,0,remaining,Height);
                }
            }
        }
    }

    sealed class AccountsViewport : FlowLayoutPanel {
        public AccountsViewport() {SetStyle(ControlStyles.Selectable,true);TabStop=false;}
        protected override Point ScrollToControl(Control activeControl) {
            // WinForms may scroll to an ancestor card when a nested, already visible
            // button receives focus. Check the actual focused descendant first.
            Control target=activeControl;
            while(target!=null&&target.ContainsFocus) {
                Control focused=null;foreach(Control child in target.Controls)if(child.ContainsFocus){focused=child;break;}
                if(focused==null)break;target=focused;
            }
            if(target!=null&&target.IsHandleCreated&&ClientRectangle.Contains(RectangleToClient(target.RectangleToScreen(target.ClientRectangle))))return DisplayRectangle.Location;
            return base.ScrollToControl(activeControl);
        }
    }

    sealed class AccountButton : Button {
        public bool Primary;
        public Image Glyph;
        public bool TrailingGlyph;
        public AccountButton(string text) {
            Text=text;AccessibleName=text;Height=34;Width=148;Margin=Padding.Empty;
            FlatStyle=FlatStyle.Flat;UseVisualStyleBackColor=false;Cursor=Cursors.Hand;
            Font=new Font("Segoe UI",9);DoubleBuffered=true;
        }
        protected override void OnPaint(PaintEventArgs e) {
            Color background=Primary&&Enabled?AccountAccent:Color.FromArgb(42,42,46);
            Color ink=Enabled?(Primary?AccountInk:Color.White):AccountMuted;
            e.Graphics.Clear(background);
            using(var pen=new Pen(Enabled&&Focused?AccountAccent:Color.FromArgb(76,76,82)))
                e.Graphics.DrawRectangle(pen,0,0,Width-1,Height-1);
            const TextFormatFlags format=TextFormatFlags.VerticalCenter|TextFormatFlags.SingleLine|TextFormatFlags.NoPadding;
            if(Glyph==null)TextRenderer.DrawText(e.Graphics,Text,Font,ClientRectangle,ink,format|TextFormatFlags.HorizontalCenter|TextFormatFlags.EndEllipsis);
            else {
                const int gap=5,padding=6;
                int labelWidth=TextRenderer.MeasureText(e.Graphics,Text,Font,new Size(int.MaxValue,Height),format).Width;
                int textWidth=Math.Min(labelWidth,Math.Max(0,Width-Glyph.Width-gap-2*padding));
                int textGap=textWidth>0?gap:0;
                int start=(Width-textWidth-Glyph.Width-textGap)/2;
                int glyphX=TrailingGlyph?start+textWidth+textGap:start,textX=TrailingGlyph?start:start+Glyph.Width+textGap;
                int glyphY=(Height-Glyph.Height)/2;
                if(Enabled)e.Graphics.DrawImageUnscaled(Glyph,glyphX,glyphY);
                else ControlPaint.DrawImageDisabled(e.Graphics,Glyph,glyphX,glyphY,background);
                if(textWidth>0) {
                    var labelFormat=textWidth<labelWidth?format|TextFormatFlags.EndEllipsis:format;
                    TextRenderer.DrawText(e.Graphics,Text,Font,new Rectangle(textX,0,textWidth,Height),ink,labelFormat);
                }
            }
            if(Focused&&ShowFocusCues)ControlPaint.DrawFocusRectangle(e.Graphics,Rectangle.Inflate(ClientRectangle,-4,-4),ink,background);
        }
    }
    static readonly Image AccountRefreshGlyph=Icon("refresh"), AccountAddGlyph=Icon("add"), AccountOpenGlyph=Icon("open");

    sealed class ActiveAccountTitle : Label {
        protected override void OnPaint(PaintEventArgs e) {
            base.OnPaint(e);
            e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
            using(var dot=new SolidBrush(AccountAccent))e.Graphics.FillEllipse(dot,1,6,6,6);
        }
    }

    sealed class ProviderGlyph : Control {
        readonly GraphicsPath path=new GraphicsPath(FillMode.Winding);
        readonly RectangleF viewBox;
        public bool Connected;
        public ProviderGlyph(string provider,bool connected) {
            Connected=connected;Width=28;Height=28;Margin=new Padding(0,0,8,0);
            SetStyle(ControlStyles.Selectable,false);TabStop=false;
            AccessibleRole=AccessibleRole.Graphic;
            AccessibleName=provider=="codex"?"Логотип ChatGPT":provider=="claude"?"Логотип Claude":"OpenRouter · API";
            DoubleBuffered=true;
            // Parse only our packaged vector assets. No remote images or user paths.
            string file=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"..","media",provider=="codex"?"logo-openai.svg":provider=="claude"?"logo-claude.svg":"logo-openrouter.svg");
            var settings=new XmlReaderSettings{DtdProcessing=DtdProcessing.Prohibit,XmlResolver=null};
            var document=new XmlDocument{XmlResolver=null};
            using(var reader=XmlReader.Create(file,settings))document.Load(reader);
            var box=document.DocumentElement.GetAttribute("viewBox").Split(new char[]{' ',','},StringSplitOptions.RemoveEmptyEntries);
            viewBox=new RectangleF(float.Parse(box[0],CultureInfo.InvariantCulture),float.Parse(box[1],CultureInfo.InvariantCulture),float.Parse(box[2],CultureInfo.InvariantCulture),float.Parse(box[3],CultureInfo.InvariantCulture));
            foreach(XmlElement node in document.GetElementsByTagName("path")) {
                var geometry=System.Windows.Media.Geometry.Parse(node.GetAttribute("d"))
                    .GetFlattenedPathGeometry(.03,System.Windows.Media.ToleranceType.Absolute);
                foreach(var figure in geometry.Figures) {
                    var points=new List<PointF>();points.Add(new PointF((float)figure.StartPoint.X,(float)figure.StartPoint.Y));
                    foreach(var segment in figure.Segments) {
                        var line=segment as System.Windows.Media.LineSegment;
                        if(line!=null)points.Add(new PointF((float)line.Point.X,(float)line.Point.Y));
                        var poly=segment as System.Windows.Media.PolyLineSegment;
                        if(poly!=null)foreach(var point in poly.Points)points.Add(new PointF((float)point.X,(float)point.Y));
                    }
                    if(points.Count<2)continue;
                    path.StartFigure();path.AddLines(points.ToArray());if(figure.IsClosed)path.CloseFigure();
                }
            }
        }
        protected override void OnPaint(PaintEventArgs e) {
            e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
            float size=Math.Min(Width,Height)-4;
            float scale=size/Math.Max(viewBox.Width,viewBox.Height);
            e.Graphics.TranslateTransform((Width-viewBox.Width*scale)/2,(Height-viewBox.Height*scale)/2);
            e.Graphics.ScaleTransform(scale,scale);e.Graphics.TranslateTransform(-viewBox.X,-viewBox.Y);
            using(var brush=new SolidBrush(Connected?AccountAccent:AccountMuted))e.Graphics.FillPath(brush,path);
        }
        protected override void Dispose(bool disposing) { if(disposing)path.Dispose();base.Dispose(disposing); }
    }

    static string AccountText(Dictionary<string,object> row,string key) {
        return row!=null&&row.ContainsKey(key)&&row[key]!=null?Convert.ToString(row[key],CultureInfo.InvariantCulture):"";
    }
    static bool AccountFlag(Dictionary<string,object> row,string key) {return row!=null&&row.ContainsKey(key)&&row[key] is bool&&(bool)row[key];}
    static string AccountDate(double seconds) {return new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).AddSeconds(seconds).ToLocalTime().ToString("dd.MM HH:mm");}
    static Label AccountLabel(string text,int width,int height,bool heading) {
        return new Label{Text=text,Width=width,Height=height,ForeColor=heading?Color.White:AccountMuted,
            Font=new Font("Segoe UI",heading?10:9,heading?FontStyle.Bold:FontStyle.Regular),Margin=new Padding(0,3,0,3)};
    }
    static void AccountAction(string action,string id,string active) {Send(new{type="accountAction",action=action,accountId=id,expectedActiveId=active});}
    static bool AccountLoginActive() {
        var login=AccountsValue!=null&&AccountsValue.ContainsKey("connection")?AccountsValue["connection"] as Dictionary<string,object>:null;
        string status=AccountText(login,"status");return status=="starting"||status=="waiting";
    }
    static Color AccountColor(Dictionary<string,object> data,string key,Color fallback) {
        string value=AccountText(data,key);int rgb;
        if(value.Length!=7||value[0]!='#'||!int.TryParse(value.Substring(1),NumberStyles.HexNumber,CultureInfo.InvariantCulture,out rgb))return fallback;
        return Color.FromArgb((rgb>>16)&255,(rgb>>8)&255,rgb&255);
    }
    static void SetAccountAppearance(Dictionary<string,object> data) {
        AccountAccent=AccountColor(data,"accent",AccountAccent);AccountInk=AccountColor(data,"ink",AccountInk);
        QuotaDanger=AccountColor(data,"danger",QuotaDanger);QuotaMonochrome=AccountFlag(data,"monochrome");
        UpdateAccountToolbarGlyph();
        if(AccountsWindow!=null){ThemeAccounts(AccountsWindow);AccountsWindow.Refresh();}
    }
    static void ThemeAccounts(Control parent) {
        foreach(Control control in parent.Controls) {
            if(Convert.ToString(control.Tag)=="quota-warning")control.ForeColor=QuotaDanger;
            if(control is ProviderGlyph||control is AccountButton||control is QuotaTrack||control is ActiveAccountTitle)control.Invalidate();
            ThemeAccounts(control);
        }
    }
    static void RenderAccountsStatus() {
        if(AccountsWindow==null)return;
        if(AccountsRefresh!=null)AccountsRefresh.Enabled=!AccountsBusy;
        if(AccountsAvailable!=null)AccountsAvailable.Enabled=!AccountsBusy&&!AccountFlag(AccountsValue,"busy")&&AccountFlag(AccountsValue,"nativeReady")&&!string.IsNullOrEmpty(AccountText(AccountsValue,"activeId"));
        if(AccountsAdd!=null)AccountsAdd.Enabled=!AccountsBusy&&!AccountLoginActive();
        if(AccountsCancel!=null)AccountsCancel.Enabled=!AccountsBusy;
        if(AccountsBrowser!=null)AccountsBrowser.Enabled=!AccountsBusy;
        if(AccountsRemoved!=null)AccountsRemoved.Enabled=!AccountsBusy;
        if(AccountsRows!=null)foreach(Control card in AccountsRows.Controls)if(Convert.ToString(card.Tag)=="account-card")card.Enabled=!AccountsBusy;
        AccountsStatus.Text=AccountsBusy?(AccountsProgress.Length>0?AccountsProgress:"Подождите, обновляю подключение…"):AccountsError.Length>0?AccountsError:AccountsNotice.Length>0?AccountsNotice:
            AccountsValue!=null&&!AccountFlag(AccountsValue,"nativeReady")?"Codex ещё не подтвердил текущий вход. Переключение пока недоступно.":
            AccountFlag(AccountsValue,"busy")?"Агент работает или ждёт ответа. Переключение доступно после завершения.":
            "Время — как на вашем ПК. Другие аккаунты: последние известные показания.";
        AccountsStatus.Height=Math.Max(48,Math.Min(100,TextRenderer.MeasureText(AccountsStatus.Text,AccountsStatus.Font,new Size(Math.Max(100,AccountsWindow.ClientSize.Width-28),1000),TextFormatFlags.WordBreak).Height+16));
    }
    static void ShowAccounts() {
        if(AccountsWindow!=null){AccountsWindow.Show();AccountsWindow.Activate();return;}
        AccountsWindow=new Form{Text="Аккаунты и лимиты",ClientSize=new Size(486,740),MinimumSize=new Size(454,500),
            FormBorderStyle=FormBorderStyle.Sizable,MaximizeBox=false,MinimizeBox=false,ShowInTaskbar=false,
            StartPosition=FormStartPosition.CenterScreen,BackColor=Color.FromArgb(30,30,33),ForeColor=Color.White,Font=new Font("Segoe UI",9)};
        var heading=AccountLabel("Аккаунты и лимиты",440,52,true);heading.Dock=DockStyle.Top;heading.Padding=new Padding(14,14,14,8);
        AccountsStatus=AccountLabel("Подключаюсь к помощнику ПК…",440,64,false);AccountsStatus.Dock=DockStyle.Bottom;AccountsStatus.Padding=new Padding(14,6,14,6);
        AccountsRows=new AccountsViewport{Dock=DockStyle.Fill,FlowDirection=FlowDirection.TopDown,WrapContents=false,AutoScroll=true,Padding=new Padding(14,0,14,12),AccessibleName="Список аккаунтов"};
        AccountsRows.SizeChanged+=delegate{ResizeAccountsContent();};
        AccountsWindow.SizeChanged+=delegate{RenderAccountsStatus();};
        AccountsWindow.Controls.Add(AccountsRows);AccountsWindow.Controls.Add(heading);AccountsWindow.Controls.Add(AccountsStatus);
        AccountsWindow.FormClosed+=delegate{AccountsWindow=null;AccountsRows=null;AccountsStatus=null;AccountsRefresh=null;AccountsAvailable=null;AccountsAdd=null;AccountsCancel=null;AccountsBrowser=null;AccountsRemoved=null;RouterModel=null;RouterNotice=null;RouterKey=null;RouterPick=null;RouterChat=null;RouterDetails=null;Send(new{type="accountsClosed"});};
        if(Owner!=IntPtr.Zero)SetWindowLongPtr(AccountsWindow.Handle,-8,Owner);
        int dark=1;DwmSetWindowAttribute(AccountsWindow.Handle,20,ref dark,4);SetWindowTheme(AccountsRows.Handle,"DarkMode_Explorer",null);
        RenderAccounts();AccountsWindow.Show();ResizeAccountsContent();
    }
    static Control AccountProviderHeading(string provider,string text,bool connected) {
        var heading=new TableLayoutPanel{Height=34,Margin=new Padding(0,0,0,8),ColumnCount=2,RowCount=1};
        heading.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,36));heading.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
        heading.Controls.Add(new ProviderGlyph(provider,connected),0,0);
        var label=AccountLabel(text,360,28,true);label.Dock=DockStyle.Fill;label.TextAlign=ContentAlignment.MiddleLeft;label.Margin=Padding.Empty;heading.Controls.Add(label,1,0);
        return heading;
    }
    static FlowLayoutPanel AccountCard(string tag) {
        return new FlowLayoutPanel{Width=400,Height=120,Padding=new Padding(12),Margin=new Padding(0,0,0,12),
            BackColor=Color.FromArgb(39,39,43),FlowDirection=FlowDirection.TopDown,WrapContents=false,Tag=tag};
    }
    static void RenderAccounts() {
        if(AccountsWindow==null||AccountsRows==null)return;
        Point scroll=AccountsRows.AutoScrollPosition;
        AccountsRows.SuspendLayout();
        while(AccountsRows.Controls.Count>0){var old=AccountsRows.Controls[0];AccountsRows.Controls.Remove(old);old.Dispose();}
        AccountsRows.Controls.Add(AccountProviderHeading("codex","Аккаунты Codex",!string.IsNullOrEmpty(AccountText(AccountsValue,"activeId"))&&AccountFlag(AccountsValue,"nativeReady")));
        var tools=new TableLayoutPanel{Height=36,ColumnCount=5,RowCount=1,Margin=new Padding(0,0,0,10)};
        tools.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50));tools.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,12));
        tools.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50));tools.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,12));tools.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,148));
        AccountsRefresh=new AccountButton("Обновить"){Dock=DockStyle.Fill,Glyph=AccountRefreshGlyph};AccountsRefresh.Click+=delegate{AccountAction("refresh",null,null);};tools.Controls.Add(AccountsRefresh,0,0);
        AccountsAvailable=new AccountButton("Доступный"){Dock=DockStyle.Fill,Primary=true};AccountsAvailable.Click+=delegate{AccountAction("available",null,AccountText(AccountsValue,"activeId"));};tools.Controls.Add(AccountsAvailable,2,0);
        AccountsAdd=new AccountButton("Добавить аккаунт"){Dock=DockStyle.Fill,Glyph=AccountAddGlyph,AccessibleName="Добавить аккаунт Codex"};AccountsAdd.Click+=delegate{AccountAction("add",null,null);};tools.Controls.Add(AccountsAdd,4,0);
        AccountsRows.Controls.Add(tools);
        // Keep the preference independently of rebuilt controls.
        bool showRemoved=AccountsShowRemoved;
        AccountsRemoved=new CheckBox{Text="Показать убранные аккаунты",Checked=showRemoved,Height=26,Margin=new Padding(0,0,0,10),ForeColor=AccountMuted};
        AccountsRemoved.CheckedChanged+=delegate{AccountsShowRemoved=AccountsRemoved.Checked;RenderAccounts();};AccountsRows.Controls.Add(AccountsRemoved);
        var login=AccountsValue!=null&&AccountsValue.ContainsKey("connection")?AccountsValue["connection"] as Dictionary<string,object>:null;
        string loginStatus=AccountText(login,"status");AccountsCancel=null;AccountsBrowser=null;
        if(login!=null&&loginStatus!="idle"&&loginStatus!="cancelled") {
            var connection=AccountCard("account-info");
            string message=AccountText(login,"message");
            if(string.IsNullOrWhiteSpace(message)) {
                if(loginStatus=="starting")message="Подготавливаю вход. Открою официальный сайт OpenAI в браузере на этом компьютере.";
                else if(loginStatus=="waiting")message=login.ContainsKey("browserRequested")&&!AccountFlag(login,"browserRequested")
                    ?"Не удалось открыть браузер. Нажмите «Открыть браузер» для повтора."
                    :"Завершите вход в браузере на этом ПК. Текущий аккаунт не переключится.";
                else if(loginStatus=="completed")message="Вход завершён. Обновите список аккаунтов, чтобы увидеть новый аккаунт.";
                else if(loginStatus=="expired")message="Время ожидания входа истекло. Нажмите «Добавить аккаунт» и завершите вход в течение пяти минут.";
                else if(loginStatus=="failed")message="Не удалось открыть или завершить вход. Проверьте браузер по умолчанию и попробуйте ещё раз.";
                else message="Вход в новый аккаунт Codex.";
            }
            connection.Controls.Add(AccountLabel(message,360,60,false));
            if(loginStatus=="waiting"&&login.ContainsKey("browserRequested")) {
                AccountsBrowser=new AccountButton("Открыть браузер");
                AccountsBrowser.Click+=delegate{AccountAction("open_login_browser",null,null);};
                connection.Controls.Add(AccountsBrowser);
            }
            if(AccountLoginActive()) {
                AccountsCancel=new AccountButton("Отменить вход");
                AccountsCancel.Click+=delegate{AccountAction("cancel_add",null,null);};
                connection.Controls.Add(AccountsCancel);
            }
            AccountsRows.Controls.Add(connection);
        }
        var rows=AccountsValue!=null&&AccountsValue.ContainsKey("accounts")?AccountsValue["accounts"] as System.Collections.IEnumerable:null;
        string active=AccountText(AccountsValue,"activeId");double now=(DateTime.UtcNow-new DateTime(1970,1,1)).TotalSeconds;int count=0;
        if(rows!=null)foreach(var item in rows) {
            var row=item as Dictionary<string,object>;if(row==null)continue;
            bool removed=AccountFlag(row,"removed"),connected=AccountFlag(row,"active");if(removed&&!showRemoved)continue;count++;
            string id=AccountText(row,"id");var card=AccountCard("account-card");
            string name=AccountText(row,"name"),email=AccountText(row,"email");
            if(connected)card.Controls.Add(new ActiveAccountTitle{Text=name+" · подключён",Width=360,Height=25,ForeColor=Color.White,
                Font=new Font("Segoe UI",10,FontStyle.Bold),Margin=new Padding(0,3,0,3),Padding=new Padding(13,0,0,0)});
            else card.Controls.Add(AccountLabel(name+(removed?" · убран":""),360,25,true));
            card.Controls.Add(AccountLabel(email,360,22,false));
            var windows=row.ContainsKey("windows")?row["windows"] as Dictionary<string,object>:null;
            foreach(string key in new string[]{"fiveHour","weekly"}) {
                string label=key=="fiveHour"?"5 часов":"Неделя";
                var window=windows!=null&&windows.ContainsKey(key)?windows[key] as Dictionary<string,object>:null;
                double used=connected&&!AccountFlag(AccountsValue,"nativeReady")?double.NaN:QuotaUsed(windows,key);
                double reset=window==null?0:Number(window,"resetsAt",0);string status;
                if(reset>0&&reset<=now)status=label+": время сброса наступило · нужна проверка";
                else if(double.IsNaN(used))status=label+": нет показаний";
                else if(used>=100)status=label+": лимит исчерпан";
                else {
                    status=label+": осталось "+Math.Round(100-used,1).ToString(CultureInfo.GetCultureInfo("ru-RU"))+"%";
                    if(reset>0){var wait=TimeSpan.FromMinutes(Math.Ceiling(Math.Max(0,reset-now)/60));status+=" · "+(wait.Days>0?wait.Days+" д ":"")+wait.Hours+" ч "+wait.Minutes+" мин";}
                }
                var quotaStatus=AccountLabel(status,360,21,false);
                if(used>=LowQuotaUsed){quotaStatus.Tag="quota-warning";quotaStatus.ForeColor=QuotaDanger;}
                card.Controls.Add(quotaStatus);
                card.Controls.Add(new QuotaTrack(label,used));
                card.Controls.Add(AccountLabel(reset>0?"Сброс "+AccountDate(reset):"Время сброса не сообщено",360,18,false));
                var events=row.ContainsKey("exhaustions")?row["exhaustions"] as Dictionary<string,object>:null;
                var detected=events!=null&&events.ContainsKey(key)?events[key] as Dictionary<string,object>:null;
                if(used>=100&&detected!=null&&Number(detected,"resetsAt",0)==reset) {
                    double at=Number(detected,"detectedAt",0),left=Number(detected,"remainingAtDetection",-1);
                    if(at>0)card.Controls.Add(AccountLabel("Обнаружено "+AccountDate(at)+(left>=0?" · до сброса было "+Math.Ceiling(left/60)+" мин":""),360,20,false));
                }
            }
            double stamp=Number(row,"observedAt",0);card.Controls.Add(AccountLabel((connected?"Проверено: ":"Последние данные: ")+(stamp>0?AccountDate(stamp):"ещё не проверено"),360,21,false));
            if(!connected) {
                var actions=new TableLayoutPanel{Height=34,ColumnCount=3,RowCount=1,Margin=new Padding(0,8,0,0)};
                actions.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50));actions.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,10));actions.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50));
                var choose=new AccountButton(removed?"Вернуть в список":"Переключиться"){Dock=DockStyle.Fill};
                choose.Enabled=removed||(!AccountFlag(AccountsValue,"busy")&&AccountFlag(AccountsValue,"nativeReady")&&!string.IsNullOrEmpty(active));
                choose.Click+=delegate{AccountAction(removed?"restore":"switch",id,active);};actions.Controls.Add(choose,0,0);
                var remove=new AccountButton(removed?"Удалить окончательно":"Убрать из списка"){Dock=DockStyle.Fill};
                if(removed) {
                    remove.Enabled=AccountFlag(AccountsValue,"nativeReady")&&!AccountFlag(AccountsValue,"busy")&&active.Length>0;
                    remove.Click+=delegate{
                        string confirmation="Удалить сохранённый профиль «"+name+"» ("+email+")?\n\nЕго копия входа и локальные показания будут удалены. Аккаунт OpenAI и подписка останутся.";
                        if(MessageBox.Show(AccountsWindow,confirmation,"Удалить профиль окончательно",MessageBoxButtons.OKCancel,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)==DialogResult.OK)
                            AccountAction("purge",id,active);
                    };
                }else remove.Click+=delegate{if(MessageBox.Show(AccountsWindow,"Убрать этот аккаунт из переключателя на ПК, в Telegram и Mini App? Файл авторизации останется на ПК.","Убрать аккаунт",MessageBoxButtons.OKCancel,MessageBoxIcon.Question)==DialogResult.OK)AccountAction("remove",id,null);};
                actions.Controls.Add(remove,2,0);
                card.Controls.Add(actions);
            }
            AccountsRows.Controls.Add(card);
        }
        if(count==0)AccountsRows.Controls.Add(AccountLabel(AccountsValue==null?"Подключаюсь к помощнику ПК…":"Нет аккаунтов в списке. Нажмите «Добавить аккаунт».",400,40,false));
        AccountsRows.Controls.Add(AccountProviderHeading("claude","Аккаунты Claude",false));
        var claude=AccountCard("claude-info");
        claude.Controls.Add(AccountLabel("Вход и смена профиля выполняются в официальном расширении Anthropic.",360,60,false));
        var claudeTools=new Panel{Height=36,Margin=new Padding(0,8,0,0)};
        var claudeAdd=new AccountButton("Открыть Claude Code"){Dock=DockStyle.Right,Width=164,AccessibleName="Открыть Claude Code"};
        claudeAdd.Click+=delegate{Send(new{type="openSubscription",provider="claude"});};
        claudeTools.Controls.Add(claudeAdd);claude.Controls.Add(claudeTools);AccountsRows.Controls.Add(claude);
        AccountsRows.Controls.Add(AccountProviderHeading("openrouter","OpenRouter · API",false));
        var router=AccountCard("openrouter-info");
        router.Controls.Add(AccountLabel("Отдельная оплата из баланса OpenRouter. Кнопка «Доступный» API не включает.",360,42,false));
        RouterModel=AccountLabel("",360,42,false);router.Controls.Add(RouterModel);
        RouterNotice=AccountLabel("",360,42,false);router.Controls.Add(RouterNotice);
        var routerTools=new TableLayoutPanel{Height=36,ColumnCount=3,RowCount=1,Margin=new Padding(0,8,0,0)};
        routerTools.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50));routerTools.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,12));routerTools.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50));
        RouterKey=new AccountButton(""){Dock=DockStyle.Fill,AccessibleName="Настроить OpenRouter API"};
        RouterKey.Click+=delegate{Send(new{type="openrouterAction",action="key"});};routerTools.Controls.Add(RouterKey,0,0);
        RouterPick=new AccountButton("Выбрать модель"){Dock=DockStyle.Fill,AccessibleName="Выбрать модель OpenRouter"};
        RouterPick.Click+=delegate{Send(new{type="openrouterAction",action="pick"});};routerTools.Controls.Add(RouterPick,2,0);router.Controls.Add(routerTools);
        var routerActions=new TableLayoutPanel{Height=36,ColumnCount=3,RowCount=1,Margin=new Padding(0,8,0,0)};
        foreach(ColumnStyle column in routerTools.ColumnStyles)routerActions.ColumnStyles.Add(new ColumnStyle(column.SizeType,column.Width));
        RouterChat=new AccountButton("Открыть чат · API"){Dock=DockStyle.Fill,Primary=true,AccessibleName="Новый чат OpenRouter API"};
        RouterChat.Click+=delegate{Send(new{type="openrouterAction",action="chat"});};routerActions.Controls.Add(RouterChat,0,0);
        RouterDetails=new AccountButton("Страница модели"){Dock=DockStyle.Fill,Glyph=AccountOpenGlyph,TrailingGlyph=true};
        RouterDetails.Click+=delegate{Send(new{type="openrouterAction",action="details",modelId=AccountText(OpenRouterValue,"selectedId")});};
        routerActions.Controls.Add(RouterDetails,2,0);router.Controls.Add(routerActions);
        AccountsRows.Controls.Add(router);
        UpdateOpenRouterControls();
        AccountsRows.ResumeLayout();ResizeAccountsContent();
        RenderAccountsStatus();AccountsRows.AutoScrollPosition=new Point(-scroll.X,-scroll.Y);
    }
    static void UpdateOpenRouterControls() {
        if(RouterModel==null)return;
        string selected=AccountText(OpenRouterValue,"selectedId"),error=AccountText(OpenRouterValue,"error"),notice=AccountText(OpenRouterValue,"notice");
        bool busy=AccountFlag(OpenRouterValue,"busy");
        // Disabling a focused button otherwise moves focus to another account at
        // the top; the next window activation can then scroll back to that account.
        if(busy&&(RouterKey.ContainsFocus||RouterPick.ContainsFocus||RouterChat.ContainsFocus||RouterDetails.ContainsFocus))AccountsRows.Focus();
        RouterModel.Text=selected.Length>0?"Для нового API-чата: "+selected:"Выберите модель и добавьте API-ключ в VS Code.";
        string summary=AccountText(OpenRouterValue,"modelSummary");
        if(summary.Length>0)RouterModel.Text+="\n"+summary;
        RouterNotice.Text=error.Length>0?error:notice.Length>0?notice:"Откроется отдельный диалог. Оплата — после отправки сообщения.";
        RouterKey.Text=AccountFlag(OpenRouterValue,"configured")||AccountFlag(OpenRouterValue,"setup")?"API-ключ и настройки":"Добавить API-ключ";
        RouterKey.Enabled=!busy;RouterPick.Enabled=!busy;RouterChat.Enabled=!busy&&selected.Length>0;
        RouterDetails.Enabled=!busy&&AccountFlag(OpenRouterValue,"hasModelPage");
    }
    static void RenderOpenRouter() {
        if(AccountsRows==null||RouterModel==null)return;
        // Keep the live controls and keyboard focus. Rebuilding the entire account list
        // on every busy/ready message made WinForms scroll back to a replacement control.
        Point scroll=AccountsRows.AutoScrollPosition;
        AccountsRows.SuspendLayout();UpdateOpenRouterControls();AccountsRows.ResumeLayout();
        ResizeAccountsContent();AccountsRows.AutoScrollPosition=new Point(-scroll.X,-scroll.Y);
    }
    static bool AccountsShowRemoved;
    static int AccountTextHeight(Label label,int width) {
        return Math.Max(20,TextRenderer.MeasureText(label.Text,label.Font,new Size(Math.Max(40,width-label.Padding.Horizontal),10000),TextFormatFlags.WordBreak).Height+3);
    }
    static void ResizeAccountsContent() {
        if(AccountsRows==null||AccountsSizing)return;AccountsSizing=true;
        try {
            // Keep an explicit content extent while controls are rebuilt. FlowLayoutPanel
            // can otherwise hide WS_VSCROLL after refresh although its range still overflows.
            for(int pass=0;pass<2;pass++) {
                AccountsRows.SuspendLayout();
                int clientWidth=AccountsRows.ClientSize.Width;
                int width=Math.Max(260,clientWidth-AccountsRows.Padding.Horizontal-1),contentHeight=AccountsRows.Padding.Vertical;
                foreach(Control control in AccountsRows.Controls) {
                    control.Width=width;var card=control as FlowLayoutPanel;
                    if(card!=null) {
                        int inner=width-card.Padding.Horizontal,height=card.Padding.Vertical;
                        foreach(Control child in card.Controls) {
                            child.Width=inner;var label=child as Label;if(label!=null)child.Height=AccountTextHeight(label,inner);
                            if(child.Tag is double&&child.Controls.Count==1)child.Controls[0].Width=(int)Math.Round(inner*(double)child.Tag);
                            height+=child.Height+child.Margin.Vertical;
                        }
                        card.Height=height;card.PerformLayout();
                    } else if(control is Label)control.Height=AccountTextHeight((Label)control,width);
                    contentHeight+=control.Height+control.Margin.Vertical;
                }
                AccountsRows.AutoScrollMinSize=new Size(0,contentHeight);
                AccountsRows.ResumeLayout(true);
                // A scrollbar changes available width; reflow wrapping once, without a timer.
                if(AccountsRows.ClientSize.Width==clientWidth)break;
            }
        } finally {AccountsSizing=false;}
    }
}
