import {mkdir,writeFile,readFile,rename,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {prepareBrowserBatch} from './browser-pdf.mjs';
import {labelDownload} from './label-download.mjs';
import {rasterBrowserPdf} from './browser-raster.mjs';
export const CRM_POLL_MS=300000;
export function createBrowserPrinting({folder,amocrm,printDevices,labelHosts=[],download=labelDownload,builder=prepareBrowserBatch,rasterizer=rasterBrowserPdf,now=Date.now}){
 let cache=null,active=false,ioTail=Promise.resolve(),catalogVersion=0,forceCatalog=false,patchVersion=0;const running=new Set(),rasters=new Map(),metadata=new Map(),downloads=new Map(),crmPatches=new Map();
 const io=work=>{const result=ioTail.then(work);ioTail=result.catch(()=>{});return result;};
 const path=id=>{if(!/^[a-f0-9]{48}$/.test(id))throw Error('Некорректная партия');return join(folder,'jobs',id);};
 async function writeAtomic(file,content){return io(async()=>{
  await mkdir(join(file,'..'),{recursive:true,mode:0o700});const tmp=file+'.tmp';await writeFile(tmp,content,{mode:0o600});
  for(let attempt=0;;attempt++){try{await rename(tmp,file);return;}catch(error){if(attempt>=10||!['EPERM','EACCES','EBUSY'].includes(error.code))throw error;await new Promise(resolve=>setTimeout(resolve,25));}}
 });}
 const save=(file,value)=>writeAtomic(file,JSON.stringify(value));
 const digest=value=>createHash('sha256').update(value).digest('hex');
 const orderId=id=>{const key=String(id);if(!/^\d{1,20}$/.test(key))throw Error('Некорректная заявка');return key;};
 function patchCrmStages(data,since=-Infinity){
  return {...data,items:data.items.map(item=>{
   const patch=crmPatches.get(String(item.id));
   if(!patch||patch.version<=since||String(item.stageName||'').trim().toLowerCase().replace(/\s+/g,' ')!=='документы на печать')return item;
   const {version,...fields}=patch;return {...item,...fields,searchText:[item.searchText,patch.stageName].filter(Boolean).join('\n')};
  })};
 }
 async function savedCatalog(){
  const saved=await io(async()=>JSON.parse(await readFile(join(folder,'orders.json'),'utf8')));
  if(!Array.isArray(saved.items)||!Number.isFinite(saved.at)||saved.at>now())throw Error('Сохранённый каталог недоступен');
  return saved;
 }
 function catalog(from=0){
  if(!cache||!cache.inflight&&now()-cache.at>=CRM_POLL_MS){
   const entry={at:now(),inflight:true,patchVersion},forced=forceCatalog;forceCatalog=false;cache=entry;
   entry.promise=(async()=>{
    let saved;try{saved=await savedCatalog();}catch{}
    if(!forced&&saved&&now()-saved.at<CRM_POLL_MS){entry.at=saved.at;return patchCrmStages(saved);}
    try{
     const data=patchCrmStages(await amocrm.printCandidates(0,false,{details:true}),entry.patchVersion);entry.at=now();catalogVersion++;
     for(const [id,patch] of crmPatches)if(patch.version<=entry.patchVersion)crmPatches.delete(id);
     await save(join(folder,'orders.json'),{...data,at:entry.at});return data;
    }catch(error){
     if(saved){entry.at=now();return {...patchCrmStages(saved),stale:true};}
     if(cache===entry)cache=null;throw error;
    }
   })().finally(()=>{entry.inflight=false;});
  }
  return cache.promise.then(data=>({...data,items:data.items.filter(item=>item.createdAt>=from)}));
 }
 function labelMetadata(id){
  id=orderId(id);let entry=metadata.get(id);
  if(!entry||!entry.inflight&&(entry.version!==catalogVersion||now()-entry.at>=CRM_POLL_MS)){
   entry={at:now(),version:catalogVersion,inflight:true};metadata.set(id,entry);
   entry.promise=Promise.resolve().then(()=>amocrm.printLabel(id)).then(result=>{
    const url=new URL(result.url);
    if(url.protocol!=='https:'||url.port||url.username||url.password||!labelHosts.includes(url.hostname))throw Error('Этикетка недоступна');
    entry.at=now();return result;
   }).catch(error=>{if(metadata.get(id)===entry)metadata.delete(id);throw error;}).finally(()=>{entry.inflight=false;});
  }
  return entry.promise;
 }
 async function readJob(id,owner){
  let job;const file=join(path(id),'job.json');
  try{job=await io(async()=>JSON.parse(await readFile(file,'utf8')));}catch{throw Error('Партия не найдена. Подготовьте этикетки заново.');}
  if(job.owner!==owner)throw Error('Партия недоступна');
  if(job.status==='preparing'&&!running.has(id)){
   // The worker can finish while the first asynchronous read still holds its old snapshot.
   job=await io(async()=>JSON.parse(await readFile(file,'utf8')));
   if(job.status==='preparing'&&!running.has(id)){job.status='failed';job.message='Подготовка прервалась при перезапуске сервера. Запустите печать вручную.';await save(file,job);}
  }
  return job;
 }
 async function label(id){
  id=orderId(id);const result=await labelMetadata(id),url=new URL(result.url);
  const service=result.item.deliveryService;
  if(!['yandex','cdek'].includes(service))throw Error('Не определена служба доставки');
  // Source identity, not an expiring timer, invalidates PDF bytes. Older versions remain archived.
  const sourceHash=digest(url.href),key=service+'/'+id+'/'+sourceHash;
  if(!downloads.has(key))downloads.set(key,(async()=>{
   const base=join(folder,'labels',service,id+'-'+sourceHash),pdf=base+'.pdf',meta=base+'.json';
   try{
    const saved=await io(async()=>JSON.parse(await readFile(meta,'utf8')));
    if((await stat(pdf)).size>10e6)throw Error('Слишком большой PDF');
    const content=await readFile(pdf);
    if(saved.sourceHash===sourceHash&&saved.sha256===digest(content)&&content.subarray(0,5).toString()==='%PDF-')return content;
   }catch{}
   const response=await download(url,{service});if(!response.ok)throw Error('Хранилище этикеток недоступно');
   const reader=response.body.getReader(),chunks=[];let length=0;
   try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>10e6)throw Error('Слишком большой PDF');chunks.push(value);}}finally{await reader.cancel();}
   const content=Buffer.concat(chunks);if(content.subarray(0,5).toString()!=='%PDF-')throw Error('Нет PDF');
   await writeAtomic(pdf,content);await save(meta,{sourceHash,sha256:digest(content),at:now(),item:result.item});return content;
  })());
  const pending=downloads.get(key);
  try{return {...result,content:await pending};}finally{if(downloads.get(key)===pending)downloads.delete(key);}
 }
 return {
  catalog,
  invalidate(){cache=null;forceCatalog=true;catalogVersion++;},
  async markCrmPrinted(id,{statusId,stageName}){
   id=orderId(id);if(!Number.isSafeInteger(statusId)||statusId<=0||stageName!=='Напечатано')throw Error('Некорректный этап печати');
   crmPatches.set(id,{version:++patchVersion,statusId,stageName,deliveryStage:null,shipped:false});
   const entry=cache;let data;
   try{data=entry?await entry.promise:await savedCatalog();}catch{return;}
   const patched=patchCrmStages(data);
   if(entry&&cache!==entry)return;
   if(entry)entry.promise=Promise.resolve(patched);
   await save(join(folder,'orders.json'),{...patched,at:entry?entry.at:data.at});
  },
  label,
  async item(id){id=orderId(id);const data=await catalog();return data.items.find(item=>String(item.id)===id)||(await labelMetadata(id)).item;},
  async start(ids,owner,{automatic=false}={}){
   if(active)throw Object.assign(Error('Уже готовится партия этикеток. Дождитесь её завершения.'),{status:409});
   if(!Array.isArray(ids)||!ids.length||ids.length>100||ids.some(id=>!/^\d{1,20}$/.test(String(id))))throw Object.assign(Error('Выберите от 1 до 100 заявок'),{status:400});
   const id=randomBytes(24).toString('hex'),job={id,owner,automatic:!!automatic,status:'preparing',total:new Set(ids.map(String)).size,done:0,ids:[],errors:[],at:now()};
   active=true;running.add(id);
   try{await save(join(path(id),'job.json'),job);}catch(error){active=false;running.delete(id);throw error;}
   (async()=>{
    const items=[],contents=[];let bytes=0;
    try{
     for(const orderId of new Set(ids.map(String))){
      try{const result=await label(orderId);bytes+=result.content.length;if(bytes>100e6)throw Error('Партия слишком большая');items.push(result.item);contents.push(result.content);}
      catch{job.errors.push({id:orderId,message:'Нет доступной этикетки, артикула или корректного PDF. Обновите заявку в amoCRM.'});}
      job.done++;await save(join(path(id),'job.json'),job);
     }
     if(!items.length)throw Error('Не удалось получить ни одной готовой этикетки.');
     const result=await builder(items,contents);job.ids=result.ids.map(String);job.errors.push(...result.errors);
     await writeFile(join(path(id),'labels.pdf'),result.pdf,{mode:0o600});job.status='ready';job.message='PDF готов. Выберите принтер в окне Chrome.';
    }catch{job.status='failed';job.message='Не удалось подготовить PDF. Проверьте причины и повторите вручную.';for(const item of items)job.errors.push({id:String(item.id),message:'PDF не подготовлен или штрихкоды не прошли проверку.'});}
    finally{try{await printDevices.browserPreparation?.(job.errors,job.ids);await save(join(path(id),'job.json'),job);}finally{active=false;running.delete(id);}}
   })().catch(error=>{console.error('BROWSER_JOB_STORAGE',error.name,error.code);});
   return {id};
  },
  async job(id,owner){const {owner:unused,...job}=await readJob(id,owner);return job;},
  async pages(id,owner){
   const job=await readJob(id,owner);if(!['ready','confirmed'].includes(job.status))throw Error('PDF ещё не готов');
   if(!rasters.has(id))rasters.set(id,(async()=>{try{return JSON.parse(await readFile(join(path(id),'pages.json'),'utf8'));}catch{await rasterizer(path(id));return JSON.parse(await readFile(join(path(id),'pages.json'),'utf8'));}})());
   try{return await rasters.get(id);}catch(error){rasters.delete(id);throw error;}
  },
  async page(id,owner,index){const {pages}=await this.pages(id,owner);if(!Number.isInteger(index)||index<0||index>=pages.length)throw Error('Страница не найдена');return readFile(join(path(id),`page-${index}.png`));},
  async pdf(id,owner){const job=await readJob(id,owner);if(!['ready','confirmed'].includes(job.status))throw Error('PDF ещё не готов');return readFile(join(path(id),'labels.pdf'));},
  async confirm(id,owner){const job=await readJob(id,owner);if(job.status==='confirmed')return {ok:true};if(job.status!=='ready')throw Error('Нет готовой партии');await printDevices.markBrowserPrinted(job.ids);job.status='confirmed';await save(join(path(id),'job.json'),job);return {ok:true};}
 };
}
