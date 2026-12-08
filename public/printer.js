import {day,stamp,title,filterItems,matchesOrderNumber,articleCounts,orderedGroups,printedGroups,skuColors,orderColors} from '/printer-model.js';
import {workflowTabs,workflowStatus,chronological} from '/order-workflow.js';
const $=id=>document.getElementById(id);
const printerIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6 9V3h12v6M6 17H3V9h18v8h-3M6 14h12v7H6z"/><path d="M17 11h2"/></svg>';
const copyIcon='<svg viewBox="0 0 20 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M5 6V2h12v16h-3M2 6h12v16H2z"/></svg>';
let snapshot=null,devices=[],device='',carrier='all',status='new',query='',selected=new Set(),skuFilter=null,selection=false,range={from:Math.floor(Date.now()/1000)-172800,to:253402289999},busy=false,plan=null,hydratedDevice='',routesDraft=[];
let visible=[],deliveryItems=[],allPeriod=[],cloud=null,cloudAt=0,cloudFrom=null,verified=false;
let archiveMode=false;
let archiveCatalog=[],archiveLoaded=false,archiveLoading=false,archiveHistory={printed:{},uncertain:{}};
let localClient=null,browserLease=null,connectingLocal=false;
const pageClient=crypto.randomUUID().replaceAll('-','');
function activityStatus(text){$('browserActivityText').textContent=text;const active=browserLease?.active===true;$('activateHere').disabled=connectingLocal||active;$('activateHere').textContent=active?'Этот компьютер активен':'Печатать на этом компьютере';}
async function connectLocal(){
  if(connectingLocal)return;connectingLocal=true;activityStatus('Подключаем модуль этого компьютера…');
  try{
    const response=await fetch('http://127.0.0.1:38971/identity',{targetAddressSpace:'loopback',signal:AbortSignal.timeout(30000),cache:'no-store'});
    if(!response.ok)throw Error('Нет ответа местного модуля');
    const identity=await response.json();if(!/^[a-f0-9]{32}$/.test(identity.client||''))throw Error('Обновите модуль Windows');
    localClient=identity.client;
    browserLease=await api('presence/acquire',{client:pageClient,localClient});device=browserLease.device;
    localStorage.setItem('snowbrick-device',device);await refresh(true);
    activityStatus('Печать разрешена только на этом компьютере, пока открыт кабинет.');
  }catch{browserLease=null;device='';activityStatus('Запустите обновлённый модуль на этом ПК и разрешите сайту локальный доступ. Другие компьютеры не выбираются автоматически.');}
  finally{connectingLocal=false;activityStatus($('browserActivityText').textContent);renderDisabled();}
}
async function renewActivity(){
  if(!browserLease?.lease)return;
  try{const state=await api('presence/renew',{client:pageClient,lease:browserLease.lease});browserLease={...browserLease,...state};
    activityStatus(state.active?'Печать разрешена на этом компьютере, пока открыт кабинет.':'Печать передана другому кабинету. Для возврата нажмите кнопку справа.');
  }catch{browserLease.active=false;activityStatus('Нет подтверждения от сайта. Печать приостановлена.');}
  renderDisabled();
}
addEventListener('pagehide',()=>{if(browserLease?.lease)navigator.sendBeacon('/api/browser/presence/release',new Blob([JSON.stringify({client:pageClient,lease:browserLease.lease})],{type:'application/json'}));});
addEventListener('pageshow',event=>{if(event.persisted)connectLocal();});
const online=()=>devices.find(v=>v.id===device)?.online===true;
function node(tag,text,cls){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;}
function notice(text,error=false){$('notice').textContent=text;$('notice').classList.toggle('error',error);$('settingsNotice').textContent=text;$('settingsNotice').classList.toggle('error',error);}
async function api(path,body){const r=await fetch('/api/browser/'+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-Print-Page':pageClient,'X-Print-Lease':browserLease?.lease||''}:{},body:body?JSON.stringify(body):undefined});if(r.status===401){location.assign('/login');throw Error('Войдите на сайт');}const d=await r.json();if(!r.ok)throw Error(d.error||'Не удалось выполнить действие');return d;}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function command(action,args={}){
  if(busy)throw Error('Дождитесь завершения текущего действия');
  if(['plan','print','auto'].includes(action)&&!browserLease?.active)throw Error('Сначала подключите печать на этом компьютере');
  if(!online())throw Error('Выберите подключённый компьютер печати');
  busy=true;renderDisabled();notice(action==='plan'?'Проверяем этикетки и принтеры…':action==='print'?'Готовим и проверяем все этикетки. Затем отправляем на принтер…':'Выполняем действие на выбранном компьютере…');
  try{
    const {id}=await api('command',{device,action,args,requestId:crypto.randomUUID().replaceAll('-','')});
    for(let i=0;i<600;i++){
      await sleep(1500);const value=await api('command/'+id);
      if(value.status==='done'){notice(value.result?.message||'Действие выполнено');return value.result;}
      if(value.status==='failed')throw Error(value.result?.message||'Действие не подтверждено. Проверьте журнал.');
      if(value.status==='expired')throw Error('Запрос истёк без выполнения. Проверьте связь с компьютером.');
    }
    throw Error('Результат не получен. Проверьте журнал и очередь Windows. Не повторяйте печать до проверки.');
  }finally{busy=false;await refresh().catch(()=>{});renderDisabled();}
}
function action(fn){return async event=>{try{await fn(event);}catch(e){notice(e.message,true);}};}
function currentPeriod(){return range||{from:stamp($('historyStart').value),to:253402289999};}
function paint(el,colors){el.style.background=colors?.[0]||'#e4e8ef';el.style.color=colors?.[1]||'#111936';el.classList.toggle('multicolor',!!colors?.[0]?.startsWith('linear-gradient('));}
function serviceBatch(service){return visible.filter(v=>v.deliveryService===service);}
function renderDisabled(){
  const available=online()&&verified&&!snapshot?.busy;const printAvailable=available&&browserLease?.active===true;
  for(const id of ['autoPrint','printInterval','printSelected','saveRoutes','archive','openArchive','startup','refreshPrinters'])$(id).disabled=busy||!available||(id==='printSelected'&&(!browserLease?.active||!visible.some(v=>selected.has(String(v.id)))));
  $('autoPrint').disabled=busy||!available||!browserLease?.active;
  $('refreshArticles').disabled=busy;$('refresh').disabled=busy;$('applyStart').disabled=busy;
  const unavailable=device==='browser'?(busy?'Подготовка PDF…':''):!online()?'Компьютер печати не на связи':busy||snapshot?.busy?'На компьютере выполняется другое действие':!verified?'Проверяем связь и историю печати':'';
  for(const [id,items] of [['printCurrent',visible],['printAll',visible],['printAllCdek',serviceBatch('cdek')],['printAllYandex',serviceBatch('yandex')]]){
    const ready=items.filter(v=>v.hasLabel&&v.skus.length).length,reason=(!browserLease?.active?'Кабинет не управляет печатью':unavailable)||(!ready?'В текущем списке нет готовых этикеток':'');
    $(id).disabled=!!reason;$(id).title=reason||`Печатать готовые этикетки с текущими фильтрами: ${ready}`;
  }
  for(const b of document.querySelectorAll('.printicon,.archive-group-print'))b.disabled=busy||!printAvailable||b.dataset.unready==='true';
}
let loadingCount=0;
async function refresh(force=false){
  const show=force||!snapshot;
  if(show){loadingCount++;$('ordersLoading').hidden=false;$('orders').setAttribute('aria-busy','true');}
  try{return await refreshData(force);}
  finally{if(show){loadingCount--;$('ordersLoading').hidden=loadingCount===0;$('orders').setAttribute('aria-busy',String(loadingCount>0));}}
}
async function refreshData(force=false){
  verified=false;renderDisabled();
  const data=await api('devices');devices=data.devices;
  device=localClient?(devices.find(v=>v.online&&v.id.endsWith(':'+localClient))?.id||''):'';
  const selector=$('device');selector.replaceChildren();
  const localDevices=devices.filter(v=>localClient&&v.id.endsWith(':'+localClient));
  if(!localDevices.length){const empty=node('option','Подключите модуль на этом компьютере');empty.value='';selector.append(empty);}
  for(const v of localDevices){const o=node('option',v.name+(v.online?' · этот компьютер':' · не на связи'));o.value=v.id;selector.append(o);}selector.value=device;
  let local=null;
  if(online())try{local=await api('snapshot?device='+encodeURIComponent(device));}catch{devices=devices.map(v=>v.id===device?{...v,online:false}:v);}
  const computer=devices.find(v=>v.id===device);
  $('onboarding').hidden=!!local;$('install').hidden=false;
  $('deviceState').textContent=device==='browser'?'Принтер выбирается в окне печати PDF':local?`Подключено принтеров: ${local.printers.length}`:'Компьютер печати не на связи';
  $('onboardingTitle').textContent=computer?'Запустите модуль на компьютере печати':'Подключите компьютер с принтерами';
  $('onboardingText').textContent=computer?`Нет связи с компьютером «${computer.name}». Запустите уже установленный модуль на нём. Повторно вводить ключи amoCRM не требуется.`:'amoCRM уже подключена на сервере: ключи и IP вводить не нужно. Для принтеров нового компьютера один раз установите модуль Windows и подтвердите этот компьютер.';
  if(local&&hydratedDevice!==device){
    const date=local.historyStart?.split('.').reverse().join('-');if(/^\d{4}-\d{2}-\d{2}$/.test(date||''))$('historyStart').value=date;
    hydratedDevice=device;skuFilter=null;selected.clear();
  }
  const from=currentPeriod().from;
  if(force||!cloud||cloudFrom!==from||Date.now()-cloudAt>60000){
    cloud=await api('catalog?from='+Math.floor(from));cloudAt=Date.now();cloudFrom=from;
  }
  const history=await api('history');verified=true;
  $('crmState').textContent='amoCRM подключена на сервере';
  const items=new Map((cloud?.items||[]).map(v=>[String(v.id),v]));
  for(const v of local?.items||[]){
    const fresh=items.get(String(v.id));if(!fresh)continue;
    const uncertain=v.statusText==='Печать не подтверждена',sameData=JSON.stringify(v.skus)===JSON.stringify(fresh.skus)&&v.hasLabel===fresh.hasLabel;
    items.set(String(v.id),{...v,...fresh,colors:JSON.stringify(v.skus)===JSON.stringify(fresh.skus)?v.colors:fresh.colors,
      confirmed:fresh.shipped|| (uncertain?false:fresh.confirmed||v.confirmed),canPrint:fresh.canPrint&&!uncertain&&(!sameData||v.canPrint),
      printError:!fresh.confirmed&&sameData&&(v.printError||uncertain||(fresh.hasLabel&&v.canPrint===false)),statusText:uncertain?v.statusText:fresh.statusText,reasons:sameData?[...new Set([...fresh.reasons,...v.reasons])]:fresh.reasons});
  }
  for(const [id,v] of items){
    const uncertain=v.statusText==='Печать не подтверждена';
    if(history.printed[id]&&(!uncertain||['crm-shipped','browser-confirmed','owner-date-archive','owner-marked'].includes(history.printed[id].status))){v.confirmed=true;v.statusText=history.printed[id].status==='owner-marked'?'Отмечено владельцем как напечатанное':'Передано драйверу';}
    else if(history.uncertain[id]&&!history.printed[id]){v.confirmed=false;v.canPrint=false;v.statusText='Печать не подтверждена';}
  }
  const journal=[...(local?.journal||[])],known=new Set(journal.map(v=>[v.id,v.at,v.printer||''].join('|')));
  for(const v of history.events||[])if(!known.has([v.id,v.at,v.printer||''].join('|')))journal.push(v);
  journal.sort((a,b)=>(b.at||0)-(a.at||0));
  snapshot={printers:[],printer:'',articles:[],routes:{enabled:false,routes:[]},startup:false,autoPrint:false,...local,
    items:[...items.values()],journal,connection:local?.connection||'amoCRM и общая история · сервер',archive:local?.archive||'Архив PDF доступен на компьютере печати'};
  $('connection').textContent=snapshot.connection;$('autoPrint').checked=snapshot.autoPrint;if(document.activeElement!==$('printInterval'))$('printInterval').value=String(snapshot.printInterval||300);
  $('archiveStatus').textContent=snapshot.archive;$('startup').checked=snapshot.startup;
  if(!$('settingsDialog').open)fillSettings();
  render();renderDisabled();
  if($('printedArchiveDialog').open&&archiveLoaded)renderPrintedArchive(history);
}

function render(){
  if(!snapshot)return;
  allPeriod=filterItems(snapshot.items,{...currentPeriod(),query});deliveryItems=allPeriod;
  for(const b of $('statuses').querySelectorAll('button')){
    const key=b.dataset.status;b.classList.toggle('active',status===key);b.setAttribute('aria-pressed',String(status===key));
    b.querySelector('span').textContent=`(${allPeriod.filter(v=>workflowStatus(v)===key).length})`;
  }
  visible=chronological(allPeriod.filter(v=>workflowStatus(v)===status));
  const orders=$('orders');orders.replaceChildren();
  if(!visible.length)orders.append(node('div','Заявок по выбранным условиям нет.','empty'));
  let previous='',grid;
  for(const item of visible){
    const date=day(item.createdAt);
    if(date!==previous){orders.append(node('h3',date.split('-').reverse().join('.'),'daytitle'));grid=node('div',undefined,'ordergrid');orders.append(grid);previous=date;}
    grid.append(orderCard(item));
  }
  renderDisabled();
}
function orderCard(item,archived=false){
      const card=node('article',undefined,'order '+item.deliveryService+(!archived&&selected.has(String(item.id))?' selected':'')+(!archived&&carrier==='all'&&!item.confirmed?' unprinted-overview':''));paint(card,orderColors(item));
      const logo=node('div',undefined,'delivery-logo '+item.deliveryService);logo.setAttribute('aria-label',item.deliveryService==='yandex'?'Яндекс Доставка':'СДЭК');logo.innerHTML=item.deliveryService==='yandex'?'<b class="ya-symbol">Я</b><span>ндекс<br><small>Доставка</small></span>':item.deliveryService==='cdek'?'<b class="cdek-symbol">CDEK</b>':'';card.append(logo);
      card.title=title(item);const digits=String(item.orderNumber||item.id).replace(/\D/g,'').slice(-4);
      const heading=node('div',undefined,'cardheading');
      const print=node('button',undefined,'printicon');print.innerHTML=printerIcon;print.title='Печатать одну этикетку';print.setAttribute('aria-label','Печатать этикетку '+title(item));print.disabled=!item.hasLabel||busy;print.dataset.unready=String(!item.hasLabel);print.onclick=action(async e=>{e.stopPropagation();await preparePrint([item],'selected',title(item));});
      const check=node('input');check.type='checkbox';check.className='order-check';check.setAttribute('aria-label','Выбрать заявку '+(item.orderNumber||item.id));check.checked=selected.has(String(item.id));check.disabled=busy;
      check.onchange=()=>{const id=String(item.id);check.checked?selected.add(id):selected.delete(id);render();};
      heading.append(node('div',digits,'digits'),print);card.append(heading);
      const created=node('time',undefined,'created');
      const date=item.createdAt>0?new Date(item.createdAt*1000):null;
      created.append(node('span','Создано'),node('strong',date?date.toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}).replace(',', ''):'Дата не указана'));
      if(Number.isFinite(item.createdAt)&&item.createdAt>0)created.dateTime=new Date(item.createdAt*1000).toISOString();
      created.title='Дата и время появления заявки';card.append(created);
      const number=node('div',undefined,'number'),copyNumber=node('button',undefined,'copy');copyNumber.innerHTML=copyIcon;copyNumber.title='Скопировать номер заказа';copyNumber.setAttribute('aria-label','Скопировать номер заказа '+(item.orderNumber||item.id));
      copyNumber.onclick=action(async e=>{e.stopPropagation();await navigator.clipboard.writeText(String(item.orderNumber||item.id));notice('Номер заказа скопирован.');});
      number.append(node('span',title(item)),copyNumber);card.append(number);
      const tracking=node('div',undefined,'number tracking');tracking.append(node('span',(item.deliveryService==='yandex'?'Яндекс: ':'СДЭК: ')+(item.trackingNumber||'Номер ещё не присвоен')));
      if(item.trackingNumber){const copy=node('button',undefined,'copy');copy.innerHTML=copyIcon;copy.setAttribute('aria-label','Скопировать номер доставки');copy.onclick=action(async()=>{await navigator.clipboard.writeText(item.trackingNumber);notice('Номер доставки скопирован.');});tracking.append(copy);}card.append(tracking);
      if(!item.hasLabel&&!item.confirmed){const waiting=node('div',undefined,'label-waiting');const spinner=node('span',undefined,'loading-spinner');spinner.setAttribute('aria-hidden','true');waiting.append(spinner,document.createTextNode('Ожидаем этикетку…'));card.append(waiting);}
      if(item.stageName&&!/^документы на печать$/i.test(item.stageName.trim()))card.append(node('div',item.stageName,'crm-stage'));
      if(item.pickupAt)card.append(node('div','В ПВЗ с '+new Date(item.pickupAt*1000).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'}),'crm-stage'));
      if(item.pickupDateUnavailable||item.deliveryStage==='pickup'&&!item.pickupAt)card.append(node('div','Дата прибытия в ПВЗ не получена из amoCRM','crm-stage'));
      if(workflowStatus(item)==='errors')card.append(node('div',item.reasons?.join(' ')||item.statusText||'Печать не выполнена. Откройте причину.','print-error-summary'));
      const sku=node('div',undefined,'skuline');sku.append(node('span',item.skus.join('; ')||'Без артикула'));
      card.append(sku);
      const buttons=node('div',undefined,'cardactions');
      if(item.confirmed){buttons.classList.add('printed');const mark=node('span','✓','statusmark ok');mark.title=item.statusText;buttons.append(mark,node('span','Напечатано','printed-label'));}
      else{const mark=node('span',/не.*подтвержден|нет подтверждения/i.test(item.statusText)?'Не подтверждено':'Не напечатано','statusmark pending');mark.title=item.statusText;const row=node('div',undefined,'print-status-row');row.append(mark);card.append(row);}
      const reason=node('button','?','reason-icon');reason.onclick=e=>{e.stopPropagation();$('reasons').replaceChildren(node('h3',title(item)),...item.reasons.map(t=>node('p',t)));$('reasonDialog').showModal();};reason.setAttribute('aria-label','Причина отсутствия печати');if(!item.confirmed){card.querySelector('.print-status-row').append(reason);const mark=node('button','✓ Напечатано','mark-printed');mark.title='Уже распечатали отдельно — перенести в архив';mark.disabled=busy;
        mark.onclick=action(async e=>{e.stopPropagation();mark.disabled=true;try{const r=await fetch('/api/printing/mark-printed',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:item.id})});if(!r.ok)throw Error('Не удалось сохранить отметку. Повторите после восстановления связи.');await refresh(true);notice('Заявка отмечена как напечатанная и перенесена в архив.');}finally{mark.disabled=false;}});buttons.append(mark);}if(item.hasLabel){const pdf=node('a','PDF');pdf.href='/api/browser/label/'+item.id;pdf.download='label-'+item.id+'.pdf';pdf.onclick=e=>e.stopPropagation();buttons.append(pdf);}
      card.append(buttons);

  return card;
}

function renderPrintedArchive(history=archiveHistory){
  archiveHistory=history;
  if(!archiveLoaded)return;
  const combined=new Map(archiveCatalog.map(v=>[String(v.id),v]));
  for(const item of snapshot?.items||[])combined.set(String(item.id),item);
  const query=$('printedArchiveSearch').value.trim().toLowerCase();
  const items=[...combined.values()].map(item=>{
    const id=String(item.id),uncertain=!history.printed?.[id]&&(item.statusText==='Печать не подтверждена'||!!history.uncertain?.[id]);
    return {...item,confirmed:!uncertain&&!!(item.confirmed||history.printed?.[id]),canPrint:item.canPrint&&!uncertain};
  }).filter(item=>!query||[item.orderNumber,item.id,...item.skus].some(value=>String(value||'').toLowerCase().includes(query))||(/^[\d\s-]+$/.test(query)&&matchesOrderNumber(item,query)));
  const groups=printedGroups(items),orders=$('printedArchiveOrders');orders.replaceChildren();
  $('printedArchiveSummary').textContent=`Напечатанных заявок: ${groups.reduce((n,g)=>n+g.items.length,0)} · Групп артикулов: ${groups.length}. Повторная печать требует подтверждения.`;
  if(!groups.length)orders.append(node('div','Напечатанных заявок по выбранным условиям нет.','empty'));
  for(const group of groups){
    const heading=node('div',undefined,'archive-group-heading');paint(heading,skuColors(group.skus));
    heading.append(node('h3',`${group.skus.join('; ')||'Без артикула'} · ${group.items.length}`));
    const print=node('button','Печатать группу','archive-group-print');print.dataset.unready=String(!group.items.some(v=>v.canPrint));
    print.onclick=action(()=>preparePrint(group.items,'article','Архив · '+(group.skus.join('; ')||'Без артикула')));heading.append(print);orders.append(heading);
    const grid=node('div',undefined,'ordergrid');for(const item of group.items)grid.append(orderCard(item,true));orders.append(grid);
  }
  renderDisabled();
}

async function openPrintedArchive(){
  archiveMode=!archiveMode;status=archiveMode?'printed':'pending';
  range=archiveMode?{from:0,to:253402289999}:null;skuFilter=null;selected.clear();
  document.querySelector('h1').textContent=archiveMode?'Архив':'Заказы';
  $('openPrintedArchive').textContent=archiveMode?'Вернуться к заявкам':'Архив';
  $('statuses').hidden=archiveMode;
  await refresh(true);
}
async function preparePrint(items,mode,context){
  const ready=orderedGroups(items);
  if(!ready.length)throw Error('Готовых этикеток нет. Проверьте причины на карточках.');
  const result=await command('plan',{ids:ready.map(v=>v.id),mode});
  const sent=await command('print',{plan:result.plan});
  notice(`Отправлено этикеток: ${sent.submitted}.`+(sent.skipped?` Пропущено с ошибкой подготовки: ${sent.skipped}. Откройте «Причина» на карточках.`:'')+(sent.failed?' Партия остановлена. Проверьте причину; автоматического повтора нет.':''),sent.failed);
  selected.clear();render();
}
function fillSettings(){
  if(!snapshot)return;
  const browserMode=false;$('settingsDialog').classList.toggle('browser-mode',browserMode);$('browserPrinterControls').hidden=!browserMode;$('modulePrinterControls').hidden=browserMode;$('useBrowserPrinting').hidden=true;
  $('browserSettingsPrint').disabled=busy||!verified||!visible.some(v=>v.canPrint);
  $('printerSource').textContent=online()?`Принтеры компьютера «${devices.find(v=>v.id===device)?.name}»: ${snapshot.printers.length}. Подключение amoCRM уже настроено на сервере.`:'Компьютер печати не на связи. Список принтеров появится после запуска его модуля.';
  routesDraft=structuredClone(snapshot.routes.slots||snapshot.routes.routes||[]);while(routesDraft.length<4)routesDraft.push({printer:'',skus:[]});
  const select=$('defaultPrinter');select.replaceChildren();for(const name of snapshot.printers){const o=node('option',name);o.value=name;select.append(o);}select.value=snapshot.printer;
  for(const service of ['yandex','cdek']){
    const value=snapshot.routes.deliveryPrinters?.[service]||[];
    for(const printer of (Array.isArray(value)?value:[value])){
      let row=routesDraft.find(row=>row.printer===printer);
      if(!row){row={printer,skus:[]};routesDraft.push(row);}
      row.services=[...new Set([...(row.services||[]),service])];
    }
  }
  drawRoutes();renderJournal();
}
function drawRoutes(){
  $('routes').replaceChildren();const skus=[...new Set([...snapshot.articles,...snapshot.items.flatMap(v=>v.skus),...routesDraft.flatMap(v=>v.skus)])].sort();
  routesDraft.forEach((slot,index)=>{
    const row=node('div',undefined,'route'),left=node('div');left.append(node('h3',`Принтер ${index+1}`));const select=node('select');select.setAttribute('aria-label',`Принтер ${index+1}`);
    const empty=node('option','Не выбран');empty.value='';select.append(empty);
    for(const name of snapshot.printers){const o=node('option',name);o.value=name;o.disabled=routesDraft.some((v,i)=>i!==index&&v.printer===name);select.append(o);}select.value=slot.printer;
    select.onchange=()=>{slot.printer=select.value;if(!slot.printer)slot.skus=[];drawRoutes();};left.append(select);
    for(const [service,text] of [['yandex','Яндекс доставка'],['cdek','СДЭК доставка']]){const label=node('label');const check=node('input');check.type='checkbox';check.checked=(slot.services||[]).includes(service);check.onchange=()=>{slot.services=check.checked?[...(slot.services||[]),service]:(slot.services||[]).filter(v=>v!==service);};label.append(check,document.createTextNode(text));left.append(label);}
    const all=node('button','Выбрать все артикулы');all.disabled=!slot.printer;all.onclick=()=>{slot.skus=[...skus];drawRoutes();};left.append(all);
    const clear=node('button','Очистить');clear.onclick=()=>{slot.printer='';slot.skus=[];slot.services=[];drawRoutes();};left.append(clear);row.append(left);
    const chips=node('div',undefined,'routechips');for(const sku of skus){const label=node('label');const check=node('input');check.type='checkbox';check.checked=slot.skus.includes(sku);check.disabled=!slot.printer;check.onchange=()=>{slot.skus=check.checked?[...slot.skus,sku]:slot.skus.filter(s=>s!==sku);drawRoutes();};label.append(check,document.createTextNode(' '+sku));chips.append(label);}row.append(chips);$('routes').append(row);
  });
  $('routingStatus').textContent=snapshot.routes.error|| (snapshot.routes.enabled?'Назначения включены. Нераспределённые артикулы не печатаются.':'Для доставки без отдельного принтера действуют настройки по артикулам; до первой настройки — 4BARCODE 3B-T361U.');
}
function renderJournal(){
  if(!snapshot)return;const q=$('journalSearch').value.trim().toLowerCase();const entries=snapshot.journal.filter(v=>!q||[v.orderNumber,v.id,...(v.skus||[])].some(s=>String(s||'').toLowerCase().includes(q)));
  $('journalSummary').textContent=`Отправлено этикеток: ${entries.filter(v=>v.status==='submitted').length}`;
  const table=node('table'),head=node('thead'),hr=node('tr');for(const name of ['Время МСК','Заявка','Артикулы','Принтер','Режим','Результат'])hr.append(node('th',name));head.append(hr);table.append(head);const body=node('tbody');let previous='';
  for(const v of entries){const d=v.at?day(v.at):'unknown';if(d!==previous){const tr=node('tr',undefined,'journalday'),td=node('td',(d==='unknown'?'Дата не сохранена':d.split('-').reverse().join('.')));td.colSpan=6;tr.append(td);body.append(tr);previous=d;}const tr=node('tr',undefined,v.status==='submitted'?'':'uncertain');for(const value of [v.at?new Date(v.at*1000).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow'}):'—',title(v),(v.skus||[]).join('; '),v.printer||'Не записан',v.mode==='manual'?'Ручная':'Авто',v.status==='submitted'?'Передано драйверу':'Нет подтверждения'])tr.append(node('td',value));body.append(tr);}table.append(body);$('journal').replaceChildren(table);
}
const today=day(Date.now()/1000);$('from').value=day(Date.now()/1000-172800);$('to').value=today;$('fromTime').value=new Date(Date.now()-172800000).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});
for(const b of $('carriers').querySelectorAll('button'))b.onclick=()=>{carrier=b.dataset.carrier;skuFilter=null;selected.clear();render();};
for(const [key,label] of workflowTabs){const b=node('button');b.dataset.status=key;b.append(document.createTextNode(label+' '),node('span'));b.onclick=action(async()=>{status=key;archiveMode=false;render();await refresh(true);});$('statuses').append(b);}
$('history').onclick=()=>{carrier='all';skuFilter=null;render();};
$('selection').onclick=()=>{selection=!selection;render();};$('selectAll').onclick=()=>{for(const v of visible)selected.add(String(v.id));render();};$('clearSelection').onclick=()=>{selected.clear();render();};
$('resetArticles').onclick=()=>{skuFilter=null;render();};
$('period').onclick=action(async()=>{const from=stamp($('from').value,$('fromTime').value),to=stamp($('to').value,$('toTime').value)+59;if(!Number.isFinite(from)||!Number.isFinite(to)||from>to)throw Error('Проверьте даты и время периода');range={from,to};render();if(from<stamp($('historyStart').value)&&online())await command('refresh',{from});await refresh(true);});
$('today').onclick=()=>{const d=day(Date.now()/1000);$('from').value=d;$('to').value=d;$('fromTime').value='00:00';$('toTime').value='23:59';range={from:stamp(d),to:stamp(d,'23:59')+59};render();};
$('twoHours').onclick=()=>{const now=Date.now()/1000;range={from:now-7200,to:now};render();};
$('applyStart').onclick=action(async()=>{if(!$('historyStart').value)throw Error('Выберите дату начала');range=null;skuFilter=null;selected.clear();if(online())await command('refresh',{historyStart:$('historyStart').value.split('-').reverse().join('.')});await refresh(true);});
$('historyStart').onchange=$('applyStart').onclick;
function searchOrders(){query=$('search').value.trim();skuFilter=null;render();}
$('search').oninput=searchOrders;
$('searchForm').onsubmit=e=>{e.preventDefault();searchOrders();};$('resetSearch').onclick=()=>{query='';$('search').value='';render();};
$('device').onchange=action(connectLocal);
$('refresh').onclick=action(async()=>{if(online())await command('refresh');await refresh(true);});$('refreshArticles').onclick=action(async()=>{if(online())await command('articles');await refresh(true);});
$('openPrintedArchive').onclick=action(openPrintedArchive);$('refreshPrintedArchive').onclick=action(openPrintedArchive);
$('printedArchiveSearch').oninput=()=>renderPrintedArchive();
$('printCurrent').onclick=action(()=>preparePrint(visible,'selected','Текущая вкладка'));
$('printAll').onclick=action(()=>preparePrint(visible,carrier==='all'?'selected':'carrier',`${carrier==='all'?'Все доставки':carrier==='yandex'?'Яндекс доставка':'СДЭК доставка'} · текущий список заявок`));
$('printAllCdek').onclick=action(()=>preparePrint(serviceBatch('cdek'),'carrier','СДЭК доставка · текущие фильтры'));
$('printAllYandex').onclick=action(()=>preparePrint(serviceBatch('yandex'),'carrier','Яндекс доставка · текущие фильтры'));
$('printSelected').onclick=action(()=>preparePrint(visible.filter(v=>selected.has(String(v.id))),'selected','Выбранные заявки'));
$('confirmPrint').onclick=action(async()=>{const token=plan;plan=null;$('confirmDialog').close();if(!token)return;if(token.browserIds){await prepareBrowserPdf(token.browserIds);return;}const result=await command('print',{plan:token});notice(`Отправлено этикеток: ${result.submitted}.`+(result.failed?' Партия остановлена. Проверьте очередь и журнал, автоматического повтора нет.':''),result.failed);selected.clear();render();});
$('printInterval').onchange=action(()=>command('interval',{seconds:Number($('printInterval').value)}));
$('autoPrint').onchange=action(async()=>{const enabled=$('autoPrint').checked;$('autoPrint').checked=!!snapshot?.autoPrint;if(!confirm(`${enabled?'Включить':'Выключить'} автоматическую печать на компьютере «${devices.find(v=>v.id===device)?.name}»?${enabled?' Будут печататься только заявки, созданные после этого включения. Прежние заявки автоматически не печатаются.':''}`))return;await command('auto',{enabled});});
$('useBrowserPrinting').onclick=action(async()=>{device='browser';localStorage.setItem('snowbrick-device',device);await refresh();fillSettings();});
$('browserSettingsPrint').onclick=action(async()=>{$('settingsDialog').close();await preparePrint(visible,'all','Печать на этом компьютере');});
$('settings').onclick=()=>{fillSettings();$('settingsDialog').showModal();};
for(const b of document.querySelectorAll('[data-close]'))b.onclick=()=>$(b.dataset.close).close();
for(const b of $('settingsTabs').querySelectorAll('button'))b.onclick=()=>{for(const s of document.querySelectorAll('.settingspage'))s.hidden=s.id!==b.dataset.page;for(const x of $('settingsTabs').querySelectorAll('button'))x.classList.toggle('active',x===b);if(b.dataset.page==='journalPage')renderJournal();};
$('saveRoutes').onclick=action(()=>command('settings',{printer:$('defaultPrinter').value,routes:{enabled:snapshot.routes.enabled||routesDraft.some(v=>v.skus.length),slots:routesDraft,deliveryPrinters:Object.fromEntries(['yandex','cdek'].map(service=>[service,routesDraft.filter(row=>row.printer&&(row.services||[]).includes(service)).map(row=>row.printer)]).filter(([,values])=>values.length))}}));
$('refreshPrinters').onclick=action(async()=>{await command('printers');fillSettings();});
$('startup').onchange=action(()=>command('startup',{enabled:$('startup').checked}));$('archive').onclick=action(()=>command('archive'));$('openArchive').onclick=action(()=>command('openArchive'));
$('journalSearch').oninput=renderJournal;$('refreshJournal').onclick=action(async()=>{await refresh(true);renderJournal();});
$('logout').onclick=action(async()=>{await fetch('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});location.assign('/login');});
$('activateHere').onclick=action(connectLocal);
const applyCardScale=value=>{$('orders').dataset.cardScale=['4','6','8'].includes(value)?value:'6';$('cardScale').value=$('orders').dataset.cardScale;};applyCardScale('6');$('cardScale').onchange=()=>applyCardScale($('cardScale').value);
await refresh().catch(e=>notice(e.message,true));connectLocal();setInterval(renewActivity,10000);setInterval(()=>{if(!busy)refresh().catch(()=>notice('Нет связи с сайтом. Показаны сохранённые карточки.',true));},60000);

async function prepareBrowserPdf(ids){
  busy=true;renderDisabled();notice('Сервер готовит PDF и проверяет штрихкоды…');
  try{
    const response=await fetch('/api/browser/prepare-pdf',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids})});
    if(!response.ok){const error=await response.json();throw Error(error.error||'Подготовка не выполнена');}
    const token=response.headers.get('X-Print-Confirmation'),url=URL.createObjectURL(await response.blob());
    const result=node('div',undefined,'browser-print-result'),link=node('a','Открыть PDF → выбрать принтер (Ctrl+P)');link.href=url;link.target='_blank';link.rel='noopener';
    const confirm=node('button','Подтвердить успешную печать');confirm.disabled=true;link.onclick=()=>{confirm.disabled=false;};
    confirm.onclick=action(async()=>{await api('confirm-pdf',{token});result.remove();URL.revokeObjectURL(url);await refresh(true);notice('Успешная печать подтверждена. Заявки в архиве.');});
    result.append(link,node('span',' В PDF нажмите Ctrl+P, выберите принтер Windows. Масштаб 100%. Подтвердите после получения этикеток. '),confirm);$('browserPrintResults').replaceChildren(result);$('browserPrintResults').scrollIntoView({behavior:'smooth',block:'center'});
    notice('PDF готов. Нажмите «Открыть PDF → выбрать принтер», затем Ctrl+P. Дополнительный модуль не нужен.');
  }finally{busy=false;renderDisabled();}
}
