using System;
using System.Globalization;
using System.Drawing;
using System.Drawing.Printing;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
class PrintHelper {
  [DllImport("winspool.drv",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool OpenPrinter(string name,out IntPtr handle,IntPtr defaults);
  [DllImport("winspool.drv",SetLastError=true)] static extern bool ClosePrinter(IntPtr handle);
  [DllImport("winspool.drv",SetLastError=true)] static extern bool GetPrinter(IntPtr handle,int level,IntPtr buffer,int size,out int needed);
  static void Ready(string name) {
    var settings=new PrinterSettings();settings.PrinterName=name;
    if(!settings.IsValid)throw new InvalidOperationException("PRINTER_UNAVAILABLE");
    IntPtr handle;if(!OpenPrinter(name,out handle,IntPtr.Zero))throw new InvalidOperationException("PRINTER_UNAVAILABLE");
    try {
      int needed;GetPrinter(handle,2,IntPtr.Zero,0,out needed);
      if(needed<IntPtr.Size*13+24)throw new InvalidOperationException("PRINTER_UNAVAILABLE");
      IntPtr buffer=Marshal.AllocHGlobal(needed);
      try {
        if(!GetPrinter(handle,2,buffer,needed,out needed))throw new InvalidOperationException("PRINTER_UNAVAILABLE");
        int attributes=Marshal.ReadInt32(buffer,IntPtr.Size*13);
        int status=Marshal.ReadInt32(buffer,IntPtr.Size*13+20);
        if((attributes&0x400)!=0||(status&(0x2|0x8|0x10|0x40|0x80|0x1000|0x100000|0x400000))!=0)throw new InvalidOperationException("PRINTER_UNAVAILABLE");
      } finally {Marshal.FreeHGlobal(buffer);}
    } finally {ClosePrinter(handle);}
  }
  static int Main(string[] args) {
    try {
      if(args.Length==1&&args[0]=="--list") {
        string[] names=new string[PrinterSettings.InstalledPrinters.Count];PrinterSettings.InstalledPrinters.CopyTo(names,0);
        Console.OutputEncoding=new System.Text.UTF8Encoding(false);
        Console.WriteLine(new JavaScriptSerializer().Serialize(names));return 0;
      }
      if(args.Length==2&&args[0]=="--check"){Ready(args[1]);Console.WriteLine("PRINTER_READY");return 0;}
      if(args.Length!=5||args[0]!="--print")throw new ArgumentException("INVALID_ARGUMENTS");
      string printer=args[1],path=args[2];
      double width=double.Parse(args[3],CultureInfo.InvariantCulture),height=double.Parse(args[4],CultureInfo.InvariantCulture);
      if(double.IsNaN(width)||double.IsInfinity(width)||double.IsNaN(height)||double.IsInfinity(height)||width<=0||height<=0||width>2000||height>2000)throw new ArgumentException("INVALID_SIZE");
      Ready(printer);
      using(Image image=Image.FromFile(path))using(PrintDocument document=new PrintDocument()){
        document.PrinterSettings.PrinterName=printer;document.PrinterSettings.Copies=1;
        document.DocumentName="Snowbrick - composition label";
        document.PrintController=new StandardPrintController();
        document.DefaultPageSettings.Margins=new Margins(0,0,0,0);
        document.DefaultPageSettings.PaperSize=new PaperSize("Snowbrick",(int)Math.Round(width/0.254),(int)Math.Round(height/0.254));
        document.DefaultPageSettings.Landscape=false;
        document.PrintPage+=(sender,e)=>{
          e.Graphics.PageUnit=GraphicsUnit.Millimeter;
          e.Graphics.TranslateTransform(-e.PageSettings.HardMarginX*0.254f,-e.PageSettings.HardMarginY*0.254f);
          e.Graphics.DrawImage(image,new RectangleF(0,0,(float)width,(float)height));e.HasMorePages=false;
        };
        document.Print();
      }
      Console.WriteLine("PRINT_SUBMITTED");return 0;
    }catch(Exception error){Console.Error.WriteLine(error is InvalidOperationException?"PRINTER_UNAVAILABLE":"PRINT_FAILED "+error.GetType().Name);return 1;}
  }
}