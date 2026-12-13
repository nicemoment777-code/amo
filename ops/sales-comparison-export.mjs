// Read-only owner report. Plaintext records stay in a private folder on the VPS.
// GitHub receives only ciphertext encrypted for a public key supplied by the owner.
import {readFile,writeFile,mkdir,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createPublicKey,publicEncrypt,randomBytes,createCipheriv,createHash,constants} from 'node:crypto';

const ORIGIN='https://snegostroy.amocrm.ru';
const paymentName=/^(?:оплачен[ао]?|оплачено|оплата|статус оплаты|сумма оплаты|сумма заказа|сумма товаров|стоимость заказа|стоимость товаров|стоимость доставки|итого|итоговая сумма|итоговая стоимость|заказ оплачен|предоплата|доплата|сумма предоплаты|способ оплаты|тип оплаты|метод оплаты|payment(?:[_ -](?:status|method|amount))?|paymentsystem|paid|amount|total|price|subtotal|delivery_price|discount|dyndiscount|quantity|количество(?: товара| товаров| станочков| станков| снегостроев)?)(?:\s*\([^)]*\))?$/iu;
const promoName=/^(?:PROMO[ _-]?CODE|PROMO[ _-]?KOD|ПРОМО[ _-]?КОД)$/iu;
const reportFieldName=value=>paymentName.test(String(value||''))||promoName.test(String(value||''));
const productName=/^(?:PRODUCTS|Состав заказа)$/iu;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export function validateRequest(value){
 if(!value||!Array.isArray(value.ranges)||value.ranges.length!==2)throw Error('SALES_REPORT_INVALID_RANGES');
 const years=new Set();
 const ranges=value.ranges.map(range=>{
  const {year,from,to}=range||{};
  if(!Number.isSafeInteger(year)||year<2000||year>2100||years.has(year)||!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<from||to-from>366*86400)throw Error('SALES_REPORT_INVALID_RANGES');
  for(const instant of [from,to])if(new Date((instant+10800)*1000).getUTCFullYear()!==year)throw Error('SALES_REPORT_RANGE_YEAR_MISMATCH');
  years.add(year);return {year,from,to};
 });
 if(typeof value.recipientPublicKeyPem!=='string'||value.recipientPublicKeyPem.length>10000||!value.recipientPublicKeyPem.startsWith('-----BEGIN PUBLIC KEY-----'))throw Error('SALES_REPORT_PUBLIC_KEY_REQUIRED');
 let key;try{key=createPublicKey(value.recipientPublicKeyPem);}catch{throw Error('SALES_REPORT_PUBLIC_KEY_REQUIRED');}
 if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails?.modulusLength<3072)throw Error('SALES_REPORT_RSA3072_REQUIRED');
 const requestId=value.requestId||randomBytes(16).toString('hex');
 if(!/^[a-f0-9]{16,64}$/.test(requestId))throw Error('SALES_REPORT_INVALID_ID');
 if(value.reuseSaved!==undefined&&typeof value.reuseSaved!=='boolean')throw Error('SALES_REPORT_INVALID_REUSE_FLAG');
 if(value.reuseSaved===true&&!value.requestId)throw Error('SALES_REPORT_REUSE_REQUIRES_ID');
 return {ranges,requestId,reuseSaved:value.reuseSaved===true,recipientPublicKeyPem:key.export({type:'spki',format:'pem'})};
}

export function encryptReport(value,publicKey){
 const key=randomBytes(32),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
 const ciphertext=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
 return {version:1,algorithm:'RSA-OAEP-SHA256+A256GCM',wrappedKey:publicEncrypt({key:publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},key).toString('base64'),iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),ciphertext:ciphertext.toString('base64')};
}

export function privateText(value){
 return String(value??'').replace(/https?:\/\/[^\s<>"']+/giu,'[URL]').replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/gu,'[EMAIL]').replace(/(?<![\p{L}\p{N}_])\+?\d(?:[\d() -]{7,}\d)(?![\p{L}\p{N}_])/gu,value=>(value.match(/\d/g)||[]).length>=10?'[NUMBER]':value);
}
function safeValue(value){
 if(typeof value==='number')return Number.isFinite(value)?value:null;
 if(typeof value==='boolean'||value===null)return value;
 if(typeof value==='string')return privateText(value);
 // Payment data is scalar. Structured arbitrary fields must never leak hidden contacts.
 return null;
}
function fieldValues(lead,pattern){
 return (lead.custom_fields_values||[]).filter(field=>pattern.test(String(field.field_name||''))||pattern.test(String(field.field_code||''))).flatMap(field=>field.values||[]).map(value=>value.value).filter(value=>typeof value==='string'||typeof value==='number').map(privateText);
}
export function orderReferences(lead){
 const result=[],seen=new Set();
 const kinds=new Map([['ORDERID','ORDERID'],['ID ЗАКАЗА','ID Заказа'],['TRANID','TRANID']]);
 let paymentReferencePresent=false;
 for(const field of lead.custom_fields_values||[]){
  const names=[field.field_name,field.field_code].map(value=>String(value||'').trim().toUpperCase());
  const kind=names.map(value=>kinds.get(value)).find(Boolean);
  const values=(field.values||[]).map(value=>value.value).filter(value=>typeof value==='string'||typeof value==='number').map(value=>String(value).trim()).filter(Boolean);
  if(names.includes('PAYMENTID')&&values.length)paymentReferencePresent=true;
  if(!kind)continue;
  for(const value of values){const hash=createHash('sha256').update(value).digest('hex'),key=kind+':'+hash;if(!seen.has(key)){seen.add(key);result.push({kind,hash});}}
 }
 return {orderReferenceHashes:result,paymentReferencePresent};
}
export function normalizeLead(lead,{compositionOf,stages=new Map()}={}){
 if(!Number.isSafeInteger(lead.id)||lead.id<=0||!Number.isSafeInteger(lead.created_at)||lead.created_at<=0)throw Error('SALES_REPORT_INVALID_LEAD');
 const composition=compositionOf(lead);
 const fields=(lead.custom_fields_values||[]).filter(field=>reportFieldName(field.field_name)||reportFieldName(field.field_code)).map(field=>({id:field.field_id,name:field.field_name||null,code:field.field_code||null,type:field.field_type||null,values:(field.values||[]).map(value=>({value:safeValue(value.value),...(Number.isSafeInteger(value.enum_id)?{enumId:value.enum_id}:{})})).filter(value=>value.value!==null)}));
 return {id:lead.id,createdAt:lead.created_at,closedAt:Number.isSafeInteger(lead.closed_at)&&lead.closed_at>0?lead.closed_at:null,pipelineId:lead.pipeline_id,statusId:lead.status_id,stageName:stages.get(lead.pipeline_id+':'+lead.status_id)||null,budget:typeof lead.price==='number'&&Number.isFinite(lead.price)?lead.price:null,composition:privateText(composition.composition),articleSource:composition.articleSource||null,productText:fieldValues(lead,/^PRODUCTS$/iu).join('\n'),sourceCompositionText:fieldValues(lead,/^Состав заказа$/iu).join('\n'),titleMachineHint:/снегострой|станоч|станок|триколор/iu.test(String(lead.name||'')),titleTestHint:/тестов|тестовая|тестовый|^test\b/iu.test(String(lead.name||'')),...orderReferences(lead),fields};
}
export function normalizePipeline(pipeline){
 return {id:pipeline.id,name:pipeline.name,isArchive:!!pipeline.is_archive,statuses:(pipeline._embedded?.statuses||[]).map(status=>({id:status.id,name:status.name,type:status.type??null,sort:status.sort??null}))};
}
export function normalizeField(field){
 const isRelevant=reportFieldName(field.name)||reportFieldName(field.code)||productName.test(String(field.name||''))||productName.test(String(field.code||''));
 return {id:field.id,name:field.name,code:field.code||null,type:field.type||null,isRelevant,enums:isRelevant&&Array.isArray(field.enums)?field.enums.map(value=>({id:value.id,value:privateText(value.value),code:value.code||null})):null};
}

export function createReadClient({fetcher=fetch,readCredentials=()=>readFile('/var/lib/amo/amocrm.json','utf8').then(JSON.parse),wait=pause,now=Date.now,spacingMs=450}={}){
 let lastStart=0;
 async function get(path){
  if(!path.startsWith('/api/v4/')||path.includes('://'))throw Error('SALES_REPORT_INVALID_API_PATH');
  for(let attempt=0;attempt<6;attempt++){
   const delay=spacingMs-(now()-lastStart);if(delay>0)await wait(delay);
   const credentials=await readCredentials();if(typeof credentials.accessToken!=='string'||!credentials.accessToken)throw Error('SALES_REPORT_ACCESS_UNAVAILABLE');
   lastStart=now();let response;
   try{response=await fetcher(ORIGIN+path,{method:'GET',headers:{Authorization:'Bearer '+credentials.accessToken},redirect:'error',signal:AbortSignal.timeout(60000)});}catch{
    if(attempt===5)throw Error('SALES_REPORT_NETWORK_FAILED');await wait(Math.min(30000,2000*2**attempt));continue;
   }
   if(response.status===204)return {};
   if(response.status===401||[429,502,503,504].includes(response.status)){
    const header=response.headers.get('retry-after'),seconds=Number(header),until=header?(Number.isFinite(seconds)?now()+seconds*1000:Date.parse(header)):NaN;
    await response.body?.cancel();
    if(attempt===5)throw Error('SALES_REPORT_CRM_READ_FAILED_'+response.status);
    await wait(Number.isFinite(until)?Math.max(0,Math.min(120000,until-now())):response.status===401?15000:Math.min(60000,2000*2**attempt));continue;
   }
   if(!response.ok){await response.body?.cancel();throw Error('SALES_REPORT_CRM_READ_FAILED_'+response.status);}
   const chunks=[];let length=0;const reader=response.body.getReader();
   try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>20e6)throw Error('SALES_REPORT_PAGE_TOO_LARGE');chunks.push(value);}}finally{await reader.cancel();}
   try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Error('SALES_REPORT_INVALID_CRM_JSON');}
  }
 }
 async function collection(path,key,{maxPages=400}={}){
  const items=new Map();
  for(let page=1;page<=maxPages;page++){
   const data=await get(path+(path.includes('?')?'&':'?')+'limit=250&page='+page),values=data._embedded?.[key]||[];
   if(!Array.isArray(values))throw Error('SALES_REPORT_INVALID_COLLECTION');
   let added=0;for(const value of values){if(!Number.isSafeInteger(value.id))throw Error('SALES_REPORT_INVALID_RECORD_ID');if(!items.has(value.id))added++;items.set(value.id,value);}
   if(!data._links?.next)return [...items.values()];
   if(!added)throw Error('SALES_REPORT_PAGINATION_STALLED');
  }
  throw Error('SALES_REPORT_PAGINATION_INCOMPLETE');
 }
 return {get,collection};
}

export async function runExport(request,{client=createReadClient(),compositionOf,folder='/var/lib/amo/private/sales-reports'}={}){
 const config=validateRequest(request),directory=join(folder,config.requestId);
 if(!config.reuseSaved){await mkdir(directory,{recursive:true,mode:0o700});await chmod(directory,0o700);}
 const save=async(name,value)=>{const file=join(directory,name);await writeFile(file,JSON.stringify(value),{mode:0o600});await chmod(file,0o600);};
 let account,pipelinesRaw,fieldsRaw;const savedRaw=new Map();
 if(config.reuseSaved){
  try{
   const previous=JSON.parse(await readFile(join(directory,'normalized-report.json'),'utf8'));
   const rangeSignature=ranges=>JSON.stringify([...ranges].sort((a,b)=>a.year-b.year).map(({year,from,to})=>({year,from,to})));
   if(previous.requestId!==config.requestId||rangeSignature(previous.ranges)!==rangeSignature(config.ranges))throw Error('SALES_REPORT_SAVED_RANGE_MISMATCH');
   const metadata=JSON.parse(await readFile(join(directory,'raw-metadata.json'),'utf8'));
   if(!metadata.account||!Array.isArray(metadata.pipelines)||!Array.isArray(metadata.fields))throw Error('SALES_REPORT_INVALID_SAVED_DATA');
   ({account,pipelines:pipelinesRaw,fields:fieldsRaw}=metadata);
   // Load and validate both years before replacing any derived result. No API fallback is allowed.
   for(const range of config.ranges){
    const raw=JSON.parse(await readFile(join(directory,'raw-leads-'+range.year+'.json'),'utf8'));
    if(!Array.isArray(raw)||raw.some(lead=>!Number.isSafeInteger(lead.id)||!Number.isSafeInteger(lead.created_at)||lead.created_at<=0)||new Set(raw.map(lead=>lead.id)).size!==raw.length)throw Error('SALES_REPORT_INVALID_SAVED_DATA');
    savedRaw.set(range.year,raw);
   }
  }catch(error){throw Error(/^SALES_REPORT_[A-Z0-9_]+$/.test(error.message||'')?error.message:'SALES_REPORT_SAVED_DATA_UNAVAILABLE');}
 }else{
  account=await client.get('/api/v4/account');
  pipelinesRaw=await client.collection('/api/v4/leads/pipelines','pipelines',{maxPages:40});
  for(let index=0;index<pipelinesRaw.length;index++)if(!Array.isArray(pipelinesRaw[index]._embedded?.statuses))pipelinesRaw[index]=await client.get('/api/v4/leads/pipelines/'+pipelinesRaw[index].id);
  fieldsRaw=await client.collection('/api/v4/leads/custom_fields','custom_fields',{maxPages:40});
  await save('raw-metadata.json',{account,pipelines:pipelinesRaw,fields:fieldsRaw});
 }
 const pipelines=pipelinesRaw.map(normalizePipeline),stages=new Map(pipelines.flatMap(pipeline=>pipeline.statuses.map(status=>[pipeline.id+':'+status.id,status.name]))),years={};
 for(const range of config.ranges){
  const params=new URLSearchParams({'filter[created_at][from]':String(range.from),'filter[created_at][to]':String(range.to),'order[created_at]':'asc'});
  const raw=config.reuseSaved?savedRaw.get(range.year):await client.collection('/api/v4/leads?'+params,'leads');if(!config.reuseSaved)await save('raw-leads-'+range.year+'.json',raw);
  const included=raw.filter(lead=>Number.isSafeInteger(lead.created_at)&&lead.created_at>=range.from&&lead.created_at<=range.to);
  const items=included.map(lead=>normalizeLead(lead,{compositionOf,stages}));
  if(items.some(item=>item.createdAt<range.from||item.createdAt>range.to)||new Set(items.map(item=>item.id)).size!==items.length)throw Error('SALES_REPORT_RANGE_VALIDATION_FAILED');
  years[String(range.year)]={items,diagnostics:{outOfRangeSkipped:raw.length-included.length}};
 }
 const payload={generatedAt:new Date().toISOString(),normalizationVersion:2,reusedSaved:config.reuseSaved,requestId:config.requestId,ranges:config.ranges,account:{currency:account.currency??account.currency_code??null,currencySymbol:account.currency_symbol??null},pipelines,fieldMetadata:fieldsRaw.map(normalizeField),years};
 await save('normalized-report.json',payload);const encrypted=encryptReport(payload,config.recipientPublicKeyPem);await save('report.enc.json',encrypted);return {encrypted,directory};
}

async function main(){
 const source=await readFile(process.argv[2]||'/root/sales-comparison-request.b64','utf8');if(source.length>30000)throw Error('SALES_REPORT_REQUEST_TOO_LARGE');
 const request=JSON.parse(Buffer.from(source.trim(),'base64').toString('utf8'));
 const {orderComposition}=await import(pathToFileURL('/opt/amo/current/order-composition.mjs'));
 const result=await runExport(request,{compositionOf:orderComposition});
 await writeFile('/root/sales-comparison-result.enc.json',JSON.stringify(result.encrypted),{mode:0o600});
 console.log('SALES_REPORT_ENCRYPTED_READY');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{console.error(/^SALES_REPORT_[A-Z0-9_]+$/.test(error.message||'')?error.message:'SALES_REPORT_FAILED_NO_PLAINTEXT_OUTPUT');process.exitCode=1;});
