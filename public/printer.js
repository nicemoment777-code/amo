import {day,title,matchesOrderNumber,orderColors,orderedGroups,deliveryPrinterSettings,deliveryPrinterSlots,mergeModuleHistory,crmPrintSyncNotice} from '/printer-model.js';
import {workflowTabs,workflowStatus,chronological} from '/order-workflow.js';
const $=id=>document.getElementById(id),POLL=300000,pageClient=crypto.randomUUID().replaceAll('-','');
const printerIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6 9V3h12v6M6 17H3V9h18v8h-3M6 14h12v7H6z"/><path d="M17 11h2"/></svg>';
const copyIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="8" y="3" width="13" height="16" rx="1"/><path d="M16 19v3H3V7h5"/></svg>';
const node=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let items=[],visible=[],catalog=null,catalogAt=0,snapshot=null,devices=[],device='',localClient='',browserLease=null,shouldResume=false,connecting=false,busy=false,refreshing=null,status='new',query='',limit=180,printerDraft=null,cacheKey='';
let crmSync=null;
function notice(text,error=false){$('notice').textContent=text;$('notice').classList.toggle('error',error);}
function forgetCache(){if(cacheKey)try{sessionStorage.removeItem(cacheKey);}catch{}}
async function request(path,body){const response=await fetch(path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-Print-Page':pageClient,'X-Print-Lease':browserLease?.lease||''}:{},body:body?JSON.stringify(body):undefined,cache:'no-store'});if(response.status===401){forgetCache();location.assign('/login');throw Error('Войдите в кабинет');}const value=await response.json();if(!response.ok)throw Error(value.error||'Не удалось выполнить действие');return value;}
const api=(path,body)=>request('/api/browser/'+path,body),guarded=fn=>async event=>{try{await fn(event);}catch(error){notice(error.message,true);controls();}};
const online=()=>devices.find(value=>value.id===device)?.online===true;
const compatible=()=>{const parts=String(snapshot?.moduleVersion||'').split('.').map(Number);return parts[0]>2||parts[0]===2&&parts[1]>=8;};
function controls(){
 const available=online()&&!!snapshot&&compatible()&&!snapshot.busy,active=browserLease?.active===true,ready=visible.some(value=>value.hasLabel);
 $('printCurrent').disabled=busy||!available||!active||!ready;
 $('activateHere').disabled=connecting||active;$('activateHere').textContent=active?'Этот компьютер активен':'Подключить этот компьютер';
 $('autoPrint').disabled=busy||!available||!active;$('autoPrint').checked=!!snapshot?.autoPrint;
 $('printInterval').disabled=busy||!available;if(document.activeElement!==$('printInterval'))$('printInterval').value=String(snapshot?.printInterval||300);
 for(const element of document.querySelectorAll('.printer-select,.delivery-choice input,#refreshPrinters,#openArchive,#archive'))element.disabled=busy||!available;
 $('autoState').textContent=snapshot?.autoPrint?(active?'Автопечать включена · новые заявки без подтверждений':'Автопечать приостановлена · этот кабинет не управляет принтером'):'Автоматическая печать выключена';
 $('browserActivityText').textContent=active?'Печать разрешена на этом компьютере, пока открыт кабинет.':!online()?'Запустите модуль на этом компьютере и подключите его.':'Печать передана другому кабинету. Для возврата подключите этот компьютер.';
 $('printerStatus').textContent=online()&&!compatible()?'Обновите модуль до 2.8 или новее по ссылке сверху':online()?`Принтеров Windows: ${snapshot?.printers?.length||0} · выбор сохраняется автоматически`:'Для выбора принтеров запустите модуль Windows на этом компьютере';
 for(const element of document.querySelectorAll('.printicon'))element.disabled=busy||!available||!active||element.dataset.unready==='true';
}
async function connectLocal(){
 if(connecting)return;connecting=true;controls();$('browserActivityText').textContent='Подключаем модуль этого компьютера…';
 try{const response=await fetch('http://127.0.0.1:38971/identity',{targetAddressSpace:'loopback',signal:AbortSignal.timeout(30000),cache:'no-store'});if(!response.ok)throw Error('Модуль не отвечает');const identity=await response.json();if(!/^[a-f0-9]{32}$/.test(identity.client||''))throw Error('Обновите модуль Windows');localClient=identity.client;browserLease=await api('presence/acquire',{client:pageClient,localClient});device=browserLease.device;shouldResume=true;await refresh();notice('Компьютер подключён. Выберите принтеры и службы доставки на главной.');}
 catch(error){browserLease=null;device='';shouldResume=false;notice('Не удалось подключить модуль этого компьютера. Запустите его и разрешите сайту локальный доступ. '+error.message,true);}
 finally{connecting=false;controls();}
}
async function renewActivity(){if(!browserLease?.lease)return;try{let state=await api('presence/renew',{client:pageClient,lease:browserLease.lease});if(!state.active&&state.recoverable&&shouldResume&&localClient)state=await api('presence/resume',{client:pageClient,localClient});if(!state.active&&!state.recoverable)shouldResume=false;browserLease={...browserLease,...state};}catch{browserLease.active=false;}controls();}
async function command(action,args={}){
 if(busy)throw Error('Дождитесь завершения текущего действия');
 if(['plan','print','auto'].includes(action)&&!browserLease?.active)throw Error('Сначала подключите печать на этом компьютере');
 if(!online())throw Error('Модуль на этом компьютере не подключён');
 if(['settings','plan','print','auto'].includes(action)&&!compatible())throw Error('Обновите модуль печати до 2.8 или новее по ссылке сверху.');
 busy=true;controls();
 try{const {id}=await api('command',{device,action,args,requestId:crypto.randomUUID().replaceAll('-','')});for(let index=0;index<600;index++){await sleep(1500);const value=await api('command/'+id);if(value.status==='done')return value.result;if(value.status==='failed')throw Error(value.result?.message||'Действие не подтверждено. Проверьте причину и журнал.');if(value.status==='expired')throw Error('Модуль не выполнил запрос вовремя. Проверьте связь с компьютером.');}throw Error('Результат отправки неизвестен. Проверьте принтер и журнал перед ручным повтором.');}
 finally{busy=false;await refresh().catch(()=>{});controls();}
}
function render(){
 const all=items.filter(item=>matchesOrderNumber(item,query));
 for(const button of $('statuses').querySelectorAll('button')){const key=button.dataset.status;button.classList.toggle('active',key===status);button.setAttribute('aria-pressed',String(key===status));button.querySelector('span').textContent=`(${all.filter(item=>workflowStatus(item)===key).length})`;}
 visible=chronological(all.filter(item=>workflowStatus(item)===status));$('orders').replaceChildren();let previous='',grid;
 for(const item of visible.slice(0,limit)){const date=item.createdAt>0?day(item.createdAt):'Дата не указана';if(date!==previous){$('orders').append(node('h3',date==='Дата не указана'?date:date.split('-').reverse().join('.'),'daytitle'));grid=node('div',undefined,'ordergrid');$('orders').append(grid);previous=date;}grid.append(card(item));}
 if(!visible.length)$('orders').append(node('div','Заявок по выбранным условиям нет.','empty'));
 if(visible.length>limit){const more=node('button',`Показать ещё · осталось ${visible.length-limit}`,'load-more');more.onclick=()=>{limit+=180;render();};$('orders').append(more);}controls();
}
function copyButton(value,label){const button=node('button',undefined,'copy');button.innerHTML=copyIcon;button.setAttribute('aria-label',label);button.onclick=guarded(async()=>{await navigator.clipboard.writeText(String(value));notice('Номер скопирован.');});return button;}
function card(item){
 const el=node('article',undefined,'order '+item.deliveryService+(!item.confirmed&&!item.browserDispatched?' unprinted-overview':'')),colors=orderColors(item);el.style.background=colors[0];el.style.color=colors[1];el.title=title(item);
 const heading=node('div',undefined,'cardheading'),logo=node('div',undefined,'delivery-logo '+item.deliveryService);logo.setAttribute('aria-label',item.deliveryService==='yandex'?'Яндекс Доставка':'СДЭК');logo.innerHTML=item.deliveryService==='yandex'?'<b class="ya-symbol">Я</b><span>ндекс<br><small>Доставка</small></span>':'<b class="cdek-symbol">CDEK</b>';
 const print=node('button',undefined,'printicon');print.innerHTML=printerIcon;print.dataset.unready=String(!item.hasLabel);print.setAttribute('aria-label','Печатать этикетку '+title(item));print.onclick=guarded(()=>printBatch([item]));heading.append(logo,node('div',String(item.orderNumber||item.id).replace(/\D/g,'').slice(0,4),'digits'),print);el.append(heading);
 el.append(node('time','Создано '+(item.createdAt>0?new Date(item.createdAt*1000).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}).replace(',',''):'дата не указана'),'created'));
 if(item.stageName){const stage=node('div','amoCRM: '+item.stageName,'crm-stage');stage.title='Этап в amoCRM: '+item.stageName;el.append(stage);}
 const number=node('div',undefined,'number');number.append(node('span',title(item)),copyButton(item.orderNumber||item.id,'Скопировать номер заявки'));el.append(number);
 if(item.trackingNumber){const track=node('div',undefined,'number tracking');track.append(node('span',item.trackingNumber),copyButton(item.trackingNumber,'Скопировать трек-номер'));el.append(track);}
 const sku=node('div',undefined,'skuline');sku.append(node('span',(item.skus||[]).join('; ')||'Без артикула'));el.append(sku);
 if(!item.hasLabel){const wait=node('div',undefined,'label-wait');wait.append(node('span',undefined,'loading-spinner'),node('span','Ожидаем этикетку'));el.append(wait);}
 if(!item.confirmed){const row=node('div',undefined,'print-status-row'),reason=node('button','?','reason-icon');row.append(node('span',item.browserDispatched?'Передано браузеру':item.printError?'Ошибка':item.reserved?'Печать не подтверждена':'Не напечатано','statusmark pending'));reason.setAttribute('aria-label','Причина отсутствия печати');reason.onclick=()=>{$('reasons').replaceChildren(node('h3',title(item)),...(item.reasons?.length?item.reasons:['Этикетка ещё не напечатана.']).map(value=>node('p',value)));$('reasonDialog').showModal();};row.append(reason);el.append(row);}
 const actions=node('div',undefined,'cardactions compact-actions'+(item.confirmed?' printed':'')),mark=node('button','✓ Напечатано','mark-printed');mark.classList.toggle('confirmed',!!item.confirmed);mark.disabled=busy||item.confirmed;mark.title=item.confirmed?'Успешная печать отмечена':'Уже распечатали — отметить напечатанной';mark.onclick=guarded(async()=>{mark.disabled=true;try{await request('/api/printing/mark-printed',{id:item.id});await refresh();notice('Заявка отмечена как напечатанная.');}finally{mark.disabled=!!item.confirmed;}});actions.append(mark);
 if(item.hasLabel){const pdf=node('a','PDF','pdf-link');pdf.href='/api/browser/label/'+item.id;pdf.download='label-'+item.id+'.pdf';pdf.title='Скачать исходную этикетку';actions.append(pdf);}el.append(actions);return el;
}
function fillPrinters(){
 if(printerDraft)return;const rows=deliveryPrinterSlots(snapshot),printers=snapshot?.printers||[];
 for(let index=0;index<2;index++){
  const select=$('printer'+index);select.replaceChildren();const placeholder=node('option',online()?'Выберите принтер':'Нет связи с модулем');placeholder.value='';select.append(placeholder);
  for(const name of printers){const option=node('option',name);option.value=name;select.append(option);}
  if(rows[index].printer&&!printers.includes(rows[index].printer)){const missing=node('option',rows[index].printer+' · не установлен');missing.value=rows[index].printer;select.append(missing);}select.value=rows[index].printer;
  for(const service of ['yandex','cdek'])$('printer'+index+service).checked=rows[index].services.includes(service);
 }
}
function readPrinters(){return Array.from({length:2},(_,index)=>({printer:$('printer'+index).value,services:['yandex','cdek'].filter(service=>$('printer'+index+service).checked)}));}
async function savePrinters(){
 const rows=readPrinters();printerDraft=rows;
 try{const settings=deliveryPrinterSettings(rows);await command('settings',settings);notice('Принтеры сохранены. Все артикулы направляются по выбранной доставке.');}
 finally{printerDraft=null;fillPrinters();controls();}
}
async function refreshCrmSync(){
 try{
  crmSync=await api('crm-print-sync');const state=crmPrintSyncNotice(crmSync);
  $('crmSyncState').textContent=state.text;$('crmSyncState').classList.toggle('error',state.error);$('crmSyncState').hidden=!state.text;
  return crmSync.revision!==undefined&&String(crmSync.revision)!==String(catalog?.crmSyncRevision??0);
 }catch{$('crmSyncState').textContent='Не удалось проверить обновление этапов amoCRM.';$('crmSyncState').classList.add('error');$('crmSyncState').hidden=false;return false;}
}
async function refresh({catalogNow=false}={}){
 if(refreshing)return refreshing;
 refreshing=(async()=>{$('ordersLoading').hidden=false;$('orders').setAttribute('aria-busy','true');try{
  const data=await api('devices');devices=data.devices;device=localClient?(devices.find(value=>value.online&&value.id.endsWith(':'+localClient))?.id||''):'';
  let local=null;if(online())try{local=await api('snapshot?device='+encodeURIComponent(device));}catch{devices=devices.map(value=>value.id===device?{...value,online:false}:value);}
  const crmChanged=await refreshCrmSync();
  if(!catalog||catalogNow||crmChanged||Date.now()-catalogAt>=POLL){catalog=await api('catalog?from=0');catalogAt=Date.now();if(cacheKey)try{sessionStorage.setItem(cacheKey,JSON.stringify({at:catalogAt,catalog}));}catch{}}
  const history=await api('history');
  snapshot=local;items=mergeModuleHistory(catalog.items,local?.items,history);
  $('connection').textContent=catalog.stale?'amoCRM временно недоступна · сохранённые данные':'amoCRM подключена · обновление каждые 5 минут';
  $('archiveStatus').textContent=local?.archive||'Этикетки сохраняются на компьютере печати: рабочий стол → Этикетки доставка.';
  fillPrinters();render();
 }catch(error){$('connection').textContent='Нет связи. Показаны последние загруженные заявки.';throw error;}finally{$('ordersLoading').hidden=true;$('orders').setAttribute('aria-busy','false');refreshing=null;}})();return refreshing;
}
async function printBatch(values){
 const rows=orderedGroups(values);if(!rows.length)throw Error('Нет заявок для печати');
 notice('Готовим этикетки. Недоступные PDF останутся в ошибках; остальные будут напечатаны.');
 const prepared=await command('plan',{ids:rows.map(item=>item.id),mode:'selected'});
 const result=await command('print',{plan:prepared.plan});
 notice(`Отправлено этикеток: ${result?.submitted||0}.`+(result?.skipped?` Пропущено с ошибкой: ${result.skipped}.`:'')+(result?.failed?' Партия остановлена. Проверьте причину и очередь Windows; автоматического повтора нет.':''),!!result?.failed);
}
for(const [key,label]of workflowTabs){const button=node('button',undefined,key);button.dataset.status=key;button.append(document.createTextNode(label+' '),node('span','(0)'));button.onclick=()=>{status=key;limit=180;render();};$('statuses').append(button);}
$('search').oninput=()=>{query=$('search').value.trim();limit=180;render();};$('searchForm').onsubmit=event=>{event.preventDefault();query=$('search').value.trim();limit=180;render();};$('resetSearch').onclick=()=>{$('search').value='';query='';limit=180;render();};
$('printCurrent').onclick=guarded(()=>printBatch(visible));$('activateHere').onclick=guarded(connectLocal);$('refresh').onclick=guarded(()=>refresh({catalogNow:true}));
$('autoPrint').onchange=guarded(async()=>{const enabled=$('autoPrint').checked;$('autoPrint').checked=!!snapshot?.autoPrint;await command('auto',{enabled});notice(enabled?'Автопечать включена. Печатаются только новые заявки после этого включения, без дополнительных подтверждений.':'Автоматическая печать выключена.');});
$('printInterval').onchange=guarded(()=>command('interval',{seconds:Number($('printInterval').value)}));
for(let index=0;index<2;index++){ $('printer'+index).onchange=guarded(savePrinters);for(const service of ['yandex','cdek'])$('printer'+index+service).onchange=guarded(async()=>{if($('printer'+index+service).checked&&$('printer'+index).value!==$('printer'+(1-index)).value)$('printer'+(1-index)+service).checked=false;await savePrinters();});}
$('settings').onclick=()=>$('settingsDialog').showModal();for(const button of document.querySelectorAll('[data-close]'))button.onclick=()=>$(button.dataset.close).close();
$('refreshPrinters').onclick=guarded(()=>command('printers'));$('archive').onclick=guarded(()=>command('archive'));$('openArchive').onclick=guarded(()=>command('openArchive'));
$('logout').onclick=guarded(async()=>{await request('/api/auth/logout',{});forgetCache();location.assign('/login');});
addEventListener('pagehide',()=>{if(browserLease?.lease)navigator.sendBeacon('/api/browser/presence/release',new Blob([JSON.stringify({client:pageClient,lease:browserLease.lease})],{type:'application/json'}));});
addEventListener('pageshow',event=>{if(event.persisted)connectLocal();});
controls();
try{const config=await api('config');if(/^[a-f0-9]{64}$/.test(config.cacheScope||'')){cacheKey='snowbrick-catalog:'+config.cacheScope;const saved=JSON.parse(sessionStorage.getItem(cacheKey)||'null');if(saved?.catalog?.items&&Date.now()-saved.at<POLL){catalog=saved.catalog;catalogAt=saved.at;items=catalog.items;render();}}}catch(error){notice(error.message,true);}
await refresh().catch(error=>notice(error.message,true));connectLocal();setInterval(renewActivity,10000);
setInterval(()=>{if(!busy)refresh({catalogNow:true}).catch(error=>notice(error.message,true));},POLL);
setInterval(()=>{if(!busy&&localClient)refresh().catch(()=>{});},15000);
