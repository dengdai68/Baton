import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { retryRead, retryDelay, streamReach, workspaceRefresh } from '../src/workspace/recovery.ts';

test('three transient retries retain cached results, credentials fail immediately', async () => {
  const network = Object.assign(new Error('offline'), {code:'NETWORK'});
  assert.deepEqual([0,1,2,3].map(retryDelay),[1000,2000,4000,15000]);
  assert.deepEqual([0,1,2,3].map(streamReach),['connecting','connecting','connecting','offline']);
  for (const error of [{status:401},{status:403},{code:'PIN_MISMATCH'},{code:'CLOSED'}])
    assert.equal(retryRead(0,error),false);
  const client=new QueryClient();
  const queryKey=['ws','A','tasks'];
  client.setQueryData(queryKey,'previous');
  let attempts=0;
  await assert.rejects(client.fetchQuery({queryKey,retry:retryRead,retryDelay:0,queryFn:async()=>{
    assert.equal(client.getQueryData(queryKey),'previous');
    assert.equal(client.getQueryState(queryKey)?.status,'success');
    attempts++;
    throw network;
  }}),network);
  assert.equal(attempts,4);
  assert.equal(client.getQueryData(queryKey),'previous');
  client.clear();
});

test('overlapping reconnects queue a single read, isolated by workspace and disposal',async()=>{
  for (const dispose of [false,true]) {
    const client=new QueryClient();
    const pending=Promise.withResolvers<string>();
    const key=['ws','A','chat','id'];
    let reads=0;
    const observer=new QueryObserver(client,{queryKey:key,queryFn:()=>++reads===1?pending.promise:Promise.resolve('latest')});
    const stop=observer.subscribe(()=>{});
    const sync=workspaceRefresh(client,'A');
    client.setQueryData(['ws','B','chat'],'B');
    sync.refresh();
    sync.refresh();
    if(dispose)sync.dispose();
    pending.resolve('initial');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(reads,dispose?1:2);
    assert.equal(client.getQueryData(key),dispose?'initial':'latest');
    assert.equal(client.getQueryState(['ws','B','chat'])?.isInvalidated,false);
    stop();client.clear();
  }
});
