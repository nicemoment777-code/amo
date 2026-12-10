import test from 'node:test';import assert from 'node:assert/strict';import {automaticCandidates,automaticJobAllowed} from './public/auto-print-model.js';
test('automatic print eligibility honors enable cutoff, ready data and previous attempts',()=>{
 const base={id:1,createdAt:100,hasLabel:true,skus:['A']};const items=[{...base,id:1,createdAt:99},{...base,id:2},{...base,id:3,reserved:true},{...base,id:4,confirmed:true},{...base,id:5,hasLabel:false},{...base,id:6,skus:[]},{...base,id:7}];
 assert.deepEqual(automaticCandidates(items,{from:100000},new Set(['7'])).map(v=>v.id),[2]);
});
test('switch off or a fresh enable generation cancels the old prepared auto batch, while manual prints stay possible',()=>{
 const job={automatic:true,autoGeneration:'first'};assert.equal(automaticJobAllowed(job,{enabled:true,generation:'first'}),true);assert.equal(automaticJobAllowed(job,{enabled:false,generation:'first'}),false);assert.equal(automaticJobAllowed(job,{enabled:true,generation:'second'}),false);assert.equal(automaticJobAllowed({automatic:false},{enabled:false}),true);
});
