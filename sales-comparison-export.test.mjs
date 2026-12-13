import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,privateDecrypt,createDecipheriv,constants} from 'node:crypto';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validateRequest,encryptReport,normalizeLead,createReadClient,runExport} from './ops/sales-comparison-export.mjs';
import {orderComposition} from './order-composition.mjs';
const pair=generateKeyPairSync('rsa',{modulusLength:3072,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
const range=year=>({year,from:Math.floor(Date.parse(year+'-10-01T00:00:00+03:00')/1000),to:Math.floor(Date.parse(year+'-12-13T16:58:58+03:00')/1000)});
const request=()=>({ranges:[range(2025),range(2026)],recipientPublicKeyPem:pair.publicKey,requestId:'a'.repeat(32)});
test('sales export validates matching years and only accepts a public RSA3072 recipient',()=>{
 assert.equal(validateRequest(request()).ranges.length,2);
 assert.throws(()=>validateRequest({...request(),ranges:[range(2025),range(2025)]}),/RANGES/);
 assert.throws(()=>validateRequest({...request(),ranges:[{...range(2025),year:2026},range(2025)]}),/YEAR_MISMATCH/);
 assert.throws(()=>validateRequest({...request(),recipientPublicKeyPem:pair.privateKey}),/PUBLIC_KEY_REQUIRED/);
});
test('encrypted artifact contains no plaintext and authenticates all report bytes',()=>{
 const value={revenue:1234567,privateComposition:'synthetic-private-product'},encrypted=encryptReport(value,pair.publicKey);
 assert.ok(!JSON.stringify(encrypted).includes(value.privateComposition));
 const key=privateDecrypt({key:pair.privateKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(encrypted.wrappedKey,'base64'));
 const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(encrypted.iv,'base64'));decipher.setAuthTag(Buffer.from(encrypted.tag,'base64'));
 assert.deepEqual(JSON.parse(Buffer.concat([decipher.update(Buffer.from(encrypted.ciphertext,'base64')),decipher.final()]).toString()),value);
});
test('normalized lead keeps quantity/payment inputs but excludes customer names, contacts, addresses and URLs',()=>{
 const lead={id:1,created_at:range(2026).from,pipeline_id:10,status_id:20,price:2400,name:'Тестовый Снегострой Иванов',custom_fields_values:[{field_id:1,field_name:'Состав заказа',values:[{value:'Снегострой (1_Red_2027) - 2 шт'}]},{field_id:2,field_name:'Оплачено',field_type:'checkbox',values:[{value:true}]},{field_id:3,field_name:'Телефон',values:[{value:'+79991234567'}]},{field_id:4,field_name:'DELIVERY_ADDRESS',values:[{value:'private-address'}]},{field_id:5,field_name:'Этикетка',values:[{value:'https://private.example/pdf?key=private'}]}]};
 const value=normalizeLead(lead,{compositionOf:orderComposition,stages:new Map([[20,'Напечатано']])});
 assert.equal(value.composition,'Снегострой (1_Red_2027) - 2 шт');assert.equal(value.fields[0].values[0].value,true);assert.equal(value.titleMachineHint,true);assert.equal(value.titleTestHint,true);
 const text=JSON.stringify(value);for(const secret of ['Иванов','+79991234567','private-address','private.example'])assert.ok(!text.includes(secret));
});
test('read client follows all pages, deduplicates IDs and never uses mutation methods',async()=>{
 const calls=[],client=createReadClient({readCredentials:async()=>({accessToken:'synthetic-token'}),spacingMs:0,fetcher:async(url,options)=>{calls.push({url,method:options.method});const page=new URL(url).searchParams.get('page');return Response.json(page==='1'?{_embedded:{leads:[{id:1},{id:2}]},_links:{next:{href:'ignored'}}}:{_embedded:{leads:[{id:2},{id:3}]}});}});
 assert.deepEqual((await client.collection('/api/v4/leads?x=1','leads')).map(value=>value.id),[1,2,3]);assert.deepEqual(calls.map(value=>value.method),['GET','GET']);
 assert.ok(calls.every(value=>new URL(value.url).hostname==='snegostroy.amocrm.ru'));
});
test('report export applies local date bounds and saves only encrypted output for transfer',async t=>{
 const folder=await mkdtemp(join(tmpdir(),'sales-encrypted-'));t.after(()=>rm(folder,{recursive:true,force:true}));
 let calls=0;const client={get:async()=>({currency:'RUB'}),collection:async(path,key)=>{
  if(key==='pipelines')return [{id:10,name:'Orders',_embedded:{statuses:[{id:20,name:'Напечатано'}]}}];
  if(key==='custom_fields')return [];
  const year=++calls===1?2025:2026;return [{id:year,created_at:range(year).from,pipeline_id:10,status_id:20,price:1000,custom_fields_values:[]},{id:year+10,created_at:range(year).to+1,pipeline_id:10,status_id:20}];
 }};
 const result=await runExport(request(),{client,compositionOf:orderComposition,folder});
 const normalized=JSON.parse(await readFile(join(result.directory,'normalized-report.json'),'utf8'));assert.equal(normalized.years['2025'].items.length,1);assert.equal(normalized.years['2026'].diagnostics.outOfRangeSkipped,1);
 assert.equal(JSON.parse(await readFile(join(result.directory,'report.enc.json'),'utf8')).algorithm,'RSA-OAEP-SHA256+A256GCM');
});
