// Read pipeline configuration only; never change CRM or send anything to a printer.
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const {createAmoCrm}=await import(pathToFileURL('/opt/amo/current/amocrm.mjs'));
const amo=await createAmoCrm(pathToFileURL('/var/lib/amo/amocrm.json'),'https://snowbrick.ru');
await amo.refreshDue();
const config=JSON.parse(await readFile('/var/lib/amo/amocrm.json','utf8'));
const response=await fetch('https://snegostroy.amocrm.ru/api/v4/leads/pipelines/8604134',{headers:{Authorization:'Bearer '+config.accessToken},signal:AbortSignal.timeout(30000)});
if(!response.ok)throw Error('Не удалось прочитать этапы amoCRM');
const stages=(await response.json())._embedded?.statuses||[];
const normalize=value=>String(value||'').trim().toLowerCase().replace(/\s+/g,' ');
console.log(JSON.stringify({sourceMatches:stages.filter(value=>normalize(value.name)==='документы на печать').length,targetMatches:stages.filter(value=>normalize(value.name)==='напечатано').length,stageNames:stages.map(value=>value.name),crmWrites:0,physicalPrints:0}));
const queue=Object.values(JSON.parse(await readFile('/var/lib/amo/print-devices.json','utf8')).crmPrintSync||{});
console.log(JSON.stringify({crmQueuePending:queue.filter(value=>value.status==='pending').length,crmQueueBlocked:queue.filter(value=>value.status==='pending'&&value.actionRequired).length,crmStagesUpdated:queue.filter(value=>value.status==='done'&&value.outcome==='updated').length,crmStagesAlreadyPrinted:queue.filter(value=>value.status==='done'&&value.outcome==='already-printed').length,crmStagesSkipped:queue.filter(value=>value.status==='done'&&value.outcome?.startsWith('skipped')).length}));
