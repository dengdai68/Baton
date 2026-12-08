import {attentionTypes, attentionPresentation, noticeLabel, validNoticeId as identifier} from '../../client/attention.mjs';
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
  if(!input.type.startsWith('communication.') && identifier(input.runId) && identifier(input.taskId))return {
    id:input.id,type:input.type,targetId:input.runId,route:'/runs/'+input.runId,
    options:{id:input.id,groupId:'task-'+input.taskId,...attentionPresentation(input.type,{name:title,hours:input.hours})}
  };
  if(input.type.startsWith('communication.') && identifier(input.conversationId) && label(input.senderName))return {
    id:input.id,type:input.type,targetId:input.conversationId,route:'/communication/'+input.conversationId,
    options:{id:input.id,groupId:'chat-'+input.conversationId,...attentionPresentation(input.type,{name:title,sender:label(input.senderName)})}
  };
  return null;
}
export function createDesktopNotifications({Notification,authorized,openTarget,onFallback=()=>{},onDiagnostic=()=>{}}) {
  const seen=new Set(),active=new Map(),fallbacks=new Map();let stopped=false,generation=0;
  const clear=()=>{generation++;fallbacks.clear();for(const notice of active.values()){try{notice.close();}catch(error){onDiagnostic('close_failed',{error});}}active.clear();};
  return {
    async receive(input,isCurrent=()=>true) {
      const notice=desktopNotice(input);if(!notice||stopped||!isCurrent()||seen.has(notice.id))return false;
      const epoch=generation;
      seen.add(notice.id);if(seen.size>4096)seen.delete(seen.values().next().value);
      const current = () => !stopped && epoch === generation && isCurrent();
      const open = async () => { if (current() && await authorized() && current()) await openTarget(notice.route); };
      const fallback = async () => {
        if (!current() || !await authorized() || !current() || fallbacks.has(notice.id)) return;
        fallbacks.set(notice.id,open);
        if (fallbacks.size > 256) fallbacks.delete(fallbacks.keys().next().value);
        onFallback({id:notice.id,title:notice.options.title,body:notice.options.body});
      };
      try {
        if (!await authorized() || !current()) return false;
        if (!Notification.isSupported()) { await fallback(); return false; }
        const native=new Notification(notice.options);active.set(notice.id,native);
        if(active.size>256){const key=active.keys().next().value;active.get(key).close();active.delete(key);}
        native.on('failed',(_event,error)=>{
          active.delete(notice.id);onDiagnostic('failed',{type:notice.type,error:String(error || 'Notification delivery failed')});
          void fallback().catch(error => onDiagnostic('fallback_failed',{error}));
        });
        native.on('close',()=>active.delete(notice.id));
        native.on('click',()=>{
          active.delete(notice.id);
          void open().catch(error=>onDiagnostic('navigation_failed',{error}));
        });
        native.on('show',()=>onDiagnostic('shown',{type:notice.type}));
        native.show();return true;
      } catch(error) {
        active.delete(notice.id);onDiagnostic('failed',{type:notice.type,error});
        await fallback().catch(error => onDiagnostic('fallback_failed',{error}));return false;
      }
    },
    async openFallback(id) {
      const open = fallbacks.get(id);
      if (open) { fallbacks.delete(id); await open(); }
    },
    clear,
    stop(){stopped=true;clear();}
  };
}
