"""Два принтера и выбор доставок. Назначений по артикулам в интерфейсе нет."""
import tkinter as tk
from tkinter import ttk
from printer_routing import normalize_routes, PrinterRoutingError

EMPTY_PRINTER='— Не выбран —'

def routes_from_rows(rows, enabled=True):
    slots=[]
    for printer,skus in rows:
        if not printer or printer==EMPTY_PRINTER:
            if skus: raise PrinterRoutingError('Для выбранных артикулов укажите принтер в этой строке.')
            printer=''
        slots.append({'printer':printer,'skus':skus})
    return normalize_routes({'enabled':enabled,'slots':slots})

def available_articles(known, rows, index):
    return sorted(set(known)|{sku for _,skus in rows for sku in skus})

class PrinterPanel(ttk.Frame):
    def __init__(self,parent,config,known_skus,on_save,on_note,default_printer=''):
        super().__init__(parent)
        self.known_skus=known_skus; self.on_save=on_save; self.on_note=on_note; self.names=[]; self.rows=[]
        self.dirty=False; self.save_timer=None
        heading=ttk.Frame(self); heading.pack(fill='x',pady=(0,5))
        ttk.Label(heading,text='Печать на этом компьютере',font=('Segoe UI',11,'bold')).pack(side='left')
        table=ttk.Frame(self); table.pack(fill='x'); self.table=table
        table.columnconfigure(0,weight=1); table.columnconfigure(1,weight=1)
        routes=config.get('slots',[]) if config.get('mode')=='delivery' else [{'printer':default_printer,'services':['yandex','cdek'] if default_printer else []}]
        for index in range(2):
            route=routes[index] if index<len(routes) else {}
            self.add_row(route)
        self.description=tk.StringVar(value='Все артикулы выбранной доставки печатаются на её принтере. Выбор сохраняется автоматически.')
        ttk.Label(self,textvariable=self.description,foreground='#737d94',wraplength=1200).pack(anchor='w',pady=(5,0))
    def add_row(self,route):
        index=len(self.rows)
        row={'printer':tk.StringVar(value=route.get('printer') or EMPTY_PRINTER)}
        row['services']={service:tk.BooleanVar(value=service in route.get('services',[])) for service in ('yandex','cdek')}
        row['previous']=row['printer'].get()
        printer_box=ttk.Frame(self.table); printer_box.grid(row=0,column=index,sticky='ew',padx=(0,12),pady=3)
        ttk.Label(printer_box,text='Принтер '+str(index+1)).pack(anchor='w')
        combo=ttk.Combobox(printer_box,textvariable=row['printer'],state='readonly',width=27)
        combo.pack(fill='x'); row['combo']=combo
        services=ttk.Frame(printer_box); services.pack(fill='x',pady=(4,0))
        for service,label in [('yandex','Яндекс доставка'),('cdek','СДЭК доставка')]:
            ttk.Checkbutton(services,text=label,variable=row['services'][service],command=lambda s=service,i=index:self.service_changed(i,s)).pack(side='left',padx=(0,12))
        combo.bind('<<ComboboxSelected>>',lambda _,i=index:self.printer_changed(i))
        self.rows.append(row)
    def set_printers(self,names):
        self.names=list(names)
        for row in self.rows:
            values=[EMPTY_PRINTER]+self.names
            if row['printer'].get() not in values: values.append(row['printer'].get())
            row['combo'].configure(values=values)
    def load_config(self,config):
        config=normalize_routes(config)
        if config.get('mode')!='delivery': return
        if self.save_timer: self.after_cancel(self.save_timer); self.save_timer=None
        for row,slot in zip(self.rows,config['slots']):
            row['printer'].set(slot['printer'] or EMPTY_PRINTER); row['previous']=row['printer'].get()
            for service,var in row['services'].items(): var.set(service in slot['services'])
        self.set_printers(self.names)
        self.dirty=False
    def refresh_articles(self):
        pass  # Совместимость со старым вызовом render; каталог SKU для принтеров не нужен.
    def printer_changed(self,index):
        row=self.rows[index]; name=row['printer'].get()
        if self.rows[index]['printer'].get()==EMPTY_PRINTER:
            return self.clear(index)
        row['previous']=name; self.queue_save()
    def service_changed(self,index,service):
        row=self.rows[index]
        if row['services'][service].get():
            if row['printer'].get()==EMPTY_PRINTER:
                row['services'][service].set(False); return self.on_note('Сначала выберите принтер в этой строке.')
            # Явный выбор переносит только эту доставку, никогда сам принтер.
            for other in self.rows:
                if other is not row: other['services'][service].set(False)
        self.queue_save()
    def clear(self,index):
        row=self.rows[index]; row['printer'].set(EMPTY_PRINTER); row['previous']=EMPTY_PRINTER
        for var in row['services'].values(): var.set(False)
        self.queue_save()
    def queue_save(self):
        self.dirty=True; self.description.set('Сохраняем выбор…')
        if self.save_timer: self.after_cancel(self.save_timer)
        self.save_timer=self.after(180,lambda:self.save(True))
    def save(self,automatic=False):
        if self.save_timer: self.after_cancel(self.save_timer); self.save_timer=None
        try:
            config=normalize_routes({'mode':'delivery','slots':[{'printer':row['printer'].get() if row['printer'].get()!=EMPTY_PRINTER else '',
                'services':[service for service,var in row['services'].items() if var.get()]} for row in self.rows]})
            if self.on_save(config,automatic):
                self.dirty=False
                self.description.set('Сохранено. Все артикулы каждой доставки печатаются на выбранном принтере.')
                return True
            self.description.set('Ожидаем завершения текущего действия для сохранения…')
            if automatic: self.save_timer=self.after(1000,lambda:self.save(True))
        except PrinterRoutingError as e:
            self.description.set(str(e))
            if not automatic: self.on_note(str(e))
        return False
