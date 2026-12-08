"""Панель из двенадцати карточек в ряд с разделителями дней поступления."""
import calendar
from datetime import datetime
import tkinter as tk
from tkinter import ttk
from tkinter import font as tkfont
from orders_model import MOSCOW, order_title, delivery_service

BG = '#f4f6fb'
INK = '#111936'
MUTED = '#737d94'

def rounded(canvas, x, y, w, h, radius, **kwargs):
    points = [x+radius,y, x+w-radius,y, x+w,y, x+w,y+radius,
              x+w,y+h-radius, x+w,y+h, x+w-radius,y+h,
              x+radius,y+h, x,y+h, x,y+h-radius, x,y+radius, x,y]
    return canvas.create_polygon(points, smooth=True, splinesteps=24, **kwargs)

class DatePicker:
    def __init__(self, parent, variable, on_select=None):
        self.variable = variable
        self.on_select=on_select
        try: date = datetime.strptime(variable.get(), '%d.%m.%Y')
        except ValueError: date = datetime.now(MOSCOW)
        self.year, self.month = date.year, date.month
        self.window = tk.Toplevel(parent); self.window.title('Выберите дату'); self.window.resizable(False,False)
        self.window.transient(parent.winfo_toplevel())
        self.frame = ttk.Frame(self.window, padding=14); self.frame.pack()
        self.draw()
    def draw(self):
        for child in self.frame.winfo_children(): child.destroy()
        months = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь']
        ttk.Button(self.frame,text='‹',width=3,command=lambda:self.move(-1)).grid(row=0,column=0)
        ttk.Label(self.frame,text=f'{months[self.month-1]} {self.year}',anchor='center').grid(row=0,column=1,columnspan=5)
        ttk.Button(self.frame,text='›',width=3,command=lambda:self.move(1)).grid(row=0,column=6)
        for col, name in enumerate(['Пн','Вт','Ср','Чт','Пт','Сб','Вс']):
            ttk.Label(self.frame,text=name,anchor='center').grid(row=1,column=col,pady=8)
        for row, week in enumerate(calendar.monthcalendar(self.year,self.month),2):
            for col, day in enumerate(week):
                if day: ttk.Button(self.frame,text=str(day),width=3,command=lambda d=day:self.select(d)).grid(row=row,column=col,padx=1,pady=1)
    def move(self, amount):
        month = self.year*12+self.month-1+amount
        self.year,self.month = month//12,month%12+1; self.draw()
    def select(self, day):
        self.variable.set(f'{day:02}.{self.month:02}.{self.year}'); self.window.destroy()
        if self.on_select: self.on_select()

class OrdersBoard(ttk.Frame):
    def __init__(self, parent, on_print, on_select=None, on_error=None, on_copy=None, on_mark_printed=None, on_copy_number=None):
        super().__init__(parent)
        self.on_print = on_print; self.groups = []; self.hitboxes = []; self.enabled = True
        self.on_select=on_select; self.selection_mode=True; self.selected=set(); self.selection_boxes=[]
        self.on_error=on_error; self.error_boxes=[]
        self.on_mark_printed=on_mark_printed; self.mark_boxes=[]; self.on_copy_number=on_copy_number; self.number_boxes=[]
        self.on_copy=on_copy; self.copy_boxes=[]
        self.canvas = tk.Canvas(self,bg=BG,highlightthickness=0,bd=0)
        self.scroll = ttk.Scrollbar(self,orient='vertical',command=self.canvas.yview)
        self.canvas.configure(yscrollcommand=self.scroll.set)
        self.scroll.pack(side='right',fill='y'); self.canvas.pack(fill='both',expand=True)
        self.canvas.bind('<Configure>',lambda _:self.draw())
        self.canvas.bind('<MouseWheel>',lambda e:self.canvas.yview_scroll(-int(e.delta/120),'units'))
        self.canvas.bind('<Button-1>',self.click)
        self.canvas.bind('<Motion>',self.motion)
        self.canvas.configure(yscrollincrement=26)
        self.spinner_angle=0; self.after(120,self.animate_waiting)
        self.empty = 'Выберите период и нажмите «Показать».'
    def animate_waiting(self):
        if not self.winfo_exists():return
        self.spinner_angle=(self.spinner_angle+25)%360
        for spinner in self.canvas.find_withtag('label-spinner'):self.canvas.itemconfigure(spinner,start=self.spinner_angle)
        self.after(120,self.animate_waiting)
    def set_groups(self, groups, reset_scroll=False, empty=None):
        self.groups=groups
        if empty: self.empty=empty
        self.draw()
        if reset_scroll: self.canvas.yview_moveto(0)
    def set_enabled(self, enabled):
        self.enabled=enabled; self.draw()
    def set_selection(self, mode, selected):
        self.selection_mode=mode; self.selected=set(selected); self.draw()
    def draw(self):
        c=self.canvas; c.delete('all'); self.mark_boxes=[]; self.number_boxes=[]; self.hitboxes=[]; self.selection_boxes=[]; self.error_boxes=[]; self.copy_boxes=[]
        measured_width=c.winfo_width()
        width=measured_width if measured_width>1 else 1040
        gap=6; left=8; columns=6
        if width<=2*left+columns*gap: return
        cardw=(width-2*left-(columns-1)*gap)/columns; cardh=360; y=10
        if not self.groups:
            c.create_text(width/2,110,text='Пока нет заказов',font=('Segoe UI',24,'bold'),fill=INK)
            c.create_text(width/2,154,text=self.empty,font=('Segoe UI',11),fill=MUTED)
        index=0; current_day=None
        day_counts={}
        for group in self.groups:
            day_counts[group.get('day')]=day_counts.get(group.get('day'),0)+len(group['items'])
        for group in self.groups:
            day=group.get('day')
            if day is not None and day!=current_day:
                y+=((index+columns-1)//columns)*(cardh+gap)
                index=0; current_day=day
                c.create_text(left,y+14,anchor='w',text=f'{day} · Заявок: {day_counts[day]}',font=('Segoe UI',16,'bold'),fill=INK,tags='day-heading')
                c.create_line(left,y+40,width-left,y+40,fill='#dce2ed')
                y+=58
            color,fg=group['colors']
            for item in group['items']:
                col=index%columns; row=index//columns
                x=round(left+col*(cardw+gap)); right=round(left+col*(cardw+gap)+cardw)
                top=y+row*(cardh+gap)
                self.card(x,top,right-x,cardh,item,color,fg)
                index+=1
        y+=((index+columns-1)//columns)*(cardh+gap)
        c.configure(scrollregion=(0,0,width,max(y,c.winfo_height())))
    @staticmethod
    def fit(text, length):
        return text if len(text)<=length else text[:length-1]+'…'
    def card(self,x,y,w,h,item,color,fg):
        c=self.canvas
        border={'yandex':'#f3c400','cdek':'#169b50'}.get(delivery_service(item),'')
        rounded(c,x,y,w,h,8,fill=border or color,outline='',tags='carrier-border')
        if border:rounded(c,x+4,y+4,w-8,h-8,4,fill=color,outline='',tags='card-interior')
        service=delivery_service(item)
        rounded(c,x+6,y+7,w-12,17,5,fill='white',outline='')
        c.create_text(x+w/2,y+16,text='Яндекс Доставка' if service=='yandex' else 'CDEK' if service=='cdek' else 'Доставка',font=('Segoe UI',6,'bold'),fill='#fc3f1d' if service=='yandex' else '#009b45')
        digits=''.join(char for char in str(item.get('orderNumber') or item['id']) if char in '0123456789')
        c.create_text(x+w/2,y+59,text=digits[-4:],font=('Segoe UI',23,'bold'),fill=fg,tags='order-suffix')
        date=datetime.fromtimestamp(item['createdAt'],MOSCOW) if item.get('createdAt',0)>0 else None
        rounded(c,x+6,y+79,w-12,40,5,fill='white',outline='')
        c.create_text(x+w/2,y+90,text='Создано',font=('Segoe UI',9,'bold'),fill=INK)
        c.create_text(x+w/2,y+107,text=date.strftime('%d.%m.%Y %H:%M') if date else 'Нет даты',font=('Segoe UI',10,'bold'),fill=INK)
        for offset,text,value in [(130,order_title(item),item.get('orderNumber') or item['id']),(164,('Яндекс: ' if service=='yandex' else 'СДЭК: ')+str(item.get('trackingNumber') or 'Нет номера'),item.get('trackingNumber'))]:
            rounded(c,x+6,y+offset-4,w-12,30,4,fill='white',outline='')
            size=9
            while size>6 and tkfont.Font(family='Segoe UI',size=size).measure(text)>w-40:size-=1
            c.create_text(x+10,y+offset+10,text=text,anchor='w',font=('Segoe UI',size),fill=INK)
            if value and self.on_copy_number:
                bx=x+w-28;by=y+offset
                c.create_text(bx+8,by+10,text='⧉',font=('Segoe UI',12,'bold'),fill=INK)
                self.number_boxes.append((bx,by,bx+20,by+22,{**item,'orderNumber':str(value)}))
        c.create_text(x+9,y+210,text='; '.join(item['skus']) or 'Без артикула',anchor='nw',width=w-18,font=('Segoe UI',13,'bold'),fill=fg)
        if item['confirmed']:
            rounded(c,x+6,y+292,w-12,25,4,fill='#0fbd43',outline='')
            c.create_text(x+w/2,y+304,text='✓ Напечатано',font=('Segoe UI',11,'bold'),fill='white')
        elif self.on_mark_printed:
            rounded(c,x+6,y+292,w-12,25,4,fill='#853400',outline='')
            c.create_text(x+w/2,y+304,text='✓ Напечатано',font=('Segoe UI',9,'bold'),fill='white')
            if self.enabled:self.mark_boxes.append((x+6,y+292,x+w-6,y+317,item))
        by=y+h-32;bx=x+6;bw=w-44
        active=self.enabled and bool(item.get('hasLabel'))
        rounded(c,bx,by,bw,25,5,fill='white' if active else '#a3a9b5',outline='')
        c.create_text(bx+bw/2,by+12,text='Печатать' if item.get('hasLabel') else 'Ждём этикетку',font=('Segoe UI',9,'bold'),fill=INK)
        if active:self.hitboxes.append((bx,by,bx+bw,by+25,item))
        elif not item.get('hasLabel'):c.create_arc(bx+4,by+5,bx+17,by+18,start=self.spinner_angle,extent=270,style='arc',outline='#199653',width=2,tags='label-spinner')
        if not item['confirmed'] and self.on_error:
            sy=y+266;rx=x+w-30
            c.create_text(x+9,sy+9,text='Не напечатано',anchor='w',font=('Segoe UI',9,'bold'),fill=fg)
            rounded(c,rx,sy,24,20,4,fill='white',outline='');c.create_text(rx+12,sy+10,text='?',font=('Segoe UI',11,'bold'),fill=INK)
            self.error_boxes.append((rx,sy,rx+24,sy+20,item))
    def hit(self,event):
        x,y=self.canvas.canvasx(event.x),self.canvas.canvasy(event.y)
        return next((v[4] for v in self.hitboxes if v[0]<=x<=v[2] and v[1]<=y<=v[3]),None)
    def selection_hit(self,event):
        x,y=self.canvas.canvasx(event.x),self.canvas.canvasy(event.y)
        return next((v[4] for v in self.selection_boxes if v[0]<=x<=v[2] and v[1]<=y<=v[3]),None)
    def error_hit(self,event):
        x,y=self.canvas.canvasx(event.x),self.canvas.canvasy(event.y)
        return next((v[4] for v in self.error_boxes if v[0]<=x<=v[2] and v[1]<=y<=v[3]),None)
    def extra_hit(self,event,boxes):
        x,y=self.canvas.canvasx(event.x),self.canvas.canvasy(event.y)
        return next((v[4] for v in boxes if v[0]<=x<=v[2] and v[1]<=y<=v[3]),None)
    def click(self,event):
        mark=self.extra_hit(event,self.mark_boxes)
        if mark and self.on_mark_printed: return self.on_mark_printed(mark)
        number=self.extra_hit(event,self.number_boxes)
        if number and self.on_copy_number: return self.on_copy_number(number)
        copy=self.copy_hit(event)
        if copy and self.on_copy: return self.on_copy(copy)
        error=self.error_hit(event)
        if error and self.on_error: return self.on_error(error)
        selection=self.selection_hit(event)
        if selection and self.on_select: return self.on_select(selection)
        item=self.hit(event)
        if item: self.on_print(item)
    def motion(self,event):
        self.canvas.configure(cursor='hand2' if self.extra_hit(event,self.mark_boxes) or self.extra_hit(event,self.number_boxes) or self.copy_hit(event) or self.hit(event) or self.selection_hit(event) or self.error_hit(event) else '')
    def copy_hit(self,event):
        x,y=self.canvas.canvasx(event.x),self.canvas.canvasy(event.y)
        return next((v[4] for v in self.copy_boxes if v[0]<=x<=v[2] and v[1]<=y<=v[3]),None)
