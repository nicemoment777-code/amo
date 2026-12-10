import {skuColors} from './public/printer-model.js';
export function webCatalog(items,history) {
  return items.map(item=>{
    const skus=[...new Set([...String(item.composition||'').matchAll(/\(([^()]*)\)/g)].map(v=>v[1].trim()).filter(Boolean))].sort();
    const key=String(item.id),confirmed=!!(item.shipped||history.printed[key]),reserved=!confirmed&&!!history.uncertain[key],reasons=[];
    if(!skus.length)reasons.push('В составе заказа нет артикула в круглых скобках.');
    if(!item.hasLabel)reasons.push('В заявке не заполнена этикетка доставки.');
    const browserDispatched=reserved&&history.uncertain[key]?.status==='browser-dispatched';
    if(reserved)reasons.push(browserDispatched?'Команда передана браузеру. Выход бумаги браузер не подтверждает. Автоматического повтора не будет.':'Отправка зарезервирована; подтверждение печати не получено. Проверьте принтер. Автоматического повтора не будет.');
    if(!confirmed&&history.errors?.[key])reasons.push(history.errors[key].message);
    return {id:item.id,orderNumber:item.orderNumber,trackingNumber:item.trackingNumber,createdAt:item.createdAt,deliveryService:item.deliveryService,
      stageName:item.stageName,deliveryStage:item.deliveryStage,pickupAt:item.pickupAt,pickupDateUnavailable:item.pickupDateUnavailable,searchText:item.searchText,
      hasLabel:!!item.hasLabel,skus,colors:skuColors(skus),confirmed,shipped:!!item.shipped,statusText:confirmed?(history.printed[key]?.status==='owner-marked'?'Отмечено владельцем как напечатанное':'Передано драйверу'):reserved?'Печать не подтверждена':'Не напечатано',
      printError:!confirmed&&!!history.errors?.[key],reserved,browserDispatched,canPrint:!!(skus.length&&item.hasLabel&&!reserved),reasons};
  });
}
