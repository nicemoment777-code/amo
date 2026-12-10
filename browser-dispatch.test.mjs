import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, mkdir, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createBrowserDispatch} from './browser-dispatch.mjs';

async function setup(t) {
  const folder = await mkdtemp(join(tmpdir(), 'browser-dispatch-'));
  t.after(() => rm(folder, {recursive: true, force: true}));
  const file = join(folder, 'dispatch.json');
  return {file, service: await createBrowserDispatch(pathToFileURL(file))};
}
const reservation = overrides => ({jobId: 'job-one', ids: [1, '2', 1], owner: 'admin', client: 'page-one', ...overrides});

test('concurrent automatic batches and service instances reserve an order only once', async t => {
  const {file, service} = await setup(t), second = await createBrowserDispatch(file);
  const results = await Promise.allSettled([
    service.reserve(reservation()),second.reserve(reservation({jobId: 'job-two', client: 'page-two'}))
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.status, 409);
  const restored = await createBrowserDispatch(file);
  assert.equal(restored.history().uncertain['1'].status, 'browser-submitting');
  await assert.rejects(restored.reserve(reservation({jobId: 'job-three'})), error => error.status === 409);
});

test('tokens are hashed on disk; finish is bound to owner/page and never confirms physical print', async t => {
  const {file, service} = await setup(t), {token} = await service.reserve(reservation());
  const disk = await readFile(file, 'utf8');assert.ok(!disk.includes(token));
  assert.match(Object.keys(JSON.parse(disk).records)[0], /^[a-f0-9]{64}$/);
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  await assert.rejects(service.finish({token, owner: 'other', client: 'page-one'}), error => error.status === 403);
  await assert.rejects(service.finish({token, owner: 'admin', client: 'other-page'}), error => error.status === 403);
  assert.equal(service.history().uncertain['1'].status, 'browser-submitting');
  const restarted = await createBrowserDispatch(file);
  await restarted.finish({token, owner: 'admin', client: 'page-one'});
  await restarted.finish({token, owner: 'admin', client: 'page-one'});
  const history = restarted.history();assert.equal(history.uncertain['1'].status, 'browser-dispatched');
  assert.equal(history.printed, undefined);assert.equal(history.confirmed, undefined);
  await assert.rejects(restarted.reserve(reservation()), error => error.status === 409);
});

test('explicit fresh manual jobs may repeat order IDs, but no job can be granted twice', async t => {
  const {file, service} = await setup(t), first = await service.reserve(reservation());
  await service.finish({...first, owner: 'admin', client: 'page-one'});
  const manual = await service.reserve(reservation({jobId: 'manual-two', client: 'page-two', manual: true}));
  assert.equal(service.history().uncertain['1'].jobId, 'manual-two');
  await assert.rejects(service.reserve(reservation({jobId: 'manual-two', manual: true})), error => error.status === 409);
  await service.finish({...manual, owner: 'admin', client: 'page-two'});
  const restored = await createBrowserDispatch(file);
  assert.equal(Object.keys(JSON.parse(await readFile(file, 'utf8')).records).length, 2);
  await assert.rejects(restored.reserve(reservation({jobId: 'new-auto'})), error => error.status === 409);
  await restored.reserve(reservation({jobId: 'manual-three', manual: true}));
});

test('failed reservation save mutates neither memory nor durable history and permits a later safe attempt', async t => {
  const {file, service} = await setup(t);
  await mkdir(file + '.tmp');
  await assert.rejects(service.reserve(reservation()), error => error.status === 503);
  assert.deepEqual(service.history(), {uncertain: {}});
  await assert.rejects(readFile(file), error => error.code === 'ENOENT');
  await rm(file + '.tmp', {recursive: true});
  await service.reserve(reservation());
  const before = await readFile(file, 'utf8'), record = Object.keys(JSON.parse(before).records)[0];
  assert.ok(record);assert.equal(service.history().uncertain['1'].status, 'browser-submitting');
});

test('failed finish save preserves submitting state; corrupt/missing existing history fails closed', async t => {
  const {file, service} = await setup(t), {token} = await service.reserve(reservation());
  const before = await readFile(file, 'utf8');await mkdir(file + '.tmp');
  await assert.rejects(service.finish({token, owner: 'admin', client: 'page-one'}), error => error.status === 503);
  assert.equal(await readFile(file, 'utf8'), before);
  assert.equal(service.history().uncertain['1'].status, 'browser-submitting');
  await rm(file + '.tmp', {recursive: true});await writeFile(file, '{broken');
  await assert.rejects(createBrowserDispatch(file), error => error.status === 503);
  await rm(file);await assert.rejects(service.reserve(reservation({jobId: 'another-job', ids: [3]})), error => error.status === 503);
});
