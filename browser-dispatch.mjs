import {readFile, writeFile, rename, mkdir, chmod} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes, createHash} from 'node:crypto';

// One queue per path also protects two service instances in the same Node process.
// The production service remains the only process writing this private file.
const queues = new Map();
const digest = token => createHash('sha256').update(token).digest('hex');
const statuses = new Set(['browser-submitting', 'browser-dispatched']);
const empty = () => ({version: 1, records: {}});
const failure = (message, status = 400) => Object.assign(new Error(message), {status});

function identifier(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw failure('Некорректный ' + label);
  return value;
}
function ownerName(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 128) throw failure('Некорректный владелец печати');
  return value;
}
function orderIds(values) {
  if (!Array.isArray(values) || !values.length || values.length > 100 || values.some(value =>
    !(typeof value === 'string' || Number.isSafeInteger(value)) || !/^\d{1,20}$/.test(String(value)) || BigInt(value) <= 0n)) {
    throw failure('Некорректные заявки печати');
  }
  return [...new Set(values.map(value => BigInt(value).toString()))];
}
function validate(value) {
  if (!value || value.version !== 1 || !value.records || typeof value.records !== 'object' || Array.isArray(value.records)) throw Error();
  const jobs = new Set();
  for (const [key, record] of Object.entries(value.records)) {
    if (!/^[a-f0-9]{64}$/.test(key) || !record || !statuses.has(record.status) ||
        !Number.isSafeInteger(record.createdAt) || record.createdAt < 0 || !Number.isSafeInteger(record.updatedAt) || record.updatedAt < record.createdAt ||
        typeof record.manual !== 'boolean') throw Error();
    identifier(record.jobId, 'номер партии');identifier(record.client, 'идентификатор страницы');ownerName(record.owner);
    const ids = orderIds(record.ids);
    if (ids.length !== record.ids.length || ids.some((id, index) => id !== record.ids[index]) || jobs.has(record.jobId)) throw Error();
    jobs.add(record.jobId);
  }
  return value;
}

export async function createBrowserDispatch(file) {
  const path = resolve(file instanceof URL ? fileURLToPath(file) : file);
  const queueKey = process.platform === 'win32' ? path.toLowerCase() : path;
  function serial(work) {
    const result = (queues.get(queueKey) || Promise.resolve()).then(work);
    queues.set(queueKey, result.catch(() => {}));
    return result;
  }
  let data = empty(), existed = false;
  async function load() {
    try {
      const value = validate(JSON.parse(await readFile(path, 'utf8')));
      await chmod(path, 0o600);existed = true;return value;
    } catch (error) {
      if (error.code === 'ENOENT' && !existed) return empty();
      throw failure('Не удалось прочитать историю отправок браузера', 503);
    }
  }
  async function persist(next) {
    try {
      await mkdir(dirname(path), {recursive: true, mode: 0o700});
      const temp = path + '.tmp';
      await writeFile(temp, JSON.stringify(next), {mode: 0o600});await chmod(temp, 0o600);
      for (let attempt = 0;; attempt++) {
        try {await rename(temp, path);break;}
        catch (error) {
          if (attempt >= 10 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
      }
      existed = true;
    } catch {throw failure('Не удалось сохранить резерв печати. Отправка запрещена.', 503);}
  }
  data = await serial(load);
  return {
    reserve: input => serial(async () => {
      if (!input || typeof input !== 'object') throw failure('Некорректная отправка печати');
      const jobId = identifier(input.jobId, 'номер партии'), client = identifier(input.client, 'идентификатор страницы');
      const owner = ownerName(input.owner), ids = orderIds(input.ids), manual = input.manual ?? false;
      if (typeof manual !== 'boolean') throw failure('Некорректный режим печати');
      const current = await load(), records = Object.values(current.records);
      if (records.some(record => record.jobId === jobId)) throw failure('Эта партия уже отправлялась. Автоматического повтора не будет.', 409);
      if (!manual && records.some(record => record.ids.some(id => ids.includes(id)))) {
        throw failure('Заявка уже зарезервирована или отправлена. Автоматического повтора не будет.', 409);
      }
      const token = randomBytes(32).toString('base64url'), at = Date.now();
      const next = {version: 1, records: {...current.records, [digest(token)]: {
        jobId, ids, owner, client, manual, createdAt: at, updatedAt: at, status: 'browser-submitting'
      }}};
      await persist(next);data = next;
      return {token};
    }),
    finish: input => serial(async () => {
      const token = input?.token;
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw failure('Отправка недоступна', 403);
      const current = await load(), key = digest(token), record = current.records[key];
      if (!record || record.owner !== input.owner || record.client !== input.client) throw failure('Отправка недоступна', 403);
      if (record.status === 'browser-dispatched') {data = current;return {ok: true};}
      const next = {version: 1, records: {...current.records, [key]: {
        ...record, updatedAt: Math.max(Date.now(), record.updatedAt), status: 'browser-dispatched'
      }}};
      await persist(next);data = next;
      return {ok: true};
    }),
    history() {
      const uncertain = {};
      // Insertion order is durable. A fresh manual job is the current attempt,
      // while every older job remains stored and continues blocking auto retry.
      for (const record of Object.values(data.records)) for (const id of record.ids) {
        uncertain[id] = {at: Math.floor(record.updatedAt / 1000), jobId: record.jobId, status: record.status};
      }
      return {uncertain};
    }
  };
}
