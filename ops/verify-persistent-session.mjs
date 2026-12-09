// Owner-only verification. Never output passwords, cookies or session hashes.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const credentials=JSON.parse(await readFile('/root/amo-dashboard-credentials.json','utf8'));
const origin=new URL(credentials.url).origin;
const request=(path,body,cookie)=>fetch(origin+path,{method:'POST',redirect:'error',headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
let cookie;
try{
  const response=await request('/api/auth/login',{username:credentials.username,password:credentials.password});assert.equal(response.status,200);
  const header=response.headers.get('set-cookie');cookie=header.split(';')[0];
  assert.match(header,/HttpOnly/);assert.match(header,/Secure/);assert.ok(Number(header.match(/Max-Age=(\d+)/)[1])>=300*86400);
  const key=createHash('sha256').update(cookie.slice(cookie.indexOf('=')+1)).digest('hex');
  const saved=JSON.parse(await readFile('/var/lib/amo/auth-sessions.json','utf8'));
  assert.ok(saved.sessions.some(([id])=>id===key));
  assert.equal((await fetch(origin+'/api/auth/session',{headers:{Cookie:cookie}})).status,200);
  assert.equal((await request('/api/auth/logout',{},cookie)).status,200);cookie=null;
  const after=JSON.parse(await readFile('/var/lib/amo/auth-sessions.json','utf8'));assert.ok(!after.sessions.some(([id])=>id===key));
  console.log(JSON.stringify({persistentLogin:true,longLivedSecureCookie:true,logoutPersisted:true,physicalPrints:0}));
}finally{if(cookie)await request('/api/auth/logout',{},cookie);}
