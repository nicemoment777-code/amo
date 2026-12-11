// Read pipeline configuration only; never change CRM or send anything to a printer.
import {readFile,stat} from 'node:fs/promises';
const config=JSON.parse(await readFile('/var/lib/amo/amocrm.json','utf8'));
const response=await fetch('https://snegostroy.amocrm.ru/api/v4/leads/pipelines/8604134',{headers:{Authorization:'Bearer '+config.accessToken},signal:AbortSignal.timeout(30000)});
if(!response.ok)throw Error('Не удалось прочитать этапы amoCRM');
const stages=(await response.json())._embedded?.statuses||[];
const normalize=value=>String(value||'').trim().toLowerCase().replace(/\s+/g,' ');
console.log(JSON.stringify({sourceMatches:stages.filter(value=>normalize(value.name)==='документы на печать').length,targetMatches:stages.filter(value=>normalize(value.name)==='напечатано').length,stageNames:stages.map(value=>value.name),crmWrites:0,physicalPrints:0}));
const queue=Object.values(JSON.parse(await readFile('/var/lib/amo/print-devices.json','utf8')).crmPrintSync||{});
console.log(JSON.stringify({crmQueuePending:queue.filter(value=>value.status==='pending').length,crmQueueBlocked:queue.filter(value=>value.status==='pending'&&value.actionRequired).length,crmStagesUpdated:queue.filter(value=>value.status==='done'&&value.outcome==='updated').length,crmStagesAlreadyPrinted:queue.filter(value=>value.status==='done'&&value.outcome==='already-printed').length,crmStagesSkipped:queue.filter(value=>value.status==='done'&&value.outcome?.startsWith('skipped')).length}));
console.log(JSON.stringify({retrying:queue.filter(value=>value.status==='pending'&&value.attempts>0).length,maxAttempts:Math.max(0,...queue.map(value=>value.attempts||0)),httpStatuses:[...new Set(queue.map(value=>value.diagnosticHttpStatus).filter(value=>Number.isInteger(value)&&value>=100&&value<=599))],errorKinds:[...new Set(queue.map(value=>value.diagnosticErrorKind).filter(value=>['http-get','http-patch','network','timeout','storage','auth','invalid-response','stage-config','unknown'].includes(value)))]}));
const owner=(await stat('/var/lib/amo')).uid;
for(const [kind,path]of [['integration','/var/lib/amo/amocrm.json'],['history','/var/lib/amo/print-devices.json'],['snapshots','/var/lib/amo/amocrm-snapshots']]){
 try{const info=await stat(path);console.log(JSON.stringify({kind,serviceOwns:info.uid===owner,mode:(info.mode&0o777).toString(8)}));}catch{console.log(JSON.stringify({kind,exists:false}));}
}
