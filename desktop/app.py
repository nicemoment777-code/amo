"""Личное Windows-приложение Снегострой. В установщике нет ключей и заказов."""
import base64
import contextlib
import ctypes
from ctypes import wintypes
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import queue
from datetime import datetime, timedelta
import tkinter as tk
from tkinter import ttk, messagebox
from urllib.request import Request, build_opener, HTTPRedirectHandler, ProxyHandler, HTTPSHandler
import webbrowser
import winreg
from profile_paths import profile_paths
from power_awake import set_system_awake

for option,variable in [('--profile-home','SNOWBRICK_HOME'),('--printing-data','SNOWBRICK_DATA_DIR')]:
    if option in sys.argv:
        os.environ[variable]=str(Path(sys.argv[sys.argv.index(option)+1]).resolve())

TITLE = 'Снегострой — печать этикеток'
ORIGIN = 'https://snowbrick.ru'
BASE = Path(getattr(sys, '_MEIPASS', Path(__file__).resolve().parent.parent))
registered_profile={}
try:
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER,r'Software\SnowbrickPrinter') as key:
        for name in ('ProfileHome','PrintingData'):
            try:
                value,kind=winreg.QueryValueEx(key,name)
                if kind==winreg.REG_SZ and value: registered_profile[name]=value
            except OSError: pass
except OSError: pass
HOME,printing_data = profile_paths(os.environ,registered_profile)
HOME.mkdir(parents=True, exist_ok=True)
CONFIG = HOME/'settings.json'
TOKEN = HOME/'device-key.bin'
os.environ.setdefault('SNOWBRICK_DATA_DIR', str(printing_data))
runtime = Path(os.environ['USERPROFILE'])/'.cache/codex-runtimes/codex-primary-runtime/dependencies'
os.environ.setdefault('SNOWBRICK_POPPLER', str(BASE/'poppler'/'pdftoppm.exe' if getattr(sys,'frozen',False) else runtime/'native/poppler/Library/bin/pdftoppm.exe'))
sys.path.insert(0, str(BASE/'ops'))
from orders_model import MOSCOW, read_json, order_groups, parse_period, merge_catalog, catalog_for_view, receipt_statuses, sku_set, order_title, sku_color, print_tab_groups, group_by_day, pending_by_article
from orders_view import OrdersBoard, DatePicker, BG, INK, MUTED
from printer_routing import normalize_routes, load_routes, PrinterRoutingError
from printer_panel import PrinterPanel
from server_history import merge_history
from rounded_controls import RoundedNotebook, RoundedArticleCards, RoundedButton
from order_diagnostics import error_reasons
from auto_print import auto_print_enabled, set_auto_print, print_interval, set_print_interval
from pdf_archive import archive_directory, archive_labels
from orders_model import VISIBLE_FROM
from order_workflow import TABS, workflow_groups
from print_journal import read_entries
from tls_context import verified_context

class Blob(ctypes.Structure):
    _fields_ = [('size', wintypes.DWORD), ('data', ctypes.POINTER(ctypes.c_byte))]

def protect(data, decrypt=False):
    buf = ctypes.create_string_buffer(data)
    source = Blob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_byte)))
    target = Blob()
    crypt = ctypes.WinDLL('crypt32', use_last_error=True)
    if decrypt:
        ok = crypt.CryptUnprotectData(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(target))
    else:
        ok = crypt.CryptProtectData(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(target))
    if not ok:
        raise OSError('Не удалось открыть защищённый ключ этого пользователя Windows')
    try:
        return ctypes.string_at(target.data, target.size)
    finally:
        free = ctypes.WinDLL('kernel32').LocalFree
        free.argtypes = [ctypes.c_void_p]
        free(ctypes.cast(target.data, ctypes.c_void_p))

def device_token():
    if not TOKEN.exists():
        value = secrets.token_urlsafe(32)
        TOKEN.write_bytes(protect(value.encode()))
    return protect(TOKEN.read_bytes(), decrypt=True).decode()

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs): return None

def pair_request(path, body):
    req = Request(ORIGIN+'/api/print-pair/'+path, data=json.dumps(body).encode(), headers={'Content-Type':'application/json'})
    with build_opener(ProxyHandler({}), NoRedirect(), HTTPSHandler(context=verified_context())).open(req, timeout=30) as response:
        return json.loads(response.read(4096))

def load_worker():
    spec = importlib.util.spec_from_file_location('snowbrick_worker', BASE/'ops'/'print-agent.py')
    worker = importlib.util.module_from_spec(spec); spec.loader.exec_module(worker)
    worker.DATA.mkdir(parents=True, exist_ok=True)
    return worker

class App:
    def __init__(self, root, smoke=False):
        self.root = root; self.running = False; self.busy = False; self.stop_event = threading.Event(); self.thread = None
        self.actions = queue.Queue(); self.operation_lock = threading.Lock(); self.settings_window = None
        self.background_agent=not smoke and ('--background-agent' in sys.argv or getattr(sys,'frozen',False))
        self.smoke=smoke; self.archive_lock=threading.Lock(); self.closing=threading.Event(); self.login_window=None; self.pairing=False
        self.config = json.loads(CONFIG.read_text(encoding='utf-8')) if CONFIG.exists() else {}
        self.worker = load_worker()
        self.worker.cancel_requested=self.stop_event.is_set
        self.tray=None; self.exit_requested=False; self.command_running=False
        self.auto_print=tk.BooleanVar(value=auto_print_enabled(self.worker.DATA))
        self.printer=tk.StringVar(value=self.config.get('printer','4BARCODE 3B-T361U')); self.printer_names=[]
        routing_error=None
        try:
            stored_routes=load_routes(self.worker.DATA)
            self.routes=stored_routes if stored_routes.get('mode')=='delivery' else {'enabled':False,'routes':[]}
        except PrinterRoutingError as error:
            self.routes={'enabled':False,'routes':[]}; routing_error=str(error)
        self.card_filter=None; self.carrier=tk.StringVar(value='Все доставки'); self.search_query=''
        self.selection_mode=False; self.selected_ids=set(); self.visible_cards=[]; self.article_pending={}
        self.article_catalog=set(read_json(self.worker.DATA/'article-catalog.json',[]))
        self.catalog=read_json(self.worker.DATA/'order-catalog.json',[])
        self.catalog_scope=read_json(self.worker.DATA/'order-catalog-cache.json',{})
        self.worker.POPPLER = Path(os.environ['SNOWBRICK_POPPLER'])
        self.token = os.environ.get('PRINT_AGENT_TOKEN') or device_token(); os.environ['PRINT_AGENT_TOKEN'] = self.token
        root.title(TITLE); root.geometry('1440x1000'); root.minsize(1120,850); root.configure(bg=BG)
        style=ttk.Style(); style.theme_use('clam'); style.configure('.',font=('Segoe UI',10))
        style.configure('TButton',padding=(12,8),background='#ffffff',foreground=INK,borderwidth=0)
        style.map('TButton',background=[('active','#e8edf8')])
        style.configure('Accent.TButton',background='#142346',foreground='white')
        style.map('Accent.TButton',background=[('active','#294576')])
        style.configure('TNotebook',background=BG,borderwidth=0)
        style.configure('TNotebook.Tab',padding=(22,12),font=('Segoe UI',12,'bold'))
        style.map('TNotebook.Tab',background=[('selected','#142346')],foreground=[('selected','white')])
        style.configure('TFrame',background=BG); style.configure('TLabel',background=BG,foreground=INK)
        frame=ttk.Frame(root,padding=(28,20,28,12)); frame.pack(fill='x')
        title=ttk.Frame(frame); title.pack(fill='x')
        ttk.Label(title,text='Заказы',font=('Segoe UI',30,'bold')).pack(side='left')
        ttk.Button(title,text='Настройки',command=self.settings).pack(side='right')
        ttk.Checkbutton(title,text='Автоматическая печать',variable=self.auto_print,command=self.toggle_auto_print).pack(side='right',padx=16)
        ttk.Label(title,text='СНЕГОСТРОЙ',foreground=MUTED,font=('Segoe UI',11,'bold')).pack(side='right',padx=24)
        self.interval_labels={'5 минут':300,'10 минут':600,'30 минут':1800,'1 час':3600}
        self.interval_choice=tk.StringVar(value=next(k for k,v in self.interval_labels.items() if v==print_interval(self.worker.DATA)))
        timing=ttk.Combobox(title,textvariable=self.interval_choice,values=list(self.interval_labels),state='readonly',width=10)
        timing.pack(side='right',padx=8)
        timing.bind('<<ComboboxSelected>>',lambda _:self.change_interval(self.interval_labels[self.interval_choice.get()]))
        self.connection=tk.StringVar(value='Соединение с amoCRM: ещё не проверено')
        self.connection_label=ttk.Label(title,textvariable=self.connection,foreground=MUTED,font=('Segoe UI',9),wraplength=350)
        self.connection_label.pack(side='left',padx=24)
        printerbar=ttk.Frame(frame);printerbar.pack(fill='x',pady=(8,4))
        ttk.Button(printerbar,text='Подключение компьютера',command=self.pair).pack(side='left')
        self.main_printer_panel=PrinterPanel(frame,self.routes,lambda:[],self.store_routes,self.note,default_printer=self.printer.get())
        self.main_printer_panel.pack(fill='x',pady=(4,8))
        self.archive_status=tk.StringVar(value='PDF: постоянный архив на рабочем столе → Этикетки доставка')
        self.browse_actions=ttk.Frame(frame); self.browse_actions.pack(fill='x',pady=(0,10))
        self.select_button=ttk.Button(self.browse_actions,text='Выбрать несколько',command=self.toggle_selection)
        # Выбор галочками доступен постоянно, отдельный режим не нужен.
        self.delivery_menu=RoundedNotebook(frame,delivery=True)
        self.delivery_menu.configure(height=1)
        self.delivery_menu_index=0
        self.delivery_menu.header.pack_configure(before=self.browse_actions,padx=0)
        self.delivery_menu.pack(fill='x',before=self.browse_actions,pady=(0,2))
        for label in ['Все заявки','Яндекс доставка','СДЭК доставка']:
            self.delivery_menu.add(ttk.Frame(self.delivery_menu),text=label)
        self.delivery_menu.bind('<<NotebookTabChanged>>',self.delivery_changed)
        self.delivery_menu.bind('<ButtonRelease-1>',lambda _:root.after_idle(lambda:self.carrier.set(['Все доставки','Яндекс','СДЭК'][self.delivery_menu.index('current')])))
        article_heading=ttk.Frame(frame); self.article_heading=article_heading
        self.delivery_controls=ttk.Frame(article_heading)
        ttk.Label(self.delivery_controls,text='Доставка').pack(side='left',padx=(12,8))
        self.delivery_buttons={}
        for value,label in [('Яндекс','Яндекс'),('СДЭК','СДЭК'),('Все доставки','Все заявки')]:
            color,ink={'Яндекс':('#ffb52e',INK),'СДЭК':('#199653','white'),'Все доставки':('#dce0e6',INK)}[value]
            button=RoundedButton(self.delivery_controls,text=label,command=lambda v=value:self.carrier.set(v),color=color,foreground=ink)
            button.pack(side='left',padx=(0,6)); self.delivery_buttons[value]=button
        self.carrier.trace_add('write',lambda *_:self.carrier_changed())
        self.all_time=tk.BooleanVar(value=smoke)
        self.history_start=tk.StringVar(value=self.config.get('historyStart','01.10.2026'))
        try: self.history_start_timestamp()
        except ValueError: self.history_start.set('01.10.2026')
        ttk.Label(self.browse_actions,text='Отображать с').pack(side='left',padx=(16,6))
        self.history_start_entry=ttk.Entry(self.browse_actions,textvariable=self.history_start,width=11)
        self.history_start_entry.pack(side='left')
        self.history_start_entry.bind('<Return>',lambda _:self.apply_history_start())
        self.history_calendar=ttk.Button(self.browse_actions,text='▦',width=3,command=lambda:DatePicker(root,self.history_start,self.apply_history_start))
        self.history_calendar.pack(side='left',padx=(3,6))
        ttk.Button(self.browse_actions,text='Применить',command=self.apply_history_start).pack(side='left')
        self.batch_controls=ttk.Frame(frame)
        self.batch_controls.pack(fill='x',pady=(0,10))
        ttk.Button(self.batch_controls,text='Выбрать все в списке',command=self.select_all_visible).pack(side='left')
        ttk.Button(self.batch_controls,text='Снять выделение',command=self.clear_selection).pack(side='left',padx=8)
        self.batch_button=ttk.Button(self.batch_controls,text='Печать выбранных (0)',style='Accent.TButton',command=self.print_selected)
        self.batch_button.pack(side='left')
        filters=ttk.Frame(frame); filters.pack(fill='x')
        now=datetime.now(MOSCOW); today=now.strftime('%d.%m.%Y')
        self.day_from=tk.StringVar(value=(now-timedelta(days=2)).strftime('%d.%m.%Y') if not smoke else today); self.day_to=tk.StringVar(value=today)
        self.time_from=tk.StringVar(value=(now-timedelta(days=2)).strftime('%H:%M') if not smoke else '00:00'); self.time_to=tk.StringVar(value='23:59')
        for label,day,clock in [('С',self.day_from,self.time_from),('По',self.day_to,self.time_to)]:
            ttk.Label(filters,text=label).pack(side='left',padx=(0,8))
            ttk.Entry(filters,textvariable=day,width=11).pack(side='left')
            ttk.Button(filters,text='▦',width=2,command=lambda v=day:DatePicker(root,v)).pack(side='left',padx=(2,6))
            ttk.Spinbox(filters,textvariable=clock,values=[f'{h:02}:{m:02}' for h in range(24) for m in (0,30)],width=6,wrap=True).pack(side='left',padx=(0,16))
        ttk.Label(filters,text='МСК',foreground=MUTED).pack(side='left',padx=(0,12))
        RoundedButton(filters,text='Поиск',command=self.show_period).pack(side='left')
        self.today_button=RoundedButton(filters,text='Сегодня',command=self.today,color='#199653',foreground='white')
        self.today_button.pack(side='left',padx=6)
        RoundedButton(filters,text='Последние 2 часа',command=self.last_two_hours).pack(side='left')
        search_row=ttk.Frame(frame); search_row.pack(fill='x',pady=(8,0))
        ttk.Label(search_row,text='Поиск заявок').pack(side='left',padx=(0,8))
        self.search_text=tk.StringVar()
        self.search_entry=ttk.Entry(search_row,textvariable=self.search_text,width=34,font=('Segoe UI',12))
        self.search_entry.pack(side='left',ipady=4); self.search_entry.bind('<Return>',lambda _:self.search_orders())
        self.search_entry.bind('<KeyRelease>',lambda event:self.search_orders() if event.keysym!='Return' else None)
        RoundedButton(search_row,text='Поиск',command=self.search_orders).pack(side='left',padx=6)
        RoundedButton(search_row,text='Сбросить',command=self.clear_search).pack(side='left')
        article_heading.pack(fill='x',pady=(10,0))
        self.print_all_button=ttk.Button(article_heading,text='Печатать всё',style='Accent.TButton',command=self.print_all_delivery)
        self.print_all_button.pack(side='right')
        self.article_title=ttk.Label(article_heading,text='Карточки по артикулу')
        self.print_all_button.configure(text='Печатать всё в этой вкладке')
        self.article_title.pack(side='left')
        self.article_refresh=ttk.Button(article_heading,text='Обновить артикулы',command=self.refresh_articles)
        self.article_refresh.pack(side='left',padx=16)
        self.article_filters=RoundedArticleCards(frame)
        self.article_filters.pack(fill='x',pady=(4,0))
        self.loading_frame=ttk.Frame(frame)
        ttk.Label(self.loading_frame,text='Обновляем заявки…',foreground='#159447',font=('Segoe UI',9)).pack(side='left',padx=(0,8))
        style.configure('Loading.Horizontal.TProgressbar',background='#159447',troughcolor='#e6f4eb',thickness=4)
        self.loading_bar=ttk.Progressbar(self.loading_frame,mode='indeterminate',length=82,style='Loading.Horizontal.TProgressbar'); self.loading_bar.pack(side='left')
        self.printer_panel=self.main_printer_panel
        summary=ttk.Frame(frame); summary.pack(fill='x',pady=(16,0))
        ttk.Label(summary,text='✓ Отправлено     ! Нет подтверждения',foreground=MUTED).pack(side='left',anchor='n')
        self.tabs=RoundedNotebook(root); self.tabs.pack(fill='both',expand=True,padx=28)
        self.boards=[]
        for key,label in TABS:
            page=ttk.Frame(self.tabs); self.tabs.add(page,text=label)
            board=OrdersBoard(page,self.reprint,self.toggle_card,self.show_error,self.copy_article,self.mark_printed,self.copy_number); board.pack(fill='both',expand=True)
            self.boards.append(board)
        self.tabs.select(0); self.board=self.boards[0]
        self.tabs.bind('<<NotebookTabChanged>>',self.tab_changed,add='+')
        footer=ttk.Frame(root,padding=(28,10)); footer.pack(side='bottom',fill='x',before=frame)
        self.status=tk.StringVar(value='Выберите принтер в настройках. Проверка заявок каждые 5 минут.')
        ttk.Label(footer,textvariable=self.status,foreground=MUTED).pack(side='left')
        ttk.Button(footer,text='Проверить связь и обновить',command=lambda:self.reload(force=True)).pack(side='right')
        self.startup=tk.BooleanVar(value=False)
        self.config['startup']=False
        self.settings_log=[]
        root.protocol('WM_DELETE_WINDOW',self.close)
        self.pump(); self.render()
        if routing_error: self.note(routing_error)
        if not smoke:
            from startup_policy import remove_startup
            try:remove_startup(); self.save()
            except OSError:self.note('Не удалось удалить прежний автозапуск. Проверьте права пользователя.')
            from tray_icon import TrayIcon
            try:self.tray=TrayIcon(self.ui,lambda:(self.root.deiconify(),self.root.lift()),lambda:webbrowser.open(ORIGIN),self.exit_agent)
            except OSError:self.tray=None
            from browser_bridge import BrowserBridge
            self.browser_bridge=BrowserBridge(self); self.browser_bridge.start()
            self.background(self.refresh_printers); self.reload(); root.after(300000,self.periodic_view)
            if not self.config.get('paired') and '--panel-only' not in sys.argv:
                root.after(400,self.show_login)

    def note(self,text):
        self.status.set(text); self.settings_log.append(datetime.now(MOSCOW).strftime('%H:%M:%S')+'  '+text)
        self.settings_log=self.settings_log[-100:]
        if self.settings_window and self.settings_window.winfo_exists():
            self.log.configure(state='normal'); self.log.delete('1.0','end'); self.log.insert('end','\n'.join(self.settings_log)); self.log.see('end'); self.log.configure(state='disabled')
    def ui(self,callback): self.actions.put(callback)
    def pump(self):
        while True:
            try: callback=self.actions.get_nowait()
            except queue.Empty: break
            try: callback()
            except Exception: self.note('Не удалось прочитать или обновить панель. Проверьте локальный журнал; история не сбрасывалась.')
        exit_request=HOME/'exit-for-update.request'
        if not self.smoke and exit_request.exists():
            exit_request.unlink(missing_ok=True); self.exit_agent(); return
        show_request=HOME/'show-window.request'
        if not self.smoke and show_request.exists():
            show_request.unlink(missing_ok=True); self.root.deiconify(); self.root.lift(); self.open_recent()
        self.root.after(70,self.pump)
    def background(self,callback): threading.Thread(target=callback,daemon=True).start()
    def known_skus(self):
        return sorted(self.article_catalog|{sku for item in self.catalog for sku in sku_set(item)})
    def refresh_articles(self,automatic=False):
        if not self.operation_lock.acquire(False):
            if automatic: self.root.after(1000,lambda:self.refresh_articles(True))
            else: self.note('Дождитесь завершения текущего действия.')
            return
        self.busy=True; self.note('Загружаем список артикулов из заявок amoCRM…')
        def work():
            try:
                items=json.loads(self.worker.request('leads?from=0'))['items']
                skus=sorted({sku for item in items for sku in sku_set(item)})
                self.worker.atomic_json(self.worker.DATA/'article-catalog.json',skus)
                def loaded():
                    self.article_catalog=set(skus); self.render()
                    self.note(f'Список amoCRM обновлён: {len(skus)} артикулов. Заказы не отправлялись на печать.')
                self.ui(loaded)
            except Exception: self.ui(lambda:self.note('Не удалось загрузить полный список артикулов. Сохранённый список доступен; повторите обновление позже.'))
            finally: self.busy=False; self.operation_lock.release()
        self.background(work)
    def toggle_selection(self):
        self.selection_mode=not self.selection_mode
        if self.selection_mode:
            self.batch_controls.pack(fill='x',pady=(0,10),after=self.browse_actions)
        else: self.batch_controls.pack_forget(); self.selected_ids.clear()
        self.select_button.configure(text='Завершить выбор' if self.selection_mode else 'Выбрать несколько')
        self.render()
    def toggle_card(self,item):
        key=str(item['id'])
        if key in self.selected_ids: self.selected_ids.remove(key)
        else: self.selected_ids.add(key)
        self.render()
    def select_all_visible(self):
        self.selected_ids={str(v['id']) for v in self.visible_cards}; self.render()
    def clear_selection(self): self.selected_ids.clear(); self.render()
    def toggle_article_filter(self,sku):
        selected=set(self.card_filter or ())
        if sku in selected: selected.remove(sku)
        else: selected.add(sku)
        self.card_filter=selected
        self.render(True)
    def reset_article_filter(self):
        self.card_filter=None; self.render(True)
    def refresh_article_buttons(self):
        values={sku for sku,items in self.article_pending.items() if sku is not None and items}
        choices=[((), 'Все артикулы', self.card_filter is None, True, ('#ffffff',INK), self.reset_article_filter)]
        unknown=bool(self.article_pending.get(None))
        for sku in sorted(values)+([None] if unknown else []):
            label=(sku or 'Без артикула')+' · '+str(len(self.article_pending.get(sku,[])))
            choices.append((sku,label,self.card_filter is not None and sku in self.card_filter,
                            True,sku_color((sku,)) if sku else sku_color(()),lambda s=sku:self.toggle_article_filter(s)))
        self.article_filters.set_choices(choices)
        self.article_filters.set_actions({sku:(bool(self.article_pending.get(sku)) and not self.busy,lambda s=sku:self.print_article(s)) for sku in values})
    def delivery_changed(self,_=None):
        index=self.delivery_menu.index('current')
        if index==self.delivery_menu_index: return
        self.delivery_menu_index=index
        value=['Все доставки','Яндекс','СДЭК'][index]
        if self.carrier.get()!=value: self.carrier.set(value)
    def carrier_changed(self):
        value=self.carrier.get()
        if value in ('Все доставки','Яндекс','СДЭК'):
            self.delivery_menu_index=['Все доставки','Яндекс','СДЭК'].index(value)
            self.delivery_menu.select(self.delivery_menu_index)
        self.card_filter=None; self.selected_ids.clear()
        self.render(True)
    def tab_changed(self,_=None):
        if self.tabs.index('current')==1: self.card_filter=None
        self.board=self.boards[self.tabs.index('current')]
        self.render(True)
        # Вкладки используют уже сохранённый каталог и не запрашивают amoCRM.
    def store_routes(self,config,automatic=False):
        if self.busy:
            if not automatic: self.note('Дождитесь завершения текущего действия.')
            return False
        try:
            if not self.operation_lock.acquire(False): return False
            try: self.configure_delivery_printers(config)
            finally: self.operation_lock.release()
            if not automatic: self.note('Принтеры доставок сохранены. Все артикулы выбранной доставки печатаются на её принтере.')
            return True
        except PrinterRoutingError as e:
            if not automatic: self.note(str(e))
        except OSError:
            if not automatic: self.note('Сейчас выполняется печать. Дождитесь завершения и сохраните назначение ещё раз.')
        return False
    def open_recent(self):
        now=datetime.now(MOSCOW);start=now-timedelta(days=2)
        self.all_time.set(False);self.card_filter=None;self.selected_ids.clear()
        self.day_from.set(start.strftime('%d.%m.%Y'));self.time_from.set(start.strftime('%H:%M'))
        self.day_to.set(now.strftime('%d.%m.%Y'));self.time_to.set('23:59')
        self.tabs.select(2);self.reload(True)

    def period(self):
        if self.all_time.get(): return self.history_start_timestamp(), 253402289999
        start,end=parse_period(self.day_from.get(),self.time_from.get(),self.day_to.get(),self.time_to.get())
        return start,end
    def history_start_timestamp(self):
        return parse_period(self.history_start.get(),'00:00',self.history_start.get(),'23:59')[0]
    def apply_history_start(self):
        try: self.history_start_timestamp()
        except ValueError as error: return self.note(str(error))
        self.config['historyStart']=self.history_start.get(); self.save()
        self.all_time.set(True); self.card_filter=None; self.selected_ids.clear()
        self.render(True); self.reload(True)
    def show_period(self):
        self.all_time.set(False); self.reload(True)
    def search_catalog(self):
        catalog=catalog_for_view(self.catalog,self.catalog_scope)
        if not self.search_query: return catalog
        from orders_model import matches_order_number
        return [item for item in catalog if matches_order_number(item,self.search_query)]
    def search_orders(self):
        raw=self.search_text.get().strip()
        self.search_query=raw; self.card_filter=None
        self.carrier.set('Все доставки'); self.render(True)
        self.note('Найдено заявок: '+str(len(self.visible_cards)))
    def clear_search(self):
        self.search_text.set(''); self.search_query=''; self.render(True)
    def render(self,reset=False):
        self.card_filter=None
        self.article_filters.pack_forget(); self.article_title.pack_forget(); self.article_refresh.pack_forget()
        self.delivery_menu.pack_forget(); self.delivery_menu.header.pack_forget(); self.browse_actions.pack_forget(); self.delivery_controls.pack_forget(); self.batch_controls.pack_forget()
        try: start,end=self.period()
        except ValueError as e: return self.note(str(e))
        state=merge_history(self.worker.DATA,read_json(self.worker.DATA/'state.json',{}))
        receipts=receipt_statuses(self.worker.DATA)
        cards=[item for group in order_groups(self.search_catalog(),start,end,state,receipts) for item in group['items']]
        last=read_json(self.worker.DATA/'last-run.json',{})
        failed_ids={str(e.get('id')) for e in last.get('errors',[])}
        for item in cards:
            item['printError']=str(item['id']) in failed_ids or str(item['id']) in state.get('preparationErrors',{}) or str(item['id']) in state.get('uncertain',{}) or state.get('printed',{}).get(str(item['id']),{}).get('status')=='reserved-on-server'
        grouped_tabs=[workflow_groups(cards,key) for key,label in TABS]
        for index,(key,label) in enumerate(TABS):self.tabs.tab(index,text=f'{label} · {sum(len(g["items"]) for g in grouped_tabs[index])}')
        active=self.tabs.index('current'); self.board=self.boards[active]
        self.visible_cards=[item for group in grouped_tabs[active] for item in group['items']]
        self.delivery_items=self.visible_cards
        self.print_all_button.configure(state='normal' if any(v.get('canPrint') for v in self.visible_cards) and not self.busy else 'disabled')
        if self.printer_panel:self.printer_panel.refresh_articles()
        for index,board in enumerate(self.boards):
            board.selection_mode=False;board.selected=set();board.enabled=not self.busy
            board.set_groups(grouped_tabs[index],reset_scroll=reset,empty='Нет заявок для этой вкладки и выбранного периода.')
        if self.settings_window and self.settings_window.winfo_exists(): self.refresh_journal()
    def today(self):
        self.all_time.set(False)
        value=datetime.now(MOSCOW).strftime('%d.%m.%Y')
        self.day_from.set(value); self.day_to.set(value); self.time_from.set('00:00'); self.time_to.set('23:59'); self.reload(True)
    def last_two_hours(self):
        self.all_time.set(False)
        end=datetime.now(MOSCOW); start=end-timedelta(hours=2)
        self.day_from.set(start.strftime('%d.%m.%Y')); self.day_to.set(end.strftime('%d.%m.%Y'))
        self.time_from.set(start.strftime('%H:%M')); self.time_to.set(end.strftime('%H:%M')); self.reload(True)
    def set_loading(self,enabled):
        if enabled:
            self.loading_frame.pack(fill='x',pady=8,before=self.article_heading); self.loading_bar.start(12)
        else:
            self.loading_bar.stop(); self.loading_frame.pack_forget()
    def reload(self,reset=False,force=False):
        try:
            start,end=self.period()
            fetch_start=min(start,self.history_start_timestamp())
            if getattr(self,'browser_bridge',None) and self.browser_bridge.view_from is not None:
                fetch_start=min(fetch_start,self.browser_bridge.view_from)
        except ValueError as e: return self.note(str(e))
        cache=read_json(self.worker.DATA/'order-catalog-cache.json',{})
        if not force and self.catalog and cache.get('from',float('inf'))<=fetch_start and time.time()-cache.get('at',0)<300:
            self.render(reset); return
        if not self.operation_lock.acquire(False): return self.note('Дождитесь завершения текущего действия.')
        self.busy=True; self.set_loading(True); self.board.set_enabled(False); self.note('Получаем заказы из amoCRM…')
        self.connection.set('Соединение с amoCRM: проверяем…')
        self.connection_label.configure(foreground=MUTED)
        def work():
            try:
                # Полный каталог только для просмотра; автоочередь и история печати отдельно.
                self.worker.sync_history()
                incoming=json.loads(self.worker.request(f'leads?from={fetch_start}&details=1'))['items']
                catalog=merge_catalog(self.catalog,incoming)
                scope={'at':int(time.time()),'from':fetch_start,'ids':[item['id'] for item in incoming]}
                self.worker.atomic_json(self.worker.DATA/'order-catalog.json',catalog)
                self.worker.atomic_json(self.worker.DATA/'order-catalog-cache.json',scope)
                def loaded():
                    self.catalog=catalog; self.catalog_scope=scope; self.render(reset)
                    if not self.config.get('paired'):
                        self.config['paired']=True; self.save()
                        if self.login_window and self.login_window.winfo_exists(): self.login_window.destroy()
                    self.connection.set('Есть соединение с amoCRM · Обновлено '+datetime.now(MOSCOW).strftime('%d.%m.%Y %H:%M:%S')+' МСК')
                    self.connection_label.configure(foreground='#008a44')
                    self.note('Заказы и серверная история обновлены. Зелёная отметка — подтверждение отправки драйверу.')
                    if not self.smoke: self.start_archive(incoming)
                self.ui(loaded)
            except Exception:
                def failed():
                    self.connection.set('Нет соединения с amoCRM · Не удалось сверить amoCRM и серверную историю')
                    self.connection_label.configure(foreground='#c5203e')
                    self.note('Показана сохранённая история. Для повторной проверки нажмите «Проверить связь и обновить».')
                self.ui(failed)
            finally:
                self.busy=False; self.operation_lock.release(); self.ui(lambda:(self.set_loading(False),self.board.set_enabled(True)))
        self.background(work)
    def open_archive(self):
        try:
            folder=archive_directory(); folder.mkdir(parents=True,exist_ok=True); os.startfile(folder)
        except OSError: self.note('Не удалось открыть архив PDF на рабочем столе.')
    def start_archive(self,catalog):
        if not self.archive_lock.acquire(False): return
        self.archive_status.set('PDF: сохраняем этикетки в архив на рабочем столе…')
        def progress(result):
            text=f"PDF: сохранено новых {result['saved']}, уже в архиве {result['existing']}, без доступного PDF {result['waiting']}"
            if result['errors']: text+=f" · Ошибок скачивания: {result['errors']}; повтор при следующем обновлении"
            self.ui(lambda:self.archive_status.set(text))
        def work():
            try: archive_labels(archive_directory(),catalog,self.worker.request,self.closing.is_set,progress)
            except Exception:
                self.ui(lambda:self.archive_status.set('PDF: не удалось сохранить архив. Проверьте доступ к рабочему столу и свободное место.'))
            finally: self.archive_lock.release()
        self.background(work)
    def sync_power_state(self,enabled):
        try:
            set_system_awake(enabled)
            self.power_state_requested=enabled
            self.power_state_error_reported=False
        except OSError:
            if not getattr(self,'power_state_error_reported',False):
                self.power_state_error_reported=True
                self.note('Windows не удалось удержать компьютер активным. Автопечать продолжится, но система может уснуть.')

    def periodic_view(self):
        if self.auto_print.get() != getattr(self,'power_state_requested',False):
            self.sync_power_state(self.auto_print.get())
        if not self.busy: self.reload()
        self.root.after(300000,self.periodic_view)
    def settings(self):
        if self.settings_window and self.settings_window.winfo_exists():
            self.refresh_journal(); self.settings_window.deiconify(); return self.settings_window.lift()
        window=tk.Toplevel(self.root); self.settings_window=window; window.title('Настройки печати'); window.geometry('1120x700'); window.minsize(1000,650); window.transient(self.root)
        window.protocol('WM_DELETE_WINDOW',window.withdraw)
        container=ttk.Frame(window,padding=24); container.pack(fill='both',expand=True)
        ttk.Label(container,text='Настройки печати',font=('Segoe UI',20,'bold')).pack(anchor='w',pady=(0,16))
        self.settings_tabs=RoundedNotebook(container); self.settings_tabs.pack(fill='both',expand=True)
        routes_page=ttk.Frame(self.settings_tabs,padding=16)
        frame=ttk.Frame(self.settings_tabs,padding=16)
        self.settings_tabs.add(routes_page,text='Принтер')
        self.settings_tabs.add(frame,text='Общие настройки')
        archive_page=ttk.Frame(self.settings_tabs,padding=16)
        self.settings_tabs.add(archive_page,text='Архив PDF')
        ttk.Label(archive_page,text='Заявки с 01.10.2026 · по дням поступления · московское время',font=('Segoe UI',12,'bold')).pack(anchor='w',pady=(0,20))
        ttk.Label(archive_page,textvariable=self.archive_status,wraplength=850).pack(anchor='w',pady=(0,16))
        ttk.Label(archive_page,text='Рабочий стол → Этикетки доставка → СДЭК / Яндекс\nPDF сохраняются постоянно, независимо от автопечати.\nПри печати сначала используется местный PDF, при его отсутствии — загрузка из amoCRM.',wraplength=850).pack(anchor='w',pady=(0,20))
        RoundedButton(archive_page,text='Открыть папку PDF',command=self.open_archive,color='#df253b',foreground='white').pack(anchor='w')
        journal_page=ttk.Frame(self.settings_tabs,padding=16)
        self.settings_tabs.add(journal_page,text='Журнал печати')
        journal_top=ttk.Frame(journal_page); journal_top.pack(fill='x',pady=(0,10))
        self.journal_summary=tk.StringVar()
        ttk.Label(journal_top,textvariable=self.journal_summary,font=('Segoe UI',11,'bold')).pack(side='left')
        ttk.Button(journal_top,text='Сверить с сервером',command=self.reload).pack(side='right')
        ttk.Label(journal_page,text='Время МСК. Успех — передача драйверу; фактический отпечаток проверяется у принтера. Записи сохраняются после закрытия.',foreground=MUTED).pack(anchor='w',pady=(0,10))
        journal_body=ttk.Frame(journal_page); journal_body.pack(fill='both',expand=True)
        columns=('time','order','skus','printer','mode','status')
        self.journal_tree=ttk.Treeview(journal_body,columns=columns,show='tree headings',selectmode='browse')
        self.journal_tree.heading('#0',text='День / всего'); self.journal_tree.column('#0',width=190)
        for key,label,width in [('time','Время',70),('order','Заявка',125),('skus','Артикулы',180),('printer','Принтер',170),('mode','Печать',90),('status','Результат',130)]:
            self.journal_tree.heading(key,text=label); self.journal_tree.column(key,width=width,minwidth=60)
        journal_scroll=ttk.Scrollbar(journal_body,orient='vertical',command=self.journal_tree.yview)
        self.journal_tree.configure(yscrollcommand=journal_scroll.set)
        journal_scroll.pack(side='right',fill='y'); self.journal_tree.pack(fill='both',expand=True)
        self.journal_tree.tag_configure('success',foreground='#128348'); self.journal_tree.tag_configure('uncertain',foreground='#c5203e')
        self.settings_tabs.bind('<<NotebookTabChanged>>',lambda _:self.refresh_journal())
        self.refresh_journal()
        ttk.Label(routes_page,text='На главной странице выберите до двух принтеров и отметьте Яндекс или СДЭК под каждым.\nВсе артикулы выбранной доставки печатаются на её принтере. Выбор сохраняется автоматически.',foreground=MUTED).pack(anchor='w',pady=16)
        ttk.Button(routes_page,text='Обновить принтеры Windows',command=lambda:self.background(self.refresh_printers)).pack(anchor='w')
        ttk.Label(frame,text='snegostroy.amocrm.ru · проверка заявок каждые 5 минут',foreground=MUTED).pack(anchor='w',pady=(4,16))
        row=ttk.Frame(frame); row.pack(fill='x')
        ttk.Button(row,text='Подключить компьютер',command=self.pair).pack(side='left')
        ttk.Button(row,text='Доступ на сайте',command=lambda:webbrowser.open(ORIGIN+'/integrations/amocrm')).pack(side='left',padx=8)
        ttk.Label(frame,text='Модуль запускается вручную. Автозапуск Windows отключён.\nЗначок принтера со снежинкой находится возле часов; правая кнопка → Завершить.').pack(anchor='w',pady=12)
        row=ttk.Frame(frame); row.pack(fill='x')
        ttk.Button(row,text='Включить автопечать',command=self.start).pack(side='left')
        ttk.Button(row,text='Остановить',command=self.stop).pack(side='left',padx=8)
        ttk.Button(row,text='Открыть журнал',command=lambda:os.startfile(str(self.worker.DATA))).pack(side='left')
        ttk.Button(row,text='Завершить модуль',command=self.exit_agent).pack(side='right')
        ttk.Label(frame,text='СДЭК 1:1 · Яндекс 75 × 115 мм · сверху количество, артикулы и вес в кг.\nПовторная печать — с карточки конкретного заказа.\nЗелёный значок подтверждает передачу драйверу, а не выход бумаги.',foreground=MUTED).pack(anchor='w',pady=18)
        self.log=tk.Text(frame,height=8,wrap='word',font=('Segoe UI',10),bd=0,padx=10,pady=10)
        self.log.pack(fill='both',expand=True); self.log.insert('end','\n'.join(self.settings_log)); self.log.configure(state='disabled')
    def history_warning(self):
        return ' Серверная история ожидает связи; повторять печать не нужно.' if (self.worker.DATA/'history-sync-error.json').exists() else ''
    def refresh_journal(self):
        if not hasattr(self,'journal_tree'): return
        try:
            entries=read_entries(self.worker.DATA)
            remote=read_json(self.worker.DATA/'server-history.json',{})
            # Local entries have richer detail; show remote copies from other PCs as well.
            local={(str(v.get('id')),int(v.get('at',0)),v.get('printer') or '') for v in entries if v.get('status')=='submitted'}
            entries.extend(v for v in remote.get('events',[]) if (str(v.get('id')),int(v.get('at',0)),v.get('printer') or '') not in local)
        except (OSError,ValueError,TypeError,KeyError,AttributeError):
            self.journal_summary.set('Не удалось прочитать журнал печати.'); return
        self.journal_tree.delete(*self.journal_tree.get_children())
        catalog={str(item['id']):item for item in self.catalog}; days={}
        for entry in entries:
            day=datetime.fromtimestamp(entry['at'],MOSCOW).strftime('%Y-%m-%d') if entry.get('at') else 'unknown'
            days.setdefault(day,[]).append(entry)
        count=sum(entry.get('status')=='submitted' for entry in entries)
        self.journal_summary.set(f'Отправлено этикеток: {count} · Дней: {len(days)}')
        for index,(day,values) in enumerate(sorted(days.items(),reverse=True)):
            total=sum(entry.get('status')=='submitted' for entry in values)
            day_label=datetime.strptime(day,'%Y-%m-%d').strftime('%d.%m.%Y') if day!='unknown' else 'Дата не сохранена'
            parent=self.journal_tree.insert('', 'end',text=f'{day_label} · {total} шт.',open=index==0)
            for entry in values:
                item=catalog.get(str(entry['id']),{})
                number=entry.get('orderNumber') or item.get('orderNumber')
                order=('№ '+str(number)) if number else 'amo '+str(entry['id'])
                skus=entry.get('skus') or sku_set(item)
                success=entry.get('status')=='submitted'
                self.journal_tree.insert(parent,'end',values=(datetime.fromtimestamp(entry['at'],MOSCOW).strftime('%H:%M:%S') if entry.get('at') else '—',order,'; '.join(skus),entry.get('printer') or 'Не записан','Ручная' if entry.get('mode')=='manual' else 'Авто','Передано драйверу' if success else 'Нет подтверждения'),tags=('success' if success else 'uncertain',))
    def select_primary_printer(self,printer):
        if self.busy: raise ValueError('Дождитесь завершения текущей печати')
        if printer not in self.printer_names: raise ValueError('Выберите установленный принтер Windows')
        previous=self.config.get('printer',self.worker.PRINTER)
        try:
            with self.worker.agent_lock():
                # Keep older versions compatible, without enabling auto print or changing its cutoff.
                config={'enabled':False,'routes':[]}
                self.worker.atomic_json(self.worker.DATA/'printer-routes.json',config)
                self.printer.set(printer);self.save()
            self.routes=config;self.worker.PRINTER=printer
        except Exception:
            self.printer.set(previous);self.config['printer']=previous
            raise
        self.render()
    def configure_delivery_printers(self,config):
        if self.busy: raise ValueError('Дождитесь завершения текущей печати')
        config=normalize_routes(config)
        if config.get('mode')!='delivery': raise PrinterRoutingError('Выберите принтеры доставок на главной странице')
        selected=[slot['printer'] for slot in config['slots'] if slot['printer']]
        if any(printer not in self.printer_names for printer in selected):
            raise PrinterRoutingError('Выбранный принтер не установлен в Windows')
        with self.worker.agent_lock():
            self.worker.atomic_json(self.worker.DATA/'printer-routes.json',config)
            if selected:
                self.printer.set(selected[0]); self.worker.PRINTER=selected[0]
                self.save()
        self.routes=config
        panel=getattr(self,'main_printer_panel',None)
        if panel: panel.load_config(config)
        self.render()
    def change_primary_printer(self):
        if not self.operation_lock.acquire(False):
            self.printer.set(self.config.get('printer',''));self.note('Дождитесь завершения текущей печати.');return
        try:
            self.select_primary_printer(self.printer.get())
            self.note('Принтер сохранён. Все этикетки будут печататься на нём.')
        except Exception:
            self.printer.set(self.config.get('printer',''));self.note('Не удалось сохранить принтер. Проверьте связь и дождитесь завершения печати.')
        finally:self.operation_lock.release()
    def save(self):
        self.config.update(printer=self.printer.get(),startup=self.startup.get(),enabled=self.running)
        temp=CONFIG.with_suffix('.tmp'); temp.write_text(json.dumps(self.config,ensure_ascii=False),encoding='utf-8'); os.replace(temp,CONFIG)
    def refresh_printers(self):
        try:
            from windows_printing import installed_printers
            names=installed_printers()
            def loaded():
                self.printer_names=names
                if self.printer_panel: self.printer_panel.set_printers(names)
                if self.auto_print.get(): self.start(resume=True)
            self.ui(loaded)
        except Exception: self.ui(lambda:self.note('Не удалось получить список принтеров. Проверьте драйвер Windows.'))
    def show_login(self):
        if self.config.get('paired'): return
        if self.login_window and self.login_window.winfo_exists():
            self.login_window.deiconify(); self.login_window.lift(); return
        window=tk.Toplevel(self.root); self.login_window=window
        window.title('Вход — Снегострой'); window.geometry('620x330'); window.resizable(False,False); window.transient(self.root)
        frame=ttk.Frame(window,padding=28); frame.pack(fill='both',expand=True)
        ttk.Label(frame,text='Подключение к amoCRM',font=('Segoe UI',20,'bold')).pack(anchor='w',pady=(0,16))
        ttk.Label(frame,text='Аккаунт: snegostroy.amocrm.ru\n\nНажмите «Войти и подключить компьютер». Откроется сайт snowbrick.ru: войдите под своей учётной записью сайта и подтвердите код этого компьютера.\n\nЭто нужно один раз. Связь с amoCRM обеспечивает сервер; программа запомнит доступ этого компьютера.',wraplength=555).pack(anchor='w')
        ttk.Button(frame,text='Войти и подключить компьютер',command=self.pair,style='Accent.TButton').pack(anchor='w',pady=(20,0))

    def paired(self):
        self.config['paired']=True; self.save()
        if self.login_window and self.login_window.winfo_exists(): self.login_window.destroy()
        self.note('Компьютер подключён. В настройках выберите принтер. Автопечать включается отдельно.')
        self.reload()

    def pair(self):
        if self.running or self.busy: return self.note('Сначала остановите печать и дождитесь завершения задания.')
        if self.pairing: return self.note('Подключение уже начато. Подтвердите показанный код на сайте.')
        self.pairing=True
        self.note('Получаем код подключения…')
        def work():
            try:
                data=pair_request('start',{'tokenHash':hashlib.sha256(self.token.encode()).hexdigest()})
                code=data['code']
                def show():
                    self.note('Код подключения: '+code[:4]+'-'+code[4:])
                    webbrowser.open(ORIGIN+'/integrations/amocrm')
                    messagebox.showinfo(TITLE,'Войдите на snowbrick.ru. В разделе «Компьютеры печати» введите код '+code[:4]+'-'+code[4:]+'. Разрешите доступ своему компьютеру.')
                self.ui(show)
                for _ in range(120):
                    if self.closing.wait(5): return
                    if pair_request('poll',{'requestId':data['requestId'],'pollSecret':data['pollSecret']})['approved']:
                        self.ui(self.paired); return
                self.ui(lambda:self.note('Код истёк. Нажмите «Подключить компьютер» ещё раз.'))
            except Exception: self.ui(lambda:self.note('Не удалось подключить компьютер. Проверьте интернет и повторите.'))
            finally: self.ui(lambda:setattr(self,'pairing',False))
        self.background(work)
    def start(self, resume=False, enabled_from=None):
        if self.running: return
        if resume and not auto_print_enabled(self.worker.DATA):
            self.auto_print.set(False); return
        if self.thread and self.thread.is_alive():
            self.auto_print.set(auto_print_enabled(self.worker.DATA)); return self.note('Дождитесь завершения предыдущей проверки.')
        if self.printer.get() not in self.printer_names:
            self.stop(); return self.note('Выберите установленный принтер на главной странице.')
        try:
            if not resume: set_auto_print(self.worker.DATA,True,enabled_from=enabled_from)
        except OSError:
            self.auto_print.set(auto_print_enabled(self.worker.DATA)); return self.note('Не удалось сохранить включение автоматической печати.')
        self.running=True; self.auto_print.set(True); self.stop_event.clear(); self.sync_power_state(True); self.save(); self.note('Автоматическая печать включена. Печатаются только заявки, созданные после включения. Печать разрешена только при открытом кабинете на этом компьютере. Интервал проверки выбирается рядом с переключателем.')
        if '--panel-only' in sys.argv: return
        def loop():
            last_check=float('-inf');previous_lease=None
            while not self.stop_event.is_set():
                try:lease=self.worker.browser_permission()
                except Exception:lease=None
                if lease!=previous_lease: last_check=float('-inf');previous_lease=lease
                if lease and time.monotonic()-last_check>=print_interval(self.worker.DATA):
                    self.pass_once();last_check=time.monotonic()
                self.stop_event.wait(3)
        self.thread=threading.Thread(target=loop,daemon=True); self.thread.start()
    def change_interval(self,seconds):
        set_print_interval(self.worker.DATA,seconds)
        if hasattr(self,'interval_choice'):
            self.interval_choice.set(next(k for k,v in self.interval_labels.items() if v==seconds))
        self.note('Интервал автоматической печати сохранён.')

    def stop(self):
        try: set_auto_print(self.worker.DATA,False)
        except OSError:
            self.auto_print.set(auto_print_enabled(self.worker.DATA)); return self.note('Не удалось сохранить отключение автоматической печати. Повторите действие.')
        self.running=False; self.auto_print.set(False); self.stop_event.set(); self.sync_power_state(False); self.save(); self.note('Автоматическая печать выключена. Уже отправленные задания остаются в очереди Windows.')
    def toggle_auto_print(self):
        if self.auto_print.get(): self.start()
        else: self.stop()
    def pass_once(self):
        if not self.operation_lock.acquire(False): return
        self.busy=True
        try:
            self.worker.PRINTER=self.config.get('printer','')
            with contextlib.redirect_stdout(io.StringIO()), self.worker.agent_lock(): result=self.worker.run_once()
            if result.get('paused'):
                self.ui(lambda:self.note('Автопечать ждёт открытый кабинет на этом компьютере.' if result.get('browserInactive') else 'Выключите и снова включите автопечать, чтобы установить начало новой очереди.' if result.get('requiresActivation') else 'Автоматическая печать выключена.'))
            else:
                self.ui(lambda:self.note(f"Проверено. Отправлено: {result['submitted']}; ожидают данных: {result['waiting']} (без этикетки: {result.get('missingLabels',0)}, без артикула: {result.get('missingArticles',0)})."))
        except SystemExit:
            summary=read_json(self.worker.DATA/'last-run.json',{})
            message=f"Проверка завершена. Отправлено: {summary.get('submitted',0)}; ожидают PDF: {summary.get('missingLabels',0)}; ожидают артикул: {summary.get('missingArticles',0)}; ошибок подготовки: {len(summary.get('errors',[]))}; без подтверждения: {summary.get('uncertain',0)}. Готовые заявки продолжают печататься; неопределённые автоматически не повторяются."
            self.ui(lambda:self.note(message))
        except Exception:
            self.ui(lambda:self.note('Проверка не выполнена. Проверьте подключение, доступ устройства и принтер.'))
        finally:
            self.busy=False; self.operation_lock.release(); self.ui(self.render)
    def reprint(self,item):
        if self.busy: return self.note('Дождитесь завершения текущего действия.')
        if self.printer_panel and self.printer_panel.dirty and not self.printer_panel.save(): return
        self.worker.PRINTER=self.printer.get()
        try: actual_printer=self.worker.select_printer(item)
        except PrinterRoutingError as e: return self.note(str(e))
        if actual_printer not in self.printer_names: return self.note('Выбранный принтер не установлен в Windows. Выберите принтер на главной странице.')
        if not self.operation_lock.acquire(False): return
        self.busy=True; self.board.set_enabled(False); self.note(f"Готовим этикетку заказа {order_title(item)}…")
        def work():
            try:
                self.manual_print(item['id'],actual_printer)
                self.ui(lambda:self.note(f"Этикетка заказа {order_title(item)} отправлена: 1 экземпляр. Проверьте отпечаток."+self.history_warning()))
            except ValueError as error:
                message=str(error); self.ui(lambda:self.note(message))
            except Exception: self.ui(lambda:self.note('Печать не подтверждена. Проверьте очередь Windows и журнал. Автоматического повтора не будет.'))
            finally:
                self.busy=False; self.operation_lock.release()
                self.ui(lambda:(self.board.set_enabled(True),self.render()))
        self.background(work)
    def show_error(self,item):
        try:
            state=merge_history(self.worker.DATA,read_json(self.worker.DATA/'state.json',{}))
            last_run=read_json(self.worker.DATA/'last-run.json',{})
            routing={'enabled':False,'routes':[]}
            reasons=error_reasons(item,state,routing,self.printer.get(),last_run,
                                  receipt_statuses(self.worker.DATA),self.printer_names or None,
                                  self.connection.get().startswith('Нет соединения'))
        except (OSError,ValueError,TypeError,AttributeError,KeyError):
            reasons=['Не удалось прочитать локальные сведения о печати. Проверьте выбранный принтер на главной странице.']
        text='По данным последнего обновления карточки:\n\n'+'\n\n'.join('• '+reason for reason in reasons)
        messagebox.showinfo('Причина / состояние — '+order_title(item),text,parent=self.root)
    def manual_print(self,item_id,expected_printer=None):
        from print_actions import manual_print
        manual_print(self.worker,item_id,expected_printer)
    def mark_printed(self,item):
        if self.busy: return self.note('Дождитесь завершения текущего действия.')
        if not self.operation_lock.acquire(False): return
        self.busy=True;self.render()
        def work():
            try:
                self.worker.request('mark-printed',{'id':item['id']})
                self.worker.sync_history()
                self.ui(lambda:self.note('Заявка отмечена как напечатанная и перенесена в архив.'))
            except Exception: self.ui(lambda:self.note('Не удалось сохранить отметку. Проверьте связь и повторите действие.'))
            finally:
                self.busy=False;self.operation_lock.release();self.ui(self.render)
        self.background(work)
    def copy_number(self,item):
        self.root.clipboard_clear();self.root.clipboard_append(str(item.get('orderNumber') or item['id']))
        self.note('Номер заказа скопирован.')
    def copy_article(self,item):
        text='; '.join(sku_set(item))
        if not text: return
        self.root.clipboard_clear(); self.root.clipboard_append(text)
        self.note('Артикул скопирован.' if len(sku_set(item))==1 else 'Артикулы скопированы.')
    def print_selected(self):
        items=[v for v in self.visible_cards if str(v['id']) in self.selected_ids]
        self.print_items(items)
    def print_article(self,sku):
        if self.busy: return self.note('Дождитесь завершения текущего действия.')
        self.render()
        items=self.article_pending.get(sku,[])
        ready=[item for item in items if item['canPrint']]
        if not ready:
            return messagebox.showinfo('Печать артикула','Готовых этикеток нет. Проверьте кнопку «Причина» на красных карточках.',parent=self.root)
        self.print_items(ready,f'Артикул: {sku}',len(items)-len(ready),separate_delivery=True)
    def print_all_delivery(self):
        if self.busy: return self.note('Дождитесь завершения текущего действия.')
        self.render()
        state=merge_history(self.worker.DATA,read_json(self.worker.DATA/'state.json',{}))
        items=self.delivery_items
        ready=[v for v in items if v['canPrint']]
        if not ready: return self.note('Готовых этикеток нет. Проверьте причины на карточках заявок.')
        self.print_items(ready,'Текущая вкладка · все заявки выбранного периода',len(items)-len(ready),separate_articles=True)
    def print_items(self,items,context='',skipped=0,separate_delivery=False,separate_articles=False):
        if self.busy: return self.note('Дождитесь завершения текущего действия.')
        if self.printer_panel and self.printer_panel.dirty and not self.printer_panel.save(): return
        if not items: return
        self.worker.PRINTER=self.printer.get()
        from print_actions import preparation_error
        printers={};valid=[]
        for item in items:
            try:
                printer=self.worker.select_printer(item)
                if printer not in self.printer_names: raise ValueError('Принтер не установлен')
                printers[str(item['id'])]=printer;valid.append(item)
            except Exception as error: preparation_error(self.worker,item['id'],error);skipped+=1
        items=valid
        if not items: self.render();return self.note('Этикетки не подготовлены. Проверьте причины на карточках.')
        by_printer={name:sum(v==name for v in printers.values()) for name in set(printers.values())}
        prompt=f'Напечатать выбранные этикетки: {len(items)} шт.?\nПо одному экземпляру каждой заявки.\n\n'+'\n'.join(f'{name}: {count}' for name,count in sorted(by_printer.items()))
        if separate_delivery:
            from orders_model import delivery_service
            services={delivery_service(item) for item in items}
            if {'cdek','yandex'}<=services:
                prompt+='\n\nСначала СДЭК → затем Яндекс, без пустых этикеток.'
        if separate_articles:
            from print_order import group_key
            count=len({tuple(sku_set(item)) for item in items})
            prompt+=f'\n\nГрупп артикулов: {count}. Группы печатаются подряд, без пустых этикеток. Заявка с несколькими артикулами печатается один раз. Фильтр артикула и вкладка статуса не ограничивают эту партию.'
        if any(v['confirmed'] for v in items): prompt+='\n\nСреди выбранных есть уже отправленные этикетки: будет дополнительный экземпляр.'
        if context: prompt=context+'\n\n'+prompt
        if skipped: prompt+=f'\n\nБез готовой этикетки или с неопределённой печатью: {skipped}. Эти заявки останутся в счётчике и не будут напечатаны.'
        state=merge_history(self.worker.DATA,read_json(self.worker.DATA/'state.json',{}))
        if not self.operation_lock.acquire(False): return
        self.busy=True; self.board.set_enabled(False); self.render()
        def submitted(key):
            def update():
                self.selected_ids.discard(key); self.render()
            self.ui(update)
        def work():
            try:
                from print_actions import manual_batch
                result=manual_batch(self.worker,items,printers,submitted,separate_delivery=separate_delivery,separate_articles=separate_articles)
                def completed():
                    text=f"Отправлено этикеток: {len(result['submitted'])}."
                    if result.get('skipped') or skipped: text+=f" Пропущено с ошибкой подготовки: {len(result.get('skipped',[]))+skipped}. Откройте «Причина» на карточках."
                    if result['failed']: text+=' Партия остановлена из-за ошибки. Проверьте статус и очередь; автоматического повтора нет.'
                    self.note(text+self.history_warning())
                self.ui(completed)
            except Exception: self.ui(lambda:self.note('Не удалось завершить партию. Проверьте статусы карточек и очередь принтера.'))
            finally:
                self.busy=False; self.operation_lock.release(); self.ui(lambda:(self.board.set_enabled(True),self.render()))
        self.background(work)
    def autostart(self):
        from startup_policy import remove_startup
        try:remove_startup();self.startup.set(False);self.save()
        except OSError:self.note('Не удалось удалить прежний автозапуск Windows.')
    def exit_agent(self):
        if getattr(self,'exit_finalized',False):return
        self.exit_requested=True;self.stop_event.set()
        if self.busy or self.operation_lock.locked() or (self.command_running and not (self.worker.DATA/'browser-result-outbox.json').exists()):
            self.note('Завершаем модуль после текущей этикетки…');self.root.after(200,self.exit_agent);return
        if self.printer_panel and self.printer_panel.dirty and not self.printer_panel.save(True):
            self.root.after(300,self.exit_agent);return
        self.exit_finalized=True;self.closing.set()
        try:set_system_awake(False)
        except OSError:pass
        self.power_state_requested=False
        if self.tray:self.tray.close()
        self.root.destroy()
    def close(self):
        if self.tray and self.tray.alive():
            if self.settings_window and self.settings_window.winfo_exists():self.settings_window.withdraw()
            self.root.withdraw();return
        self.exit_agent()


def self_test():
    import ssl
    from local_identity import identity_server
    ssl.create_default_context()  # Frozen payload must include its TLS resources.
    assert protect(protect(b'test-only'),decrypt=True)==b'test-only'
    from windows_printing import helper_path
    assert helper_path().is_file()
    assert (BASE/'TrayHost.exe' if getattr(sys,'frozen',False) else BASE/'build/TrayHost.exe').is_file()
    assert verified_context().check_hostname
    assert Path(os.environ['SNOWBRICK_POPPLER']).is_file()
    worker=load_worker()
    from print_order import article_text,grouped_print_order
    assert article_text('Товар (A); Товар (B)')=='A; B'
    import zxingcpp, pypdf, reportlab, PIL
    root=tk.Tk(); root.withdraw()
    app=App(root,smoke=True); root.update_idletasks()
    from unittest.mock import patch
    app.show_login(); app.login_window.withdraw(); root.update_idletasks()
    assert app.login_window.winfo_exists()
    with patch.object(app,'reload') as refresh:
        app.paired(); refresh.assert_called_once()
    assert json.loads(CONFIG.read_text(encoding='utf-8'))['paired'] is True
    assert not app.login_window.winfo_exists() and not auto_print_enabled(app.worker.DATA)
    app.show_login(); assert not app.login_window.winfo_exists()
    assert app.tabs.index('current')==0
    assert app.board.winfo_exists()
    assert len(app.printer_panel.rows)==2
    with patch.object(app,'reload') as refresh:
        app.history_start.set('15.09.2026'); app.apply_history_start()
        assert app.period()[0]==int(datetime(2026,9,15,tzinfo=MOSCOW).timestamp())
        assert json.loads(CONFIG.read_text(encoding='utf-8'))['historyStart']=='15.09.2026'
        refresh.assert_called_once_with(True)
        app.history_start.set('01.10.2026'); app.apply_history_start()
    assert [app.delivery_menu.tab(v,'text') for v in app.delivery_menu.tabs()]==['Все заявки','Яндекс доставка','СДЭК доставка']
    assert app.carrier.get()=='Все доставки' and app.delivery_menu.index('current')==0
    root.update(); app.carrier.set('Все доставки'); root.update()
    app.settings(); app.settings_window.withdraw(); root.update_idletasks()
    assert len(app.printer_panel.rows)==2 and app.main_printer_panel.winfo_exists()
    timestamp=int(datetime.now(MOSCOW).timestamp())
    samples=[{'id':90000000+n,'createdAt':timestamp,'composition':f'(CHECK_{n//3})','hasLabel':True,'deliveryService':'cdek' if n%2==0 else 'yandex'} for n in range(8)]
    grid_probe=[{**samples[0],'id':91000000+n} for n in range(13)]
    grid_probe[0]['orderNumber']='00001234'
    app.board.set_groups(order_groups(grid_probe,timestamp,timestamp,{})); root.update_idletasks()
    assert {app.board.canvas.itemcget(v,'fill') for v in app.board.canvas.find_withtag('carrier-border')}=={'#169b50'}
    assert len({round(value[0]) for value in app.board.hitboxes})==6
    assert len({round(value[1]) for value in app.board.hitboxes})==3
    # All 8 columns stay inside the actual canvas; the border has equal insets.
    for window_width in (1120,1211,1440):
        root.geometry(f'{window_width}x1000'); root.update_idletasks(); app.board.draw()
        c=app.board.canvas
        outlines=c.find_withtag('carrier-border'); interiors=c.find_withtag('card-interior')
        assert len(outlines)==len(interiors)==13
        for outer,inner in zip(outlines,interiors):
            a=c.coords(outer); b=c.coords(inner)
            assert all(value==round(value) for value in a+b)
            assert min(b[::2])-min(a[::2])==max(a[::2])-max(b[::2])==4
            assert min(b[1::2])-min(a[1::2])==max(a[1::2])-max(b[1::2])==4
            assert 0<=min(a[::2])<max(a[::2])<=c.winfo_width()-8

    assert '1234' in [app.board.canvas.itemcget(tag,'text') for tag in app.board.canvas.find_withtag('order-suffix')]
    app.board.set_groups(order_groups(samples,timestamp,timestamp,{}))
    root.update_idletasks()
    assert len(app.board.hitboxes)==8
    assert len(app.board.copy_boxes)==0
    assert len(app.board.number_boxes)==8 and len(app.board.mark_boxes)==8
    with patch.object(root,'clipboard_clear') as clear, patch.object(root,'clipboard_append') as copy:
        app.copy_article({'composition':'Товар (LONG_ARTICLE_NOT_TRUNCATED); Другой (B)'})
        clear.assert_called_once(); copy.assert_called_once_with('B; LONG_ARTICLE_NOT_TRUNCATED')
    assert len({round(value[0]) for value in app.board.hitboxes})==6
    assert len({round(value[1]) for value in app.board.hitboxes})==2
    app.catalog=samples; app.tabs.select(0); root.update(); app.render()
    assert len(app.tabs.tabs())==8 and len(app.visible_cards)==8
    assert not app.article_filters.winfo_manager() and not app.article_refresh.winfo_manager()
    assert not app.delivery_menu.header.winfo_manager() and not app.batch_controls.winfo_manager()
    assert not app.board.selection_boxes
    app.set_loading(True); root.update_idletasks(); assert app.loading_frame.winfo_manager()=='pack'
    app.set_loading(False); assert not app.loading_frame.winfo_manager()
    app.search_text.set('CHECK_1');app.search_orders();assert len(app.visible_cards)==3
    app.clear_search();assert len(app.visible_cards)==8
    app.catalog=samples+[{'id':90000099,'createdAt':timestamp-86400,'composition':'(CHECK_0)','hasLabel':False}]
    app.render();root.update_idletasks()
    assert len(app.visible_cards)==9 and len(app.board.hitboxes)==8
    assert len(app.board.canvas.find_withtag('label-spinner'))==1
    original_read=read_json
    with patch.object(sys.modules[__name__],'read_json',side_effect=lambda path,default: {'printed':{'90000000':{'status':'submitted'}},'uncertain':{'90000001':{'status':'uncertain'}}} if Path(path).name=='state.json' else original_read(path,default)):
        app.render()
        assert sum(len(g['items']) for g in app.boards[0].groups)==7, [sum(len(g['items']) for g in board.groups) for board in app.boards]
        assert sum(len(g['items']) for g in app.boards[1].groups)==1
        assert sum(len(g['items']) for g in app.boards[2].groups)==1
    app.catalog=[{**sample,'deliveryStage':key,'pickupAt':timestamp-216001 if key=='pickup' else None} for sample,(key,label) in zip(samples,TABS) if key in ('shipping','pickup','waiting','received','returned')]
    app.render()
    assert len(app.boards[3].groups)==1 and len(app.boards[4].groups)==0 and len(app.boards[5].groups)==2 and len(app.boards[6].groups)==1 and len(app.boards[7].groups)==1
    app.catalog=samples;app.render()
    app.printer_names=['Self-test printer']; app.select_primary_printer('Self-test printer')
    assert json.loads(CONFIG.read_text(encoding='utf-8'))['printer']=='Self-test printer'
    assert json.loads((app.worker.DATA/'printer-routes.json').read_text())=={'enabled':False,'routes':[]}
    assert app.worker.select_printer({'composition':'(NEW_SKU)','deliveryService':'yandex'})=='Self-test printer'
    with patch.object(threading,'Thread'):
        app.auto_print.set(True); app.toggle_auto_print()
        assert auto_print_enabled(app.worker.DATA) and app.auto_print.get()
        app.auto_print.set(False); app.toggle_auto_print()
        assert not auto_print_enabled(app.worker.DATA) and not app.auto_print.get()
    saved=[]
    probe=PrinterPanel(root,{'enabled':False,'routes':[]},lambda:['CHECK_SKU'],lambda cfg,auto:saved.append(cfg) or True,lambda _:None)
    probe.set_printers(['Self-test printer'])
    probe.rows[1]['printer'].set('Self-test printer'); probe.printer_changed(1)
    probe.rows[1]['services']['yandex'].set(True);probe.service_changed(1,'yandex')
    probe.rows[1]['services']['cdek'].set(True);probe.service_changed(1,'cdek')
    assert len(probe.rows)==2 and all('articles' not in row for row in probe.rows)
    assert probe.dirty and probe.save(True)
    restored=PrinterPanel(root,saved[-1],lambda:['CHECK_SKU'],lambda *_:True,lambda _:None)
    assert restored.rows[1]['printer'].get()=='Self-test printer'
    assert all(var.get() for var in restored.rows[1]['services'].values())
    probe.destroy(); restored.destroy()
    app.settings(); root.update_idletasks()
    assert app.main_printer_panel.winfo_exists() and app.log.winfo_exists()
    from print_journal import append_entry
    assert append_entry(app.worker.DATA,{'id':90000000,'orderNumber':'00001234','composition':'(CHECK_0)'},'Self-test printer','manual')
    app.refresh_journal()
    assert '1' in app.journal_summary.get() and len(app.journal_tree.get_children())==1
    root.destroy()
    out=Path(sys.argv[sys.argv.index('--self-test')+1])
    out.write_text(json.dumps({'ok':True,'dpapi':True,'pdf':True,'barcode':True,'printerHelper':True,'windowControls':True,'deliveryPrinters':True,'printersOnMain':True,'articleWrap':True,'workflowTabs':True,'continuousGrid':True,'printTabs':True,'allOrders':True,'dayGroups':True,'connectionIndicator':True,'errorDetails':True,'autoPrintSwitch':True,'pickupClock':True,'articleBatch':True,'movesToPrinted':True,'contactSearch':True,'printerPersistence':True,'labelWaiting':True}),encoding='utf-8')

if __name__=='__main__':
    if '--self-test' in sys.argv: self_test()
    else:
        # One control window per Windows user; periodic worker also holds a lock.
        kernel=ctypes.WinDLL('kernel32',use_last_error=True)
        kernel.CreateMutexW.argtypes=[ctypes.c_void_p,wintypes.BOOL,wintypes.LPCWSTR]
        kernel.CreateMutexW.restype=wintypes.HANDLE
        mutex=kernel.CreateMutexW(None,False,'Local\\SnowbrickPrinter')
        duplicate=ctypes.get_last_error()==183
        root=tk.Tk()
        if duplicate:
            (HOME/'show-window.request').write_text('show',encoding='utf-8'); root.destroy()
        else:
            try:
                if '--background-agent' in sys.argv and '--show-window' not in sys.argv: root.withdraw()
                App(root); root.mainloop()
            except Exception as error:
                # Record only the exception class and missing module, never order data or keys.
                (HOME/'startup-error.json').write_text(json.dumps({'type':type(error).__name__,'module':getattr(error,'name',None),'message':str(error)},ensure_ascii=False),encoding='utf-8')
                root.withdraw(); messagebox.showerror(TITLE,'Не удалось открыть приложение. Проверьте права доступа и переустановите его.'); root.destroy()
