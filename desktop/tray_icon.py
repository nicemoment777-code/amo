"""Значок NotifyIcon через комплектный WinForms helper; ключи ему не передаются."""
import os,subprocess,sys,threading
from pathlib import Path
class TrayIcon:
    def __init__(self,ui,on_show,on_site,on_exit):
        root=Path(sys._MEIPASS) if getattr(sys,'frozen',False) else Path(__file__).resolve().parent.parent/'build'
        self.process=subprocess.Popen([str(root/'TrayHost.exe'),'--parent',str(os.getpid())],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,stdin=subprocess.PIPE,text=True,encoding='utf-8',creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        self.ready=threading.Event()
        def listen():
            for message in self.process.stdout:
                value=message.strip()
                if value=='TRAY_READY':self.ready.set()
                elif value in ('SHOW','SITE','EXIT'):ui({'SHOW':on_show,'SITE':on_site,'EXIT':on_exit}[value])
        threading.Thread(target=listen,daemon=True).start()
    def alive(self):return self.process.poll() is None
    def close(self):
        if self.alive():
            try:self.process.stdin.write('QUIT\n');self.process.stdin.flush()
            except (OSError,ValueError):pass
            try:self.process.wait(timeout=3)
            except subprocess.TimeoutExpired:self.process.terminate();self.process.wait(timeout=3)
