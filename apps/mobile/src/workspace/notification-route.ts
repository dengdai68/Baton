// Accept only resource IDs from this installation. Navigation never consumes a push-supplied URL.
import {attentionPresentation, attentionTypes} from '../../../../client/attention.mjs';

type Destination = {pathname:'/task/[taskId]';params:{taskId:string}} | {pathname:'/chat/[chatId]';params:{chatId:string}};
const id = (value:unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

/** Resolve native notification data after the authenticated installation identity is known. */
export function notificationRoute(data:Record<string,unknown>, installationId:string): Destination | 'other' | null {
  if (!id(data.installationId) || !id(installationId)) return null;
  if (data.installationId !== installationId) return 'other';
  if (!attentionTypes.includes(String(data.type))) return null;
  if (String(data.type).startsWith('communication.')) return id(data.conversationId) ? {pathname:'/chat/[chatId]',params:{chatId:data.conversationId}} : null;
  if (id(data.taskId)) {
    return {pathname:'/task/[taskId]',params:{taskId:data.taskId}};
  }
  return null;
}


/** A foreground event can arrive over both the authenticated stream and APNs/FCM. */
export function notificationDedupe() {
  const seen = new Set<string>();
  return (installation:unknown, notice:unknown) => {
    if (!id(installation) || !id(notice)) return true;
    const key = installation + ':' + notice;
    if (seen.has(key)) return false;
    seen.add(key);
    if (seen.size > 512) seen.delete(seen.values().next().value!);
    return true;
  };
}

/** This stream is already scoped to the authenticated workspace. Native taps verify it independently. */
export function foregroundNotice(raw:string, translate:(key:string, params?:unknown[])=>string) {
  let data;
  try { data = JSON.parse(raw); } catch { return null; }
  if (!data || !id(data.id) || !id(data.installationId)) return null;
  const destination = notificationRoute(data, data.installationId);
  if (!destination || destination === 'other') return null;
  const {title,body} = attentionPresentation(data.type,{name:data.title,sender:data.senderName,hours:data.hours},translate);
  return {id:data.id as string, installationId:data.installationId as string, destination,
    label:title + '\n' + body};
}
