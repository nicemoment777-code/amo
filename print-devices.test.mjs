import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, writeFile, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {createPrintDevices} from './print-devices.mjs';

test('device access needs owner approval, can be revoked and survives restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'print-devices-')); t.after(() => rm(dir,{recursive:true,force:true}));
  const file = pathToFileURL(join(dir,'devices.json'));
  let now = 0; const devices = await createPrintDevices(file, {now:()=>now});
  const token = 'a'.repeat(43), tokenHash = createHash('sha256').update(token).digest('hex');
  const pair = devices.begin({tokenHash}, 'ip');
  assert.equal(devices.authorize(token), null);
  assert.equal(devices.poll(pair).approved,false);
  assert.throws(()=>devices.poll({...pair,pollSecret:'wrong'}));
  await devices.approve({code:pair.code,name:'Склад'});
  assert.equal(devices.poll(pair).approved,true);
  assert.equal(devices.authorize(token),tokenHash);
  const restarted = await createPrintDevices(file);
  assert.equal(restarted.authorize(token),tokenHash);
  await restarted.revoke(tokenHash); assert.equal(restarted.authorize(token),null);
  const expired = devices.begin({tokenHash},'ip'); now=600001;
  assert.throws(()=>devices.poll(expired));
  await assert.rejects(devices.approve({code:expired.code}));
});

test('two computers cannot claim one label, even after restart or interrupted print', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'print-claims-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=pathToFileURL(join(dir,'devices.json')); const service=await createPrintDevices(file);
  const claims=await Promise.all([service.claim(123,'a'),service.claim(123,'b')]);
  assert.deepEqual(claims,[{claimed:true},{claimed:false}]);
  await assert.rejects(service.complete(123,'b'));
  const restart=await createPrintDevices(file);
  assert.deepEqual(await restart.claim(123,'b'),{claimed:false});
  await restart.complete(123,'a');
  assert.deepEqual(await restart.claim(123,'a'),{claimed:false});
  await assert.rejects(restart.claim('invalid','a'));
});

test('shared print history persists, imports idempotently, and never frees a claim', async t => {
  const dir=await mkdtemp(join(tmpdir(),'print-history-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=pathToFileURL(join(dir,'devices.json'));
  let service=await createPrintDevices(file,{now:()=>200000});
  await service.claim(12,'a');
  assert.equal(service.history().printed['12'],undefined);
  assert.equal(service.history().uncertain['12'].status,'reserved-on-server');
  const entry={id:'12',eventId:'a'.repeat(64),at:100,status:'submitted',printer:'P1',mode:'manual'};
  await service.record([entry],'b'); await service.record([entry],'b');
  assert.equal(service.history().events.length,1);
  assert.equal(service.history().printed['12'].status,'submitted');
  assert.deepEqual(await service.claim(12,'c'),{claimed:false});
  await assert.rejects(service.record([{...entry,printer:'P2'}],'b'));
  await assert.rejects(service.record([{...entry,eventId:'b'.repeat(64),status:'uncertain'}],'b'));
  service=await createPrintDevices(file);
  assert.equal(service.history().events.length,1);
  assert.equal(service.history().printed['12'].at,100);
});

test('CRM shipped status is durable, prevents auto claim and preserves driver uncertainty',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'crm-shipped-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=pathToFileURL(join(dir,'devices.json')),devices=await createPrintDevices(file,{now:()=>100000});
  await devices.claim(1,'device');
  await devices.markShipped([{id:1,shipped:true},{id:2,shipped:false},{id:3,shipped:true}]);
  const restarted=await createPrintDevices(file);
  assert.equal(restarted.history().printed['1'].status,'crm-shipped');
  assert.ok(restarted.history().uncertain['1']);
  assert.equal(restarted.history().printed['2'],undefined);
  assert.equal((await restarted.claim(3,'device')).claimed,false);
  assert.equal(restarted.history().events.length,0);
});

test('owner archive cutoff is exclusive midnight Moscow and survives restart',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'owner-cutoff-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=pathToFileURL(join(dir,'devices.json')),service=await createPrintDevices(file);
 const cutoff=Date.parse('2026-10-31T00:00:00+03:00')/1000;
 await service.claim(1,'device');
 await service.markShipped([{id:1,createdAt:cutoff-1},{id:2,createdAt:cutoff},{id:3,createdAt:cutoff+1},{id:4},{id:5,createdAt:0}]);
 const restarted=await createPrintDevices(file),history=restarted.history();
 assert.equal(history.printed['1'].status,'owner-date-archive');assert.ok(history.uncertain['1']);
 for(const id of ['2','3','4','5'])assert.equal(history.printed[id],undefined);
 assert.equal((await restarted.claim(1,'other')).claimed,false);
 assert.equal(history.events.length,0);
});

test('owner can clear only the confirmed reservation for manual retry without enabling auto repeats',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'manual-recovery-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=pathToFileURL(join(dir,'devices.json')),service=await createPrintDevices(file,{now:()=>100000});
 await service.claim(1,'owner');await service.claim(2,'owner');
 await assert.rejects(service.recoverForManualRetry({id:1,expectedAt:100,confirmedNotPrinted:false}));
 await assert.rejects(service.recoverForManualRetry({id:1,expectedAt:99,confirmedNotPrinted:true}));
 await service.recoverForManualRetry({id:1,expectedAt:100,confirmedNotPrinted:true});
 assert.equal(service.history().uncertain['1'],undefined);assert.equal(service.history().printed['1'],undefined);
 assert.ok(service.history().uncertain['2']);assert.equal((await service.claim(1,'owner')).claimed,false);
 const restarted=await createPrintDevices(file);assert.equal((await restarted.claim(1,'owner')).claimed,false);
 await restarted.complete(1,'owner');assert.equal(restarted.history().printed['1'].status,'submitted');
 await assert.rejects(restarted.recoverForManualRetry({id:1,expectedAt:100,confirmedNotPrinted:true}));
});
test('owner mark persists across devices without inventing driver acknowledgement',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'owner-mark-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=pathToFileURL(join(dir,'devices.json')),service=await createPrintDevices(file,{now:()=>100000});
 await service.claim(1,'device');await service.markOwnerPrinted(1);await service.markOwnerPrinted(2);
 await assert.rejects(service.markOwnerPrinted('bad'));
 const restarted=await createPrintDevices(file),history=restarted.history();
 assert.equal(history.printed['1'].status,'owner-marked');assert.ok(history.uncertain['1']);
 assert.equal(history.printed['2'].status,'owner-marked');assert.equal(history.events.length,0);
 assert.equal((await restarted.claim(2,'other')).claimed,false);
});

test('driver acknowledgement and CRM outbox are one durable transaction; duplicate uploads stay complete',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'crm-print-outbox-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=pathToFileURL(join(dir,'devices.json'));let service=await createPrintDevices(file,{now:()=>200000});
 const entry={id:'12',eventId:'a'.repeat(64),at:100,status:'submitted',printer:'P1',mode:'manual'};
 await service.record([entry],'device');const pending=service.crmPending()[0];assert.equal(pending.id,'12');
 const disk=JSON.parse(await readFile(file,'utf8'));assert.equal(Object.keys(disk.events).length,1);assert.equal(disk.crmPrintSync['12'].status,'pending');
 service=await createPrintDevices(file,{now:()=>200000});assert.equal(service.crmPending()[0].version,pending.version);
 await service.crmResult('12',pending.version,{ok:true,outcome:'updated'});const revision=service.crmSyncStatus().revision;
 await service.record([entry],'device');assert.equal(service.crmPending().length,0);assert.equal(service.crmSyncStatus().revision,revision);
 assert.equal(service.crmSyncStatus().pending,0);assert.equal(service.crmSyncStatus().lastSuccessAt,200000);
});

test('failed history write cannot enqueue CRM or invent driver confirmation',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'crm-print-atomic-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=pathToFileURL(join(dir,'devices.json')),service=await createPrintDevices(file,{now:()=>200000});await service.claim(1,'device');
 await mkdir(join(dir,'devices.json.tmp'));
 await assert.rejects(service.record([{id:'1',eventId:'b'.repeat(64),at:100,status:'submitted',printer:'P1'}],'device'));
 assert.equal(service.history().printed['1'],undefined);assert.ok(service.history().uncertain['1']);assert.deepEqual(service.crmPending(),[]);
 const disk=JSON.parse(await readFile(file,'utf8'));assert.equal(disk.jobs['1'].status,'claimed');assert.equal(disk.crmPrintSync['1'],undefined);
});

test('only explicit confirmations enqueue; repeat confirmations and complete ACKs are idempotent',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'crm-print-confirm-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=pathToFileURL(join(dir,'devices.json')),service=await createPrintDevices(file,{now:()=>200000});
 await service.claim(1,'device');await service.markShipped([{id:2,shipped:true},{id:3,createdAt:1}]);await service.browserPreparation([{id:4,message:'missing'}],[]);
 assert.deepEqual(service.crmPending(),[]);
 await service.complete(1,'device');await service.markOwnerPrinted(5);await service.markBrowserPrinted([6]);
 for(const entry of service.crmPending())await service.crmResult(entry.id,entry.version,{ok:true,outcome:'already-printed'});
 const revision=service.crmSyncStatus().revision;
 await service.complete(1,'device');await service.markOwnerPrinted(5);await service.markBrowserPrinted([6]);
 assert.equal(service.crmSyncStatus().revision,revision);assert.equal(service.crmPending().length,0);
});

test('backfill selects only proven prints still in exact documents stage and never repeats completed queue entries',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'crm-print-backfill-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=pathToFileURL(join(dir,'devices.json'));
 await writeFile(file,JSON.stringify({devices:{},jobs:{1:{status:'printed',owner:'a',at:1000},2:{status:'claimed',owner:'a',at:1000},3:{status:'printed',owner:'a',at:1000}},ownerPrinted:{4:{status:'owner-marked'},5:{status:'owner-date-archive'}},shipped:{6:{status:'crm-shipped'}}}));
 const service=await createPrintDevices(file,{now:()=>200000}),items=[1,2,3,4,5,6,7].map(id=>({id,stageName:id===3?'Передано в доставку':'Документы на печать'}));
 await service.enqueuePrintedInDocuments(items);assert.deepEqual(service.crmPending().map(v=>v.id),['1','4']);
 for(const entry of service.crmPending())await service.crmResult(entry.id,entry.version,{ok:true});
 await service.enqueuePrintedInDocuments(items);assert.deepEqual(service.crmPending(),[]);
});

test('a newer real print event protects its queue version from an older in-flight result',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'crm-print-version-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=pathToFileURL(join(dir,'devices.json')),service=await createPrintDevices(file,{now:()=>200000});
 const entry={id:'1',eventId:'a'.repeat(64),at:100,status:'submitted',printer:'P1'};await service.record([entry],'device');const first=service.crmPending()[0];
 await service.record([{...entry,eventId:'b'.repeat(64),at:101}],'device');const second=service.crmPending()[0];assert.notEqual(second.version,first.version);
 assert.deepEqual(await service.crmResult('1',first.version,{ok:true}),{recorded:false});assert.equal(service.crmPending()[0].version,second.version);
});
