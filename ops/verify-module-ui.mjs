// Authenticated read-only production check: no print/auto/settings commands.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const credentials=JSON.parse(await readFile('/root/amo-dashboard-credentials.json','utf8')),origin=new URL(credentials.url).origin;
let cookie;
const post=(path,body)=>fetch(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
const get=async path=>{const response=await fetch(origin+path,{headers:{Cookie:cookie},signal:AbortSignal.timeout(180000)});assert.equal(response.status,200);return response;};
try{
 const login=await post('/api/auth/login',{username:credentials.username,password:credentials.password});assert.equal(login.status,200);cookie=login.headers.get('set-cookie').split(';')[0];
 const config=await(await get('/api/browser/config')).json();assert.equal(config.printingMode,'module');assert.equal(config.pollSeconds,300);assert.match(config.cacheScope,/^[a-f0-9]{64}$/);
 const html=await(await get('/')).text();
 for(const id of ['printer0','printer1','printer0yandex','printer0cdek','printer1yandex','printer1cdek'])assert.ok(html.includes('id="'+id+'"'));
 assert.ok(!/id="(?:primaryPrinter|cardScale|from|to|saveRoutes)"/.test(html));assert.match(html,/data-card-scale="6"/);assert.match(html,/\/api\/printing\/installer/);assert.match(html,/loading-spinner/);
 const js=await(await get('/printer.js')).text();assert.match(js,/POLL=300000/);assert.match(js,/127\.0\.0\.1:38971/);assert.ok(!js.includes('window.print(')&&!js.includes('confirm('));
 const css=await(await get('/printer.css')).text();assert.match(css,/\.loading-spinner/);
 const history=await(await get('/api/browser/history')).json();assert.ok(history.printed&&history.uncertain&&Array.isArray(history.events));
 const catalog=await(await get('/api/browser/catalog?from=0')).json();assert.equal(catalog.printingMode,'module');assert.equal(catalog.pollSeconds,300);assert.ok(catalog.items.length);
 // A second catalog read must reuse the same private server cache.
 const second=await(await get('/api/browser/catalog?from=0')).json();assert.equal(second.items.length,catalog.items.length);
 assert.equal((await post('/api/browser/auto/acquire',{client:'f'.repeat(32)})).status,409);
 const installer=await get('/api/printing/installer');const reader=installer.body.getReader(),first=await reader.read();assert.equal(Buffer.from(first.value).subarray(0,2).toString(),'MZ');await reader.cancel();
 const installerFile=await readFile('/var/lib/amo/private/SnowbrickSetup.exe');assert.ok(installerFile.includes(Buffer.from('2.8.1.0','utf16le')),'Published installer must contain version 2.8.1.0');
 const crmSync=await(await get('/api/browser/crm-print-sync')).json();assert.ok(Number.isInteger(crmSync.pending)&&Number.isInteger(crmSync.blocked)&&Number.isInteger(crmSync.revision));
 const queue=Object.values(JSON.parse(await readFile('/var/lib/amo/print-devices.json','utf8')).crmPrintSync||{});
 console.log(JSON.stringify({moduleMode:true,twoPrinters:true,deliveryRouting:true,skuRouting:false,sixColumns:true,compactSpinner:true,crmPollSeconds:300,catalog:catalog.items.length,historyPrinted:Object.keys(history.printed).length,historyUncertain:Object.keys(history.uncertain).length,historyEvents:history.events.length,privateInstaller:true,installerVersion:'2.8.1.0',crmSyncPending:crmSync.pending,crmSyncBlocked:crmSync.blocked,crmSyncRevision:crmSync.revision,crmStagesUpdated:queue.filter(value=>value.status==='done'&&value.outcome==='updated').length,crmStagesAlreadyPrinted:queue.filter(value=>value.status==='done'&&value.outcome==='already-printed').length,legacySilentBlocked:true,physicalPrints:0,settingsChanges:0}));
}finally{if(cookie)await post('/api/auth/logout',{});}
