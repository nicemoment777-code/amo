import {readFile,writeFile,rename,chmod} from 'node:fs/promises';
import {randomBytes,scryptSync} from 'node:crypto';
import {execFileSync} from 'node:child_process';

let password='';for await(const chunk of process.stdin)password+=chunk;
password=password.replace(/\r?\n$/,'');
if(password.length<6||password.length>256||/[\r\n]/.test(password))throw Error('Invalid password input');
const file='/root/amo-dashboard-credentials.json';
const credentials=JSON.parse(await readFile(file,'utf8'));
const previous=credentials.password;
const salt=randomBytes(16).toString('hex');
const hash='scrypt$'+salt+'$'+scryptSync(password,salt,64).toString('hex');
let env=await readFile('/etc/amo.env','utf8');
if(!/^DASHBOARD_PASSWORD_HASH=.*$/m.test(env))throw Error('Authentication hash missing');
env=env.replace(/^DASHBOARD_PASSWORD_HASH=.*$/m,()=>"DASHBOARD_PASSWORD_HASH='"+hash+"'");
async function atomic(path,text){await writeFile(path+'.rotate-next',text,{mode:0o600});await chmod(path+'.rotate-next',0o600);await rename(path+'.rotate-next',path);}
credentials.password=password;
await atomic(file,JSON.stringify(credentials,null,2)+'\n');
await atomic('/root/amo-dashboard-credentials.txt',`URL=${credentials.url}\nUSER=${credentials.username}\nPASSWORD=${password}\n`);
await atomic('/etc/amo.env',env);
execFileSync('systemctl',['restart','amo.service'],{stdio:'pipe'});
let ready=false;
for(let n=0;n<30;n++){try{const r=await fetch('http://127.0.0.1:3080/healthz');if(r.ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,1000));}
if(!ready)throw Error('Service did not become healthy');
const origin=new URL(credentials.url).origin;
async function login(value){return fetch('http://127.0.0.1:3080/api/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({username:credentials.username,password:value})});}
const response=await login(password);
if(response.status!==200)throw Error('New login verification failed');
if(previous!==password&&(await login(previous)).status!==401)throw Error('Previous password remains valid');
const cookie=response.headers.get('set-cookie')?.split(';')[0];
await fetch('http://127.0.0.1:3080/api/auth/logout',{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},body:'{}'});
console.log('PASSWORD_ROTATED_NEW_LOGIN_OK_PREVIOUS_REJECTED');
