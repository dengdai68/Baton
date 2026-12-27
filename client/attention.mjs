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
const descriptions = {
  'run.awaiting_human': $t => $t("打开任务查看问题并回复。"),
  'run.awaiting_acceptance': $t => $t("查看经理总结并确认交付。"),
  'run.failed': $t => $t("打开任务查看中断原因和重试选项。"),
  'run.completed': $t => $t("已确认交付，可回看经理总结。"),
  'communication.failed': $t => $t("打开会话查看原因并重试。"),
  'communication.message': $t => $t("打开会话查看新消息。"),
  'attention.reminder': $t => $t("打开任务查看待处理事项。"),
};
export const attentionTypes = Object.freeze(Object.keys(titles));
export const reminderIntervals = Object.freeze([0, 4, 12, 24]);
export const validNoticeId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

/** Format trusted event copy with optional, sanitized task or conversation names. */
export function attentionPresentation(type, {name, sender, hours} = {}, translate = translateInterface) {
  if (!Object.hasOwn(titles, type)) return { title: '', body: '' };
  const title = titles[type](translate, sender, hours);
  const description = descriptions[type](translate);
  const characters = typeof name === 'string' ? Array.from(name) : [];
  const context = characters.length > 48 ? characters.slice(0, 47).join('') + '…' : characters.join('');
  return { title, body: context ? description + ' · ' + context : description };
}

/** Remove paths, control characters and credential-shaped text before displaying a name. */
const noticeCredential = /-----BEGIN [^-]*PRIVATE KEY-----|\bBearer\s+\S|\b(?:sk-|gh[pousr]_|github_pat_|glpat-)[\w-]{12,}|(?:api[_-]?key|password|passwd|secret|token|authorization|cookie|session[_-]?id)\s*["']?\s*[:=]/i;

export function noticeLabel(value) {
  if (typeof value !== 'string') return '';
  const label = value.slice(0, 160).replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  if (/[\\/]/.test(label)) return '';
  return noticeCredential.test(label) ? 'Baton' : label;
}
