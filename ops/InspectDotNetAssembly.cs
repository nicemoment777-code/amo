// Metadata only: never instantiate Setup or execute customer payload/resources.
using System;
using System.IO;
using System.Reflection;
using System.Collections.Generic;
using System.Text;
class InspectDotNetAssembly {
  static string Quote(string value) {
    if(value==null)return "null";
    var result=new StringBuilder("\"");
    foreach(char item in value) {
      switch(item) {
        case '"': result.Append("\\\"");break;
        case '\\': result.Append("\\\\");break;
        case '\b': result.Append("\\b");break;
        case '\f': result.Append("\\f");break;
        case '\n': result.Append("\\n");break;
        case '\r': result.Append("\\r");break;
        case '\t': result.Append("\\t");break;
        default:
          if(item<0x20)result.Append("\\u").Append(((int)item).ToString("x4"));
          else result.Append(item);
          break;
      }
    }
    return result.Append('"').ToString();
  }
  static int Main(string[] args) {
    try {
      if(args.Length!=2)throw new ArgumentException("Assembly and Windows reference directory are required");
      Assembly value=Assembly.ReflectionOnlyLoadFrom(Path.GetFullPath(args[0]));
      var references=new List<string>();
      foreach(AssemblyName reference in value.GetReferencedAssemblies()) {
        string file=Path.Combine(args[1],reference.Name+".dll");
        if(!File.Exists(file) || !String.Equals(reference.FullName,AssemblyName.GetAssemblyName(file).FullName,StringComparison.OrdinalIgnoreCase))
          throw new InvalidOperationException("Non-Windows NET48 assembly reference: "+reference.Name);
        references.Add(reference.FullName);
      }
      string target=null;
      foreach(CustomAttributeData attribute in CustomAttributeData.GetCustomAttributes(value))
        if(attribute.Constructor.DeclaringType.FullName=="System.Runtime.Versioning.TargetFrameworkAttribute")
          target=(string)attribute.ConstructorArguments[0].Value;
      if(target!=".NETFramework,Version=v4.8")
        throw new InvalidOperationException("NET48 target framework attribute is missing");
      Console.WriteLine("{\"assembly\":"+Quote(value.GetName().Name)+",\"version\":"+Quote(value.GetName().Version.ToString())+
        ",\"runtime\":"+Quote(value.ImageRuntimeVersion)+",\"targetFramework\":"+Quote(target)+
        ",\"windowsReferenceAssemblies\":true,\"references\":["+String.Join(",",references.ConvertAll(Quote).ToArray())+"]}");
      return 0;
    } catch(Exception error) {
      Console.Error.WriteLine(error.GetType().Name+": "+error.Message);return 1;
    }
  }
}
