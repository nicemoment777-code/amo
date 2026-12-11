export const day = seconds => new Date(seconds*1000).toLocaleDateString('sv-SE',{timeZone:'Europe/Moscow'});
export const stamp = (date,time='00:00') => Date.parse(`${date}T${time}:00+03:00`)/1000;
export const title = item => item.orderNumber ? `№ ${item.orderNumber}` : `amo ${item.id}`;
export const formatCreatedAt = seconds => Number.isFinite(seconds)&&seconds>0 ? new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(seconds*1000)) : 'дата не указана';
export function matchesOrderNumber(item,query='') {
  const text=String(query).trim().toLocaleLowerCase('ru').replace(/ё/g,'е'),digits=text.replace(/\D/g,'');
  if(!text)return true;
  return [item.orderNumber,item.id,item.trackingNumber,item.searchText,item.composition,...(item.skus||[])].some(value=>{
    const number=String(value??'').toLocaleLowerCase('ru').replace(/ё/g,'е');
    return number.includes(text)||(/^[\d\s()+.-]+$/.test(text)&&digits.length>0&&number.split(/\n/).some(part=>part.replace(/\D/g,'').includes(digits)));
  });
}
export function filterItems(items,{from,to,query='',carrier='all',skus=null,status='all'}) {
  return items.filter(v=>v.createdAt>=from && v.createdAt<=to && (carrier==='all'||v.deliveryService===carrier)
    && matchesOrderNumber(v,query)
    && (!skus||v.skus.some(s=>skus.has(s))||(!v.skus.length&&skus.has('')))
    && (status==='all'||v.confirmed===(status==='printed')));
}
export function articleCounts(items) {
  const counts=new Map();
  for (const v of items) for (const sku of v.skus.length?v.skus:['']) {
    const value=counts.get(sku)||{count:0,printed:0,colors:v.colors}; value.count++; value.printed+=Number(v.confirmed); counts.set(sku,value);
  }
  return [...counts].sort((a,b)=>a[0].localeCompare(b[0],'ru'));
}
export function orderedGroups(items) {
  const groups=new Map();
  for (const item of new Map(items.map(v=>[String(v.id),v])).values()) {
    const key=JSON.stringify([...item.skus].sort()); const list=groups.get(key)||[]; list.push(item); groups.set(key,list);
  }
  return [...groups.values()].map(v=>v.sort((a,b)=>a.createdAt-b.createdAt||a.id-b.id))
    .sort((a,b)=>b.length-a.length||a[0].createdAt-b[0].createdAt||a[0].id-b[0].id).flat();
}

export function printedGroups(items){
  const groups=new Map();
  for(const item of new Map(items.filter(v=>v.confirmed).map(v=>[String(v.id),v])).values()){
    const skus=[...new Set(item.skus)].sort(),key=JSON.stringify(skus);
    if(!groups.has(key))groups.set(key,{skus,items:[]});groups.get(key).items.push(item);
  }
  return [...groups.values()].sort((a,b)=>a.skus.join('; ').localeCompare(b.skus.join('; '),'ru'))
    .map(group=>({...group,items:group.items.sort((a,b)=>b.createdAt-a.createdAt||b.id-a.id)}));
}

export function skuColors(skus) {
  const text=skus.join('; ').toLowerCase(),ink='#131936';
  if(!skus.length)return ['#e4e8ef',ink];
  const names=[
    ['wsblue|light[ _-]*blue|sky[ _-]*blue|голуб[а-яё]*|небесн[а-яё]*|sky','#8bd7fa',ink],
    ['dark[ _-]*blue|navy|т[её]мно[ _-]*син[а-яё]*','#142346','#ffffff'],
    ['lime|лайм[а-яё]*|салатов[а-яё]*','#a3e635',ink],
    ['red|красн[а-яё]*','#ff666d',ink],['pink|розов[а-яё]*','#f99bcf',ink],
    ['green|салат[а-яё]*|зел[её]н[а-яё]*','#c1f48b',ink],
    ['blue|син[а-яё]*','#1255cf','#ffffff'],['black|ч[её]рн[а-яё]*','#3c424e','#ffffff'],
    ['yellow|ж[её]лт[а-яё]*','#ffe19a',ink],['white|бел[а-яё]*','#ffffff',ink],
    ['gray|grey|сер[а-яё]*','#b7bdc7',ink],['orange|оранж[а-яё]*','#ffad42',ink],
    ['purple|violet|фиолет[а-яё]*','#a58bdc',ink]
  ];
  // One match consumes a compound colour, so darkblue/lightblue do not add blue again.
  const pattern=new RegExp(names.map(([words],index)=>`(?<c${index}>${words})`).join('|'),'gu');
  const found=[];
  for(const match of text.matchAll(pattern)){
    const index=names.findIndex((_,i)=>match.groups['c'+i]!==undefined),value=names[index];
    if(!found.some(v=>v[1]===value[1]))found.push(value);
  }
  if(found.length>1)return [`linear-gradient(45deg, ${found.map(v=>v[1]).join(', ')})`,ink];
  if(found.length)return [found[0][1],found[0][2]];
  let hash=0;for(const char of text)hash=(hash*31+char.codePointAt(0))>>>0;
  return ['hsl('+hash%360+' 70% 80%)',ink];
}

export const orderColors = item => {
  const colors=skuColors(item.skus);
  return item.confirmed || colors[0].startsWith('linear-gradient(') ? colors : ['#ff666d','#131936'];
};

export function deliveryPrinterSettings(rows) {
  const slots=Array.from({length:2},(_,index)=>({printer:String(rows[index]?.printer||'').trim(),services:[...new Set(rows[index]?.services||[])].filter(value=>['yandex','cdek'].includes(value))}));
  const deliveryPrinters={};
  for(const row of slots){
    if(row.services.length&&!row.printer)throw Error('Сначала выберите принтер для отмеченной доставки.');
    for(const service of row.services){
      if(deliveryPrinters[service]&&deliveryPrinters[service]!==row.printer)throw Error('Для одной доставки выберите только один принтер.');
      deliveryPrinters[service]=row.printer;
    }
  }
  return {printer:slots.find(row=>row.printer)?.printer||'',routes:{enabled:true,mode:'delivery',routes:[],slots,deliveryPrinters}};
}

export function deliveryPrinterSlots(snapshot) {
  if(snapshot?.routes?.mode==='delivery')return Array.from({length:2},(_,index)=>({printer:snapshot.routes.slots?.[index]?.printer||'',services:[...(snapshot.routes.slots?.[index]?.services||[])]}));
  const printers=snapshot?.printers||[],printer=printers.includes(snapshot?.printer)?snapshot.printer:'';
  return [{printer,services:printer?['yandex','cdek']:[]},{printer:'',services:[]}];
}

export function mergeModuleHistory(catalog,localItems=[],history={printed:{},uncertain:{}}) {
  const local=new Map(localItems.map(item=>[String(item.id),item]));
  return catalog.map(fresh=>{
    const item={...fresh,reasons:[...(fresh.reasons||[])]},cached=local.get(String(item.id));
    const acknowledged=history.printed?.[String(item.id)],pending=history.uncertain?.[String(item.id)];
    if(cached&&!fresh.confirmed&&!fresh.browserDispatched){
      const sameData=JSON.stringify(cached.skus)===JSON.stringify(fresh.skus)&&cached.hasLabel===fresh.hasLabel;
      if(sameData){item.printError=!!(item.printError||cached.printError);item.reasons=[...new Set([...item.reasons,...(cached.reasons||[])])];}
      if(cached.statusText==='Печать не подтверждена'){item.reserved=true;item.printError=true;item.statusText=cached.statusText;}
      else if(cached.confirmed)item.confirmed=true;
    }
    if(acknowledged){item.confirmed=true;item.reserved=false;item.printError=false;item.statusText=acknowledged.status==='owner-marked'?'Отмечено владельцем как напечатанное':'Напечатано';}
    else if(pending){item.reserved=true;item.printError=true;if(pending.status==='browser-dispatched'){item.browserDispatched=true;item.printError=false;item.statusText='Передано браузеру';}else item.statusText='Печать не подтверждена';}
    return item;
  });
}

export function crmPrintSyncNotice(value) {
  const pending=Number.isSafeInteger(value?.pending)&&value.pending>0?value.pending:0;
  const blocked=Number.isSafeInteger(value?.blocked)&&value.blocked>0?value.blocked:0;
  const error=typeof value?.lastError==='string'?value.lastError.trim():'';
  if(blocked||error)return {text:'Не удалось обновить этап amoCRM: '+(error||'требуется проверить синхронизацию.'),error:true};
  return {text:pending?'Статусы amoCRM ожидают синхронизации: '+pending:'',error:false};
}
