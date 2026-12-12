import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Exercise the real persisted layout while replacing only the native keychain I/O.
const adapter = 'data:text/javascript,' + encodeURIComponent(`
  export const items = new Map();
  export const getItem = key => items.get(key) ?? null;
  export const setItem = (key,value) => { items.set(key,value) };
  export const setItemAsync = async (key,value) => {items.set(key,value)};
  export const getItemAsync = async key => items.get(key) ?? null;
  export const deleteItemAsync = async key => {items.delete(key)};
`);
const hook = registerHooks({resolve(name,context,next) {
  return name==='expo-secure-store' ? {url:adapter,shortCircuit:true} : next(name,context);
}});
const {workspaceStore} = await import('../src/workspace/store.ts');
hook.deregister();
const {items} = await import(adapter);
const login = (id:string) => ({workspace:{id,name:'Same name',user:'operator'},pair:{token:'access-'+id,refreshToken:'refresh-'+id}});

test('retains the installed login, isolates credential rotation and persists an explicit choice',async()=>{
  items.clear();
  const a=login('a'),b=login('b');
  items.set('baton.login.v1',JSON.stringify(a));
  assert.deepEqual(await workspaceStore.load(),{entries:[a],active:'a'});
  assert.equal(items.has('baton.login.v1'),false);
  await workspaceStore.write(b);
  await workspaceStore.select(['a','b'],'b');
  a.pair.refreshToken='rotated-a';
  await workspaceStore.write(a);
  assert.deepEqual(await workspaceStore.load(),{entries:[a,b],active:'b'});
  assert.ok(!items.get('baton.sessions.index').includes('refresh'));
  await workspaceStore.select(['a'],null);
  await workspaceStore.remove('b');
  assert.deepEqual(await workspaceStore.load(),{entries:[a],active:null});
});

test('a failed credential read preserves the selection and does not overwrite a saved login',async()=>{
  items.clear();
  items.set('baton.sessions.index',JSON.stringify({ids:['missing'],active:'missing'}));
  await assert.rejects(workspaceStore.load());
  assert.equal(JSON.parse(items.get('baton.sessions.index')).active,'missing');
});


test('a language choice is immediately readable on restart and survives appearance changes', () => {
  items.clear();
  workspaceStore.updatePreferences({language:'zh-CN'});
  assert.deepEqual(workspaceStore.preferences(),{language:'zh-CN',theme:'system'});
  workspaceStore.updatePreferences({theme:'dark'});
  assert.deepEqual(workspaceStore.preferences(),{language:'zh-CN',theme:'dark'});
});
