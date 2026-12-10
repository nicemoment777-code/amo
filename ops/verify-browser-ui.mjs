// Owner-only HTTPS check. Preparation saves private PDFs; no driver or confirmation calls.
import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
const credentials=JSON.parse(await readFile('/root/amo-dashboard-credentials.json','utf8')),origin=new URL(credentials.url).origin;
let cookie;const post=(path,body)=>fetch(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
const get=async path=>{const response=await fetch(origin+path,{headers:{Cookie:cookie},signal:AbortSignal.timeout(180000)});assert.equal(response.status,200);return response;};
try{
 const login=await post('/api/auth/login',{username:credentials.username,password:credentials.password});assert.equal(login.status,200);cookie=login.headers.get('set-cookie').split(';')[0];
 const html=await(await get('/')).text();assert.match(html,/модуль не нужен/);assert.ok(!/id="(?:primaryPrinter|device|cardScale|from|to)"/.test(html));assert.match(html,/data-card-scale="6"/);
 const js=await(await get('/printer.js')).text();assert.ok(!js.includes('127.0.0.1:38971')&&!js.includes('presence/acquire'));assert.match(js,/POLL=180000/);
 const launcher=await get('/api/browser/silent-launcher');assert.match(launcher.headers.get('content-disposition'),/Snowbrick-AutoPrint.cmd/);assert.match(await launcher.text(),/kiosk-printing/);
 assert.match(await(await get('/silent-print.js')).text(),/window.print\(\)/);assert.match(await(await get('/auto-print-model.js')).text(),/automaticJobAllowed/);
 const tabs=await(await get('/order-workflow.js')).text();assert.ok(!tabs.includes("['pickup'"));
 assert.equal((await post('/api/browser/presence/acquire',{client:'a'.repeat(32),localClient:'b'.repeat(32)})).status,409);
 const catalog=await(await get('/api/browser/catalog?from=0')).json();
 const candidates=catalog.items.filter(item=>item.hasLabel&&item.skus.length).sort((a,b)=>b.createdAt-a.createdAt).slice(0,3);
 assert.ok(candidates.length);const response=await post('/api/browser/print-jobs',{ids:candidates.map(item=>item.id)});
 if(response.status===409){console.log(JSON.stringify({browserOnly:true,sixColumns:true,crmPollSeconds:180,catalog:catalog.items.length,preparationBusy:true,physicalPrints:0,confirmations:0}));}
 else{
  assert.equal(response.status,202);const {id}=await response.json();let job;
  for(let attempt=0;attempt<180;attempt++){job=await(await get('/api/browser/print-jobs/'+id)).json();if(job.status!=='preparing')break;await new Promise(resolve=>setTimeout(resolve,1000));}
  assert.equal(job.status,'ready');assert.ok(job.ids.length);const pdf=Buffer.from(await(await get('/api/browser/print-jobs/'+id+'/pdf')).arrayBuffer());assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
  const manifest=await(await get('/api/browser/print-jobs/'+id+'/manifest')).json();assert.equal(manifest.pages.length,job.ids.length);const view=await get('/api/browser/print-jobs/'+id+'/print');assert.match(view.headers.get('content-security-policy'),/frame-ancestors 'self'/);assert.match(await view.text(),/silent-print.js/);
  console.log(JSON.stringify({browserOnly:true,silentLauncher:true,printRenderer:true,sixColumns:true,crmPollSeconds:180,catalog:catalog.items.length,prepared:job.ids.length,skipped:job.errors.length,pdfArchived:true,physicalPrints:0,dispatchReservations:0,confirmations:0}));
 }
}finally{if(cookie)await post('/api/auth/logout',{});}
