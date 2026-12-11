import test from 'node:test';
import assert from 'node:assert/strict';
import {deliveryPrinterSettings,deliveryPrinterSlots,mergeModuleHistory,crmPrintSyncNotice} from './public/printer-model.js';

test('принтеры служб не зависят от артикула; один принтер допускает обе доставки',()=>{
  const settings=deliveryPrinterSettings([{printer:'Яндекс принтер',services:['yandex']},{printer:'СДЭК принтер',services:['cdek']}]);
  assert.deepEqual(settings.routes.deliveryPrinters,{yandex:'Яндекс принтер',cdek:'СДЭК принтер'});
  assert.equal(settings.routes.mode,'delivery');assert.deepEqual(settings.routes.routes,[]);
  const shared=deliveryPrinterSettings([{printer:'Общий',services:['yandex','cdek']},{printer:'',services:[]}]);
  assert.deepEqual(shared.routes.deliveryPrinters,{yandex:'Общий',cdek:'Общий'});
  assert.throws(()=>deliveryPrinterSettings([{printer:'Первый',services:['yandex']},{printer:'Второй',services:['yandex']}]),/один принтер/);
  assert.throws(()=>deliveryPrinterSettings([{printer:'',services:['cdek']}]),/Сначала выберите/);
});

test('выбор прежнего общего принтера показан без изменения настроек и истории',()=>{
  const snapshot={printer:'Прежний',printers:['Прежний'],routes:{enabled:false},printed:{17:{at:123}}};
  const before=JSON.stringify(snapshot),rows=deliveryPrinterSlots(snapshot);
  assert.deepEqual(rows,[{printer:'Прежний',services:['yandex','cdek']},{printer:'',services:[]}]);
  assert.equal(JSON.stringify(snapshot),before);
  assert.deepEqual(deliveryPrinterSlots({routes:{mode:'delivery',slots:[{printer:'A',services:['cdek']}]}}),[{printer:'A',services:['cdek']},{printer:'',services:[]}]);
});

test('общая история, browser-dispatched и локальные ошибки сохраняются при возврате модуля',()=>{
  const catalog=[1,2,3,4].map(id=>({id,skus:['red'],hasLabel:true,confirmed:false,reasons:[]}));
  const merged=mergeModuleHistory(catalog,[{id:1,skus:['red'],hasLabel:true,confirmed:true},{id:4,skus:['red'],hasLabel:true,printError:true,reasons:['Нет принтера']}],{
    printed:{2:{status:'owner-marked'}},uncertain:{3:{status:'browser-dispatched'}}
  });
  assert.equal(merged[0].confirmed,true);assert.equal(merged[1].confirmed,true);
  assert.equal(merged[2].browserDispatched,true);assert.equal(merged[2].confirmed,false);
  assert.equal(merged[3].printError,true);assert.deepEqual(merged[3].reasons,['Нет принтера']);
  assert.equal(catalog[0].confirmed,false);assert.equal(catalog[3].reasons.length,0);
});

test('очередь этапов amoCRM не подменяет состояние успешной физической печати',()=>{
  assert.deepEqual(crmPrintSyncNotice({pending:3,blocked:0,lastError:''}),{text:'Статусы amoCRM ожидают синхронизации: 3',error:false});
  const blocked=crmPrintSyncNotice({pending:1,blocked:1,lastError:'Этап недоступен'});
  assert.equal(blocked.error,true);assert.equal(blocked.text,'Не удалось обновить этап amoCRM: Этап недоступен');
  assert.equal(crmPrintSyncNotice({pending:0,blocked:0,lastError:'Нет связи'}).error,true);
  assert.deepEqual(crmPrintSyncNotice({pending:0,blocked:0,lastError:''}),{text:'',error:false});
});
