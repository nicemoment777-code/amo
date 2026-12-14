import {mkdir} from 'node:fs/promises';
import {CdekClient} from './cdek.mjs';
import {createSync} from './sync-service.mjs';
import {createAuth} from './auth.mjs';
import {createApp} from './http-app.mjs';
import {createAmoCrm} from './amocrm.mjs';
import {createPrintDevices} from './print-devices.mjs';
import {createBrowserControl} from './browser-control.mjs';
import {createBrowserPrinting,CRM_POLL_MS} from './browser-printing.mjs';
import {fileURLToPath} from 'node:url';
import {createBrowserDispatch} from './browser-dispatch.mjs';
import {createCrmPrintSync} from './crm-print-sync.mjs';

const port = Number(process.env.PORT || 3080);
const auth = createAuth(process.env,{sessionFile:new URL('./data/auth-sessions.json',import.meta.url)}); // Persistent hashes only; fail closed on invalid storage.
const client = new CdekClient(process.env.CDEK_CLIENT_ID || process.env.AMO_ACCOUNT_ID, process.env.CDEK_CLIENT_SECRET || process.env.AMO_PASSWORD);
await mkdir(new URL('./data/', import.meta.url), {recursive: true});
const sync = await createSync(client, new URL('./data/', import.meta.url), process.env.SYNC_INTERVAL_MINUTES);
const amocrm = await createAmoCrm(new URL('./data/amocrm.json', import.meta.url), auth.origin);
const printDevices = await createPrintDevices(new URL('./data/print-devices.json', import.meta.url));
const browserControl = await createBrowserControl(new URL('./data/browser-commands.json', import.meta.url));
const browserDispatch=await createBrowserDispatch(new URL('./data/browser-dispatch.json',import.meta.url));
const labelHosts=(process.env.PRINT_LABEL_HOSTS||'').split(',').filter(Boolean);
const browserPrinting=createBrowserPrinting({folder:fileURLToPath(new URL('./data/browser-printing/',import.meta.url)),amocrm,printDevices,labelHosts});
const crmPrintSync=createCrmPrintSync({printDevices,amocrm,onChanged:(id,result)=>browserPrinting.markCrmPrinted(id,result)});
let checkingShipped=false;
async function checkShipped(){
  if(checkingShipped||!amocrm.status().connected)return;checkingShipped=true;
  try{const result=await browserPrinting.catalog(0);await printDevices.markShipped(result.items);await printDevices.enqueuePrintedInDocuments(result.items);await crmPrintSync.run();}catch{console.error('Не удалось сверить отправленные заявки amoCRM');}finally{checkingShipped=false;}
}
checkShipped();const shippedTimer=setInterval(checkShipped,CRM_POLL_MS);shippedTimer.unref();
const crmPrintTimer=setInterval(()=>{crmPrintSync.run().catch(()=>console.error('Не удалось сохранить синхронизацию этапа печати'));},15000);crmPrintTimer.unref();
const refreshTimer = setInterval(() => { amocrm.refreshDue().catch(() => {}); }, 60000);
refreshTimer.unref();
const server = createApp({sync, auth, webhookSecret: process.env.CDEK_WEBHOOK_SECRET, amocrm, printAgentHash: process.env.PRINT_AGENT_TOKEN_HASH, labelHosts, printDevices, browserControl,browserPrinting,browserDispatch,crmPrintSync,printingMode:'module',stationHash:'30876d619cfaa520d34639e50b59215ab76909504bb6808890f3796118bfb077'});
server.listen(port, '127.0.0.1', () => { console.log(`CDEK dashboard: http://127.0.0.1:${port}`); sync.start(); });
