"""Политика ручного запуска: удаляется только собственная запись Run."""
import winreg

def remove_startup():
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER,r'Software\Microsoft\Windows\CurrentVersion\Run',0,winreg.KEY_SET_VALUE) as key:
            try:winreg.DeleteValue(key,'SnowbrickPrinter')
            except FileNotFoundError:pass
    except FileNotFoundError:pass
