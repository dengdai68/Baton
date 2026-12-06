// Shared metadata vocabulary for Store delivery, settings, CLI and both notification transports.
import { $t as translateInterface } from './i18n.mjs';

const titles = {
  'run.awaiting_human': $t => $t("员工等待你答复"),
  'run.awaiting_acceptance': $t => $t("任务待验收"),
  'run.failed': $t => $t("任务失败，需要处理"),
  'run.completed': $t => $t("任务已完成"),
  'communication.failed': $t => $t("沟通回复失败，需要处理"),
  'communication.message': ($t,sender) => sender ? $t("{0} 发来新消息", [sender]) : $t("员工发来新消息"),
  'attention.reminder': ($t,_,hours) => hours ? $t("任务已等待 {0} 小时", [hours]) : $t("等待超时提醒")
};
export const attentionTypes = Object.freeze(Object.keys(titles));
export const reminderIntervals = Object.freeze([0, 4, 12, 24]);
export const validNoticeId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

/** Translate only fixed text. Names passed here have already been sanitized. */
export function attentionTitle(type, sender, hours, translate = translateInterface) {
  return Object.hasOwn(titles, type) ? titles[type](translate,sender,hours) : '';
}

/** Remove paths, control characters and credential-shaped text before displaying a name. */
export function noticeLabel(value, redact) {
  if (typeof value !== 'string' || /[\\/]/.test(value)) return '';
  return redact(value).replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,160);
}
