import assert from 'node:assert/strict';
import test from 'node:test';
import {localHttpSuggestion, loginOrigin} from '../src/workspace/link.ts';
test('addresses default to HTTPS and preserve explicit HTTP', () => {
  for(const input of ['mac.local:9582',' https://MAC.local:9582/ ']) assert.equal(loginOrigin(input),'https://mac.local:9582');
  assert.equal(loginOrigin('https://[::1]:9582'),'https://[::1]:9582');
  assert.equal(loginOrigin('http://MAC.local:9080'), 'http://mac.local:9080');
  for(const input of ['','https://user:pw@host','https://host/tasks','https://host?x=1','baton://pair#code','https://host:0']) assert.throws(()=>loginOrigin(input));
});

test('suggest only a verified HTTP workspace on the Mac LAN listener', async () => {
  const requests: string[] = [];
  const hasTls = async (origin: string) => { requests.push(origin); return false; };
  const available = async (origin: string) => { requests.push(origin); return true; };
  assert.equal(await localHttpSuggestion('192.168.1.4', hasTls, available), 'http://192.168.1.4:9582');
  assert.deepEqual(requests.splice(0), ['https://192.168.1.4', 'http://192.168.1.4:9582']);
  assert.equal(await localHttpSuggestion('mac.local:9584', hasTls, available), 'http://mac.local:9584');
  assert.deepEqual(requests.splice(0), ['https://mac.local:9584', 'http://mac.local:9584']);
  assert.equal(await localHttpSuggestion('mac.local:9582', async () => true, available), null);
  for (const address of ['https://mac.local:9582', 'http://10.0.0.3:9582', 'baton.example', '10.example.com', '172.32.0.1:9582', '10.1.2.3:9555'])
    assert.equal(await localHttpSuggestion(address, hasTls, available), null);
  assert.deepEqual(requests, []);
  assert.equal(await localHttpSuggestion('172.16.2.3:9582', hasTls, async () => false), null);
});

import {relayInvitation} from '../src/workspace/link.ts';
test('pairing links require a version, a single HTTPS relay authority and complete credentials',()=>{
  const q = new URLSearchParams({v:'1',relay:'relay.example:9583',fp:'1'.repeat(64),r:'2'.repeat(32),t:'x'.repeat(43)});
  const link = 'baton://pair?'+q;
  assert.equal(relayInvitation(link).relay,'https://relay.example:9583');
  const direct = new URLSearchParams(q);
  direct.set('v','2'); direct.set('relay','http://192.168.1.5:9583');
  assert.equal(relayInvitation('baton://pair?'+direct).relay,'http://192.168.1.5:9583');
  for (const bad of ['https://user@relay.test','file://host','http://host/path','http://host:0']) {
    direct.set('relay',bad);
    assert.throws(()=>relayInvitation('baton://pair?'+direct));
  }
  for (const next of [link+'&v=1',link.replace('v=1','v=2'),link.replace('relay.example','user@relay.example'),link.replace('relay.example','other/path'),link.replace('fp=1','fp=z'),link+'#fragment'])
    assert.throws(()=>relayInvitation(next));
});
