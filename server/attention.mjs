import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {chmodSync, closeSync, openSync} from 'node:fs';
import {join} from 'node:path';
import {setImmediate as yieldLoop, setTimeout as sleep} from 'node:timers/promises';
import {attentionTitle, attentionTypes, noticeLabel, reminderIntervals, validNoticeId} from '../client/attention.mjs';
import {resolveLocale, interpolate} from '../client/i18n.mjs';
import {readFile} from 'node:fs/promises';
import {diagnosticRedactor} from './diagnostics.mjs';
import {createPushTransport, fingerprint, pushCredentials} from './push.mjs';

const hour = 3600000;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value,keys) => object(value) && Object.keys(value).every(k => keys.includes(k));
const defaults = () => ({events:Object.fromEntries(attentionTypes.map(type => [type,{desktop:true,push:true}])),reminderHours:24,showNames:true});

/** Merge a strict partial update so independent controls do not overwrite each other. */
export function mergePreferences(previous,patch) {
  const next = structuredClone(previous);
  if (!only(patch,['events','reminderHours','showNames']) || !Object.keys(patch).length) throw Error('通知设置无效');
  if ('reminderHours' in patch) {
    if (!reminderIntervals.includes(patch.reminderHours)) throw Error('提醒间隔无效');
    next.reminderHours = patch.reminderHours;
  }
  if ('showNames' in patch) {
    if (typeof patch.showNames !== 'boolean') throw Error('显示名称设置无效');
    next.showNames = patch.showNames;
  }
  if ('events' in patch) {
    if (!only(patch.events,attentionTypes) || !Object.keys(patch.events).length) throw Error('通知类型无效');
    for (const [type,channels] of Object.entries(patch.events)) {
      if (!only(channels,['desktop','push']) || !Object.values(channels).length || Object.values(channels).some(value => typeof value !== 'boolean')) throw Error('通知渠道无效');
      Object.assign(next.events[type],channels);
    }
  }
  return next;
}

const redact = diagnosticRedactor();
const label = value => noticeLabel(value,redact);

/** Project untrusted metadata again at the IPC/network boundary. */
function metadata(input) {
  if (!input || !attentionTypes.includes(input.type) || !validNoticeId(input.id)) return null;
  const notice = {id:input.id,type:input.type,title:label(input.title) || 'Baton'};
  if (input.type === 'communication.message') {
    if (!validNoticeId(input.conversationId)) return null;
    return {...notice,conversationId:input.conversationId,senderName:label(input.senderName) || 'Baton'};
  }
  if (!validNoticeId(input.runId) || !validNoticeId(input.taskId)) return null;
  if (input.type === 'attention.reminder') {
    if (!Number.isSafeInteger(input.hours) || input.hours < 1) return null;
    notice.hours = input.hours;
  }
  return {...notice,runId:input.runId,taskId:input.taskId};
}

/** Read the Mac's language choice at send time. Loading a catalog never changes Store/CLI translations. */
async function pushTranslator(root) {
  let language;
  try { language = JSON.parse(await readFile(join(root,'desktop-preferences.json'),'utf8')).language; }
  catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  const locale = resolveLocale(language,[Intl.DateTimeFormat().resolvedOptions().locale]);
  const messages = locale === 'zh-CN' ? {} : (await import(`../client/locales/${locale}.json`,{with:{type:'json'}})).default;
  return (source,params) => interpolate(typeof messages[source] === 'string' ? messages[source] : source,params);
}

/** Own preferences, registration generations and reminder watermarks outside Task/Run state. */
export function createAttention({root,credentialsRoot,installationId,deviceValid,desktop,diagnostic=()=>{},now=Date.now,
  transport=createPushTransport(),delay=ms => sleep(ms,undefined,{ref:false})}) {
  const path = join(root,'notifications.sqlite');
  closeSync(openSync(path,'a',0o600)); chmodSync(path,0o600);
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS preferences(id INTEGER PRIMARY KEY, settings TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS waits(run TEXT PRIMARY KEY, status TEXT, since INTEGER, sent INTEGER, last INTEGER);
    CREATE TABLE IF NOT EXISTS devices(source TEXT, id TEXT, platform TEXT, token TEXT, environment TEXT, result TEXT, at INTEGER,
      generation TEXT NOT NULL, PRIMARY KEY(source,id));`);
  const credentials = pushCredentials(credentialsRoot);
  let prefs = JSON.parse(db.prepare('SELECT settings FROM preferences WHERE id=1').get()?.settings || 'null') || defaults();
  const seen = new Set();
  let closed = false;
  const readDevice = db.prepare('SELECT * FROM devices WHERE source=? AND id=?');
  // Erase both the token and status when a device session ends.
  function unregister(source,id) { db.prepare('DELETE FROM devices WHERE source=? AND id=?').run(source,id); }
  // Ignore expired sessions even if the previous process missed the revocation callback.
  function devices() {
    const rows = db.prepare('SELECT * FROM devices').all();
    return rows.filter(row => {
      if (deviceValid(row.source,row.id)) return true;
      unregister(row.source,row.id); return false;
    });
  }
  // Preserve the verified environment and delivery result when the phone repeats enrollment.
  function register(source,id,input) {
    if (!['direct','relay'].includes(source) || !validNoticeId(id) || !deviceValid(source,id)) throw Error('当前设备会话无效');
    if (!only(input,['platform','token']) || !['ios','android'].includes(input.platform) || typeof input.token !== 'string') throw Error('推送注册无效');
    const pattern = input.platform === 'ios' ? /^[a-f0-9]{64,512}$/i : /^[a-zA-Z0-9_:.-]{8,4096}$/;
    if (!pattern.test(input.token)) throw Error('设备推送令牌无效');
    const token = input.platform === 'ios' ? input.token.toLowerCase() : input.token;
    db.prepare(`INSERT INTO devices(source,id,platform,token,generation) VALUES(?,?,?,?,?)
      ON CONFLICT(source,id) DO UPDATE SET platform=excluded.platform,token=excluded.token,environment=NULL,result=NULL,at=NULL,generation=excluded.generation
      WHERE token IS NOT excluded.token OR platform!=excluded.platform`).run(source,id,input.platform,token,randomUUID());
    diagnostic('push.registered',{deviceId:id,fingerprint:fingerprint(token)});
    return {registered:true};
  }
  // Settings receives only registration status and the last platform acknowledgement.
  function publicDevice(source,id) {
    const row = readDevice.get(source,id);
    return {registered:Boolean(row?.token),lastResult:row?.result ?? null,lastSentAt:row?.at ? new Date(row.at).toISOString() : null};
  }
  // Construct a new platform payload from allowed identifiers and the current privacy preference.
  function payload(notice,$t) {
    const data = {installationId:notice.installationId,type:notice.type};
    for (const k of ['taskId','runId','conversationId']) if (notice[k]) data[k] = notice[k];
    const title = notice.type === 'test' ? $t("测试通知") : attentionTitle(notice.type,prefs.showNames && notice.senderName,notice.hours,$t);
    return {data,alert:{title,...(prefs.showNames && notice.title ? {body:notice.title} : {})}};
  }
  // Re-check identity and opt-in after each asynchronous boundary, especially across a retry.
  async function deliver(row,notice) {
    const current = () => {
      if (closed || notice.installationId !== installationId()) return false;
      const record = readDevice.get(row.source,row.id);
      if (!record || record.token !== row.token || record.generation !== row.generation) return false;
      if (!deviceValid(row.source,row.id)) { unregister(row.source,row.id); return false; }
      return notice.type === 'test' || prefs.events[notice.type].push;
    };
    for (const timeout of [0,30000,120000]) {
      if (timeout) await delay(timeout);
      if (!current()) return;
      const provider = row.platform === 'ios' ? 'apns' : 'fcm';
      let result,environment;
      const $t = await pushTranslator(root);
      if (!current()) return;
      const showNames = prefs.showNames;
      const allowed = () => current() && (!showNames || prefs.showNames);
      try { ({result,environment} = await transport(credentials.read(provider),row,payload(notice,$t),allowed)); }
      catch { result = 'retry'; }
      if (!current()) return;
      if (result === 'cancelled') return;
      if (result === 'retry' && timeout !== 120000) continue;
      if (result === 'retry') result = 'failed';
      db.prepare(`UPDATE devices SET result=?,at=?,environment=COALESCE(?,environment),
        token=CASE WHEN ?='invalid' THEN NULL ELSE token END WHERE source=? AND id=?`).run(result,now(),environment || null,result,row.source,row.id);
      diagnostic('push.delivery',{deviceId:row.id,fingerprint:fingerprint(row.token),result});
      return;
    }
  }
  // Independent deliveries do not wait for other devices or delay the HTTP receipt.
  function queue(notice,target) {
    const rows = devices().filter(row => row.token && (!target || row.id === target));
    const scoped = {...notice,installationId:installationId()};
    for (const row of rows) void Promise.resolve().then(() => deliver(row,scoped)).catch(() => diagnostic('push.delivery_error',{deviceId:row.id}));
    return {queued:rows.length};
  }
  // Only committed, unique notices can enter either delivery channel.
  function publish(input) {
    const notice = metadata(input);
    if (!notice || seen.has(notice.id)) return;
    seen.add(notice.id);
    if (seen.size > 4096) seen.delete(seen.values().next().value);
    if (prefs.events[notice.type].desktop) {
      try { desktop(notice); } catch { diagnostic('desktop.notification_send_failed',{}); }
    }
    if (prefs.events[notice.type].push) queue(notice);
  }
  // Reserve each delivery persistently before dispatch. Missed intervals produce one delivery at most.
  async function check(waits,businessReady=true,current=()=>true) {
    devices();
    if (!businessReady) return;
    const stale = new Map(db.prepare('SELECT run,since FROM waits').all().map(row=>[row.run,row.since]));
    let examined = 0;
    for await (const item of waits) {
      if (closed || !current()) return;
      const {runId,status} = item;
      stale.delete(runId);
      const row = db.prepare('SELECT * FROM waits WHERE run=?').get(runId);
      const same = row?.status === status;
      const since = same ? row.since : item.since;
      const count = same ? row.sent : 0, last = same ? row.last : since;
      const {desktop,push} = prefs.events['attention.reminder'];
      const due = (desktop || push) && prefs.reminderHours && count < 3 && now()-last >= prefs.reminderHours*hour;
      if (!same || due) db.prepare('INSERT OR REPLACE INTO waits VALUES(?,?,?,?,?)').run(runId,status,since,count+Number(Boolean(due)),due ? now() : last);
      if (due) publish({...item,id:'reminder_'+fingerprint(runId+status+since)+'_'+(count+1),type:'attention.reminder',hours:Math.floor((now()-since)/hour)});
      if (++examined % 32 === 0) await yieldLoop();
    }
    if (!closed && current()) for (const [run,since] of stale) db.prepare('DELETE FROM waits WHERE run=? AND since=?').run(run,since);
  }
  // Reset only on a committed transition, including a pause/resume between scans.
  function beginWait({runId,status,since}) {
    db.prepare('INSERT OR REPLACE INTO waits VALUES(?,?,?,0,?)').run(runId,status,since,since);
  }
  return {beginWait,register,unregister,publicDevice,credentials,publish,check,preferences:()=>structuredClone(prefs),
    update(patch) {
      const next = mergePreferences(prefs,patch);
      db.prepare('INSERT OR REPLACE INTO preferences VALUES(1,?)').run(JSON.stringify(next));
      prefs = next; return structuredClone(next);
    },
    test(id) { return queue({type:'test'},id); },
    close() { closed = true; db.close(); }};
}
