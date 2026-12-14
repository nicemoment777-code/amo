import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createBrowserPresence} from './browser-presence.mjs';
import {createBrowserControl} from './browser-control.mjs';
import {createAuth,hashPassword} from './auth.mjs';
import {createApp} from './http-app.mjs';

test('закреплённая станция работает без браузера и не отдаёт печать второму ПК',async()=>{
 const folder=await mkdtemp(tmpdir()+'/browser-presence-');
 const password='test-browser-password',origin='https://example.test';
 const auth=createAuth({NODE_ENV:'production',APP_ORIGIN:origin,DASHBOARD_USERNAME:'admin',DASHBOARD_PASSWORD_HASH:await hashPassword(password)});
 const control=await createBrowserControl(pathToFileURL(folder+'/queue.json'));
 const token='t'.repeat(43),a='a'.repeat(32),b='b'.repeat(32);let claims=0,completions=0;
 control.publish('legacy:'+a,{snapshot:{moduleVersion:'2.8.1',items:[],printers:[]}});control.publish('legacy:'+b,{snapshot:{moduleVersion:'2.8.1',items:[],printers:[]}});
 const server=createApp({printingMode:'module',stationHash:createHash('sha256').update(a).digest('hex'),sync:{},auth,amocrm:{},browserControl:control,printAgentHash:createHash('sha256').update(token).digest('hex'),printDevices:{claim:async()=>{claims++;return {claimed:true};},complete:async()=>{completions++;return {ok:true};}}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 try{
  const post=(path,body,headers={})=>fetch(base+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  const login=await post('/api/auth/login',{username:'admin',password});const cookie=login.headers.get('set-cookie').split(';')[0];
  const claim=client=>post('/api/print-agent/claim',{id:1},{Authorization:'Bearer '+token,'X-Print-Client':client});
  const presence=async client=>(await fetch(base+'/api/print-agent/browser/presence',{headers:{Authorization:'Bearer '+token,'X-Print-Client':client}})).json();
  const first=await presence(a);
  assert.equal(first.active,true);
  assert.equal((await presence(b)).active,false);
  assert.equal((await claim(a)).status,200);
  assert.equal((await claim(b)).status,423);
  assert.equal((await post('/api/browser/presence/acquire',{client:b,localClient:b},{Cookie:cookie})).status,423);
  const local=await (await post('/api/browser/presence/acquire',{client:a,localClient:a},{Cookie:cookie})).json();
  assert.equal(local.active,true);
  await post('/api/browser/presence/release',{client:a,lease:local.lease},{Cookie:cookie});
  await post('/api/auth/logout',{}, {Cookie:cookie});
  assert.equal((await presence(a)).lease,first.lease);
  assert.equal((await claim(a)).status,200);
  assert.equal((await claim(b)).status,423);
  assert.equal(claims,2);
 }finally{await new Promise(r=>server.close(r));await rm(folder,{recursive:true,force:true});}
});
