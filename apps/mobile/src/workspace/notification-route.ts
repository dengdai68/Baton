// Accept only resource IDs from this installation. Navigation never consumes a push-supplied URL.
import {attentionTypes} from '../../../../client/attention.mjs';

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

export const foregroundPresentation = {
  shouldShowBanner:false, shouldShowList:false, shouldPlaySound:false, shouldSetBadge:false,
};
