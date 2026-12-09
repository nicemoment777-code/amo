// Run once before and once after deployment. The temporary cookie stays on the owner's VPS.
import {readFile,writeFile,unlink} from 'node:fs/promises';
import assert from 'node:assert/strict';
const file='/root/amo-session-restart-check.json';
const credentials=JSON.parse(await readFile('/root/amo-dashboard-credentials.json','utf8')),origin=new URL(credentials.url).origin;
let saved;
try{saved=JSON.parse(await readFile(file,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
const post=(path,body,cookie)=>fetch(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
if(!saved){
  const response=await post('/api/auth/login',{username:credentials.username,password:credentials.password});assert.equal(response.status,200);
  await writeFile(file,JSON.stringify({cookie:response.headers.get('set-cookie').split(';')[0],at:Date.now()}),{mode:0o600});
  console.log('RESTART_SESSION_PREPARED');
}else{
  try{
    assert.ok(Date.now()-saved.at<3600000,'Restart check is stale');
    const response=await fetch(origin+'/api/auth/session',{headers:{Cookie:saved.cookie},signal:AbortSignal.timeout(30000)});assert.equal(response.status,200);
    console.log('RESTART_SESSION_SURVIVED');
  }finally{await post('/api/auth/logout',{},saved.cookie);await unlink(file);}
}
