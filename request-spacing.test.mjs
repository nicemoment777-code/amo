import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequestSpacing} from './request-spacing.mjs';
test('parallel requests and failures share ten-second slots; Retry-After delays the queue',async()=>{
  let clock=0;const starts=[];
  const run=createRequestSpacing({now:()=>clock,wait:async ms=>{clock+=ms;}});
  const work=()=>{starts.push(clock);return new Response('ok');};
  await Promise.all([run(work),run(work),run(work)]);assert.deepEqual(starts,[0,10000,20000]);
  await assert.rejects(run(()=>{throw Error('network');}));await run(work);assert.equal(starts.at(-1),40000);
  await run(()=>new Response('',{status:429,headers:{'retry-after':'30'}}));await run(work);assert.equal(starts.at(-1),80000);
});
