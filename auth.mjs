import {randomBytes, scrypt as scryptCallback, timingSafeEqual, createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {readFileSync,writeFileSync,renameSync,mkdirSync,chmodSync} from 'node:fs';
import {dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const scrypt = promisify(scryptCallback);
const digest = value => createHash('sha256').update(value).digest();
const same = (a, b) => timingSafeEqual(digest(a), digest(b));

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 6 || password.length > 256) throw new Error('Пароль должен содержать от 6 до 256 символов');
  const salt = randomBytes(16).toString('hex');
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt}$${key.toString('hex')}`;
}

export async function preservePasswordHash(password,previous) {
  if(typeof password==='string'&&password.length<=256&&/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(previous||'')){
    const [,salt,expected]=previous.split('$');
    if(timingSafeEqual(await scrypt(password,salt,64),Buffer.from(expected,'hex')))return previous;
  }
  return hashPassword(password);
}

export function createAuth(env = process.env, {now = Date.now, lifetime = 365 * 24 * 60 * 60 * 1000, rolling = true, sessionFile = null} = {}) {
  const username = env.DASHBOARD_USERNAME;
  const hash = env.DASHBOARD_PASSWORD_HASH;
  const origin = env.APP_ORIGIN;
  const enabled = Boolean(username || hash || origin || env.NODE_ENV === 'production');
  if (!enabled) return {enabled: false, session: () => null};
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(username || '') || !/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(hash || '')) throw new Error('Не настроены реквизиты входа');
  const url = new URL(origin);
  if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol)) throw new Error('APP_ORIGIN должен содержать адрес сайта без пути');
  if (url.protocol !== 'https:' && (env.NODE_ENV === 'production' || !['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error('Для публичного входа требуется HTTPS');
  const secure = url.protocol === 'https:';
  const cookieName = secure ? '__Host-amo_session' : 'amo_session';
  const sessions = new Map(), attempts = new Map();
  const storePath=sessionFile instanceof URL?fileURLToPath(sessionFile):sessionFile;
  const configuration=digest(JSON.stringify([username,hash,origin])).toString('hex');
  const renewalInterval=Math.min(24*60*60*1000,lifetime/4);
  function persist(){
    if(!storePath)return;
    mkdirSync(dirname(storePath),{recursive:true,mode:0o700});
    const temp=storePath+'.tmp';
    writeFileSync(temp,JSON.stringify({version:1,configuration,sessions:[...sessions]}),{mode:0o600});chmodSync(temp,0o600);renameSync(temp,storePath);
  }
  if(storePath){
    try{
      const saved=JSON.parse(readFileSync(storePath,'utf8'));chmodSync(storePath,0o600);
      if(saved.version!==1||!Array.isArray(saved.sessions))throw Error('Invalid session store');
      if(saved.configuration===configuration)for(const entry of saved.sessions){
        if(!Array.isArray(entry)||entry.length!==2||!/^[a-f0-9]{64}$/.test(entry[0])||!Number.isFinite(entry[1]?.expires)||!Number.isFinite(entry[1]?.renewedAt))throw Error('Invalid session entry');
        if(entry[1].expires>now())sessions.set(entry[0],entry[1]);
      }
    }catch(error){if(error.code!=='ENOENT')throw new Error('Не удалось прочитать сохранённые сессии входа');}
  }
  const windowMs = 15 * 60 * 1000;
  let globalAttempts = {until: 0, count: 0};
  const cookie = (token, seconds) => `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? '; Secure' : ''}`;
  function sessionKey(req) {
    const token = (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? digest(token).toString('hex') : null;
  }
  function prune() {
    for (const [key, value] of sessions) if (value.expires <= now()) sessions.delete(key);
    for (const [key, value] of attempts) if (value.until <= now()) attempts.delete(key);
  }
  return {
    enabled, origin,
    sessionId(req){const key=sessionKey(req),value=sessions.get(key);return value&&value.expires>now()?key:null;},
    sessionActive(key){const value=sessions.get(key);return !!(value&&value.expires>now());},
    session(req,res) {
      const key = sessionKey(req), value = sessions.get(key);
      if (!value || value.expires <= now()) { sessions.delete(key); return null; }
      if(rolling&&res&&now()-value.renewedAt>=renewalInterval){
        value.expires=now()+lifetime;value.renewedAt=now();persist();
        const token=(req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(cookieName+'='))?.slice(cookieName.length+1);
        res.setHeader('Set-Cookie',cookie(token,Math.floor(lifetime/1000)));
      }
      return {username};
    },
    async login(req, body) {
      prune();
      // The app listens on loopback; Nginx replaces X-Real-IP with the client address.
      const ip = req.headers['x-real-ip'] || req.socket.remoteAddress;
      if (globalAttempts.until <= now()) globalAttempts = {until: now() + windowMs, count: 0};
      const attempt = attempts.get(ip) || {until: now() + windowMs, count: 0};
      if (attempt.count >= 8 || globalAttempts.count >= 100) return {status: 429, error: 'Слишком много попыток. Попробуйте через 15 минут.'};
      attempt.count++; globalAttempts.count++; attempts.set(ip, attempt);
      if (typeof body.username !== 'string' || typeof body.password !== 'string' || body.username.length > 64 || body.password.length > 256) return {status: 401, error: 'Неверный логин или пароль'};
      const [, salt, expected] = hash.split('$');
      const actual = await scrypt(body.password, salt, 64);
      if (!timingSafeEqual(actual, Buffer.from(expected, 'hex')) || !same(body.username, username)) return {status: 401, error: 'Неверный логин или пароль'};
      attempts.delete(ip);
      sessions.delete(sessionKey(req));
      if (sessions.size >= 100) sessions.delete(sessions.keys().next().value);
      const token = randomBytes(32).toString('base64url');
      sessions.set(digest(token).toString('hex'), {expires: now() + lifetime,renewedAt:now()});persist();
      return {status: 200, cookie: cookie(token, Math.floor(lifetime / 1000))};
    },
    logout(req) { sessions.delete(sessionKey(req));persist(); return cookie('', 0); }
  };
}
