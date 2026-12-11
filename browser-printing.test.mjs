import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,readdir,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {pathToFileURL} from 'node:url';
import {createBrowserPrinting} from './browser-printing.mjs';import {createPrintDevices} from './print-devices.mjs';import {createBrowserControl} from './browser-control.mjs';import {createApp} from './http-app.mjs';
async function setup(t){const folder=await mkdtemp(join(tmpdir(),'browser-only-'));t.after(()=>rm(folder,{recursive:true,force:true}));const devices=await createPrintDevices(pathToFileURL(join(folder,'devices.json')));let count=0,clock=1000;
 const amo={printCandidates:async()=>{count++;return {items:[{id:1,createdAt:10,composition:'(RED)',hasLabel:true,deliveryService:'yandex'}]};},printLabel:async id=>{if(String(id)==='2')throw Error('private URL must never escape');return {url:'https://labels.example.test/source',item:{id:Number(id),composition:'(RED)',deliveryService:'yandex'}};}};
 const options={folder:join(folder,'archive'),amocrm:amo,printDevices:devices,labelHosts:['labels.example.test'],now:()=>clock,download:async()=>new Response('%PDF-fake-test-only'),builder:async items=>({pdf:Buffer.from('%PDF-prepared-test-only'),ids:items.map(v=>v.id),errors:[]})};
 return {folder,devices,amo,options,service:createBrowserPrinting(options),calls:()=>count,tick:(ms=300000)=>clock+=ms};}
async function ready(service,id){let job;for(let i=0;i<100;i++){job=await service.job(id,'admin');if(job.status!=='preparing')return job;await new Promise(r=>setTimeout(r,5));}throw Error('Preparation did not finish');}
test('CRM catalog is shared for five minutes and persists the real snapshot',async t=>{const x=await setup(t);await Promise.all([x.service.catalog(0),x.service.catalog(1)]);assert.equal(x.calls(),1);assert.equal(JSON.parse(await readFile(join(x.folder,'archive/orders.json'),'utf8')).items[0].id,1);x.tick(299999);await x.service.catalog();assert.equal(x.calls(),1);x.tick(1);await x.service.catalog();assert.equal(x.calls(),2);});
test('an unavailable CRM restores the saved snapshot after server restart without fabricating orders',async t=>{const x=await setup(t);await x.service.catalog();x.tick();const restored=createBrowserPrinting({...x.options,amocrm:{printCandidates:async()=>{throw Error('offline');}}});const result=await restored.catalog();assert.equal(result.stale,true);assert.equal(result.items.length,1);assert.equal(result.items[0].id,1);});

test('restart and tab filters reuse a fresh disk catalog without requesting CRM again',async t=>{const x=await setup(t);await x.service.catalog();const restored=createBrowserPrinting(x.options);assert.equal((await restored.catalog(10)).items.length,1);assert.equal((await restored.catalog(11)).items.length,0);assert.equal((await restored.item(1)).id,1);assert.equal(x.calls(),1);});

test('CRM printed-stage updates patch memory and disk without increasing five-minute polling',async t=>{
 const x=await setup(t);let stageName='Документы на печать',statusId=10;
 const options={...x.options,amocrm:{...x.amo,printCandidates:async()=>{const data=await x.amo.printCandidates();return {...data,items:data.items.map(item=>({...item,statusId,stageName,searchText:'private local search'}))};}}};
 const service=createBrowserPrinting(options);await service.catalog();await service.markCrmPrinted(1,{statusId:20,stageName:'Напечатано'});
 assert.equal((await service.catalog()).items[0].stageName,'Напечатано');assert.equal(x.calls(),1);
 const restored=createBrowserPrinting(options);assert.equal((await restored.catalog()).items[0].statusId,20);assert.equal(x.calls(),1);
 x.tick(299999);await service.catalog();assert.equal(x.calls(),1);
 // The next scheduled CRM snapshot is authoritative, including an explicit later/manual status change.
 stageName='Передано в доставку';statusId=30;x.tick(1);assert.equal((await service.catalog()).items[0].stageName,'Передано в доставку');assert.equal(x.calls(),2);
 stageName='Документы на печать';statusId=10;x.tick();assert.equal((await service.catalog()).items[0].statusId,10);assert.equal(x.calls(),3);
});

test('a status update during catalog preparation patches the older in-flight snapshot',async t=>{
 const x=await setup(t);let release;const wait=new Promise(resolve=>release=resolve);
 const service=createBrowserPrinting({...x.options,amocrm:{...x.amo,printCandidates:async()=>{await wait;const data=await x.amo.printCandidates();return {...data,items:data.items.map(item=>({...item,statusId:10,stageName:'Документы на печать'}))};}}});
 const pending=service.catalog(),changed=service.markCrmPrinted(1,{statusId:20,stageName:'Напечатано'});release();await changed;
 assert.equal((await pending).items[0].statusId,20);assert.equal((await service.catalog()).items[0].statusId,20);assert.equal(x.calls(),1);
});

test('concurrent label requests share one download and a restart reads the archived bytes',async t=>{
 const x=await setup(t);let downloads=0,metadata=0;const options={...x.options,amocrm:{...x.amo,printLabel:async id=>{metadata++;return x.amo.printLabel(id);}},download:async()=>{downloads++;return new Response('%PDF-private-cached');}};
 const service=createBrowserPrinting(options),results=await Promise.all([service.label(1),service.label(1)]);
 assert.equal(downloads,1);assert.equal(metadata,1);assert.equal(results[0].content.toString(),'%PDF-private-cached');
 const restored=createBrowserPrinting(options);assert.equal((await restored.label(1)).content.toString(),'%PDF-private-cached');assert.equal(downloads,1);assert.equal(metadata,2);
 const files=await readdir(join(x.folder,'archive/labels/yandex'));assert.equal(files.filter(v=>v.endsWith('.pdf')).length,1);assert.ok(files.every(v=>!v.includes('source')));
});

test('changed label source keeps the old PDF and downloads the new version',async t=>{
 const x=await setup(t);let version=1,downloads=0;const service=createBrowserPrinting({...x.options,amocrm:{...x.amo,printLabel:async id=>({...(await x.amo.printLabel(id)),url:'https://labels.example.test/version-'+version})},download:async()=>{downloads++;return new Response('%PDF-version-'+version);}});
 assert.equal((await service.label(1)).content.toString(),'%PDF-version-1');version=2;x.tick();await service.catalog();
 assert.equal((await service.label(1)).content.toString(),'%PDF-version-2');assert.equal(downloads,2);
 const files=await readdir(join(x.folder,'archive/labels/yandex'));assert.equal(files.filter(v=>v.endsWith('.pdf')).length,2);
});

test('a damaged PDF archive is downloaded again instead of being sent to the module',async t=>{
 const x=await setup(t);let downloads=0;const service=createBrowserPrinting({...x.options,download:async()=>{downloads++;return new Response('%PDF-original');}});
 await service.label(1);const folder=join(x.folder,'archive/labels/yandex'),file=(await readdir(folder)).find(v=>v.endsWith('.pdf'));
 await writeFile(join(folder,file),'%PDF-corrupted');assert.equal((await service.label(1)).content.toString(),'%PDF-original');assert.equal(downloads,2);
});
test('browser batch skips a missing label, archives PDF, and never marks it printed before explicit confirmation',async t=>{const x=await setup(t),{id}=await x.service.start([1,2,1],'admin');const job=await ready(x.service,id);assert.equal(job.status,'ready',JSON.stringify(job));assert.deepEqual(job.ids,['1']);assert.equal(job.errors.length,1);assert.doesNotMatch(JSON.stringify(job),/private URL|https:/);assert.equal(x.devices.history().printed['1'],undefined);assert.ok(x.devices.history().errors['2']);await assert.rejects(x.service.pdf(id,'other-user'));assert.match((await x.service.pdf(id,'admin')).toString(),/^%PDF/);const restored=createBrowserPrinting(x.options);assert.equal((await restored.job(id,'admin')).status,'ready');await restored.confirm(id,'admin');await restored.confirm(id,'admin');assert.equal(x.devices.history().printed['1'].status,'browser-confirmed');assert.equal(x.devices.history().printed['2'],undefined);});
test('HTTP browser printing works without any published computer, rejects unauthenticated and cross-site actions',async t=>{const x=await setup(t),control=await createBrowserControl(pathToFileURL(join(x.folder,'control.json'))),auth={enabled:true,origin:'https://example.test',session:req=>req.headers.cookie==='owner=valid'?{username:'admin'}:null};const server=createApp({sync:{},auth,amocrm:x.amo,printDevices:x.devices,browserControl:control,browserPrinting:x.service});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const url='http://127.0.0.1:'+server.address().port;
 const post=(path,origin='https://example.test',cookie='owner=valid')=>fetch(url+path,{method:'POST',headers:{Cookie:cookie,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({ids:[1,2]})});
 assert.equal((await post('/api/browser/print-jobs','https://example.test','')).status,401);assert.equal((await post('/api/browser/print-jobs','https://evil.test')).status,403);
 const response=await post('/api/browser/print-jobs');assert.equal(response.status,202);const {id}=await response.json();await ready(x.service,id);const pdf=await fetch(url+'/api/browser/print-jobs/'+id+'/pdf',{headers:{Cookie:'owner=valid'}});assert.equal(pdf.status,200);assert.equal(pdf.headers.get('content-type'),'application/pdf');assert.deepEqual(control.list(),[]);assert.equal(Object.keys(x.devices.history().printed).length,0);
});
