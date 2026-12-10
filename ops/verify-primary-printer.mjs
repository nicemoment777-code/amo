// Owner-only read-only UI check; never send print/settings commands or expose device names.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const credentials=JSON.parse(await readFile('/root/amo-dashboard-credentials.json','utf8'));
const origin=new URL(credentials.url).origin;
const post=(path,body,cookie)=>fetch(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
let cookie;
try{
 const login=await post('/api/auth/login',{username:credentials.username,password:credentials.password});assert.equal(login.status,200);cookie=login.headers.get('set-cookie').split(';')[0];
 const get=async path=>{const response=await fetch(origin+path,{headers:{Cookie:cookie},signal:AbortSignal.timeout(30000)});assert.equal(response.status,200);return response;};
 const html=await(await get('/')).text();assert.ok(html.includes('id="primaryPrinter"'));assert.ok(!html.includes('id="saveRoutes"'));assert.ok(!html.includes('id="routes"'));
 const js=await(await get('/printer.js')).text();assert.ok(js.includes("$('primaryPrinter').onchange"));assert.ok(js.includes('routes:{enabled:false,routes:[],deliveryPrinters:{}}'));
 const devices=await(await get('/api/browser/devices')).json();
 const states=[];for(const device of devices.devices.filter(v=>v.online)){
  const response=await get('/api/browser/snapshot?device='+encodeURIComponent(device.id)),snapshot=await response.json();
  states.push({busy:!!snapshot.busy,installed:snapshot.printers?.length||0,selectedInstalled:!!snapshot.printers?.includes(snapshot.printer)});
 }
 console.log(JSON.stringify({primaryPrinter:true,articleAssignmentsRemoved:true,onlineComputers:states,physicalPrints:0,settingsChanges:0}));
}finally{if(cookie)await post('/api/auth/logout',{},cookie);}
