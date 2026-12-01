using System;
using System.Diagnostics;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;
class TrayHost {
  [STAThread] static int Main(string[] args){
    if(args.Length!=2||args[0]!="--parent")return 2;
    int pid;if(!int.TryParse(args[1],out pid))return 2;
    Process parent;try{parent=Process.GetProcessById(pid);}catch{return 2;}
    Application.EnableVisualStyles();
    using(var icon=new NotifyIcon())using(var menu=new ContextMenuStrip())using(var timer=new System.Windows.Forms.Timer()){
      icon.Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);icon.Text="Снегострой — модуль печати";
      Action<string> send=message=>{try{Console.WriteLine(message);Console.Out.Flush();}catch{Application.Exit();}};
      menu.Items.Add("Открыть программу",null,(s,e)=>send("SHOW"));
      menu.Items.Add("Открыть кабинет",null,(s,e)=>send("SITE"));menu.Items.Add(new ToolStripSeparator());
      menu.Items.Add("Завершить",null,(s,e)=>send("EXIT"));
      icon.ContextMenuStrip=menu;icon.DoubleClick+=(s,e)=>send("SHOW");icon.Visible=true;
      timer.Interval=1000;timer.Tick+=(s,e)=>{try{if(parent.HasExited)Application.Exit();}catch{Application.Exit();}};timer.Start();
      var reader=new Thread(()=>{try{string line;while((line=Console.ReadLine())!=null){if(line=="QUIT"){Application.Exit();return;}}Application.Exit();}catch{Application.Exit();}});reader.IsBackground=true;reader.Start();
      try{Console.WriteLine("TRAY_READY");Console.Out.Flush();Application.Run();}finally{icon.Visible=false;parent.Dispose();}
    }
    return 0;
  }
}