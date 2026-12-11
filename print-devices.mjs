import {readFile, writeFile, rename, chmod} from 'node:fs/promises';
import {randomBytes, createHash, timingSafeEqual} from 'node:crypto';
const hash = value => createHash('sha256').update(value).digest('hex');
const equal = (a, b) => timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));

export async function createPrintDevices(file, {now = Date.now} = {}) {
  let data = {devices: {}, jobs: {}};
  try { data = JSON.parse(await readFile(file, 'utf8')); await chmod(file, 0o600); }
  catch (e) { if (e.code !== 'ENOENT') throw new Error('Не удалось прочитать устройства печати'); }
  data.events ||= {};
  data.crmPrintSync ||= {};
  const pending = new Map(), attempts = new Map();
  let tail = Promise.resolve();
  const serial = work => { const result = tail.then(work); tail = result.catch(() => {}); return result; };
  async function save(next) {
    if(next.crmPrintSync!==data.crmPrintSync)next={...next,crmSyncRevision:(data.crmSyncRevision||0)+1};
    const temp = new URL(file.toString() + '.tmp');
    await writeFile(temp, JSON.stringify(next), {mode: 0o600}); await chmod(temp, 0o600); await rename(temp, file); data = next;
  }
  function prune() {
    for (const [key, item] of pending) if (item.until <= now()) pending.delete(key);
    for (const [key, item] of attempts) if (item.until <= now()) attempts.delete(key);
  }
  function validId(id) { if (!/^\d{1,20}$/.test(String(id))) throw new Error('Некорректная заявка'); return String(id); }
  function enqueue(queue,id) {
    queue[id]={version:randomBytes(16).toString('hex'),status:'pending',at:now(),nextAt:now(),attempts:0};
  }
  return {
    begin(body, ip) {
      prune();
      if (!/^[a-f0-9]{64}$/.test(body.tokenHash || '')) throw new Error('Некорректный ключ устройства');
      const limit = attempts.get(ip) || {count: 0, until: now() + 600000};
      if (limit.count >= 5 || pending.size >= 50) throw new Error('Слишком много запросов подключения. Повторите через 10 минут.');
      limit.count++; attempts.set(ip, limit);
      const requestId = randomBytes(24).toString('base64url'), pollSecret = randomBytes(32).toString('base64url');
      let code;
      do { code = randomBytes(4).toString('hex').toUpperCase(); } while ([...pending.values()].some(p => p.code === code));
      pending.set(requestId, {code, pollHash: hash(pollSecret), tokenHash: body.tokenHash, until: now() + 600000, approved: false});
      return {requestId, pollSecret, code, expiresIn: 600};
    },
    poll(body) {
      prune(); const item = pending.get(body.requestId);
      if (!item || typeof body.pollSecret !== 'string' || !equal(item.pollHash, hash(body.pollSecret))) throw new Error('Подключение истекло. Получите новый код.');
      return {approved: item.approved};
    },
    approve: body => serial(async () => {
      prune();
      const code = String(body.code || '').replace(/[-\s]/g, '').toUpperCase();
      const item = [...pending.values()].find(p => p.code === code && !p.approved);
      if (!item) throw new Error('Код не найден или истёк');
      const name = String(body.name || 'Компьютер печати').trim();
      if (!name || name.length > 80) throw new Error('Название: от 1 до 80 символов');
      await save({...data, devices: {...data.devices, [item.tokenHash]: {name, createdAt: now(), revoked: false}}});
      item.approved = true;
      return {ok: true};
    }),
    authorize(token) {
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
      const id = hash(token); return data.devices[id] && !data.devices[id].revoked ? id : null;
    },
    list: () => Object.entries(data.devices).map(([id, item]) => ({id, name: item.name, revoked: item.revoked})),
    revoke: id => serial(async () => { if (!data.devices[id]) throw new Error('Устройство не найдено'); await save({...data, devices: {...data.devices, [id]: {...data.devices[id], revoked: true}}}); return {ok: true}; }),
    markBrowserPrinted: ids => serial(async()=>{
      const browserPrinted={...data.browserPrinted},crmPrintSync={...data.crmPrintSync};let changed=false;
      for(const id of ids){const key=validId(id);if(browserPrinted[key]?.status==='browser-confirmed')continue;browserPrinted[key]={at:Math.floor(now()/1000),status:'browser-confirmed'};enqueue(crmPrintSync,key);changed=true;}
      if(changed)await save({...data,browserPrinted,crmPrintSync});
    }),
    browserPreparation: (errors,ready) => serial(async()=>{
      const browserErrors={...data.browserErrors};
      for(const id of ready)delete browserErrors[validId(id)];
      for(const item of errors)browserErrors[validId(item.id)]={at:Math.floor(now()/1000),message:String(item.message).slice(0,300)};
      await save({...data,browserErrors});
    }),
    markOwnerPrinted: id => serial(async()=>{
      id=validId(id);
      if(data.ownerPrinted?.[id]?.status==='owner-marked')return {ok:true};
      const crmPrintSync={...data.crmPrintSync};enqueue(crmPrintSync,id);
      await save({...data,ownerPrinted:{...data.ownerPrinted,[id]:{at:Math.floor(now()/1000),status:'owner-marked'}},crmPrintSync});
      return {ok:true};
    }),
    markShipped: items => serial(async()=>{
      const shipped={...data.shipped};let changed=false;
      const cutoff=Date.parse('2026-10-31T00:00:00+03:00')/1000;
      for(const item of items){
        const beforeCutoff=Number.isFinite(item.createdAt)&&item.createdAt>0&&item.createdAt<cutoff;
        if((item.shipped||beforeCutoff)&&!shipped[String(item.id)]){
          shipped[validId(item.id)]={at:Math.floor(now()/1000),status:item.shipped?'crm-shipped':'owner-date-archive'};changed=true;
        }
      }
      if(changed)await save({...data,shipped});
    }),
    history: () => ({
      printed: {...data.browserPrinted,...data.shipped,...Object.fromEntries(Object.entries(data.jobs).filter(([,v])=>v.status==='printed').map(([id,v])=>[id,{at:Math.floor(v.at/1000),status:'submitted'}])),...data.ownerPrinted},
      uncertain: Object.fromEntries(Object.entries(data.jobs).filter(([,v])=>v.status==='claimed').map(([id,v])=>[id,{at:Math.floor(v.at/1000),status:'reserved-on-server'}])),
      events: Object.values(data.events),errors:data.browserErrors||{}
    }),
    record: (entries, owner) => serial(async () => {
      if (!Array.isArray(entries) || entries.length>100) throw new Error('Некорректный журнал печати');
      const events={...data.events}, jobs={...data.jobs},crmPrintSync={...data.crmPrintSync};let changed=false;
      for (const entry of entries) {
        const id=validId(entry.id), eventId=entry.eventId;
        if (!/^[a-f0-9]{64}$/.test(eventId || '') || !Number.isSafeInteger(entry.at) || entry.at<0 || entry.at>Math.floor(now()/1000)+300 ||
            entry.status!=='submitted' || typeof entry.printer!=='string' || entry.printer.length>256) throw new Error('Некорректная запись печати');
        const key=hash(owner+':'+eventId);
        const value={id,eventId,at:entry.at,printer:entry.printer,status:'submitted',mode:entry.mode==='auto'?'auto':'manual'};
        if (events[key]) {
          if (JSON.stringify(events[key])!==JSON.stringify(value)) throw new Error('Запись печати уже сохранена с другими данными');
          continue;
        }
        events[key]=value;
        changed=true;
        if (jobs[id]?.status!=='printed' || jobs[id].at<entry.at*1000) jobs[id]={owner,status:'printed',at:entry.at*1000};
        enqueue(crmPrintSync,id);
      }
      if(changed)await save({...data,events,jobs,crmPrintSync});
      return {ok:true};
    }),
    recoverForManualRetry: body => serial(async()=>{
      const id=validId(body.id),job=data.jobs[id];
      if(body.confirmedNotPrinted!==true||!Number.isSafeInteger(body.expectedAt))throw new Error('Требуется подтверждение владельца и время резерва');
      if(!job||job.status!=='claimed'||Math.floor(job.at/1000)!==body.expectedAt||data.shipped?.[id]||data.browserPrinted?.[id]||data.ownerPrinted?.[id])throw new Error('Состояние заявки изменилось. Обновите журнал');
      const recovery={at:now(),confirmedNotPrinted:true,previous:{...job},manualOnly:true};
      await save({...data,jobs:{...data.jobs,[id]:{...job,status:'manual-retry'}},recoveries:{...data.recoveries,[id]:recovery}});
      return {ok:true,manualOnly:true};
    }),
    claim: (id, owner) => serial(async () => {
      id = validId(id);
      if (data.jobs[id] || data.shipped?.[id] || data.browserPrinted?.[id] || data.ownerPrinted?.[id]) return {claimed: false};
      await save({...data, jobs: {...data.jobs, [id]: {owner, status: 'claimed', at: now()}}}); return {claimed: true};
    }),
    complete: (id, owner) => serial(async () => {
      id = validId(id); const job = data.jobs[id];
      if (!job || job.owner !== owner) throw new Error('Задание принадлежит другому устройству');
      if(job.status==='printed')return {ok:true};
      const crmPrintSync={...data.crmPrintSync};enqueue(crmPrintSync,id);
      await save({...data, jobs: {...data.jobs, [id]: {...job, status: 'printed', at: now()}},crmPrintSync}); return {ok: true};
    }),
    enqueuePrintedInDocuments: items => serial(async()=>{
      const queue={...data.crmPrintSync};let changed=false;
      for(const item of items){
        const id=validId(item.id),stage=String(item.stageName||'').trim().toLowerCase().replace(/\s+/g,' ');
        if(stage!=='документы на печать'||queue[id]||data.jobs[id]?.status==='claimed')continue;
        const confirmed=data.jobs[id]?.status==='printed'||data.ownerPrinted?.[id]?.status==='owner-marked'||data.browserPrinted?.[id]?.status==='browser-confirmed';
        if(!confirmed)continue;
        enqueue(queue,id);changed=true;
      }
      if(changed)await save({...data,crmPrintSync:queue});
      return {queued:changed};
    }),
    crmPending: (limit=25) => Object.entries(data.crmPrintSync).filter(([,value])=>value.status==='pending'&&value.nextAt<=now()).sort((a,b)=>a[1].at-b[1].at).slice(0,limit).map(([id,value])=>({id,...value})),
    crmResult: (id,version,result) => serial(async()=>{
      id=validId(id);const entry=data.crmPrintSync[id];
      if(!entry||entry.version!==version||entry.status!=='pending')return {recorded:false};
      let next;
      if(result.ok===true)next={...entry,status:'done',completedAt:now(),outcome:String(result.outcome||'updated'),actionRequired:false,diagnosticHttpStatus:null,diagnosticErrorKind:null};
      else{
        const attempts=entry.attempts+1,delay=Math.min(3600000,60000*2**Math.min(attempts-1,6)),hint=Number(result.retryAfterMs),retry=Number.isFinite(hint)&&hint>0?Math.min(hint,86400000):0;
        const httpStatus=Number.isInteger(result.httpStatus)&&result.httpStatus>=400&&result.httpStatus<=599?result.httpStatus:null;
        const errorKind=['http-get','http-patch','network','timeout','storage','auth','invalid-response','stage-config'].includes(result.errorKind)?result.errorKind:'unknown';
        next={...entry,attempts,nextAt:now()+Math.max(delay,retry),lastAt:now(),actionRequired:result.actionRequired===true,diagnosticHttpStatus:httpStatus,diagnosticErrorKind:errorKind,message:result.actionRequired===true?'Проверьте уникальные этапы «Документы на печать» и «Напечатано» в amoCRM.':'Не удалось обновить этап amoCRM'+(httpStatus?' (HTTP '+httpStatus+')':'')+'. Сведения будут отправлены повторно без повторной печати.'};
      }
      await save({...data,crmPrintSync:{...data.crmPrintSync,[id]:next}});return {recorded:true};
    }),
    crmSyncStatus: () => {
      const entries=Object.values(data.crmPrintSync),pending=entries.filter(value=>value.status==='pending');
      return {pending:pending.length,blocked:pending.filter(value=>value.actionRequired).length,lastError:pending.find(value=>value.actionRequired)?.message||pending.find(value=>value.message)?.message||null,lastSuccessAt:Math.max(0,...entries.filter(value=>value.status==='done').map(value=>value.completedAt||0)),revision:data.crmSyncRevision||0};
    }
  };
}
