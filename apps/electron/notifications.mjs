import {attentionTypes, attentionTitle, noticeLabel, validNoticeId as identifier} from '../../client/attention.mjs';
import {diagnosticRedactor} from '../../server/diagnostics.mjs';
const redact=diagnosticRedactor();

const label = value => noticeLabel(value,redact);
// Only metadata from the owned service is accepted. No URL, message body,
// prompt, attachment or renderer-provided notification payload is supported.
export function desktopNotice(input) {
  if(!input || typeof input!=='object' || Array.isArray(input) || !identifier(input.id))return null;
  const title=label(input.title);if(!title)return null;
  if (!attentionTypes.includes(input.type)) return null;
  if (input.type === 'attention.reminder' && !(Number.isSafeInteger(input.hours) && input.hours > 0)) return null;
  if(input.type !== 'communication.message' && identifier(input.runId) && identifier(input.taskId))return {
    id:input.id,type:input.type,targetId:input.runId,route:'/runs/'+input.runId,
    options:{id:input.id,groupId:'task-'+input.taskId,title:attentionTitle(input.type, null, input.hours),body:title}
  };
  if(input.type==='communication.message' && identifier(input.conversationId) && label(input.senderName))return {
    id:input.id,type:input.type,targetId:input.conversationId,route:'/communication/'+input.conversationId,
    options:{id:input.id,groupId:'chat-'+input.conversationId,title:attentionTitle(input.type,label(input.senderName)),body:title}
  };
  return null;
}
export function createDesktopNotifications({Notification,authorized,openTarget,onDiagnostic=()=>{}}) {
  const seen=new Set(),active=new Map();let stopped=false,generation=0;
  const clear=()=>{generation++;for(const notice of active.values()){try{notice.close();}catch(error){onDiagnostic('close_failed',{error});}}active.clear();};
  return {
    async receive(input,isCurrent=()=>true) {
      const notice=desktopNotice(input);if(!notice||stopped||!isCurrent()||seen.has(notice.id))return false;
      const epoch=generation;
      seen.add(notice.id);if(seen.size>4096)seen.delete(seen.values().next().value);
      try {
        if(!Notification.isSupported() || !await authorized() || stopped || epoch!==generation || !isCurrent())return false;
        const native=new Notification(notice.options);active.set(notice.id,native);
        if(active.size>256){const key=active.keys().next().value;active.get(key).close();active.delete(key);}
        native.on('failed',(_event,error)=>{active.delete(notice.id);onDiagnostic('failed',{type:notice.type,error:String(error || 'Notification delivery failed')});});
        native.on('close',()=>active.delete(notice.id));
        native.on('click',()=>{
          active.delete(notice.id);
          if(stopped||epoch!==generation||!isCurrent())return;
          void Promise.resolve(authorized()).then(ok=>{if(ok&&!stopped&&epoch===generation&&isCurrent())return openTarget(notice.route);}).catch(error=>onDiagnostic('navigation_failed',{error}));
        });
        native.on('show',()=>onDiagnostic('shown',{type:notice.type}));
        native.show();return true;
      }catch(error){active.delete(notice.id);onDiagnostic('failed',{type:notice.type,error});return false;}
    },
    clear,
    stop(){stopped=true;clear();}
  };
}
