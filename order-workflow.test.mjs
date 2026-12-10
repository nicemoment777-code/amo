import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createAmoCrm} from './amocrm.mjs';
import {deliveryStage} from './order-lifecycle.mjs';
import {workflowStatus,chronological} from './public/order-workflow.js';
import {matchesOrderNumber} from './public/printer-model.js';
import {webCatalog} from './web-catalog.mjs';

test('CRM delivery stage takes priority; pickup shares the waiting tab immediately',()=>{
  const item={deliveryStage:'pickup',pickupAt:100,confirmed:true};
  assert.equal(workflowStatus(item,101),'waiting');assert.equal(workflowStatus(item,216100),'waiting');
  assert.equal(workflowStatus({...item,pickupAt:null},999999),'waiting');
  for(const stage of ['shipping','waiting','received','returned'])assert.equal(workflowStatus({...item,deliveryStage:stage}),stage);
  assert.equal(workflowStatus({confirmed:false,hasLabel:false,skus:['A']}),'new');
  assert.equal(workflowStatus({confirmed:false,hasLabel:true,skus:[]}),'errors');
  assert.equal(workflowStatus({confirmed:false,hasLabel:false,printError:true}),'errors');
  assert.equal(workflowStatus({confirmed:true,printError:true}),'printed');
  assert.deepEqual(chronological([{id:1,createdAt:10},{id:2,createdAt:11},{id:3,createdAt:10}]).map(v=>v.id),[2,3,1]);
  for(const [name,key] of [['Передано в доставку','shipping'],['Доставлено в ПВЗ','pickup'],['Ожидает выдачи','waiting'],['Вручено','received'],['Возврат','returned'],['Документы на печать',null]])assert.equal(deliveryStage(name),key);
});
test('search covers article, contact data, any digit fragment and normalizes ё',()=>{
  const item={id:123456,orderNumber:'003-456',trackingNumber:'001-889-772',skus:['2_Red_Blue_2027'],searchText:'Фёдоров Иван Петрович\n+7 (900) 123-45-67\norder@example.test\nГород Казань'};
  for(const query of ['Red_Blue','федоров','ПЕТРОВИЧ','900123','1889','example.test','казань'])assert.equal(matchesOrderNumber(item,query),true,query);
  assert.equal(matchesOrderNumber(item,'Red999'),false);
});

test('search catalog includes linked company business fields and stage names',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'company-search-'));t.after(()=>rm(folder,{recursive:true,force:true}));const file=pathToFileURL(join(folder,'crm.json'));
  await writeFile(file,JSON.stringify({accessToken:'test-only',refreshToken:'test-only',expiresAt:9999999999999}));
  const amo=await createAmoCrm(file,'https://example.test',{fetcher:async url=>{
    const path=new URL(url).pathname;
    if(path.includes('/pipelines/'))return Response.json({_embedded:{statuses:[{id:10,name:'Документы на печать'}]}});
    if(path==='/api/v4/leads')return Response.json({_embedded:{leads:[{id:1,status_id:10,created_at:1,pipeline_id:8604134,_embedded:{companies:[{id:7}]}}]}});
    if(path==='/api/v4/companies')return Response.json({_embedded:{companies:[{id:7,name:'Тестовая компания',custom_fields_values:[{field_name:'Город',values:[{value:'Казань'}]}]}]}});
    throw Error('Unexpected request');
  }});
  const {items}=await amo.printCandidates(0,false,{details:true});assert.match(items[0].searchText,/Тестовая компания/);assert.match(items[0].searchText,/Казань/);assert.match(items[0].searchText,/Документы на печать/);
});
test('detailed CRM catalog joins contacts and real status events; private URLs are excluded',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'workflow-'));t.after(()=>rm(folder,{recursive:true,force:true}));
  const file=pathToFileURL(join(folder,'crm.json'));
  await writeFile(file,JSON.stringify({accessToken:'test-only',refreshToken:'test-only',expiresAt:9999999999999}));
  const calls=[];
  const amo=await createAmoCrm(file,'https://example.test',{now:()=>500000,fetcher:async url=>{
    calls.push(url);const path=new URL(url).pathname;
    if(path.includes('/pipelines/'))return Response.json({_embedded:{statuses:[{id:5,name:'Доставлено в ПВЗ'}]}});
    if(path==='/api/v4/leads')return Response.json({_embedded:{leads:[{id:1,status_id:5,pipeline_id:8604134,created_at:1,name:'Тестовый заказ',custom_fields_values:[{field_name:'PRODUCTS',values:[{value:'Товар (RED)'}]},{field_name:'Адрес',values:[{value:'Тестовый город'}]},{field_name:'Этикетка',values:[{value:'https://private.test/secret'}]}],_embedded:{contacts:[{id:7}]}}]}});
    if(path==='/api/v4/contacts')return Response.json({_embedded:{contacts:[{id:7,name:'Тестовый контакт',custom_fields_values:[{field_name:'Телефон',values:[{value:'+7 900 000 00 00'}]}]}]}});
    if(path==='/api/v4/events')return Response.json({_embedded:{events:[{entity_id:1,created_at:200,value_after:[{lead_status:{id:5,pipeline_id:8604134}}]},{entity_id:1,created_at:100,value_after:[{lead_status:{id:5,pipeline_id:8604134}}]},{entity_id:2,created_at:300,value_after:[{lead_status:{id:5}}]}]}});
    throw Error('Unexpected request');
  }});
  const result=await amo.printCandidates(0,false,{details:true});const item=result.items[0];
  assert.equal(item.deliveryStage,'pickup');assert.equal(item.pickupAt,200);assert.equal(item.shipped,true);
  assert.match(item.searchText,/Тестовый контакт/);assert.match(item.searchText,/900/);assert.doesNotMatch(item.searchText,/private.test|secret/);
  const web=webCatalog(result.items,{printed:{},uncertain:{}})[0];assert.equal(web.pickupAt,200);assert.equal(web.stageName,'Доставлено в ПВЗ');
  await amo.printCandidates(0,false,{details:true});assert.equal(calls.filter(v=>v.includes('/events?')).length,1);
});
