import {mkdir,writeFile,readFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {prepareBrowserBatch} from './browser-pdf.mjs';
import {labelDownload} from './label-download.mjs';
import {rasterBrowserPdf} from './browser-raster.mjs';
export const CRM_POLL_MS=180000;
export function createBrowserPrinting({folder,amocrm,printDevices,labelHosts=[],download=labelDownload,builder=prepareBrowserBatch,rasterizer=rasterBrowserPdf,now=Date.now}){
 let cache=null,active=false,ioTail=Promise.resolve();const running=new Set(),rasters=new Map();
 const io=work=>{const result=ioTail.then(work);ioTail=result.catch(()=>{});return result;};
 const path=id=>{if(!/^[a-f0-9]{48}$/.test(id))throw Error('Некорректная партия');return join(folder,'jobs',id);};
 async function save(file,value){return io(async()=>{
  await mkdir(join(file,'..'),{recursive:true,mode:0o700});const tmp=file+'.tmp';await writeFile(tmp,JSON.stringify(value),{mode:0o600});
  for(let attempt=0;;attempt++){try{await rename(tmp,file);return;}catch(error){if(attempt>=10||!['EPERM','EACCES','EBUSY'].includes(error.code))throw error;await new Promise(resolve=>setTimeout(resolve,25));}}
 });}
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
  const result=await amocrm.printLabel(id),url=new URL(result.url);
  if(url.protocol!=='https:'||url.port||url.username||url.password||!labelHosts.includes(url.hostname))throw Error('Этикетка недоступна');
  const response=await download(url,{service:result.item.deliveryService});if(!response.ok)throw Error('Хранилище этикеток недоступно');
  const reader=response.body.getReader(),chunks=[];let length=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>10e6)throw Error('Слишком большой PDF');chunks.push(value);}}finally{await reader.cancel();}
  const content=Buffer.concat(chunks);if(content.subarray(0,5).toString()!=='%PDF-')throw Error('Нет PDF');
  const service=result.item.deliveryService==='yandex'?'yandex':'cdek';await mkdir(join(folder,'labels',service),{recursive:true,mode:0o700});
  await writeFile(join(folder,'labels',service,String(id)+'.pdf'),content,{mode:0o600});return {...result,content};
 }
 return {
  catalog(from=0){
   if(!cache||!cache.inflight&&now()-cache.at>=CRM_POLL_MS){
    const entry={at:now(),inflight:true};
    entry.promise=amocrm.printCandidates(0,false,{details:true}).then(async data=>{await save(join(folder,'orders.json'),{at:now(),...data});return data;}).catch(async error=>{
     try{const saved=await io(async()=>JSON.parse(await readFile(join(folder,'orders.json'),'utf8')));if(!Array.isArray(saved.items))throw error;return {...saved,stale:true};}
     catch{if(cache===entry)cache=null;throw error;}
    }).finally(()=>{entry.inflight=false;});cache=entry;
   }
   return cache.promise.then(data=>({...data,items:data.items.filter(item=>item.createdAt>=from)}));
  },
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
