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
        gap=6; left=8; columns=12
        if width<=2*left+columns*gap: return
        cardw=(width-2*left-(columns-1)*gap)/columns; cardh=242; y=10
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
        rounded(c,x,y+2,w,h,8,fill='#e5e9f2',outline='')
        border={'yandex':'#f3c400','cdek':'#169b50'}.get(delivery_service(item),'')
        # Filled nested shapes keep an even inset at fractional Windows display scales.
        rounded(c,x,y,w,h,8,fill=border or color,outline='',tags='carrier-border')
        if border:
            rounded(c,x+4,y+4,w-8,h-8,4,fill=color,outline='',tags='card-interior')
        secondary='#d6e5ff' if fg=='#ffffff' else '#45516b'
        cx=x+w-10; cy=y+10
        c.create_oval(cx-6,cy-6,cx+6,cy+6,fill='#00a854' if item['confirmed'] else '#ef2345',outline='white')
        c.create_text(cx,cy,text='✓' if item['confirmed'] else '!',font=('Segoe UI',7,'bold'),fill='white')
        c.create_text(x+6,y+11,anchor='w',text=str(item['id']),font=('Segoe UI',6),fill=secondary)
        number=order_title(item); size=9
        while size>6 and tkfont.Font(family='Segoe UI',size=size,weight='bold').measure(number)>w-34: size-=1
        digits=''.join(char for char in str(item.get('orderNumber') or item['id']) if char in '0123456789')
        c.create_text(x+w/2+8,y+30,text=digits[-4:],font=('Segoe UI',18,'bold'),fill=fg,tags='order-suffix')
        c.create_text(x+(w-22)/2,y+51,text=number,font=('Segoe UI',size,'bold'),fill=fg)
        if self.on_copy_number:
            bx=x+w-23;by=y+42
            rounded(c,bx,by,18,18,4,fill='white',outline='')
            c.create_text(bx+9,by+9,text='⧉',font=('Segoe UI',11,'bold'),fill=INK)
            self.number_boxes.append((bx,by,bx+18,by+18,item))
        sku='; '.join(item['skus']) or 'Без артикула'
        copy_width=22 if item['skus'] and self.on_copy else 0
        maxchars=max(5,int((w-12-copy_width)/6)); lines=[]; remainder=sku
        while remainder and len(lines)<2:
            lines.append(remainder[:maxchars]); remainder=remainder[maxchars:]
        if remainder: lines[-1]=self.fit(lines[-1],maxchars-1)+'…'
        c.create_text(x+6,y+65,anchor='nw',text='\n'.join(lines),font=('Segoe UI',8,'bold'),fill=fg)
        if copy_width:
            bx=x+w-23; by=y+64
            rounded(c,bx,by,19,23,4,fill='white',outline='')
            c.create_rectangle(bx+5,by+5,bx+12,by+14,outline=INK,width=1)
            c.create_rectangle(bx+8,by+8,bx+15,by+17,fill='white',outline=INK,width=1)
            self.copy_boxes.append((bx,by,bx+19,by+23,item))
        carrier={'cdek':'СДЭК','yandex':'Яндекс','unknown':'Без доставки'}[delivery_service(item)]
        c.create_text(x+6,y+100,anchor='w',text=carrier,font=('Segoe UI',7,'bold'),fill=secondary)
        date=datetime.fromtimestamp(item['createdAt'],MOSCOW) if item.get('createdAt',0)>0 else None
        rounded(c,x+5,y+108,w-10,61,4,fill='white',outline='')
        for offset,text in [(118,'Создано'),(138,date.strftime('%H:%M') if date else '—'),(158,date.strftime('%d.%m.%Y') if date else 'Нет даты')]:
            c.create_text(x+w/2,y+offset,text=text,font=('Segoe UI',9,'bold'),fill=INK)
        if not item['confirmed'] and self.on_mark_printed:
            rounded(c,x+5,y+177,w-10,24,4,fill='#e2ffe9',outline='')
            c.create_text(x+w/2,y+189,text='✓ Напечатано',font=('Segoe UI',7,'bold'),fill='#087233')
            if self.enabled: self.mark_boxes.append((x+5,y+177,x+w-5,y+201,item))
        by=y+h-30; bh=24; bx=x+6
        show_reason=not item['confirmed'] and self.on_error is not None
        bw=w-12-(28 if show_reason else 0)
        active=self.enabled and bool(item.get("hasLabel"))
        rounded(c,bx,by,bw,bh,6,fill='#ffffff' if active else '#dce2eb',outline='')
        px=bx+bw/2-8; py=by+6
        c.create_rectangle(px+3,py-2,px+13,py+3,outline=INK,width=1)
        c.create_rectangle(px,py+2,px+16,py+10,outline=INK,width=1)
        c.create_rectangle(px+3,py+7,px+13,py+14,fill='white',outline=INK,width=1)
        if active: self.hitboxes.append((bx,by,bx+bw,by+bh,item))
        elif not item.get('hasLabel'):
            c.create_arc(bx+4,by+4,bx+19,by+19,start=self.spinner_angle,extent=270,style='arc',outline='#199653',width=2,tags='label-spinner')
        if show_reason:
            rx=x+w-28
            rounded(c,rx,by,22,bh,6,fill='white',outline='')
            c.create_text(rx+11,by+12,text='?',font=('Segoe UI',10,'bold'),fill=INK)
            self.error_boxes.append((rx,by,rx+22,by+bh,item))
        if self.on_select and self.selection_mode:
            checked=str(item['id']) in self.selected
            c.create_rectangle(x+5,y+22,x+20,y+37,fill=INK if checked else 'white',outline='white')
            if checked: c.create_text(x+12,y+29,text='✓',font=('Segoe UI',8,'bold'),fill='white')
            if self.enabled: self.selection_boxes.append((x+3,y+20,x+23,y+39,item))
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
