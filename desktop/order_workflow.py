"""Этапы просмотра не меняют историю или очередь физической печати."""
import time
from datetime import datetime
from orders_model import MOSCOW, sku_color

TABS=[('new','Новые заявки'),('printed','Напечатано'),('errors','Ошибки / ненапечатанные'),('shipping','Передано в доставку'),('pickup','Доставлено в ПВЗ'),('waiting','Ожидает выдачи'),('received','Вручено'),('returned','Возврат')]

def workflow_status(item, now=None):
    stage=item.get('deliveryStage')
    if stage:
        if stage=='pickup' and item.get('pickupAt') and (time.time() if now is None else now)-item['pickupAt']>=216000:return 'waiting'
        return stage
    if item.get('confirmed'):return 'printed'
    if item.get('printError') or item.get('statusText')=='Печать не подтверждена' or item.get('hasLabel') and not item.get('skus'):return 'errors'
    return 'new'

def workflow_groups(cards, key):
    ordered=sorted((v for v in cards if workflow_status(v)==key),key=lambda v:(v.get('createdAt',0),v['id']),reverse=True)
    return [{'skus':item['skus'],'colors':sku_color(item['skus']),'day':datetime.fromtimestamp(item.get('createdAt',0),MOSCOW).strftime('%d.%m.%Y'),'items':[item]} for item in ordered]
