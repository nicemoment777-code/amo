"""Сборка личного установщика и архива виджета без секретов и данных заказов."""
from pathlib import Path
import os
import shutil
import subprocess
import sys
import zipfile
import math
from PIL import Image, ImageDraw, ImageFont

ROOT=Path(__file__).resolve().parent.parent
RUNTIME=Path(os.environ['USERPROFILE'])/'.cache/codex-runtimes/codex-primary-runtime/dependencies'
sys.path.insert(0,str(ROOT/'data'/'build-tools'))
sys.path.insert(0,str(ROOT/'data'/'printing'/'vendor'))
import PyInstaller.__main__

def assets():
    dest=ROOT/'widget'/'images'; dest.mkdir(parents=True,exist_ok=True)
    sizes={'logo_main':(400,272),'logo_small':(108,108),'logo':(130,100),'logo_medium':(240,84),'logo_min':(84,84),'tour_ru':(1188,616)}
    for name,(width,height) in sizes.items():
        image=Image.new('RGB',(width,height),'#153d30'); draw=ImageDraw.Draw(image)
        unit=min(width,height); x=int(width*.14); y=int(height*.18); w=int(unit*.56); h=int(unit*.6)
        draw.rounded_rectangle((x,y,x+w,y+h),radius=max(2,int(unit*.03)),fill='#f5f7ee')
        for i in range(11):
            bx=x+int(w*.12)+int(i*w*.065)
            draw.rectangle((bx,y+int(h*.4),bx+max(1,int(w*.025)),y+int(h*.76)),fill='#153d30')
        if name=='tour_ru':
            font=ImageFont.truetype('C:/Windows/Fonts/arial.ttf',34)
            draw.multiline_text((width*.53,height*.24),'Печать СДЭК\n\nАртикулы сверху\nЭтикетка 1:1\nКаждые 5 минут',font=font,fill='white',spacing=16)
        image.save(dest/(name+'.png'),optimize=True)

def app_assets():
    folder=ROOT/'desktop'/'assets';folder.mkdir(exist_ok=True)
    im=Image.new('RGBA',(256,256),(0,0,0,0));d=ImageDraw.Draw(im)
    d.rounded_rectangle((28,78,228,205),radius=22,fill='#142346',outline='#8bd7fa',width=10)
    d.rounded_rectangle((61,26,183,105),radius=6,fill='white',outline='#142346',width=9)
    d.rounded_rectangle((57,146,198,237),radius=5,fill='white',outline='#142346',width=8)
    d.line((79,173,172,173),fill='#142346',width=8);d.line((79,195,156,195),fill='#142346',width=8)
    d.ellipse((44,108,57,121),fill='#a3e635')
    cx,cy,r=199,58,43
    for n in range(6):
        angle=n*math.pi/3;ex=cx+r*math.cos(angle);ey=cy+r*math.sin(angle)
        d.line((cx,cy,ex,ey),fill='#38bdf8',width=9)
        px,py=cx+r*.65*math.cos(angle),cy+r*.65*math.sin(angle)
        for sign in (-1,1):
            bx=px+r*.3*math.cos(angle+sign*math.pi/3);by=py+r*.3*math.sin(angle+sign*math.pi/3)
            d.line((px,py,bx,by),fill='#38bdf8',width=7)
    im.save(folder/'snowbrick-printer.png')
    im.save(folder/'snowbrick-printer.ico',sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)])
    version=ROOT/'build'/'version-info.txt';version.parent.mkdir(exist_ok=True)
    version.write_text("VSVersionInfo(ffi=FixedFileInfo(filevers=(2,6,0,0),prodvers=(2,6,0,0),mask=0x3f,flags=0x0,OS=0x40004,fileType=0x1,subtype=0x0,date=(0,0)),kids=[StringFileInfo([StringTable('040904B0',[StringStruct('CompanyName','Снегострой'),StringStruct('FileDescription','Снегострой — модуль печати'),StringStruct('FileVersion','2.6.0.0'),StringStruct('ProductName','Снегострой'),StringStruct('ProductVersion','2.6.0'),StringStruct('OriginalFilename','SnowbrickPrinter.exe')])]),VarFileInfo([VarStruct('Translation',[1033,1200])])])",encoding='utf-8')

def compile_helpers():
    compiler=Path(os.environ['WINDIR'])/'Microsoft.NET'/'Framework64'/'v4.0.30319'/'csc.exe'
    for name,refs in [('PrintHelper',['System.Drawing.dll','System.Web.Extensions.dll']),('TrayHost',['System.Windows.Forms.dll','System.Drawing.dll'])]:
        subprocess.run([str(compiler),'/nologo','/codepage:65001','/target:exe','/platform:x64','/win32icon:'+str(ROOT/'desktop/assets/snowbrick-printer.ico'),*['/reference:'+ref for ref in refs],'/out:'+str(ROOT/'build'/(name+'.exe')),str(ROOT/'desktop'/(name+'.cs')),str(ROOT/'desktop/AppInfo.cs')],check=True)

def build():
    if not (ROOT/'widget'/'images'/'logo.png').exists(): assets()
    (ROOT/'dist').mkdir(exist_ok=True)
    app_assets();compile_helpers()
    separator=os.pathsep
    args=[str(ROOT/'desktop'/'app.py'),'--name','SnowbrickPrinter','--onedir','--windowed','--noconfirm','--clean','--noupx','--icon',str(ROOT/'desktop/assets/snowbrick-printer.ico'),'--version-file',str(ROOT/'build/version-info.txt'),'--manifest',str(ROOT/'desktop/windows.manifest'),
          '--distpath',str(ROOT/'dist'),'--workpath',str(ROOT/'build'), '--specpath',str(ROOT/'build'),
          '--paths',str(ROOT/'ops'),'--paths',str(ROOT/'data'/'printing'/'vendor'),
          '--hidden-import','uuid','--hidden-import','pypdf','--hidden-import','reportlab.pdfbase.ttfonts','--hidden-import','PIL.Image','--hidden-import','zxingcpp',
          '--collect-all','reportlab','--collect-all','pypdf','--collect-data','certifi']
    for name in ['PrintHelper','TrayHost']:args+=['--add-binary',str(ROOT/'build'/(name+'.exe'))+separator+'.']
    for name in ['print-agent.py','label_pdf.py','print_order.py','printer_routing.py','auto_print.py','pdf_archive.py','print_journal.py','server_history.py','package_weight.py','windows_printing.py','tls_context.py']:
        args+=['--add-data',str(ROOT/'ops'/name)+separator+'ops']
    # This Python distribution loads its rejected-CA list from beside ssl.py.
    # Preserve that TLS policy in the frozen app as well.
    tls_policy=Path(sys.base_prefix)/'Lib'/'codex-rejected-cas.pem'
    if tls_policy.exists(): args+=['--add-data',str(tls_policy)+separator+'.']
    for file in (RUNTIME/'native'/'poppler'/'Library'/'bin').iterdir():
        if file.suffix.lower()=='.dll' or file.name=='pdftoppm.exe':
            args+=['--add-binary',str(file)+separator+'poppler']
    PyInstaller.__main__.run(args)
    target=ROOT/'dist'/'SnowbrickPrinter'
    # Preserve bundled vendor licensing alongside the private installation.
    license_root=RUNTIME/'native'/'poppler'/'info'/'licenses'
    if license_root.exists(): shutil.copytree(license_root,target/'licenses'/'poppler',dirs_exist_ok=True)
    import importlib.metadata
    certifi_dist=importlib.metadata.distribution('certifi')
    for file in certifi_dist.files or []:
        if file.name.upper() in ('LICENSE','LICENSE.TXT'):
            dest=target/'licenses'/'certifi';dest.mkdir(parents=True,exist_ok=True)
            shutil.copy2(certifi_dist.locate_file(file),dest/file.name)
    shutil.copy2(ROOT/'docs'/'WINDOWS-APP.md',target/'Инструкция.md')
    payload=ROOT/'build'/'payload.zip'
    with zipfile.ZipFile(payload,'w',compression=zipfile.ZIP_DEFLATED) as archive:
        for file in target.rglob('*'):
            if file.is_file(): archive.write(file,file.relative_to(target))
    compiler=Path(os.environ['WINDIR'])/'Microsoft.NET'/'Framework64'/'v4.0.30319'/'csc.exe'
    subprocess.run([str(compiler),'/nologo','/codepage:65001','/target:winexe','/platform:anycpu','/win32icon:'+str(ROOT/'desktop/assets/snowbrick-printer.ico'),'/win32manifest:'+str(ROOT/'desktop/windows.manifest'),'/reference:System.Windows.Forms.dll','/reference:System.Security.dll','/reference:System.Web.Extensions.dll','/reference:System.IO.Compression.dll','/reference:System.IO.Compression.FileSystem.dll','/reference:Microsoft.CSharp.dll','/resource:'+str(payload)+',payload.zip','/out:'+str(ROOT/'dist'/'SnowbrickSetup.exe'),str(ROOT/'desktop'/'Setup.cs'),str(ROOT/'desktop/AppInfo.cs')],check=True)
    with zipfile.ZipFile(ROOT/'dist'/'snowbrick-amocrm-widget.zip','w',compression=zipfile.ZIP_DEFLATED) as archive:
        for file in (ROOT/'widget').rglob('*'):
            if file.is_file(): archive.write(file,file.relative_to(ROOT/'widget'))

if __name__=='__main__': build()
