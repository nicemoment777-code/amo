"""Печать через комплектный helper и встроенный Windows spooler, без PowerShell."""
import json,os,subprocess,sys
from pathlib import Path
class PrinterUnavailableError(RuntimeError):pass

def helper_path():
    if os.environ.get('SNOWBRICK_PRINT_HELPER'):return Path(os.environ['SNOWBRICK_PRINT_HELPER'])
    if getattr(sys,'frozen',False):return Path(sys._MEIPASS)/'PrintHelper.exe'
    return Path(__file__).resolve().parent.parent/'build'/'PrintHelper.exe'

def run_helper(args,timeout=30):
    return subprocess.run([str(helper_path()),*args],capture_output=True,text=True,encoding='utf-8',errors='replace',creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),timeout=timeout)

def installed_printers():
    result=run_helper(['--list'])
    if result.returncode:raise PrinterUnavailableError('Не удалось получить принтеры Windows')
    names=json.loads(result.stdout.lstrip('\ufeff'))
    if not isinstance(names,list) or any(not isinstance(v,str) for v in names):raise PrinterUnavailableError('Некорректный список принтеров')
    return names

def check_printer(printer):
    result=run_helper(['--check',printer])
    if result.returncode or 'PRINTER_READY' not in result.stdout:
        raise PrinterUnavailableError('Назначенный принтер недоступен. Включите его и проверьте бумагу, подключение и очередь Windows.')

def submit_image(image,details,printer):
    return run_helper(['--print',printer,str(image),str(details['widthMm']),str(details['heightMm'])],timeout=120)
