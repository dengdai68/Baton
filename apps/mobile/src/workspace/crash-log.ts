import * as FS from 'expo-file-system/legacy';
import Constants from 'expo-constants';
import {Platform,AppState} from 'react-native';
import Transport from 'baton-transport';
import type {ApiClient} from '@/api/client';
import {actionLine,crashPage,logTime,validAction,jsCategory,reportReason,matchingOwner,slots,chunks,lines,sessions} from './crash';

const root=FS.documentDirectory;
const log=(id:string)=>root+'baton-log-'+id;
const marker=(id:string)=>root+'baton-fatal-'+id;
const erase=(path:string)=>FS.deleteAsync(path,{idempotent:true});
const read=(path:string)=>FS.readAsStringAsync(path);
let queue=Promise.resolve();
function schedule(work:()=>Promise<void>) {
  queue=queue.then(work).catch(()=>{ /* Logging must never interrupt the app. */ });
}

let record:((line:string)=>void)|undefined;
let currentRoute:readonly string[]=[];
// The process can exit before the next asynchronous breadcrumb flush.
function markPage(page:string) {
  if(Platform.OS==='android') {
    try { Transport.setCrashPage(page); } catch { /* Never interrupt navigation. */ }
  }
}
export function noteMemberSave(stage:'saving'|'saved'|'failed') {
  markPage('task.members.'+stage);
}
export function note(kind:'open'|'touch',segments:readonly string[]=currentRoute) {
  if(kind==='open') {
    currentRoute=segments;
    markPage(crashPage(segments));
  }
  record?.(actionLine(kind,segments));
}

async function remove(id:string,files:string[]) {
  for(const file of files) {
    if(file==='baton-log-'+id || file.startsWith('baton-log-'+id+'.')) await erase(root+file);
  }
  await erase(marker(id));
}

type Errors={getGlobalHandler():Handler;setGlobalHandler(fn:Handler):void};
type Handler=(error:Error,fatal?:boolean)=>void;
const errors=(globalThis as typeof globalThis & {ErrorUtils?:Errors}).ErrorUtils;
if(errors) {
  const previous=errors.getGlobalHandler();
  errors.setGlobalHandler((error,fatal)=>{
    try {
      if(fatal) Transport.markFatal(jsCategory(error?.name));
    } finally { previous(error,fatal); }
  });
}

export function startLog(installationId:string,addedAt:number,client:ApiClient) {
  if(!root || !Number.isSafeInteger(addedAt) || !/^[a-zA-Z0-9_-]{1,128}$/.test(installationId)) return;
  const directory=root;
  const id=logTime()+'-'+Math.random().toString(36).slice(2,14).padEnd(12,'0');
  const version=Constants.expoConfig?.version ?? '0';
  let stopped=false, ready=false, sending=false;
  let batch:string[]=[],part=0,dirty=false;
  function flush() {
    if(!dirty || !ready) return;
    dirty=false;
    const path=log(id)+'.'+part, text=batch.join('\n');
    schedule(()=>FS.writeAsStringAsync(path,text));
    if(batch.length===lines) {
      batch=[];
      part=(part+1)%chunks;
    }
  }
  record=line=>{
    batch.push(line);
    dirty=true;
    if(batch.length>lines) batch.shift();
    if(batch.length===lines) flush();
  };

  async function upload() {
    if(sending || stopped || !ready) return;
    sending=true;
    try {
      const files=await FS.readDirectoryAsync(directory);
      for(const old of sessions(files)) {
        if(stopped) break;
        if(old===id || !files.includes('baton-fatal-'+old)) continue;
        try {
          const [owner,crashVersion]=(await read(log(old))).split('\n');
          if(!matchingOwner(owner,installationId,addedAt)) continue;
          const reason=reportReason(await read(marker(old)));
          const parts=files.filter(f=>f.startsWith('baton-log-'+old+'.'));
          // Breadcrumbs are optional. Owner and crash marker reads above must succeed.
          const actions=(await Promise.all(parts.map(async f=>{
            try { return await read(directory+f); }
            catch { return ''; }
          })))
            .flatMap(text=>text.split('\n')).filter(validAction).sort().slice(-lines);
          if(stopped) break;
          const ack=await client.post<{id:string}>('/api/devices/current/crashes',
            {id:old,installationId,platform:Platform.OS,version:crashVersion,reason,actions});
          if(ack?.id===old) schedule(()=>remove(old,files));
        } catch { /* Leave pending for the next activation. */ }
      }
    } finally { sending=false; }
  }
  let initializing=false;
  async function initialize() {
    if(stopped) return;
    const files=await FS.readDirectoryAsync(directory);
    if(stopped) return;
    // An interrupted attempt may already have written our owner record.
    const ids=sessions(files).filter(old=>old!==id);
    const markers=new Set(files.filter(f=>f.startsWith('baton-fatal-')));
    const pending=ids.filter(old=>markers.has('baton-fatal-'+old));
    const ordinary=ids.filter(old=>!markers.has('baton-fatal-'+old));
    // Keep a spare current slot when every retained report is pending.
    // Never evict a pending report to make room for a startup attempt.
    const discardOrdinary=ordinary.slice(0,Math.max(0,ids.length-slots+1));
    const previousOverflow=pending.slice(0,Math.max(0,pending.length-slots));
    for(const old of [...discardOrdinary,...previousOverflow]) {
      if(stopped) return;
      await remove(old,files);
    }
    if(stopped) return;
    await FS.writeAsStringAsync(log(id),JSON.stringify([installationId,addedAt])+'\n'+version.slice(0,24));
    if(stopped) return;
    Transport.armCrash(id);
    ready=true;
    flush();
    void upload().catch(()=>{});
  }
  function retry() {
    if(stopped || initializing) return;
    if(ready) {
      void upload().catch(()=>{});
      return;
    }
    initializing=true;
    schedule(async()=>{
      try { await initialize(); }
      finally { initializing=false; }
    });
  }
  retry();
  const timer=setInterval(flush,750);
  const retryTimer=setInterval(retry,120000);
  const sub=AppState.addEventListener('change',state=>state==='active'?retry():flush());
  return ()=>{
    stopped=true;
    record=undefined;
    clearInterval(timer);
    clearInterval(retryTimer);
    sub.remove();
    flush();
    if(ready) Transport.armCrash('');
  };
}
