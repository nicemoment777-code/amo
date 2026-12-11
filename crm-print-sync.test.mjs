import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {pathToFileURL} from 'node:url';
import {createPrintDevices} from './print-devices.mjs';import {createCrmPrintSync} from './crm-print-sync.mjs';
async function setup(t){const dir=await mkdtemp(join(tmpdir(),'crm-print-worker-'));t.after(()=>rm(dir,{recursive:true,force:true}));let clock=100000;const file=pathToFileURL(join(dir,'devices.json'));const devices=await createPrintDevices(file,{now:()=>clock});return {devices,file,now:()=>clock,tick:ms=>clock+=ms};}

test('persistent outbox changes CRM once, updates cache, and never invokes a printer',async t=>{
 const x=await setup(t);await x.devices.markOwnerPrinted(1);let calls=0,changed=0;
 const worker=createCrmPrintSync({printDevices:x.devices,amocrm:{markPrinted:async id=>{calls++;assert.equal(id,'1');return {changed:true,outcome:'updated',statusId:20,stageName:'Напечатано'};}},onChanged:async(id,result)=>{changed++;assert.equal(id,'1');assert.equal(result.statusId,20);}});
 assert.deepEqual(await worker.run(),{processed:1,updated:1,skipped:0,failed:0});assert.equal(calls,1);assert.equal(changed,1);assert.equal(worker.status().pending,0);
 const restored=await createPrintDevices(x.file,{now:x.now}),again=createCrmPrintSync({printDevices:restored,amocrm:{markPrinted:()=>assert.fail('Completed outbox repeated')}});await again.run();assert.equal(again.status().pending,0);
});

test('provider outage preserves printed history and retries metadata only after durable backoff',async t=>{
 const x=await setup(t);await x.devices.markOwnerPrinted(1);await x.devices.markOwnerPrinted(2);let calls=0,fail=true;
 const worker=createCrmPrintSync({printDevices:x.devices,amocrm:{markPrinted:async()=>{calls++;if(fail)throw Object.assign(Error('private provider message'),{retryAfterMs:120000});return {changed:false,outcome:'already-printed',statusId:20};}}});
 await worker.run();assert.equal(calls,1);assert.equal(worker.status().pending,2);assert.doesNotMatch(worker.status().lastError,/private provider/);assert.equal(x.devices.history().printed['1'].status,'owner-marked');
 // The failed order is delayed; another order can succeed when the provider recovers.
 fail=false;await worker.run();assert.equal(calls,2);assert.equal(worker.status().pending,1);
 x.tick(119999);await worker.run();assert.equal(calls,2);x.tick(1);await worker.run();assert.equal(calls,3);assert.equal(worker.status().pending,0);
});

test('configuration failures require action and parallel wakeups do not duplicate a CRM request',async t=>{
 const x=await setup(t);await x.devices.markOwnerPrinted(1);let calls=0,release;const wait=new Promise(resolve=>release=resolve);
 const worker=createCrmPrintSync({printDevices:x.devices,amocrm:{markPrinted:async()=>{calls++;await wait;throw Object.assign(Error('bad stages'),{actionRequired:true});}}});
 const one=worker.run(),two=worker.run();assert.equal(one,two);release();await Promise.all([one,two]);assert.equal(calls,1);assert.equal(worker.status().blocked,1);assert.match(worker.status().lastError,/уникальные этапы/);
});

test('crash after a successful CRM mutation before durable acknowledgement is safe to reconcile',async t=>{
 const x=await setup(t);await x.devices.markOwnerPrinted(1);let stage='documents',patches=0;
 const markPrinted=async()=>{if(stage==='printed')return {changed:false,outcome:'already-printed',statusId:20};stage='printed';patches++;return {changed:true,outcome:'updated',statusId:20};};
 const broken={...x.devices,crmResult:async()=>{throw Error('disk unavailable');}},worker=createCrmPrintSync({printDevices:broken,amocrm:{markPrinted}});
 await assert.rejects(worker.run(),/disk unavailable/);assert.equal(x.devices.crmPending().length,1);
 const restored=await createPrintDevices(x.file,{now:x.now}),retry=createCrmPrintSync({printDevices:restored,amocrm:{markPrinted}});await retry.run();assert.equal(patches,1);assert.equal(retry.status().pending,0);
});

test('uncertain reservations and CRM-shipped archival never create a status-update request',async t=>{
 const x=await setup(t);await x.devices.claim(1,'device');await x.devices.markShipped([{id:2,shipped:true},{id:3,createdAt:1}]);
 const worker=createCrmPrintSync({printDevices:x.devices,amocrm:{markPrinted:()=>assert.fail('No confirmed physical print')}});assert.deepEqual(await worker.run(),{processed:0,updated:0,skipped:0,failed:0});
});

test('failed sync stores only allowlisted HTTP diagnostics and never the provider message',async t=>{
 const x=await setup(t);await x.devices.markOwnerPrinted(1);
 const worker=createCrmPrintSync({printDevices:x.devices,amocrm:{markPrinted:()=>{throw Object.assign(Error('private order body, URL and credentials'),{httpStatus:400,errorKind:'http-patch'});}}});
 await worker.run();let disk=JSON.parse(await readFile(x.file,'utf8'));assert.equal(disk.crmPrintSync['1'].diagnosticHttpStatus,400);assert.equal(disk.crmPrintSync['1'].diagnosticErrorKind,'http-patch');assert.match(worker.status().lastError,/HTTP 400/);assert.doesNotMatch(JSON.stringify(disk),/private order|credentials/);
 x.tick(60000);const pending=x.devices.crmPending()[0];await x.devices.crmResult('1',pending.version,{ok:false,httpStatus:'private URL',errorKind:'private credentials'});
 disk=JSON.parse(await readFile(x.file,'utf8'));assert.equal(disk.crmPrintSync['1'].diagnosticHttpStatus,null);assert.equal(disk.crmPrintSync['1'].diagnosticErrorKind,'unknown');assert.doesNotMatch(JSON.stringify(disk),/private URL|private credentials/);
});
