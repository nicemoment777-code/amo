import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {createApp} from './http-app.mjs';
import {createBrowserPrinting} from './browser-printing.mjs';
import {createBrowserDispatch} from './browser-dispatch.mjs';
import {createPrintDevices} from './print-devices.mjs';
import {createBrowserControl} from './browser-control.mjs';

const CLIENT_A = 'a'.repeat(32), CLIENT_B = 'b'.repeat(32);
const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('synthetic-page-only')]);

async function setup(t,printingMode='browser') {
  const folder = await mkdtemp(join(tmpdir(), 'silent-http-'));
  let server;
  t.after(async () => {if (server) await new Promise(resolve => server.close(resolve));await rm(folder, {recursive: true, force: true});});
  const items = [101, 102].map(id => ({id, createdAt: Math.floor(Date.now() / 1000),stageName:'Документы на печать', composition: '(TEST_RED)', hasLabel: true, deliveryService: 'yandex'}));
  const amocrm = {
    printCandidates: async () => ({items}),
    printLabel: async id => ({url: 'https://labels.example.test/source.pdf', item: items.find(item => item.id === Number(id))})
  };
  const devices = await createPrintDevices(pathToFileURL(join(folder, 'devices.json')));
  const control = await createBrowserControl(pathToFileURL(join(folder, 'control.json')));
  const dispatchFile = join(folder, 'dispatch.json'), dispatch = await createBrowserDispatch(dispatchFile);
  let rasterCalls = 0;
  const printing = createBrowserPrinting({
    folder: join(folder, 'archive'), amocrm, printDevices: devices, labelHosts: ['labels.example.test'],
    download: async () => new Response('%PDF-synthetic-source-only'),
    builder: async values => ({ids: values.map(item => item.id), errors: [], pdf: Buffer.from('%PDF-synthetic-ready-only')}),
    rasterizer: async directory => {
      rasterCalls++;
      await writeFile(join(directory, 'pages.json'), JSON.stringify({pages: [{widthMm: 75, heightMm: 115}]}));
      await writeFile(join(directory, 'page-0.png'), PNG);
    }
  });
  const sessions = new Map([['owner=A', {username: 'admin', id: 'session-A'}], ['owner=B', {username: 'admin', id: 'session-B'}], ['owner=other', {username: 'other', id: 'session-other'}]]);
  const auth = {
    enabled: true, origin: 'https://example.test',
    session: req => sessions.get(req.headers.cookie) || null,
    sessionId: req => sessions.get(req.headers.cookie)?.id || null,
    sessionActive: id => [...sessions.values()].some(session => session.id === id)
  };
  const token='t'.repeat(43);
  let stageRuns=0;const crmPrintSync={run:async()=>{stageRuns++;},status:()=>({pending:1,blocked:0,lastError:null,revision:7})};
  server = createApp({sync: {}, auth, amocrm, printDevices: devices, browserControl: control, browserPrinting: printing, browserDispatch: dispatch,crmPrintSync,printingMode,printAgentHash:createHash('sha256').update(token).digest('hex')});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  const get = (path, cookie = 'owner=A') => fetch(url + path, {headers: {Cookie: cookie}, redirect: 'manual'});
  const post = (path, body, {cookie = 'owner=A', origin = 'https://example.test'} = {}) => fetch(url + path, {
    method: 'POST', headers: {Cookie: cookie, Origin: origin, 'Content-Type': 'application/json'}, body: JSON.stringify(body)
  });
  async function job(ids = [101], automatic = true) {
    const response = await post('/api/browser/print-jobs', {ids, automatic});assert.equal(response.status, 202);
    const {id} = await response.json();
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await get('/api/browser/print-jobs/' + id);assert.equal(response.status, 200);
      const current = await response.json();
      if (current.status !== 'preparing') {assert.equal(current.status, 'ready');assert.equal(current.automatic, automatic);return current;}
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw Error('Synthetic job did not finish');
  }
  async function acquire(client = CLIENT_A, cookie = 'owner=A') {
    const response = await post('/api/browser/auto/acquire', {client}, {cookie});assert.equal(response.status, 200);
    const lease = await response.json();assert.equal(lease.active, true);return lease;
  }
  const agent=(path,body)=>fetch(url+'/api/print-agent/'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'X-Print-Client':CLIENT_A,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  return {get, post, job, acquire, dispatch, dispatchFile, devices, control, agent,items,stageRuns:()=>stageRuns,rasterCalls: () => rasterCalls};
}

test('module mode restores local presence, preserves dispatch history and rejects the old silent automatic path',async t=>{
  const x=await setup(t,'module');
  x.control.publish('legacy:'+CLIENT_A,{snapshot:{printers:['P1','P2'],items:[],moduleVersion:'2.7.0'}});
  assert.equal((await x.post('/api/browser/presence/acquire',{client:CLIENT_A,localClient:CLIENT_A})).status,409,'old modules cannot silently ignore delivery routing');
  x.control.publish('legacy:'+CLIENT_A,{snapshot:{printers:['P1','P2'],items:[],moduleVersion:'2.8.0'}});
  assert.equal((await x.post('/api/browser/command',{device:'legacy:'+CLIENT_A,action:'settings',args:{printer:'P1'},requestId:'s'.repeat(32)})).status,409,'a stale page cannot erase delivery choices');
  const config=await (await x.get('/api/browser/config')).json();assert.equal(config.printingMode,'module');assert.equal(config.pollSeconds,300);assert.match(config.cacheScope,/^[a-f0-9]{64}$/);
  assert.equal((await x.get('/api/browser/config','')).status,401);
  assert.equal((await x.agent('claim',{id:102})).status,423);
  const lease=await (await x.post('/api/browser/presence/acquire',{client:CLIENT_A,localClient:CLIENT_A})).json();assert.equal(lease.active,true);
  assert.equal((await x.post('/api/browser/auto/acquire',{client:CLIENT_A})).status,409);
  assert.equal((await x.post('/api/browser/print-jobs',{ids:[101],automatic:true})).status,409);
  const sent=await x.dispatch.reserve({jobId:'previous-browser-job',ids:['101'],owner:'admin',client:CLIENT_A});
  assert.equal((await x.post('/api/browser/auto/finish',{token:sent.token,client:CLIENT_A})).status,200,'old acknowledgements remain accepted');
  const history=await (await x.agent('history')).json();assert.equal(history.uncertain['101'].status,'browser-dispatched');assert.equal(history.printed['101'],undefined);
  assert.deepEqual(await (await x.agent('claim',{id:101})).json(),{claimed:false});
  assert.deepEqual(await (await x.agent('claim',{id:102})).json(),{claimed:true});
  x.items.push({...x.items[0],id:103,stageName:'Новая заявка'});
  assert.equal((await x.agent('claim',{id:103})).status,409,'automatic printing takes documents only; a waiting stage never becomes printed');
  assert.equal(x.devices.history().uncertain['103'],undefined);
  x.items.at(-1).stageName='Документы на печать';
  assert.deepEqual(await (await x.agent('claim',{id:103})).json(),{claimed:true});
  const catalog=await (await x.get('/api/browser/catalog?from=0')).json();assert.equal(catalog.printingMode,'module');assert.equal(catalog.items[0].browserDispatched,true);
  assert.equal((await x.post('/api/browser/presence/release',{client:CLIENT_A,lease:lease.lease})).status,200);
  assert.equal((await x.agent('claim',{id:104})).status,423);
});

test('CRM sync status is authenticated and owner print confirmation triggers metadata sync only',async t=>{
  const x=await setup(t,'module');assert.equal((await x.get('/api/browser/crm-print-sync','')).status,401);
  assert.deepEqual(await (await x.get('/api/browser/crm-print-sync')).json(),{pending:1,blocked:0,lastError:null,revision:7});
  assert.equal((await x.post('/api/printing/mark-printed',{id:101})).status,200);assert.equal(x.stageRuns(),1);
  assert.equal(x.devices.history().printed['101'].status,'owner-marked');
  const catalog=await (await x.get('/api/browser/catalog?from=0')).json();assert.equal(catalog.crmSyncRevision,7);
  const lease=await x.dispatch.reserve({jobId:'unconfirmed-browser-only',ids:['102'],owner:'admin',client:CLIENT_A});
  assert.equal((await x.post('/api/browser/auto/finish',{token:lease.token,client:CLIENT_A})).status,200);assert.equal(x.stageRuns(),1,'browser dispatch is never evidence of confirmed paper or driver printing');
});

test('dispatch-enabled catalog works with no published PC and keeps authentication/Origin checks', async t => {
  const x = await setup(t);
  assert.equal((await x.get('/api/browser/catalog?from=0', '')).status, 401);
  const response = await x.get('/api/browser/catalog?from=0');assert.equal(response.status, 200);
  const value = await response.json();assert.deepEqual(value.items.map(item => item.id), [101, 102]);
  assert.equal(value.items[0].confirmed, false);assert.equal(value.items[0].reserved, false);
  assert.deepEqual(x.control.list(), []);
  assert.equal((await x.post('/api/browser/auto/acquire', {client: CLIENT_A}, {cookie: ''})).status, 401);
  assert.equal((await x.post('/api/browser/auto/acquire', {client: CLIENT_A}, {origin: 'https://other.test'})).status, 403);
});

test('only the active page dispatches; takeover invalidates old lease and stale renew/resume never steal it back', async t => {
  const x = await setup(t), job = await x.job(), first = await x.acquire();
  assert.equal((await x.post('/api/browser/auto/dispatch', {job: job.id, client: CLIENT_A, lease: 'wrong'})).status, 423);
  const second = await x.acquire(CLIENT_B, 'owner=B');
  assert.equal((await x.post('/api/browser/auto/dispatch', {job: job.id, client: CLIENT_A, lease: first.lease})).status, 423);
  const renewed = await x.post('/api/browser/auto/renew', {client: CLIENT_A, lease: first.lease});assert.equal((await renewed.json()).active, false);
  const resumed = await x.post('/api/browser/auto/resume', {client: CLIENT_A});assert.equal((await resumed.json()).active, false);
  assert.equal((await x.post('/api/browser/auto/dispatch', {job: job.id, client: CLIENT_B, lease: second.lease})).status, 423, 'different session cannot use the page lease');
  const allowed = await x.post('/api/browser/auto/dispatch', {job: job.id, client: CLIENT_B, lease: second.lease}, {cookie: 'owner=B'});assert.equal(allowed.status, 200);
  const release = await x.post('/api/browser/auto/release', {client: CLIENT_B, lease: second.lease}, {cookie: 'owner=B'});assert.equal((await release.json()).active, false);
  assert.equal((await x.post('/api/browser/auto/dispatch', {job: job.id, client: CLIENT_B, lease: second.lease}, {cookie: 'owner=B'})).status, 423);
});

test('dispatch reservation is durable before finish; finish records browser dispatch, never confirmed printing', async t => {
  const x = await setup(t), job = await x.job(), lease = await x.acquire();
  const response = await x.post('/api/browser/auto/dispatch', {job: job.id, client: CLIENT_A, lease: lease.lease});assert.equal(response.status, 200);
  const {token} = await response.json(), disk = await readFile(x.dispatchFile, 'utf8');assert.ok(!disk.includes(token));
  assert.equal(Object.values(JSON.parse(disk).records)[0].status, 'browser-submitting');
  assert.equal((await createBrowserDispatch(x.dispatchFile)).history().uncertain['101'].status, 'browser-submitting');
  let history = await (await x.get('/api/browser/history')).json();assert.equal(history.uncertain['101'].status, 'browser-submitting');assert.equal(history.printed['101'], undefined);
  assert.equal((await x.post('/api/browser/auto/finish', {token, client: CLIENT_B})).status, 403);
  // Completion data may arrive after page ownership has transferred; its token stays page/owner-bound.
  await x.acquire(CLIENT_B, 'owner=B');
  assert.equal((await x.post('/api/browser/auto/finish', {token, client: CLIENT_A})).status, 200);
  history = await (await x.get('/api/browser/history')).json();assert.equal(history.uncertain['101'].status, 'browser-dispatched');assert.equal(history.printed['101'], undefined);
  const catalog = await (await x.get('/api/browser/catalog?from=0')).json();assert.equal(catalog.items[0].confirmed, false);assert.equal(catalog.items[0].reserved, true);
  assert.equal(x.devices.history().printed['101'], undefined);
});

test('raster pages, manifest, print CSS and iframe document require login and retain self-only framing', async t => {
  const x = await setup(t), job = await x.job();
  const base = '/api/browser/print-jobs/' + job.id;
  for (const suffix of ['/manifest', '/print', '/print-css', '/page/0']) assert.equal((await x.get(base + suffix, '')).status, 401);
  const manifest = await x.get(base + '/manifest');assert.equal(manifest.status, 200);assert.deepEqual((await manifest.json()).pages, [{widthMm: 75, heightMm: 115}]);
  const html = await x.get(base + '/print');assert.equal(html.status, 200);assert.match(html.headers.get('content-type'), /^text\/html/);assert.match(html.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  const text = await html.text();assert.ok(text.includes(base + '/print-css'));assert.ok(text.includes(base + '/page/0'));assert.match(text, /src="\/silent-print\.js"/);assert.ok(!text.includes('<script>'));
  const css = await x.get(base + '/print-css');assert.equal(css.status, 200);assert.match(css.headers.get('content-type'), /^text\/css/);assert.match(await css.text(), /size:75mm 115mm;margin:0/);
  const image = await x.get(base + '/page/0');assert.equal(image.status, 200);assert.equal(image.headers.get('content-type'), 'image/png');assert.deepEqual(Buffer.from(await image.arrayBuffer()), PNG);
  assert.equal((await x.get(base + '/page/1')).status, 400);
  assert.equal((await x.get(base + '/print', 'owner=other')).status, 400);
  assert.equal(x.rasterCalls(), 1, 'manifest/HTML/CSS/image reuse the prepared raster');
});

test('automatic repeats are blocked while a fresh explicit manual job may repeat the same order', async t => {
  const x = await setup(t), lease = await x.acquire(), original = await x.job([101], true);
  const send = job => x.post('/api/browser/auto/dispatch', {job: job.id, client: CLIENT_A, lease: lease.lease, manual: true});
  const first = await send(original);assert.equal(first.status, 200);const {token} = await first.json();
  assert.equal((await x.post('/api/browser/auto/finish', {token, client: CLIENT_A})).status, 200);
  const automaticRepeat = await x.job([101], true);assert.equal((await send(automaticRepeat)).status, 409, 'body.manual cannot override saved automatic mode');
  const manualRepeat = await x.job([101], false);assert.equal((await send(manualRepeat)).status, 200);
  assert.equal((await send(manualRepeat)).status, 409, 'the same manual job never gets two dispatch grants');
  assert.equal((await send(await x.job([101], true))).status, 409);
  const file = JSON.parse(await readFile(x.dispatchFile, 'utf8'));assert.equal(Object.keys(file.records).length, 2);
  const history = await (await x.get('/api/browser/history')).json();assert.equal(history.printed['101'], undefined);assert.equal(history.uncertain['101'].status, 'browser-submitting');
});
