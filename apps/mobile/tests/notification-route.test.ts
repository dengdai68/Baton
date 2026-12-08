import assert from 'node:assert/strict';
import test from 'node:test';
import {foregroundNotice,notificationDedupe,notificationRoute} from '../src/workspace/notification-route.ts';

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


test('foreground notices route without platform credentials and deduplicate native/stream arrivals in either order',()=>{
  const first = notificationDedupe();
  for (const [id,type] of ['communication.message','communication.failed','run.awaiting_human','run.awaiting_acceptance','run.failed'].entries()) {
    const data = {id:'notice_'+id,installationId:'workspace',type,taskId:'task',conversationId:'chat'};
    const notice = foregroundNotice(JSON.stringify(data),s=>s)!;
    assert.equal(notice.label.split('\n').filter(Boolean).length,2);
    assert.equal(notice.destination.pathname, type.startsWith('communication.') ? '/chat/[chatId]' : '/task/[taskId]');
    assert.equal(first('workspace',data.id),true);
    assert.equal(first('workspace',data.id),false);
    assert.equal(first('other',data.id),true);
  }
  assert.equal(foregroundNotice('bad',s=>s),null);
  const message = {id:'message',installationId:'workspace',type:'communication.message',conversationId:'chat',title:'沟通会话',content:'PRIVATE'};
  assert.equal(foregroundNotice(JSON.stringify(message),s=>s)?.label,'员工发来新消息\n打开会话查看新消息。 · 沟通会话');
});
