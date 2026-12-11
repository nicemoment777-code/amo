// This worker updates CRM metadata only. It never prepares, reserves or sends a label to a printer.
export function createCrmPrintSync({printDevices,amocrm,onChanged=async()=>{}}){
 let running=null;
 return {
  status:()=>printDevices.crmSyncStatus(),
  run(){
   if(running)return running;
   running=(async()=>{
    const totals={processed:0,updated:0,skipped:0,failed:0};
    for(const entry of printDevices.crmPending(25)){
     let result;
     try{result=await amocrm.markPrinted(entry.id);}
     catch(error){
      await printDevices.crmResult(entry.id,entry.version,{ok:false,actionRequired:error?.actionRequired===true,retryAfterMs:error?.retryAfterMs,httpStatus:error?.httpStatus,errorKind:error?.errorKind});
      totals.failed++;
      // A provider/configuration outage must not trigger a burst for every remaining order.
      break;
     }
     await printDevices.crmResult(entry.id,entry.version,{ok:true,outcome:result.outcome});
     totals.processed++;totals[result.changed?'updated':'skipped']++;
     if(result.statusId){
      try{await onChanged(entry.id,result);}catch{console.error('CRM_PRINT_CACHE_UPDATE_FAILED');}
     }
    }
    return totals;
   })().finally(()=>{running=null;});
   return running;
  }
 };
}
