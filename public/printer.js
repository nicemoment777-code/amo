import {day,title,matchesOrderNumber,orderColors} from '/printer-model.js';
import {workflowTabs,workflowStatus,chronological} from '/order-workflow.js';
import {automaticCandidates,automaticJobAllowed,resumableAutoJobs} from '/auto-print-model.js';
const $=id=>document.getElementById(id),POLL=180000;
const silentMode=new URLSearchParams(location.search).get('silent')==='1',pageClient=crypto.randomUUID().replaceAll('-','');let autoLease=null;
const printerIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6 9V3h12v6M6 17H3V9h18v8h-3M6 14h12v7H6z"/><path d="M17 11h2"/></svg>';
const copyIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="8" y="3" width="13" height="16" rx="1"/><path d="M16 19v3H3V7h5"/></svg>';
const node=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function saved(key,fallback){try{return JSON.parse(localStorage.getItem(key))??fallback;}catch{return fallback;}}
const save=(key,value)=>localStorage.setItem(key,JSON.stringify(value));
let preferences=saved('snowbrick-browser-auto',{enabled:false,interval:300,from:0,lastAt:0});
if(![300,600,1800,3600].includes(preferences.interval))preferences.interval=300;
if(!Number.isFinite(preferences.from)||preferences.from<=0)preferences.enabled=false;
if(!preferences.generation)preferences.generation=crypto.randomUUID();
let jobs=saved('snowbrick-browser-jobs',[]).filter(job=>/^[a-f0-9]{48}$/.test(job.id)).slice(-20);
let attempted=new Set(saved('snowbrick-browser-attempted',[])),items=[],visible=[],status='new',query='',busy=false,refreshing=null,limit=180;
const remember=()=>{save('snowbrick-browser-auto',preferences);save('snowbrick-browser-jobs',jobs.slice(-20));save('snowbrick-browser-attempted',[...attempted].slice(-10000));};
function notice(text,error=false){$('notice').textContent=text;$('notice').classList.toggle('error',error);}
async function request(path,body){const response=await fetch(path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});if(response.status===401){location.assign('/login');throw Error('Войдите в кабинет');}const value=await response.json();if(!response.ok)throw Error(value.error||'Не удалось выполнить действие');return value;}
const api=(path,body)=>request('/api/browser/'+path,body);
const guarded=fn=>async event=>{try{await fn(event);}catch(error){notice(error.message,true);}};
function controls(){for(const id of ['printCurrent','activateHere'])$(id).disabled=busy||!visible.some(v=>v.hasLabel);$('printInterval').disabled=busy;$('autoPrint').checked=!!preferences.enabled;$('printInterval').value=String(preferences.interval);$('autoState').textContent=silentMode?(preferences.enabled?(autoLease?.active?'Автопечать активна: отправка сразу после готовности PDF.':'Автопечать приостановлена: этот кабинет не управляет принтером.'):'Автопечать выключена'):(preferences.enabled?'Включено: новые партии готовятся автоматически; печать подтвердите в браузере.':'Автоматическая подготовка выключена');}
function render(){
 const all=items.filter(item=>matchesOrderNumber(item,query));
 for(const button of $('statuses').querySelectorAll('button')){const key=button.dataset.status;button.classList.toggle('active',key===status);button.setAttribute('aria-pressed',String(key===status));button.querySelector('span').textContent=`(${all.filter(item=>workflowStatus(item)===key).length})`;}
 visible=chronological(all.filter(item=>workflowStatus(item)===status));$('orders').replaceChildren();let previous='',grid;
 for(const item of visible.slice(0,limit)){const date=item.createdAt>0?day(item.createdAt):'Дата не указана';if(date!==previous){$('orders').append(node('h3',date==='Дата не указана'?date:date.split('-').reverse().join('.'),'daytitle'));grid=node('div',undefined,'ordergrid');$('orders').append(grid);previous=date;}grid.append(card(item));}
 if(!visible.length)$('orders').append(node('div','Заявок по выбранным условиям нет.','empty'));
 if(visible.length>limit){const more=node('button',`Показать ещё · осталось ${visible.length-limit}`,'load-more');more.onclick=()=>{limit+=180;render();};$('orders').append(more);}
 controls();
}
function copyButton(value,label){const button=node('button',undefined,'copy');button.innerHTML=copyIcon;button.setAttribute('aria-label',label);button.onclick=guarded(async()=>{await navigator.clipboard.writeText(String(value));notice('Номер скопирован.');});return button;}
function card(item){
 const el=node('article',undefined,'order '+item.deliveryService+(!item.confirmed&&!item.browserDispatched?' unprinted-overview':''));const colors=orderColors(item);el.style.background=colors[0];el.style.color=colors[1];el.title=title(item);
 const heading=node('div',undefined,'cardheading'),logo=node('div',undefined,'delivery-logo '+item.deliveryService);logo.setAttribute('aria-label',item.deliveryService==='yandex'?'Яндекс Доставка':'СДЭК');logo.innerHTML=item.deliveryService==='yandex'?'<b class="ya-symbol">Я</b><span>ндекс<br><small>Доставка</small></span>':'<b class="cdek-symbol">CDEK</b>';
 const print=node('button',undefined,'printicon');print.innerHTML=printerIcon;print.setAttribute('aria-label','Печатать этикетку '+title(item));print.disabled=busy||!item.hasLabel;print.onclick=guarded(()=>printBatch([item]));heading.append(logo,node('div',String(item.orderNumber||item.id).replace(/\D/g,'').slice(0,4),'digits'),print);el.append(heading);
 const created=node('time','Создано '+(item.createdAt>0?new Date(item.createdAt*1000).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}).replace(',',''):'дата не указана'),'created');el.append(created);
 const number=node('div',undefined,'number');number.append(node('span',title(item)),copyButton(item.orderNumber||item.id,'Скопировать номер заявки'));el.append(number);
 if(item.trackingNumber){const track=node('div',undefined,'number tracking');track.append(node('span',item.trackingNumber),copyButton(item.trackingNumber,'Скопировать трек-номер'));el.append(track);}
 const sku=node('div',undefined,'skuline');sku.append(node('span',item.skus.join('; ')||'Без артикула'));el.append(sku);
 if(!item.hasLabel){const wait=node('div',undefined,'label-wait');wait.append(node('span',undefined,'loading-spinner'),node('span','Ожидаем этикетку'));el.append(wait);}
 if(!item.confirmed){const row=node('div',undefined,'print-status-row'),reason=node('button','?','reason-icon');row.append(node('span',item.browserDispatched?'Передано браузеру':item.printError?'Ошибка':item.reserved?'Печать не подтверждена':'Не напечатано','statusmark pending'));reason.setAttribute('aria-label','Причина отсутствия печати');reason.onclick=()=>{$('reasons').replaceChildren(node('h3',title(item)),...(item.reasons.length?item.reasons:['Этикетка ещё не напечатана.']).map(value=>node('p',value)));$('reasonDialog').showModal();};row.append(reason);el.append(row);}
 const actions=node('div',undefined,'cardactions compact-actions'+(item.confirmed?' printed':'')),mark=node('button',item.confirmed?'✓ Напечатано':'✓ Напечатано','mark-printed');mark.classList.toggle('confirmed',!!item.confirmed);mark.disabled=busy||item.confirmed;mark.title=item.confirmed?'Успешная печать отмечена':'Уже распечатали — отметить напечатанной';mark.onclick=guarded(async()=>{mark.disabled=true;try{await request('/api/printing/mark-printed',{id:item.id});await refresh();notice('Заявка отмечена как напечатанная.');}finally{mark.disabled=!!item.confirmed;}});actions.append(mark);
 if(item.hasLabel){const pdf=node('a','PDF','pdf-link');pdf.href='/api/browser/label/'+item.id;pdf.download='label-'+item.id+'.pdf';pdf.title='Скачать исходную этикетку';actions.append(pdf);}el.append(actions);return el;
}
async function refresh(){if(refreshing)return refreshing;refreshing=(async()=>{$('ordersLoading').hidden=false;$('orders').setAttribute('aria-busy','true');try{const value=await api('catalog?from=0');items=value.items;$('connection').textContent=value.stale?'amoCRM временно недоступна · сохранённые данные':'amoCRM подключена · обновление каждые 3 минуты';render();}catch(error){$('connection').textContent='Нет связи. Показаны последние загруженные заявки.';throw error;}finally{$('ordersLoading').hidden=true;$('orders').setAttribute('aria-busy','false');refreshing=null;}})();return refreshing;}
function renderJobs(){
 $('printJobs').replaceChildren();
 for(const job of jobs.filter(job=>!['confirmed','dismissed','dispatched'].includes(job.status))){
  const block=node('section',undefined,'browser-print-result'),heading=node('strong',job.status==='preparing'?'Подготовка этикеток':job.status==='ready'?`Готово этикеток: ${job.ids?.length||0}`:'Подготовка не завершена');block.append(heading);
  if(job.status==='preparing'){const progress=node('progress');progress.max=(job.total||1)+1;progress.value=job.done||0;progress.setAttribute('aria-label','Подготовка этикеток');block.append(progress,node('span',job.done===job.total?'Проверяем штрихкоды и собираем PDF…':`Загружено ${job.done||0} из ${job.total||0}`));}
  if(job.status==='ready'){
   const open=node('a','Открыть PDF и печатать');open.href='/api/browser/print-jobs/'+job.id+'/pdf';open.target='_blank';open.rel='noopener';open.className='print-pdf-open';open.onclick=()=>{job.opened=true;remember();};
   const download=node('a','Скачать PDF');download.href=open.href+'?download=1';download.download='labels.pdf';
   const done=node('button','✓ Напечатано','green');done.onclick=guarded(async()=>{if(!job.opened){notice('Сначала откройте PDF и распечатайте этикетки.');return;}await api('print-jobs/'+job.id+'/confirm',{});job.status='confirmed';remember();renderJobs();await refresh();notice('Печать подтверждена и сохранена в общей истории.');});
   block.append(open,download,done,node('span','В PDF нажмите Ctrl+P, выберите принтер и масштаб 100%. Подтвердите после получения этикеток.'));
  }
  if(job.errors?.length)block.append(node('p',`Пропущено с ошибкой: ${job.errors.length}. Причины указаны на карточках заявок.`,'error'));
  if(job.status==='failed')block.append(node('p',job.message||'Повторите подготовку вручную.','error'));
  if(['dispatching','unknown'].includes(job.status))block.append(node('p','Отправка браузеру зарезервирована. Проверьте принтер; автоматически повторяться не будет.'));
  if(job.status!=='preparing'){const dismiss=node('button','Закрыть');dismiss.onclick=()=>{job.status='dismissed';remember();renderJobs();};block.append(dismiss);}
  $('printJobs').append(block);
 }
}
async function followJob(job){
 while(true){const value=await api('print-jobs/'+job.id);Object.assign(job,value);remember();renderJobs();if(job.status!=='preparing')break;await sleep(1500);}
 if(job.status==='failed')notice(job.message,true);await refresh();
}
async function acquireAuto(){autoLease=await api('auto/acquire',{client:pageClient});controls();}
async function renewAuto(){if(!autoLease?.lease)return;try{let state=await api('auto/renew',{client:pageClient,lease:autoLease.lease});if(!state.active&&state.recoverable&&preferences.enabled)state=await api('auto/resume',{client:pageClient});autoLease={...autoLease,...state};}catch{autoLease.active=false;}controls();}
async function finishDispatch(job){await api('auto/finish',{client:job.client,token:job.dispatchToken});job.pendingAck=false;job.status='dispatched';delete job.dispatchToken;remember();renderJobs();await refresh();}
let acknowledging=false;
async function retryDispatchAcks(){if(acknowledging)return;acknowledging=true;try{for(const job of jobs.filter(value=>value.pendingAck))try{await finishDispatch(job);}catch{notice('Браузер завершил команду; журнал ожидает связи. Физическая печать повторяться не будет.',true);}}finally{acknowledging=false;}}
async function dispatchJob(job){
 if(!autoLease?.active)throw Error('Активируйте автопечать на этом компьютере.');
 await api('print-jobs/'+job.id+'/manifest');
 const frame=node('iframe',undefined,'silent-frame');frame.title='Автоматическая печать этикеток';
 await new Promise((resolve,reject)=>{
  let reserved=false;const timer=setTimeout(()=>end(Error('Результат отправки неизвестен. Проверьте принтер. Автоматического повтора не будет.')),90000);
  function end(error){clearTimeout(timer);removeEventListener('message',message);frame.remove();if(error){if(reserved){job.status='unknown';remember();renderJobs();}reject(error);}else resolve();}
  async function message(event){
   if(event.origin!==location.origin||event.source!==frame.contentWindow||event.data?.job!==job.id)return;
   try{
    if(event.data.type==='snowbrick-print-ready'&&!reserved){
     if(!automaticJobAllowed(job,preferences))return end(Error('Автопечать выключена или включена заново. Прежняя партия автоматически не отправляется.'));
     reserved=true;const result=await api('auto/dispatch',{client:pageClient,lease:autoLease.lease,job:job.id});job.dispatchToken=result.token;job.client=pageClient;job.status='dispatching';remember();renderJobs();
     if(!automaticJobAllowed(job,preferences))throw Error('Автопечать отменена до отправки. Повтор возможен вручную.');
     frame.contentWindow.postMessage({type:'snowbrick-print-now',job:job.id},location.origin);
    }else if(event.data.type==='snowbrick-afterprint'&&job.dispatchToken){job.pendingAck=true;remember();await finishDispatch(job);end();}
    else if(event.data.type==='snowbrick-print-error')end(Error('Браузер не выполнил команду печати. Проверьте принтер.'));
   }catch(error){end(error);}
  }
  addEventListener('message',message);frame.src='/api/browser/print-jobs/'+job.id+'/print';document.body.append(frame);
 });
}
async function printBatch(values,{automatic=false}={}){
 if(busy)throw Error('Дождитесь подготовки текущей партии');
 const unique=[...new Map(values.map(item=>[String(item.id),item])).values()];if(!unique.length)throw Error('Нет заявок для печати');
 busy=true;render();
 try{if(silentMode&&!automatic)await acquireAuto();const autoGeneration=preferences.generation;for(let start=0;start<unique.length;start+=100){if(automatic&&!automaticJobAllowed({automatic,autoGeneration},preferences))break;const ids=unique.slice(start,start+100).map(item=>item.id);const value=await api('print-jobs',{ids,automatic});const job={id:value.id,automatic,autoGeneration,status:'preparing',total:ids.length,done:0};jobs.push(job);if(automatic)for(const id of ids)attempted.add(String(id));remember();renderJobs();await followJob(job);if(silentMode&&job.status==='ready')await dispatchJob(job);}notice(silentMode?'Команда передана браузеру. Автоматического повтора не будет.':'Подготовка завершена. Откройте PDF и выберите принтер в браузере.');}
 finally{busy=false;render();}
}
async function automatic(){
 if(!preferences.enabled||busy||(silentMode?!autoLease?.active:Date.now()-preferences.lastAt<preferences.interval*1000))return;
 preferences.lastAt=Date.now();remember();
 try{if(!silentMode)await refresh();const ready=automaticCandidates(items,preferences,attempted);if(ready.length)await printBatch(ready,{automatic:true});}
 catch(error){notice('Автоматическая подготовка: '+error.message,true);}
}
for(const [key,label]of workflowTabs){const button=node('button',undefined,key);button.dataset.status=key;button.append(document.createTextNode(label+' '),node('span','(0)'));button.onclick=()=>{status=key;limit=180;render();};$('statuses').append(button);}
$('search').oninput=()=>{query=$('search').value.trim();limit=180;render();};$('searchForm').onsubmit=event=>{event.preventDefault();query=$('search').value.trim();limit=180;render();};$('resetSearch').onclick=()=>{$('search').value='';query='';limit=180;render();};
$('printCurrent').onclick=$('activateHere').onclick=guarded(()=>printBatch(visible));$('refresh').onclick=guarded(refresh);
$('autoPrint').onchange=guarded(async()=>{preferences.enabled=$('autoPrint').checked;if(preferences.enabled){preferences.from=Date.now();preferences.lastAt=Date.now();preferences.generation=crypto.randomUUID();if(silentMode)try{await acquireAuto();}catch(error){preferences.enabled=false;throw error;}}remember();controls();notice(preferences.enabled?(silentMode?'Автопечать включена. После загрузки PDF новые заявки отправляются без диалога через специальный ярлык Edge.':'Автоматическая подготовка включена. Для печати без подтверждения запустите специальный ярлык Edge.'):'Автоматическая печать выключена.');});
$('printInterval').onchange=()=>{preferences.interval=Number($('printInterval').value);remember();controls();};
$('settings').onclick=()=>$('settingsDialog').showModal();for(const button of document.querySelectorAll('[data-close]'))button.onclick=()=>$(button.dataset.close).close();
$('logout').onclick=guarded(async()=>{await request('/api/auth/logout',{});location.assign('/login');});
$('printIntervalField').hidden=silentMode;if(silentMode)$('printModeText').textContent='Печать без диалога через специальный ярлык Edge · сразу после готовности PDF';
addEventListener('pagehide',()=>{if(autoLease?.lease)navigator.sendBeacon('/api/browser/auto/release',new Blob([JSON.stringify({client:pageClient,lease:autoLease.lease})],{type:'application/json'}));});
setInterval(renewAuto,10000);setInterval(retryDispatchAcks,10000);
controls();renderJobs();await refresh().catch(error=>notice(error.message,true));if(silentMode&&preferences.enabled)await acquireAuto().catch(error=>notice(error.message,true));
if(silentMode&&preferences.enabled&&autoLease?.active){
 const restore=resumableAutoJobs(jobs,preferences);if(restore.length){busy=true;render();try{for(const job of restore)try{if(job.status==='preparing')await followJob(job);if(job.status==='ready')await dispatchJob(job);}catch(error){notice(error.message,true);}}finally{busy=false;render();}}
}else for(const job of jobs.filter(job=>job.status==='preparing'))followJob(job).catch(()=>{job.status='failed';job.message='Подготовка прервалась. Проверьте PDF и повторите вручную.';remember();renderJobs();});
for(const job of jobs){if(job.pendingAck)finishDispatch(job).catch(error=>notice(error.message,true));else if(job.status==='dispatching'){job.status='unknown';remember();renderJobs();}}
setInterval(()=>refresh().catch(error=>notice(error.message,true)),POLL);setInterval(automatic,silentMode?1000:10000);
