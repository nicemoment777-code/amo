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

test('only one browser owns printing; stale heartbeats never steal it back; close/expiry/logout fail closed',()=>{
 let clock=1000,live=true;const p=createBrowserPresence({now:()=>clock,sessionActive:()=>live});
 assert.equal(p.allows('A'),false);
 const a=p.acquire('s1','a'.repeat(32),'A');assert.equal(p.allows('A'),true);
 const b=p.acquire('s2','b'.repeat(32),'B');assert.equal(p.allows('A'),false);assert.equal(p.allows('B'),true);
 assert.equal(p.renew('s1','a'.repeat(32),a.lease).active,false);
 p.release('s1','a'.repeat(32),a.lease);assert.equal(p.allows('B'),true);
 clock+=90001;assert.equal(p.allows('B'),false);
 assert.equal(p.renew('s2','b'.repeat(32),b.lease).active,true);
 live=false;assert.equal(p.allows('B'),false);assert.equal(p.renew('s2','b'.repeat(32),b.lease).active,false);
 live=true;p.releaseSession('s2');assert.equal(p.allows('B'),false);
 assert.equal(createBrowserPresence().allows('B'),false);
});

test('restart recovery takes only a vacant slot, never another browser lease',()=>{
  const a='a'.repeat(32),b='b'.repeat(32),p=createBrowserPresence();
  assert.equal(p.renew('s1',a,'old-lease').recoverable,true);
  const first=p.resume('s1',a,'A');assert.equal(first.active,true);
  p.acquire('s2',b,'B');assert.equal(p.renew('s1',a,first.lease).recoverable,false);
  assert.equal(p.resume('s1',a,'A').active,false);assert.equal(p.allows('B'),true);
  assert.equal(p.resume('s2',b,'B').active,false);
});

test('authenticated browser survives HTTP server restart and resumes only its local module',async t=>{
  const folder=await mkdtemp(tmpdir()+'/presence-restart-');t.after(()=>rm(folder,{recursive:true,force:true}));
  const origin='https://example.test',password='test-only-restart',a='a'.repeat(32),b='b'.repeat(32);
  const config={NODE_ENV:'production',APP_ORIGIN:origin,DASHBOARD_USERNAME:'admin',DASHBOARD_PASSWORD_HASH:await hashPassword(password)};
  let server,base;
  async function start(){
    const auth=createAuth(config,{sessionFile:folder+'/sessions.json'}),control=await createBrowserControl(pathToFileURL(folder+'/commands.json'));
    control.publish('legacy:'+a,{snapshot:{items:[],printers:[]}});control.publish('legacy:'+b,{snapshot:{items:[],printers:[]}});
    server=createApp({sync:{},auth,amocrm:{},browserControl:control});
    await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;
  }
  async function stop(){await new Promise(r=>{server.close(r);server.closeAllConnections();});}
  const post=async(path,body,cookie)=>fetch(base+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body)});
  await start();
  const cookie=(await post('/api/auth/login',{username:'admin',password})).headers.get('set-cookie').split(';')[0];
  const lease=await (await post('/api/browser/presence/acquire',{client:a,localClient:a},cookie)).json();await stop();
  await start();
  try{
    const renewed=await post('/api/browser/presence/renew',{client:a,lease:lease.lease},cookie);assert.equal(renewed.status,200);assert.equal((await renewed.json()).recoverable,true);
    assert.equal((await (await post('/api/browser/presence/resume',{client:a,localClient:a},cookie)).json()).active,true);
    await post('/api/browser/presence/acquire',{client:b,localClient:b},cookie);
    assert.equal((await (await post('/api/browser/presence/resume',{client:a,localClient:a},cookie)).json()).active,false);
  }finally{await stop();}
});

test('server refuses claims from closed, remote or legacy background modules and permits completion only as data',async()=>{
 const folder=await mkdtemp(tmpdir()+'/browser-presence-');
 const password='test-browser-password',origin='https://example.test';
 const auth=createAuth({NODE_ENV:'production',APP_ORIGIN:origin,DASHBOARD_USERNAME:'admin',DASHBOARD_PASSWORD_HASH:await hashPassword(password)});
 const control=await createBrowserControl(pathToFileURL(folder+'/queue.json'));
 const token='t'.repeat(43),a='a'.repeat(32),b='b'.repeat(32);let claims=0,completions=0;
 control.publish('legacy:'+a,{snapshot:{items:[],printers:[]}});control.publish('legacy:'+b,{snapshot:{items:[],printers:[]}});
 const server=createApp({sync:{},auth,amocrm:{},browserControl:control,printAgentHash:createHash('sha256').update(token).digest('hex'),printDevices:{claim:async()=>{claims++;return {claimed:true};},complete:async()=>{completions++;return {ok:true};}}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 try{
  const post=(path,body,headers={})=>fetch(base+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  const login=await post('/api/auth/login',{username:'admin',password});const cookie=login.headers.get('set-cookie').split(';')[0];
  const claim=client=>post('/api/print-agent/claim',{id:1},{Authorization:'Bearer '+token,'X-Print-Client':client});
  assert.equal((await claim(a)).status,423);assert.equal(claims,0);
  const first=await (await post('/api/browser/presence/acquire',{client:a,localClient:a},{Cookie:cookie})).json();
  assert.equal((await claim(a)).status,200);assert.equal((await claim(b)).status,423);
  const second=await (await post('/api/browser/presence/acquire',{client:b,localClient:b},{Cookie:cookie})).json();
  assert.equal((await claim(a)).status,423);assert.equal((await claim(b)).status,200);
  assert.equal((await (await post('/api/browser/presence/renew',{client:a,lease:first.lease},{Cookie:cookie})).json()).active,false);
  await post('/api/browser/presence/release',{client:b,lease:second.lease},{Cookie:cookie});assert.equal((await claim(b)).status,423);
  assert.equal((await post('/api/print-agent/complete',{id:1},{Authorization:'Bearer '+token})).status,200);assert.equal(completions,1);
  await post('/api/browser/presence/acquire',{client:a,localClient:a},{Cookie:cookie});await post('/api/auth/logout',{}, {Cookie:cookie});assert.equal((await claim(a)).status,423);
  assert.equal(claims,2);
 }finally{await new Promise(r=>server.close(r));await rm(folder,{recursive:true,force:true});}
});
