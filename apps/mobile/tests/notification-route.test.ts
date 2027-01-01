import assert from 'node:assert/strict';
import test from 'node:test';
import {foregroundPresentation,notificationRoute} from '../src/workspace/notification-route.ts';

test('notification taps select only a local task or conversation from the active installation', t => {
  const item = {installationId:'mac_1',type:'run.failed',taskId:'task_1'};
  assert.deepEqual(notificationRoute(item,'mac_1'),{pathname:'/task/[taskId]',params:{taskId:'task_1'}});
  assert.equal(notificationRoute(item,'mac_2'),'other');
  assert.equal(notificationRoute({...item,taskId:'../settings'},'mac_1'),null);
  assert.equal(notificationRoute({...item,type:'test'},'mac_1'),null);
  const chat = {...item,type:'communication.message',conversationId:'chat_1'};
  assert.deepEqual(notificationRoute(chat,'mac_1'),{pathname:'/chat/[chatId]',params:{chatId:'chat_1'}});
  t.diagnostic('task, chat, test, malformed ID and different installation checked');
});

test('Android Firebase configuration is optional and uses the explicit file when present',async t=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os'),{join}=await import('node:path');
  const {default:config}=await import('../app.config.js');
  const root=await mkdtemp(join(tmpdir(),'baton-firebase-config-'));
  const previous=process.env.BATON_GOOGLE_SERVICES_FILE, previousPush=process.env.BATON_MOBILE_PUSH;
  try {
    process.env.BATON_MOBILE_PUSH='1';
    assert.equal(config().extra.iosPush,true);
    const file=join(root,'fixture.json');process.env.BATON_GOOGLE_SERVICES_FILE=file;
    assert.equal(config().android.googleServicesFile,undefined);assert.equal(config().extra.androidPush,false);
    await writeFile(file,'{}');
    assert.equal(config().android.googleServicesFile,file);assert.equal(config().extra.androidPush,true);
    const plugin=config().plugins.find((entry:unknown[])=>entry[0]==='expo-notifications');
    assert.equal(plugin[1].enableBackgroundRemoteNotifications,false);
    assert.equal(plugin[1].defaultChannel,'attention');
    assert.equal(plugin[1].enableRemoteNotifications,true);
    delete process.env.BATON_MOBILE_PUSH;
    assert.deepEqual(config().extra,{iosPush:false,androidPush:false});
    assert.equal(config().android.googleServicesFile,undefined);
    t.diagnostic('same app config with and without a Firebase file; alert channel present, background mode disabled');
  } finally {
    if (previousPush===undefined) delete process.env.BATON_MOBILE_PUSH; else process.env.BATON_MOBILE_PUSH=previousPush;
    if (previous===undefined) delete process.env.BATON_GOOGLE_SERVICES_FILE;
    else process.env.BATON_GOOGLE_SERVICES_FILE=previous;
    await rm(root,{recursive:true,force:true});
  }
});


test('foreground deliveries stay silent and background taps still route for each event',()=>{
  assert.deepEqual(foregroundPresentation, {
    shouldShowBanner:false, shouldShowList:false, shouldPlaySound:false, shouldSetBadge:false,
  });
  for (const type of ['communication.message','communication.failed','run.awaiting_human','run.awaiting_acceptance','run.failed']) {
    const data = {installationId:'workspace',type,taskId:'task',conversationId:'chat'};
    assert.deepEqual(notificationRoute(data,'workspace'),type.startsWith('communication.')
      ? {pathname:'/chat/[chatId]',params:{chatId:'chat'}}
      : {pathname:'/task/[taskId]',params:{taskId:'task'}});
    assert.equal(notificationRoute(data,'other'),'other');
  }
});
