import {readFile, writeFile, rename, chmod, mkdir, unlink, stat, chown} from 'node:fs/promises';
import {randomBytes, createHash} from 'node:crypto';
import {orderComposition} from './order-composition.mjs';
import {deliveryInfo} from './delivery-service.mjs';
import {deliveryStage} from './order-lifecycle.mjs';

export const callbackPath = '/integrations/amocrm/callback';
const account = 'snegostroy.amocrm.ru';
const fingerprint = value => createHash('sha256').update(value || '').digest('hex');
const networkKind=error=>['TimeoutError','AbortError'].includes(error?.name)||['ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT'].includes(error?.cause?.code)?'timeout':'network';

// Secrets never leave this service. All writes are serialized, including token rotation.
export async function createAmoCrm(file, origin, {fetcher = fetch, now = Date.now, snapshotFolder = new URL('./amocrm-snapshots/',file)} = {}) {
  let stored = {};
  try { stored = JSON.parse(await readFile(file, 'utf8')); await chmod(file, 0o600); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('Не удалось прочитать настройки amoCRM'); }
  // Root maintenance scripts must keep private files usable by the actual service account.
  let inheritedOwner=null;
  if(process.getuid?.()===0){
    try{const owner=await stat(file);if(owner.uid>0)inheritedOwner={uid:owner.uid,gid:owner.gid};}
    catch(error){if(error.code!=='ENOENT')throw new Error('Не удалось определить владельца настроек amoCRM');}
  }
  const adopt=target=>inheritedOwner?chown(target,inheritedOwner.uid,inheritedOwner.gid):Promise.resolve();
  const ownedDirectories=new Map();
  async function snapshotDirectory(name){
    const folder=new URL('./',new URL(name,snapshotFolder));
    if(!inheritedOwner){await mkdir(folder,{recursive:true,mode:0o700});return;}
    const [kind,id]=name.split('/');
    for(const directory of [snapshotFolder,new URL(kind+'/',snapshotFolder),new URL(kind+'/'+id+'/',snapshotFolder)]){
      const key=String(directory);
      if(!ownedDirectories.has(key))ownedDirectories.set(key,(async()=>{await mkdir(directory,{recursive:true,mode:0o700});await adopt(directory);})());
      await ownedDirectories.get(key);
    }
  }
  const redirectUri = origin ? origin + callbackPath : null;
  const pending = new Map();
  const snapshots = new Map();
  function remember(kind,entities) {
    if(!snapshotFolder)return;
    for(const entity of entities){
      if(!Number.isSafeInteger(entity?.id)||entity.id<0)continue;
      const content=JSON.stringify(entity),name=kind+'/'+entity.id+'/'+fingerprint(content)+'.json';
      snapshots.set(name,content);
    }
  }
  async function saveSnapshots() {
    if(!snapshots.size)return;
    // Immutable, private versions preserve every field without expanding the public catalog.
    const batch=[...snapshots];
    try{
      for(let start=0;start<batch.length;start+=20)await Promise.all(batch.slice(start,start+20).map(async([name,content])=>{
        const target=new URL(name,snapshotFolder);await snapshotDirectory(name);
        let existing;try{existing=await readFile(target,'utf8');}catch(error){if(error.code!=='ENOENT')throw error;}
        if(existing!==undefined)await adopt(target);
        if(existing!==content){
          const temp=new URL(target.toString()+'.'+randomBytes(8).toString('hex')+'.tmp');
          try{await writeFile(temp,content,{flag:'wx',mode:0o600});await adopt(temp);await rename(temp,target);}finally{await unlink(temp).catch(error=>{if(error.code!=='ENOENT')throw error;});}
        }
        if(snapshots.get(name)===content)snapshots.delete(name);
      }));
    }catch{throw Object.assign(new Error('Не удалось сохранить снимки заявок amoCRM'),{errorKind:'storage'});}
  }
  let retryAfter = 0;
  let tail = Promise.resolve();
  const serial = work => { const result = tail.then(work); tail = result.catch(() => {}); return result; };
  async function save(value) {
    const temp = new URL(file.toString() + '.tmp');
    await writeFile(temp, JSON.stringify(value), {mode: 0o600});
    await chmod(temp, 0o600);
    await adopt(temp);
    await rename(temp, file);
    stored = value;
  }
  function ready() {
    if (!redirectUri?.startsWith('https://') || !stored.clientId || !stored.clientSecret) throw new Error('Сначала сохраните ID и секретный ключ интеграции');
  }
  async function exchange(grant) {
    ready();
    let data;
    try {
      const response = await fetcher(`https://${account}/oauth2/access_token`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({client_id: stored.clientId, client_secret: stored.clientSecret, redirect_uri: redirectUri, ...grant})
      });
      if (!response.ok) throw new Error();
      data = await response.json();
      if (typeof data.access_token !== 'string' || !data.access_token || typeof data.refresh_token !== 'string' || !data.refresh_token || !Number.isFinite(data.expires_in) || data.expires_in <= 0) throw new Error();
    } catch { throw new Error('amoCRM не выдала токены. Проверьте ключи и повторите авторизацию.'); }
    await save({...stored, accessToken: data.access_token, refreshToken: data.refresh_token, expiresAt: now() + data.expires_in * 1000});
  }
  async function accessToken() {
    if (!stored.refreshToken) throw Object.assign(new Error('Сначала разрешите доступ в amoCRM'),{errorKind:'auth'});
    if (stored.expiresAt <= now() + 60000) await exchange({grant_type: 'refresh_token', refresh_token: stored.refreshToken});
    return stored.accessToken;
  }
  async function get(path) {
    const token = await accessToken();
    let response;
    try{response=await fetcher(`https://${account}${path}`, {headers: {Authorization: `Bearer ${token}`}, redirect: 'error', signal: AbortSignal.timeout(30000)});}
    catch(error){throw Object.assign(new Error('Не удалось прочитать amoCRM. Повторите передачу сведений позже.'),{errorKind:networkKind(error)});}
    if (response.status === 204) return {};
    if (!response.ok) {
      const retry=response.headers.get('retry-after'),seconds=Number(retry),until=retry?(Number.isFinite(seconds)?now()+seconds*1000:Date.parse(retry)):NaN;
      throw Object.assign(new Error(`Не удалось прочитать amoCRM (${response.status})`),{httpStatus:response.status,errorKind:'http-get',retryAfterMs:Number.isFinite(until)?Math.max(0,until-now()):0});
    }
    try{return await response.json();}catch{throw Object.assign(new Error('amoCRM вернула некорректный ответ.'),{errorKind:'invalid-response'});}
  }
  const fieldText = (lead, name) => (lead.custom_fields_values || []).filter(f => f.field_name?.trim().toLowerCase() === name.toLowerCase()).flatMap(f => f.values || []).map(v => v.value).filter(v => typeof v === 'string').join('\n').trim();
  function packageWeight(lead) {
    const candidates=(lead.custom_fields_values||[]).filter(f=>/^(итоговый вес|общий вес|вес посылки|вес заказа|вес отправления|вес)(\s*[(,]\s*(кг|г|kg|g)[)]?)?$/i.test(f.field_name?.trim()||''));
    const texts=candidates.flatMap(f=>(f.values||[]).map(v=>{
      const raw=String(v.value??'').trim();
      if (!/^\d+(?:[.,]\d+)?(?:\s*(?:кг|г|kg|g))?$/i.test(raw) || !(parseFloat(raw.replace(',','.'))>0)) return null;
      const unit=f.field_name.match(/(?:[(,]\s*)(кг|г|kg|g)[)]?$/i)?.[1];
      return raw+(!/(кг|г|kg|g)$/i.test(raw)&&unit?' '+unit:'');
    })).filter(Boolean);
    const unique=[...new Set(texts)];
    return unique.length===1?unique[0]:null;
  }
  let shippedStatuses = new Set(), feedbackStatuses = new Set(), statusesAt = -Infinity, statusNames=new Map(),pipelineStatuses=[];
  const pickupCache=new Map();
  async function loadStatuses(force=false) {
    if (!force&&now()-statusesAt<300000) return;
    const pipeline=await get("/api/v4/leads/pipelines/8604134");
    pipelineStatuses=pipeline._embedded?.statuses||[];
    statusNames=new Map((pipeline._embedded?.statuses||[]).map(v=>[v.id,v.name]));
    shippedStatuses=new Set((pipeline._embedded?.statuses||[]).filter(v=>['заказ отправлен','принято в сдэк','принят в сдэк','в пункте выдачи'].includes(v.name?.trim().toLowerCase().replace(/\s+/g,' '))).map(v=>v.id));
    feedbackStatuses=new Set((pipeline._embedded?.statuses||[]).filter(v=>v.name?.trim().toLowerCase().replace(/\s+/g,' ')==='форма обратной связи').map(v=>v.id));
    statusesAt=now();
  }
  function printItem(lead) {
    const {label, service:deliveryService} = deliveryInfo(lead);
    const {composition,articleSource} = orderComposition(lead);
    let labelHost = null;
    try { labelHost = new URL(label).hostname; } catch {}
    const orderValue = name => (lead.custom_fields_values || [])
      .filter(f => [f.field_name,f.field_code].some(value=>value?.trim().toLowerCase().replace(/[ _-]+/g,'') === name.toLowerCase().replace(/[ _-]+/g,'')))
      .flatMap(f => f.values || []).map(v => v.value)
      .find(value => (typeof value === 'string' && value.trim()) || (typeof value === 'number' && Number.isSafeInteger(value)));
    const orderNumber = orderValue('ORDERID') ?? orderValue('Номер заказа');
    const trackingNumber = orderValue('delivery track number') ?? orderValue('delivery_track_number') ?? orderValue('tracking number') ?? orderValue('Трек-номер') ?? orderValue('Номер трекинга') ?? orderValue(deliveryService==='cdek'?'Номер накладной СДЭК':'Номер заказа Яндекс') ?? orderValue(deliveryService==='cdek'?'CDEK_NUMBER':'YANDEX_ORDER_ID') ?? orderValue('Номер накладной');
    const stageName=statusNames.get(lead.status_id)||'',stage=deliveryStage(stageName);
    return {id: lead.id, shipped: shippedStatuses.has(lead.status_id)||!!stage, statusId:lead.status_id, stageName, deliveryStage:stage, orderNumber: orderNumber == null ? null : String(orderNumber).trim(), trackingNumber: trackingNumber == null ? null : String(trackingNumber).trim(), deliveryService, createdAt: lead.created_at, pipelineId: lead.pipeline_id, packageWeight: packageWeight(lead), composition, articleSource, hasLabel: Boolean(labelHost), labelHost, labelRevision:labelHost?fingerprint(label):null};
  }
  function searchable(entity) {
    const values=[entity.name,entity.first_name,entity.last_name,entity.id,entity.price,entity.created_at,entity.updated_at,entity.responsible_user_id,entity.status_id,entity.pipeline_id];
    for(const field of entity.custom_fields_values||[]){
      if(/token|secret|password|парол|ключ|этикет|pdf/i.test((field.field_code||'')+' '+(field.field_name||'')))continue;
      values.push(field.field_name,...(field.values||[]).map(v=>v.value));
    }
    values.push(...(entity._embedded?.tags||[]).map(v=>v.name));
    return values.filter(v=>['string','number','boolean'].includes(typeof v)&&!String(v).includes('://')).join('\n');
  }
  async function enrich(items,leads) {
    const contacts=new Map(),ids=[...new Set(leads.flatMap(v=>(v._embedded?.contacts||[]).map(c=>c.id)))];
    const companies=new Map(),companyIds=[...new Set(leads.flatMap(v=>(v._embedded?.companies||[]).map(c=>c.id)))];
    for(let start=0;start<ids.length;start+=50){
      const query=new URLSearchParams({limit:'250'});ids.slice(start,start+50).forEach((id,i)=>query.set(`filter[id][${i}]`,String(id)));
      const data=await get('/api/v4/contacts?'+query);remember('contacts',data._embedded?.contacts||[]);for(const contact of data._embedded?.contacts||[])contacts.set(contact.id,searchable(contact));
    }
    for(let start=0;start<companyIds.length;start+=50){
      const query=new URLSearchParams({limit:'250'});companyIds.slice(start,start+50).forEach((id,i)=>query.set(`filter[id][${i}]`,String(id)));
      const data=await get('/api/v4/companies?'+query);remember('companies',data._embedded?.companies||[]);for(const company of data._embedded?.companies||[])companies.set(company.id,searchable(company));
    }
    for(let i=0;i<items.length;i++){
      const item=items[i],lead=leads[i];
      item.searchText=[searchable(lead),item.stageName,...(lead._embedded?.contacts||[]).map(c=>contacts.get(c.id)||''),...(lead._embedded?.companies||[]).map(c=>companies.get(c.id)||'')].join('\n');
      if(item.deliveryStage!=='pickup')continue;
      const key=String(item.id),cached=pickupCache.get(key);
      if(cached?.status===item.statusId&&now()-cached.at<300000){item.pickupAt=cached.pickupAt;continue;}
      let pickupAt=null;
      try{
        // Read the actual entry into the current pickup stage, never the order creation/update time.
        for(let page=1;page<=40;page++){
          const query=new URLSearchParams({limit:'100',page:String(page),'filter[entity]':'lead','filter[entity_id][0]':key,'filter[type]':'lead_status_changed'});
          const data=await get('/api/v4/events?'+query);
          for(const event of data._embedded?.events||[])if(event.entity_id===item.id&&event.value_after?.some(v=>v.lead_status?.id===item.statusId)&&event.created_at>0)pickupAt=Math.max(pickupAt||0,event.created_at);
          if(!data._links?.next)break;
          if(page===40)throw Error('История этапов не загружена полностью');
        }
        pickupCache.set(key,{status:item.statusId,at:now(),pickupAt});item.pickupAt=pickupAt;
      }catch{item.pickupDateUnavailable=true;}
    }
    if(pickupCache.size>10000)pickupCache.clear();
  }
  return {
    markPrinted: id => serial(async()=>{
      if(!/^\d{1,20}$/.test(String(id)))throw new Error('Некорректная заявка');
      // Resolve names again before each mutation: stale stage IDs must never move a later-stage order backwards.
      await loadStatuses(true);
      const normalized=value=>String(value||'').trim().toLowerCase().replace(/\s+/g,' ');
      const source=pipelineStatuses.filter(stage=>normalized(stage.name)==='документы на печать');
      const target=pipelineStatuses.filter(stage=>normalized(stage.name)==='напечатано');
      if(source.length!==1||target.length!==1||!Number.isSafeInteger(source[0].id)||!Number.isSafeInteger(target[0].id)||source[0].id<=0||target[0].id<=0||source[0].id===target[0].id){
        throw Object.assign(new Error('В amoCRM должны быть уникальные этапы «Документы на печать» и «Напечатано».'),{code:'CRM_PRINT_STAGE_CONFIG',errorKind:'stage-config',actionRequired:true});
      }
      const lead=await get('/api/v4/leads/'+id);remember('leads',[lead]);
      try {
      if(lead.pipeline_id!==8604134)return {changed:false,outcome:'skipped-pipeline'};
      if(lead.status_id===target[0].id)return {changed:false,outcome:'already-printed',statusId:target[0].id,stageName:'Напечатано'};
      if(lead.status_id!==source[0].id)return {changed:false,outcome:'skipped-stage'};
      const token=await accessToken();let response;
      try{response=await fetcher(`https://${account}/api/v4/leads/${id}`,{method:'PATCH',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({status_id:target[0].id}),redirect:'error',signal:AbortSignal.timeout(30000)});}
      catch(error){throw Object.assign(new Error('Не удалось обновить этап amoCRM. Будет повторена только передача сведений о печати.'),{errorKind:networkKind(error)});}
      if(!response.ok){
        const retry=response.headers.get('retry-after'),seconds=Number(retry),until=retry?(Number.isFinite(seconds)?now()+seconds*1000:Date.parse(retry)):NaN;
        throw Object.assign(new Error('Не удалось обновить этап amoCRM ('+response.status+').'),{httpStatus:response.status,errorKind:'http-patch',retryAfterMs:Number.isFinite(until)?Math.max(0,until-now()):0});
      }
      return {changed:true,outcome:'updated',statusId:target[0].id,stageName:'Напечатано'};
      } finally { await saveSnapshots(); }
    }),
    reportItems: (from, to, pipelineId = null) => serial(async () => {
      const items = new Map();
      for (let page = 1; page <= 40; page++) {
        const query = new URLSearchParams({limit:'250',page:String(page),'order[created_at]':'asc','filter[created_at][from]':String(from)});
        if (pipelineId !== null) query.set('filter[pipeline_id]',String(pipelineId));
        const data=await get('/api/v4/leads?'+query);
        for(const lead of data._embedded?.leads||[]){
          if(!Number.isSafeInteger(lead.id)||!Number.isSafeInteger(lead.created_at)||lead.created_at<from||lead.created_at>to)continue;
          if(pipelineId!==null&&lead.pipeline_id!==pipelineId)continue;
          items.set(lead.id,{id:lead.id,createdAt:lead.created_at,pipelineId:lead.pipeline_id,...orderComposition(lead)});
        }
        if(!data._links?.next)return {items:[...items.values()]};
      }
      throw new Error('Слишком много заявок для отчёта. Уменьшите период.');
    }),
    printCandidates: (from, sample = false, {details=false}={}) => serial(async () => {
      try {
      await loadStatuses();
      const items = [],allLeads=[]; const names = new Set();
      for (let page = 1; page <= 40; page++) {
        const query = new URLSearchParams({'limit': '250', page: String(page), 'filter[pipeline_id]': '8604134', 'order[created_at]': sample ? 'desc' : 'asc'});
        if (!sample) query.set('filter[created_at][from]', String(from));
        if(details)query.set('with','contacts');
        const data = await get('/api/v4/leads?' + query);
        const leads = data._embedded?.leads || [];
        remember('leads',leads);
        for (const lead of leads) {
          if(feedbackStatuses.has(lead.status_id))continue;
          for (const field of lead.custom_fields_values || []) names.add(field.field_name);
          items.push(printItem(lead));
          allLeads.push(lead);
        }
        if (sample || !data._links?.next) {if(details)await enrich(items,allLeads);return {items, fieldNames: [...names].filter(Boolean)};}
      }
      throw new Error('Слишком много заявок. Проверка остановлена без пропуска страниц.');
      } finally { await saveSnapshots(); }
    }),
    printLabel: id => serial(async () => {
      try {
      await loadStatuses();
      const lead = await get('/api/v4/leads/' + id);
      if (lead.pipeline_id !== 8604134) throw new Error('Заявка находится в другой воронке');
      remember('leads',[lead]);
      if(feedbackStatuses.has(lead.status_id))throw Object.assign(new Error('Заявки этапа «Форма обратной связи» исключены из приложения и печати.'),{status:409});
      return {item: printItem(lead), url: deliveryInfo(lead).label};
      } finally { await saveSnapshots(); }
    }),
    status: () => ({account, redirectUri, configured: Boolean(stored.clientId && stored.clientSecret), connected: Boolean(stored.refreshToken), expiresAt: stored.expiresAt || null}),
    configure: body => serial(async () => {
      if (!redirectUri?.startsWith('https://')) throw new Error('Для подключения требуется настроенный HTTPS и вход на сайт');
      const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
      const clientSecret = typeof body.clientSecret === 'string' ? body.clientSecret.trim() : '';
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(clientId) || clientSecret.length < 16 || clientSecret.length > 4096 || /\s/.test(clientSecret)) throw new Error('Укажите корректные ID и секретный ключ интеграции');
      await save({clientId, clientSecret}); pending.clear();
    }),
    start(cookie) {
      ready();
      for (const [key, value] of pending) if (value.expires <= now()) pending.delete(key);
      if (pending.size >= 100) throw new Error('Слишком много попыток подключения');
      const state = randomBytes(32).toString('base64url');
      pending.set(state, {session: fingerprint(cookie), expires: now() + 10 * 60000});
      const url = new URL('https://www.amocrm.ru/oauth');
      url.search = new URLSearchParams({client_id: stored.clientId, state, mode: 'post_message'}).toString();
      return url.href;
    },
    callback: (params, cookie) => serial(async () => {
      const state = params.get('state'), item = pending.get(state);
      if (!item || item.expires <= now() || item.session !== fingerprint(cookie)) throw new Error('Авторизация истекла. Начните подключение заново.');
      pending.delete(state);
      if (params.has('error')) throw new Error('Доступ в amoCRM не предоставлен');
      if (params.get('referer') !== account || !params.get('code') || params.get('code').length > 8192) throw new Error('Некорректный ответ авторизации amoCRM');
      await exchange({grant_type: 'authorization_code', code: params.get('code')});
    }),
    verify: () => serial(async () => {
      const token = await accessToken();
      try {
        const response = await fetcher(`https://${account}/api/v4/account`, {headers: {Authorization: `Bearer ${token}`}, redirect: 'error', signal: AbortSignal.timeout(30000)});
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (data.subdomain !== 'snegostroy') throw new Error();
      } catch { throw new Error('Не удалось проверить доступ к аккаунту amoCRM. Повторите авторизацию.'); }
      return {ok: true};
    }),
    refreshDue: () => serial(async () => {
      if (!stored.refreshToken || stored.expiresAt > now() + 60000 || retryAfter > now()) return;
      try { await accessToken(); retryAfter = 0; }
      catch { retryAfter = now() + 15 * 60000; }
    })
  };
}
