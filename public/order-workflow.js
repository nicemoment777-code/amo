export const workflowTabs=[['new','Новые заявки'],['printed','Напечатано'],['errors','Ошибки'],['shipping','Доставка'],['waiting','Ожидает выдачи'],['received','Вручено'],['returned','Возврат']];
export function workflowStatus(item,now=Date.now()/1000) {
  if(item.deliveryStage){
    if(item.deliveryStage==='pickup')return 'waiting';
    return item.deliveryStage;
  }
  if(item.confirmed||item.browserDispatched)return 'printed';
  if(item.reserved)return 'errors';
  if(item.printError||item.statusText==='Печать не подтверждена'||item.hasLabel&&!item.skus?.length)return 'errors';
  return 'new';
}
export const chronological = items => [...items].sort((a,b)=>b.createdAt-a.createdAt||b.id-a.id);
