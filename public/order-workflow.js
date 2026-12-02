export const workflowTabs=[['new','Новые заявки'],['printed','Напечатано'],['errors','Ошибки / ненапечатанные'],['shipping','Передано в доставку'],['pickup','Доставлено в ПВЗ'],['waiting','Ожидает выдачи'],['received','Вручено'],['returned','Возврат']];
export function workflowStatus(item,now=Date.now()/1000) {
  if(item.deliveryStage){
    if(item.deliveryStage==='pickup'&&item.pickupAt>0&&now-item.pickupAt>=216000)return 'waiting';
    return item.deliveryStage;
  }
  if(item.confirmed)return 'printed';
  if(item.printError||item.statusText==='Печать не подтверждена'||item.hasLabel&&!item.skus?.length)return 'errors';
  return 'new';
}
export const chronological = items => [...items].sort((a,b)=>b.createdAt-a.createdAt||b.id-a.id);
