import { flowchartDefinition } from '../client/flowcharts.mjs';
import { messageFilePath } from '../client/console-projections.mjs';
export { messageFilePath };
import { resolveAddresses, encodeMentions, mentionMarkdown, messageTokenizer, messageMentions, mentionKey, mentionLabel, editMentions, insertMention, mentionParts } from '../client/contracts/addresses.mjs';
import { STATUS_TEXT } from '../client/console-projections.mjs';
import { skeleton, identityColor, trustedHtml, safeUrl, setHtml, html as viewHtml } from "./html.mjs";
import { requestId as newRequestId } from './workspace/request-id.mjs';
import { $t, $tm, currentLocale, intlLocale } from "../client/i18n.mjs";
import { captureConsoleReading, restoreConsoleReading, followConsoleLatest, onConsoleLatest, onHistoryStart, readConsoleTail, applyConsoleRead } from './console-stream.mjs';
import { runtimeLabel } from '../client/runtime-providers.mjs';
import { ByteCache } from "../client/byte-cache.mjs";
import { formatMessageTime, partyName } from "../client/console-projections.mjs";

export function stopExecutionButton(traceId, name) {
  if (!traceId) return viewHtml``;
  const label = $t("终止 {0} 的本次执行", [name]);
  return viewHtml`<button type="button" class="text-action member-console-icon" data-stop-execution="${traceId}" aria-label="${label}" title="${label}"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="3" width="10" height="10" rx="2" fill="currentColor"/></svg></button>`;
}

// Let the browser own ordinary line breaks, caret following and undo. Other
// modifier+Enter shortcuts need an explicit insertion on macOS Chromium.
export function insertComposerLineBreak(event) {
  if (event.shiftKey && !event.metaKey && !event.altKey && !event.ctrlKey) return;
  event.preventDefault();
  const input = event.target;
  input.setRangeText("\n", input.selectionStart, input.selectionEnd, "end");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  if (input.selectionEnd === input.value.length) { input.scrollTop = input.scrollHeight; return; }

  const box = input.getBoundingClientRect(), caret = composerCaretRect(input);
  const style = input.ownerDocument.defaultView.getComputedStyle(input);
  const top = box.top + input.clientTop + parseFloat(style.paddingTop);
  const bottom = box.top + input.clientTop + input.clientHeight - parseFloat(style.paddingBottom);
  if (caret.top < top) input.scrollTop -= top - caret.top;
  else if (caret.bottom > bottom) input.scrollTop += caret.bottom - bottom;
}

// A textarea does not expose DOM ranges. Mirror its complete text so trailing
// words participate in wrapping even when the insertion point is mid-paragraph.
export function composerCaretRect(input) {
  const doc = input.ownerDocument, style = doc.defaultView.getComputedStyle(input);
  const mirror = doc.createElement("div");
  mirror.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;box-sizing:border-box;border:0;margin:0;top:0;left:0;white-space:pre-wrap;overflow-wrap:break-word;";
  for (const key of ["fontFamily","fontSize","fontWeight","fontStyle","lineHeight","letterSpacing","wordSpacing","tabSize","textIndent","textAlign","direction","paddingTop","paddingRight","paddingBottom","paddingLeft","wordBreak","whiteSpace","overflowWrap"]) mirror.style[key] = style[key];
  mirror.style.width = input.clientWidth + "px";
  const text = doc.createTextNode(input.value + "\u200b");
  mirror.append(text);
  doc.body.append(mirror);
  try {
    const range = doc.createRange();
    range.setStart(text, input.selectionEnd);
    range.collapse(true);
    const rect = range.getBoundingClientRect(), origin = mirror.getBoundingClientRect(), box = input.getBoundingClientRect();
    const left = box.left + input.clientLeft + rect.left - origin.left - input.scrollLeft;
    const top = box.top + input.clientTop + rect.top - origin.top - input.scrollTop;
    return { left, top, bottom:top + rect.height, width:1 };
  } finally { mirror.remove(); }
}

export function attachmentImageError(event) {
  if (event.target.matches?.('.communication-image img')) event.target.closest('.communication-image').dataset.imageError = 'true';
}
export function openAttachmentImage(trigger, onClose = () => {}) {
    const dialog = document.createElement('dialog'); dialog.className = 'communication-image-viewer';
    const name = trigger.dataset.imageName, url = trigger.dataset.imageUrl;
    const sender = trigger.closest('[data-chat-message], [data-collaboration-record]')?.dataset.senderType;
    const canDownload = sender === 'agent' && !trigger.closest('.communication-draft-image');
    const workDownload = trigger.dataset.imageDownloadUrl;
    const downloadUrl = workDownload || url.replace(/\?preview=1$/, '');
    dialog.setAttribute('aria-label', $t("图片预览：{0}", [name]));
    setHtml(dialog, viewHtml`<header><strong title="${name}">${name}</strong><div class="communication-image-actions">${canDownload ? viewHtml`<a class="text-action" href="${safeUrl(downloadUrl)}" download="${name}" data-image-download aria-label="${$t("下载")}" title="${$t("下载")}">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>
      </svg></a>` : ''}<button type="button" class="text-action" data-close-image aria-label="${$t("关闭图片预览（Esc）")}">×</button></div></header><div
      class="communication-image-stage"><img src="${safeUrl(url)}" alt="${name}"><p role="status" hidden>${canDownload ? $t("图片无法预览，请关闭后下载原文件。") : $t("图片无法预览")}</p></div>`);
    dialog.querySelector('[data-close-image]').onclick = () => dialog.close();
    // Working files use a streaming GET. Only attachments support a HEAD preflight.
    if (canDownload && !workDownload) dialog.querySelector('[data-image-download]').onclick = async event => {
      event.preventDefault();
      try { await downloadAttachment(event.currentTarget); }
      catch (error) { const status = dialog.querySelector('[role=status]'); status.textContent = error.message; status.hidden = false; }
    };
    dialog.querySelector('img').onerror = event => { event.target.hidden = true; dialog.querySelector('[role=status]').hidden = false; };
    dialog.querySelector('.communication-image-stage').onclick = event => { if (event.target.classList.contains('communication-image-stage')) dialog.close(); };
    dialog.onclick = event => {
      if (event.target !== dialog) return;
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
    };
    dialog.onclose = () => { dialog.remove(); if (trigger.isConnected) trigger.focus({preventScroll:true}); onClose(); };
    document.body.append(dialog); dialog.showModal(); return dialog;
}
export async function downloadAttachment(link) {
  const response = await fetch(link.href,{method:'HEAD'});
  // HEAD intentionally has no response body, including error responses.
  if (!response.ok) throw new Error($t("附件下载失败（HTTP {0}）", [response.status]));
  const download=document.createElement('a');download.href=safeUrl(link.href);download.download=link.download;download.click();
}

import { createEmployeeMultiSelect, extensionAvatarColor } from "./marketplace.mjs";
import { paginate, paginationMarkup } from "./pagination.mjs";
import { createFloatingList, closeFloatingList, closeFloatingLists } from './floating-list.mjs';
const date = (value) => new Date(value).toLocaleString(intlLocale(), { hour12: false });
const messageDayKey = value => {
  const day = new Date(value);
  return `${day.getFullYear()}-${day.getMonth()}-${day.getDate()}`;
};
export function communicationDayLabel(value, today = new Date()) {
  const day = new Date(value), yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (messageDayKey(day) === messageDayKey(today)) return $t("今天");
  if (messageDayKey(day) === messageDayKey(yesterday)) return $t("昨天");
  const sameYear = day.getFullYear() === today.getFullYear();
  if (currentLocale() === 'zh-CN') return `${sameYear ? '' : `${day.getFullYear()}年`}${day.getMonth() + 1}月${day.getDate()}日`;
  return day.toLocaleDateString(intlLocale(), { ...(sameYear ? {} : { year: 'numeric' }), month: 'long', day: 'numeric' });
}
const shortTime = value => value ? new Date(value).toLocaleTimeString(intlLocale(), {hour:'2-digit', minute:'2-digit', hour12:false}) : '';
const consoleIcon = viewHtml`<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor"
  stroke-width="1.5"/><path d="m7 9 3 3-3 3m6 0h4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`;
// Gear-shaped settings icon for group chat editing.
const settingsIcon = viewHtml`<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path
  d="M10.7 2.1L13.3 2.1L13.6 4.6L16.1 5.6L18.1 4.1L19.9 5.9L18.4 7.9L19.4 10.4L21.9 10.7L21.9 13.3L19.4 13.6L18.4 16.1L19.9 18.1L18.1 19.9L16.1 18.4L13.6 19.4L13.3 21.9L10.7 21.9L10.4 19.4L7.9\
 18.4L5.9 19.9L4.1 18.1L5.6 16.1L4.6 13.6L2.1 13.3L2.1 10.7L4.6 10.4L5.6 7.9L4.1 5.9L5.9 4.1L7.9 5.6L10.4 4.6Z"/><circle cx="12" cy="12" r="3"/></svg>`;

export const imageAttachment = name => /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(name || '');
// Only consume paste or drop events carrying images. Text and links keep
// the textarea's native insertion, selection and undo behavior.
export function bindImagePaste(input, addFiles) {
  const receive = event => {
    if (event.defaultPrevented || input.disabled || input.readOnly) return;
    const data = event.clipboardData || event.dataTransfer;
    if (!data) return;
    const files = data.files.length ? Array.from(data.files)
      : Array.from(data.items || [], item => item.kind === 'file' ? item.getAsFile() : null).filter(Boolean);
    const images = [];
    for (const file of files) {
      const format = /^image\/(png|jpeg|gif|webp|avif|bmp)$/i.exec(file.type)?.[1];
      if (imageAttachment(file.name)) images.push(file);
      else if (format) images.push(new File([file], (file.name || 'image') + '.' + format.toLowerCase(), {type:file.type,lastModified:file.lastModified}));
    }
    if (!images.length) return;
    event.preventDefault();
    addFiles(images);
  };
  input.addEventListener('paste', receive);
  const target = input.closest?.('.message-composer-card') || input;
  const filesDragged = event => !input.disabled && !input.readOnly && event.dataTransfer?.types.includes('Files');
  target.addEventListener('dragover', event => {
    if (filesDragged(event)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    }
  });
  target.addEventListener('drop', receive);
}

/** Format file sizes consistently in attachment and media controls. */
export const attachmentSize = bytes => bytes == null ? '' : bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${bytes} B`;
export const imageButton = (url, name, thumbnail=url) => viewHtml`<button type="button" class="communication-image" data-chat-image data-image-url="${safeUrl(url)}" data-image-name="${
  name}" aria-label="${$t("放大查看 {0}", [name])}"><img src="${safeUrl(thumbnail)}" alt="${name}" loading="${thumbnail.startsWith('blob:') ? 'eager' : 'lazy'}"><span class="communication-image-error">${$t("图片无法预览")}</span></button>`;
const attachmentIcon = viewHtml`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path
  d="m8 13 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l9-9"/></svg>`;
const pictureIcon = viewHtml`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3"
  width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 7"/></svg>`;
export function attachmentControls(scope, disabled = false) {
  scope = scope === "task" ? "task" : "chat";
  return viewHtml`<button type="button" class="composer-icon-button" data-${scope}-attach aria-label="${$t("添加附件")}" title="${$t("添加附件")}" ${disabled ? 'disabled' : ''}>${
    attachmentIcon}</button><button type="button" class="composer-icon-button" data-${scope}-attach-image aria-label="${$t("添加图片")}" title="${$t("添加图片")}" ${disabled ? 'disabled' : ''}>${
    pictureIcon}</button>`;
}
export function draftAttachments(items, scope, disabled = false) {
  scope = scope === "task" ? "task" : "chat";
  return items.map(item => {
    const name = item.file.name;
    const remove = viewHtml`<button type="button" class="composer-remove" data-remove-${scope}-attachment="${item.id}" aria-label="${$t("移除附件 {0}", [name])}" title="${$t("移除 {0}",
      [name])}" ${disabled ? 'disabled' : ''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path
      d="m6 6 12 12M18 6 6 18"/></svg></button>`;
    return item.previewURL
      ? viewHtml`<div class="communication-draft-image">${imageButton(item.previewURL, item.file.name)}${remove}</div>`
      : viewHtml`<div class="communication-attachment pending" title="${name}">${attachmentIcon}<span class="composer-file-info"><span>${name}</span><small>${item.file.name.split(".").length > 1 ?
        item.file.name.split(".").pop().toUpperCase().slice(0,12) : $t("文件")}</small></span>${remove}</div>`;
  });
}
// Selection and submission share the same request, even if Send is immediate.
export function preuploadImage(item, base, api, onError) {
  const resource = base + '/attachments';
  if (item.uploaded || item.uploading) return item.uploading;
  item.uploading = api(resource + '?name=' + encodeURIComponent(item.file.name), {
    method:'POST', headers:{'Content-Type':'application/octet-stream'}, body:item.file,
  }).then(({attachment}) => {
    item.uploaded = attachment;
    item.remotePreview = resource + '/' + encodeURIComponent(attachment.id) + '?preview=1';
  }).finally(() => { item.uploading = null; });
  if (onError) item.uploading.catch(error => { if (item.previewURL) onError(error); });
  return item.uploading;
}

// A receipt replaces the local row before its authenticated image has decoded.
const pendingPreviews = new Map();
export function releaseSentImage(item) {
  const local = item.previewURL, remote = item.remotePreview;
  item.previewURL = null;
  if (!remote) { URL.revokeObjectURL(local); return; }
  pendingPreviews.set(remote,local);
  const image = new Image();
  image.src = remote;
  const release = () => {
    if (pendingPreviews.get(remote) !== local) return;
    pendingPreviews.delete(remote);
    for (const img of document.querySelectorAll('.communication-image img')) {
      if (img.src === local) img.src = remote;
    }
    URL.revokeObjectURL(local);
  };
  image.decode().then(release,release);
}

export function messageAttachments(files, conversationId, scope = "communications") {
  if (!files.length) return '';
  return viewHtml`<div class="communication-attachment-list">${files.map(file => {
    const url = `/api/${scope}/${encodeURIComponent(conversationId)}/attachments/${encodeURIComponent(file.id)}`;
    if (imageAttachment(file.name)) return viewHtml`<figure class="communication-image-item">${imageButton(url + '?preview=1', file.name, pendingPreviews.get(url + '?preview=1'))}</figure>`;
    return viewHtml`<a class="communication-attachment" href="${safeUrl(url)}" download="${file.name}" data-attachment-download>${attachmentIcon}<span>${file.name}</span><small>${attachmentSize(
      file.bytes)}</small></a>`;
  })}</div>`;
}

export function latestConversationId(conversations = []) {
  return conversations.reduce((latest,item)=>!latest || (Date.parse(item.updatedAt)||0)>(Date.parse(latest.updatedAt)||0)?item:latest,null)?.id || null;
}

/** Match literal mentions, preferring the longest employee name. */
function mentionPattern(names) {
  const members = [...new Set(names.filter(Boolean).map(mentionKey))].sort((a, b) => b.length - a.length);
  return members.length ? new RegExp('(?:' + members.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'g') : null;
}

// Task and chat mention pickers keep one width; long names/descriptions are truncated.
export const MENTION_LIST_WIDTH = 280;

export function revealMention(item) {
  item.scrollIntoView({ block: "nearest", inline: "nearest", container: "nearest", behavior: "instant" });
}

export function handleMentionKey(event, list) {
  if (!["ArrowDown", "ArrowUp", "Enter", "Tab"].includes(event.key)) return false;
  const items = [...list.querySelectorAll("button[aria-selected]")];
  if (!items.length) return false;
  event.preventDefault();
  const index = Math.max(0, items.findIndex(item => item.getAttribute("aria-selected") === "true"));
  if (event.key === "Enter" || event.key === "Tab") {
    items[index].click();
  } else {
    const step = event.key === "ArrowDown" ? 1 : -1;
    const next = items[(index + step + items.length) % items.length];
    items[index].setAttribute("aria-selected", "false");
    next.setAttribute("aria-selected", "true");
    revealMention(next);
  }
  return true;
}

// A mention ends where the task composer's recipient rule ends it.
const MENTION_BOUNDARY = /[\s，,。.!！?？:：;；]/;

/** Composer mention tokens: `@Name` core [start, end) and tail including one trailing space. */
export function mentionTokens(value, names = []) {
  if (names[0]?.id) return names.map(tag=>({...tag,tail:tag.end+(value[tag.end]===' '?1:0)}));
  const pattern = mentionPattern(names), text = String(value ?? '');
  if (!pattern) return [];
  return [...text.matchAll(pattern)].flatMap(match => {
    const end = match.index + match[0].length;
    if (text[end] && !MENTION_BOUNDARY.test(text[end])) return [];
    return [{ start: match.index, end, tail: text[end] === ' ' ? end + 1 : end }];
  });
}

/**
 * Range a Backspace (backward) or Delete removes so no mention is left half
 * deleted: a caret touching a mention takes the whole token and its trailing
 * space; a selection cutting into a mention widens to cover it. Null when the
 * native deletion is unaffected.
 */
export function mentionDeletionRange(value, selectionStart, selectionEnd, backward, names) {
  const tokens = mentionTokens(value, names);
  if (selectionStart === selectionEnd) {
    const caret = selectionStart;
    const token = tokens.find(item => backward ? item.start < caret && caret <= item.tail : item.start <= caret && caret < item.end);
    return token ? { start: token.start, end: token.tail } : null;
  }
  let start = selectionStart, end = selectionEnd;
  for (const token of tokens) if (token.start < end && token.end > start) { start = Math.min(start, token.start); end = Math.max(end, token.end); }
  return start === selectionStart && end === selectionEnd ? null : { start, end };
}

/** Keydown: select whole mentions before a native Backspace/Delete, so they go together and undo stays native. */
export function selectMentionForDeletion(event, names) {
  if (event.isComposing || event.keyCode === 229 || event.ctrlKey || !['Backspace', 'Delete'].includes(event.key)) return false;
  const input = event.target;
  const range = mentionDeletionRange(input.value, input.selectionStart, input.selectionEnd, event.key === 'Backspace', names);
  if (!range) return false;
  input.setSelectionRange(range.start, range.end);
  return true;
}

/** Keydown: plain Left/Right arrows step over a mention instead of entering it. */
export function skipMentionWithArrow(event, names) {
  if (event.isComposing || event.shiftKey || event.metaKey || event.altKey || event.ctrlKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return false;
  const input = event.target, caret = input.selectionStart, left = event.key === 'ArrowLeft';
  if (caret !== input.selectionEnd) return false;
  const token = mentionTokens(input.value, names).find(item => left ? item.start < caret && caret <= item.end : item.start <= caret && caret < item.end);
  if (!token) return false;
  event.preventDefault();
  const target = left ? token.start : token.end;
  input.setSelectionRange(target, target);
  return true;
}

/** Click: a caret placed inside a mention moves to its nearer edge, so typing never splits it. */
export function keepCaretOutsideMention(input, names) {
  const caret = input.selectionStart;
  if (caret !== input.selectionEnd) return;
  const token = mentionTokens(input.value, names).find(item => item.start < caret && caret < item.end);
  if (!token) return;
  const target = caret - token.start <= token.end - caret ? token.start : token.end;
  input.setSelectionRange(target, target);
}

export function messageMemberButton(member, content = member?.name) {
  if (!member?.id) return content;
  const label = $t("员工详情") + ' · ' + member.name;
  return viewHtml`<button type="button" class="message-identity" data-record-member="${member.id}" aria-label="${label}" aria-haspopup="dialog">${content}</button>`;
}

// Only add controls after Markdown sanitization. Never allow buttons from message HTML.
export function bindMemberMentions(host) {
  for (const tag of host.querySelectorAll('.member-mention[data-mention-id]')) {
    setHtml(tag, messageMemberButton({id:tag.dataset.mentionId, name:tag.textContent.slice(1)}, tag.textContent));
    tag.removeAttribute('data-mention-id');
  }
}

/** Keep mentions visible during the plain-text Markdown fallback. */
export function plainMentions(content, names) {
  const text = String(content ?? ""), pattern = mentionPattern(names);
  if (!pattern) return text;
  const parts = [];
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    const member = names.find(item => typeof item !== 'string' && mentionKey(item) === match[0]);
    parts.push(text.slice(offset, match.index), viewHtml`<strong class="member-mention">${messageMemberButton(member, mentionLabel(match[0],names))}</strong>`);
    offset = match.index + match[0].length;
  }
  return [...parts, text.slice(offset)];
}

/** Mark mentions only in ordinary text nodes of the purified Markdown. */
export function memberMentionMarkup(html, names = [], document = globalThis.document) {
  const pattern = mentionPattern(names);
  if (!pattern || !document?.createTreeWalker) return html;
  const container = document.createElement('div');
  setHtml(container, html);
  const walker = document.createTreeWalker(container, 4), nodes = [];
  while (walker.nextNode()) if (!walker.currentNode.parentElement.closest('code,pre,a,.member-mention')) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue, matches = [...text.matchAll(pattern)];
    if (!matches.length) continue;
    const fragment = document.createDocumentFragment(); let offset = 0;
    for (const match of matches) {
      fragment.append(document.createTextNode(text.slice(offset, match.index)));
      const mention = document.createElement('strong'); mention.className = 'member-mention'; mention.textContent = mentionLabel(match[0],names);
      const member = names.find(item => typeof item !== 'string' && mentionKey(item) === match[0]);
      if (member) mention.dataset.mentionId = member.id;
      fragment.append(mention);
      offset = match.index + match[0].length;
    }
    fragment.append(document.createTextNode(text.slice(offset))); node.replaceWith(fragment);
  }
  // Serialize only after rebuilding mention text with DOM text nodes and purifying the result.
  return globalThis.window?.DOMPurify ? trustedHtml.fromSanitized(window.DOMPurify.sanitize(container.innerHTML, {...messagePolicy, ADD_ATTR:['data-mention-id']})) : html;
}

const messagePolicy = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ["img", "video", "audio", "picture", "source", "iframe", "style", "form", "input", "button"],
  FORBID_ATTR: ["style"], ALLOW_DATA_ATTR: false,
};

const referencePrefix = '#baton-work-file=';
export function fileToken(token, root, scope) {
  if (token.type !== 'link' && token.type !== 'image') return;
  const path = messageFilePath(token.href, root, scope);
  if (!path) return;
  // Keep the sanitizer's ban on arbitrary image URLs. Only a scoped local
  // endpoint becomes an image source, after sanitizing and rendering.
  if (token.type === 'image') {
    token.type = 'link';
    token.tokens = [{type:'text', raw:token.text, text:token.text || path}];
  }
  token.href = referencePrefix + encodeURIComponent(path);
}

const chartCache = new ByteCache({maxEntries: 60, maxBytes: 4 * 1024 * 1024});

// Upgrade sanitized code blocks only. Keep the fallback on older or offline workspaces.
export async function bindFlowcharts(host, api, supplied) {
  const nodes = [];
  const blocks = [];
  for (const node of host.querySelectorAll('pre > code[class]')) {
    const language = node.className.match(/(?:^|\s)language-(mermaid|flowchart)(?:\s|$)/i)?.[1];
    const code = node.textContent.replace(/\n$/, '');
    if (!flowchartDefinition(language, code)) continue;
    nodes.push(node);
    blocks.push({language, code});
    if (blocks.length === 12) break;
  }
  if (!blocks.length) return;
  let diagrams = supplied;
  if (!diagrams) {
    const body = JSON.stringify({blocks});
    if (!chartCache.has(body)) chartCache.set(body, api('/api/markdown/flowcharts', {method:'POST', body}));
    try { diagrams = (await chartCache.get(body)).flowcharts; } catch { return; }
  }
  nodes.forEach((node, index) => {
    const diagram = diagrams?.find(item => item.code === blocks[index].code);
    if (!diagram || !/^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/.test(diagram.uri)) return;
    const image = document.createElement('img');
    image.src = diagram.uri;
    image.alt = $t("流程图");
    image.className = 'working-flowchart';
    node.parentElement?.replaceWith(image);
  });
}

export function bindMessageFileReferences(host, scope) {
  const { base, onOpen, runId, workspacePath, documentPath } = scope;
  for (const link of host.querySelectorAll?.('.communication-markdown a[href], .markdown-preview a[href]') || []) {
    const href = link.getAttribute('href').trim();
    if (/^https?:\/\//i.test(href)) {
      link.target = 'baton-message-browser';
      link.rel = 'noopener noreferrer';
      continue;
    }
    const marked = href.startsWith(referencePrefix);
    if (!marked && (!runId || href.startsWith('#') || /^mailto:/i.test(href))) continue;
    const path = marked ? messageFilePath(href.slice(referencePrefix.length), null, {runId})
      : messageFilePath(href, workspacePath, scope);
    if (!path) {
      // Never let Chromium interpret an unsupported local path as an App route.
      link.removeAttribute('href');
      continue;
    }
    const url = (base || '/api/runs/' + encodeURIComponent(runId) + '/working-directory/content') + '?path=' + encodeURIComponent(path);
    const inlineImage = !documentPath && /\.(png|jpe?g|gif|webp)$/i.test(path);
    if (inlineImage && link.closest('[data-chat-message], [data-collaboration-record]')) {
      link.href = url + '&raw=1';
      link.dataset.chatImage = '';
      link.dataset.imageUrl = url + '&raw=1';
      link.dataset.imageName = path.split('/').at(-1);
      link.dataset.imageDownloadUrl = url + '&download=1';
      link.onclick = event => event.preventDefault();
    } else if (runId) {
      link.setAttribute('href', referencePrefix + encodeURIComponent(path));
      link.dataset.taskFilePath = path;
      link.dataset.taskRun = runId;
    } else {
      link.href = url;
      link.onclick = event => { event.preventDefault(); onOpen(path); };
    }
    if (inlineImage) {
      const image = document.createElement('img');
      image.alt = link.textContent || path; image.loading = 'lazy';
      image.className = 'message-file-image';
      image.onerror = () => { link.textContent = image.alt; };
      image.src = url + '&raw=1';
      link.replaceChildren(image);
    }
  }
}

/** Format a message with local Markdown and retain plain text while vendors load. */
export function formatCommunicationContent(content, { parse, sanitize, mentions = [], workspacePath, runId } = {}) {
  const fallback = viewHtml`<span class="communication-plain">${plainMentions(content, mentions)}</span>`;
  if (typeof parse !== "function" || typeof sanitize !== "function") return fallback;
  try {
    const html = parse(mentionMarkdown(String(content)), { breaks: true, ...(parse.Tokenizer && { tokenizer: messageTokenizer(parse.Tokenizer) }), ...(workspacePath !== undefined && { walkTokens: token => fileToken(token, workspacePath, {runId}) }) });
    if (typeof html !== "string") return fallback;
    return memberMentionMarkup(trustedHtml.fromSanitized(sanitize(html, messagePolicy)), mentions);
  } catch { return fallback; }
}

// Paint only the tag backgrounds. The native textarea owns text, selection, IME and scrolling.
export function paintMentions(input,tags=[]) {
  const layer = input.previousElementSibling;
  if (!layer?.classList.contains('mention-layer')) return;
  layer.replaceChildren();
  if (!tags.length) return;
  const doc=input.ownerDocument;
  const style=doc.defaultView.getComputedStyle(input);
  for (const key of ['font','lineHeight','letterSpacing','padding','tabSize','wordSpacing','textAlign','wordBreak','overflowWrap','whiteSpace']) layer.style[key]=style[key];
  for (const part of mentionParts(input.value,tags)) {
    if (!part.tag) layer.append(part.text);
    else {
      const label=doc.createElement('span');
      label.textContent=part.text;
      layer.append(label);
    }
  }
  const sync=()=>{layer.scrollTop=input.scrollTop;layer.scrollLeft=input.scrollLeft};
  input.onscroll=sync;
  sync();
}

export function updateComposerText(input,state) {
  state.mentions=editMentions(state.draft || '',input.value,state.mentions || [],input.selectionStart);
  state.draft=input.value;
  paintMentions(input,state.mentions);
}

export function pickMention(input,state,start,member) {
  const next=insertMention(input.value,state.mentions || [],start,input.selectionStart,member);
  state.draft=input.value=next.value;
  state.mentions=next.mentions;
  input.setSelectionRange(next.caret,next.caret);
  paintMentions(input,state.mentions);
}

export function activeMention(event) {
  const input = event.target;
  return event.inputType === "insertText" && event.data === "@" && !event.isComposing &&
    input.selectionStart === input.selectionEnd && input.value[input.selectionStart - 1] === "@";
}

export function closeMovedMention(input, list) {
  if (list && !list.hidden && (input.selectionStart !== input.selectionEnd || input.selectionStart !== Number(list.dataset.caret))) closeFloatingList(list);
}

// Stable per-sender accents, never an inferred execution or business status.
export function communicationSenderTone(sender = {}) {
  if (sender.type === "human") return "info";
  const key = String(sender.id || sender.name || "agent");
  let hash = 0;
  for (const character of key) hash = (hash * 31 + character.codePointAt(0)) >>> 0;
  return hash % 2 ? "violet" : "teal";
}

// Local delivery feedback is deliberately separate from persisted messages.
// A rejected/lost response cannot prove that the server did not save a message.
export function outgoingMessageFeedback(entry, scope) {
  scope = scope === "task" ? "task" : "chat";
  if (!entry || entry.status !== 'unconfirmed') return '';
  return viewHtml`<div class="outgoing-message-feedback" role="alert" data-outgoing-feedback="unconfirmed"><span>${$t("发送未确认")}</span><small>${$t("{0}。请先检查记录，再恢复草稿；不会自动重发。",
    [entry.error])}</small><button type="button" class="text-action" data-recover-${scope}-message="${entry.id}">${$t("恢复草稿")}</button></div>`;
}

export function outgoingAttachmentMarkup(entry) {
  return entry?.attachments?.length ? viewHtml`<div class="communication-attachment-list outgoing-attachments">${entry.attachments.map(item=>item.previewURL && imageAttachment(item.file.name) ?
    viewHtml`<figure class="communication-image-item">${imageButton(item.previewURL,item.file.name)}</figure>` : viewHtml`<span class="communication-attachment">${imageAttachment(item.file.name) ?
    pictureIcon : attachmentIcon}<span>${item.file.name}</span><small>${attachmentSize(item.file.size)}</small></span>`)}</div>` : '';
}

export function createCommunicationUI({ api, openFilePreview, navigate, notify, confirmDialog = async () => false, prepareContent = async () => {}, renderContent = String, renderConsole = () => {},
  renderAvatar = () => '', onRead = () => {} }) {
  let host, currentId = null, generation = 0, timer, contacts = [], conversations = [];
  let listAt = 0, liveVersion = 0;
  const recentChats = new Set();
  function rememberChat() {
    if (!currentId) return;
    const state = view(currentId), list = query('.communication-messages');
    if (list?.clientHeight) state.reading = list.scrollHeight-list.scrollTop-list.clientHeight<80 ? null : list.scrollTop;
    state.messageList = null;
    state.renderedMessages = null;
    state.consoleOpen = false;
    state.consoleRequest = null;
    state.consolePages.clear();
    recentChats.delete(currentId);
    recentChats.add(currentId);
    if (recentChats.size > 3) {
      const oldest = recentChats.values().next().value;
      recentChats.delete(oldest);
      const old = view(oldest);
      old.messages.clear();old.deliveries.clear();old.readMessageIds.clear();
      old.loaded=false;old.revision=null;old.browsingHistory=false;old.pendingLatest=null;old.reading=null;
    }
  }
  let listLoaded = false, listError = "", listRequest = null, listPage = 1, listPagination = {page:1,totalPages:1,total:0};
  const views = new Map(), markdownCache=new ByteCache({maxBytes:4*1024*1024,maxEntries:300});
  let imageViewer = null;
  const view = (key) => {
    if (!views.has(key)) views.set(key, { messages: new Map(), readMessageIds: new Set(), deliveries: new Map(), draft: "", mentions: [], attachments: [], consoleOpen: false, consoleAgentId: null, consoleMembers: [], consolePages: new Map(), consoleRequest: null, consoleError: '', requestId: null, hasMore: false, before: null, loaded: false, sending: false, latestError: "", olderError: "", historyEpoch: 0, latestRequest: null, olderRequest: null });
    return views.get(key);
  };
  const query = (selector) => host?.querySelector(selector);
  const isCurrent = (key, token) => host?.isConnected && key === currentId && token === generation;
  function confirmOutgoingMessage(state, entry, message) {
    entry.message=message;entry.status='confirmed';state.messages.set(message.id,message);
    if(entry.settled)return;
    entry.settled=true;
    // Sending expresses a newer intent than an in-flight older-page read.
    state.browsingHistory=false;state.pendingLatest=null;state.historyEpoch++;state.olderRequest=null;state.olderError='';state.revision=null;
    state.attachments=state.attachments.filter(item=>!entry.attachments.includes(item));
    for (const item of entry.attachments) if (item.previewURL) releaseSentImage(item);
    state.latestRequest?.sentMessages.push(message);
    if(state.draft===entry.content && (state.draftRevision || 0)===entry.draftRevision){
      state.draft='';state.mentions=[];state.requestId=null;
      if(host && currentId===entry.key)query('textarea').value='';
    }
    if(host && currentId===entry.key)renderAttachments();
  }
  function renderReadErrors() {
    const state = currentId && view(currentId);
    query(".communication-error").textContent = [listError, state?.latestError, state?.olderError].filter(Boolean).join(" · ");
  }
  function conversationSummary(item) {
    const employee = item.members?.find(member => member.id === item.targetId) || contacts.find(member => member.id === item.targetId) || {name:item.name};
    const initials = ([...(employee.name || employee.initials || '?')][0] || '?').toLocaleUpperCase();
    const groupMembers = (item.members || []).slice(0, 4);
    const avatar = item.kind !== 'agent' ? viewHtml`<span class="communication-group-avatar" aria-hidden="true">${groupMembers.length ? groupMembers.map(member => renderAvatar(
      member)) : viewHtml`<span class="agent-card-avatar color-${extensionAvatarColor(item.id)}">${$t("群")}</span>`}</span>` : renderAvatar({...employee,initials},
      'communication-avatar') || viewHtml`<span class="communication-avatar color-${identityColor(employee.color)}" aria-hidden="true">${initials}</span>`;
    const running = (item.members || []).filter(member => member.running).map(member => member.name);
    const preview = running.length ? $t("{0}正在回复", [running.join('、')]) : item.preview || (item.kind !== "agent" ? $t("群聊") : $t("数字员工私聊"));
    const unread = item.unreadCount ? viewHtml`<span class="communication-unread" aria-label="${$t("{0} 条未读", [item.unreadCount])}">${item.unreadCount}</span>` : "";
    return {avatar, preview, unread};
  }
  function renderList() {
    const page = {...listPagination,items:conversations}; listPage = page.page;
    const html = viewHtml`${page.items.length ? page.items.map(item => {
      const {avatar, preview, unread} = conversationSummary(item);
      return viewHtml`<button class="communication-contact ${item.id === currentId ? "selected" : ""}" data-chat-id="${item.id}">${avatar}<span class="communication-contact-content"><span
        class="communication-contact-top"><strong>${item.name}</strong><time title="${date(item.updatedAt)}">${shortTime(item.updatedAt)}</time></span><span class="communication-contact-bottom">\
<small>${preview}</small>${unread}</span></span></button>`;
    }) : viewHtml`<div class="directory-empty" role="${listError ? "alert" : "status"}">${listError ? $t("会话列表读取失败，正在重连。") : listLoaded ? viewHtml`<strong>${$t("还没有会话")}</strong>${$t(
      "点击右上角的加号，选择数字员工开始沟通。")}` : skeleton($t("正在读取会话…"))}</div>`}`;
    if (query('.communication-list').innerHTML !== String(html)) setHtml(query('.communication-list'), html);
    setHtml(query(".communication-pager"), viewHtml`${paginationMarkup(page, "communications")}`);
    queryAll("[data-chat-id]").forEach((button) => button.onclick = () => navigate(button.dataset.chatId));
  }
  function queryAll(selector) { return [...(host?.querySelectorAll(selector) || [])]; }
  async function markVisibleRead() {
    const key = currentId, token = generation;
    if (!key || host?.ownerDocument?.visibilityState === "hidden") return;
    const state = view(key), list = query(".communication-messages");
    if (!list || !state.conversation?.unreadCount || !state.messages.has(state.latestVisibleMessageId) || state.pendingLatest || state.reading || list.scrollHeight - list.scrollTop - list.clientHeight > 80) return;
    state.reading = true;
    try {
      const result = await api(`/api/communications/${key}/read`, { method: "POST", body: JSON.stringify({ messageId: state.latestVisibleMessageId }) });
      if (!isCurrent(key, token)) return;
      state.conversation = { ...state.conversation, unreadCount:result.conversation.unreadCount };
      conversations = conversations.map(item => item.id === key ? {...item,unreadCount:result.conversation.unreadCount} : item);
      renderList(); onRead();
    } catch { /* A failed acknowledgement keeps the messages unread; retry on the next poll. */ }
    finally { state.reading = false; }
  }
  function syncHistoryLoader(state) {
    query(".communication-history-loading").hidden = state.olderRequest?.generation !== generation || query(".communication-messages").scrollTop > 0;
  }
  function renderMessages() {
    if (!currentId) return;
    const state = view(currentId), list = query(".communication-messages");
    const bottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    const top = list.scrollTop, height = list.scrollHeight;
    state.outbox ||= new Map();
    const saved = [...state.messages.values()];
    const messageIds = new Set(saved.map(message => message.id)), requestIds = new Set(saved.map(message => message.clientRequestId).filter(Boolean));
    for (const [id, entry] of state.outbox) if (messageIds.has(entry.message?.id) || requestIds.has(id)) {
      confirmOutgoingMessage(state,entry,saved.find(message=>message.id===entry.message?.id || message.clientRequestId===id));state.outbox.delete(id);
    }
    const messages = [...saved, ...[...state.outbox.values()].map(entry => entry.message || { id:entry.id, clientRequestId:entry.id, content:entry.content, mentionAgentIds:entry.mentions.map(m=>m.id), sender:{type:'human',name:$t("你")}, createdAt:entry.createdAt, outgoing:entry })].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const today = new Date();
    const html = messages.length ? messages.map((message, index) => {
      const dayDivider = !index || messageDayKey(messages[index - 1].createdAt) !== messageDayKey(message.createdAt)
        ? viewHtml`<div class="communication-day-divider"><time datetime="${message.createdAt}">${communicationDayLabel(message.createdAt, today)}</time></div>` : '';
      const human = message.sender.type === 'human';
      const profile = message.sender.type === 'agent' && (state.conversation?.members.find(member => member.id === message.sender.id)
        || contacts.find(member => member.id === message.sender.id));
      const member = profile || message.sender;
      const avatar = human ? '' : renderAvatar(member, 'communication-message-avatar');

      const displayText = encodeMentions(message.content, message.outgoing?.mentions);
      const mentions = messageMentions(displayText,state.conversation?.members || []);
      const cacheKey = JSON.stringify([currentId,state.conversation?.workspacePath,message.id,displayText,mentions]);
      let content=markdownCache.get(cacheKey);if(content===undefined){content=renderContent(displayText,mentions,state.conversation?.workspacePath || null);markdownCache.set(cacheKey,content);}
      const attachments = message.outgoing ? outgoingAttachmentMarkup(message.outgoing) : messageAttachments(message.attachments || [], currentId);
      const waiting = [...state.deliveries.values()].filter(item => item.messageId === message.id && item.autoRetry).map(item => {
        const member = state.conversation.members.find(member => member.id === item.agentId)?.name || $t("员工");
        return viewHtml`<div class="communication-recovery">${$t("{0} 等待自动重试（{1}/{2}）", [member, item.autoRetry.attempt, item.autoRetry.limit])}</div>`;
      });
      const failed = [...state.deliveries.values()].filter(item => item.messageId === message.id && item.status === 'failed');
      const recovery = failed.map(item => viewHtml`<div class="communication-recovery"><span>${$t("{0} 回复失败",
        [state.conversation.members.find(member=>member.id===item.agentId)?.name || $t("员工")])}</span><button type="button" class="text-action" data-chat-failure-console="${item.agentId}">${$t(
        "查看控制台")}</button><button type="button" class="text-action" data-retry-chat-delivery="${item.id}">${$t("重试")}</button></div>`);
      const room = state.conversation;
      const linked = room?.linkedTasks?.find(task => task.messageId === message.id);
      const controls = room?.kind === 'group' && !message.outgoing && linked ? viewHtml`<div class="chat-actions">
        <div class="chat-linked-task"><strong>${linked.title}</strong><span>${STATUS_TEXT[linked.status] || linked.status}</span>
          ${linked.questions?.map(text=>viewHtml`<p>${text}</p>`) || ''}
          ${linked.summary ? viewHtml`<p>${linked.summary}</p>` : ''}
          ${linked.runId ? viewHtml`<button class="text-action" data-open-run="${linked.runId}">${$t("查看任务")}</button>
          <button class="text-action" data-chat-files="${linked.runId}">${$t("文件")}</button>` : viewHtml`<button class="text-action" data-edit-task="${linked.id}">${$t("查看草稿")}</button>`}</div>
      </div>` : '';
      const retryStatus = viewHtml`${waiting}${recovery}`;
      return viewHtml`${dayDivider}<article class="communication-message ${human ? "from-human" : ""}" data-chat-message="${message.id}" data-sender-type="${message.sender.type}"
        ${message.outgoing ? viewHtml`data-outgoing-state="${message.outgoing.status}"` : ''} data-tone="${communicationSenderTone(message.sender)}"
        data-sender-color="${identityColor(member.color)}"><header>${messageMemberButton(profile, avatar)}<strong>${messageMemberButton(profile, partyName(message.sender.type, message.sender.name))}</strong>
        ${message.sequence ? viewHtml`<span class="message-sequence">#${message.sequence}</span>` : ''}
        <time title="${date(message.createdAt)}" datetime="${message.createdAt}">${formatMessageTime(message.createdAt)}</time></header>
        <div class="communication-body communication-markdown">${content}</div>${attachments ? viewHtml`<div class="communication-message-attachments">${attachments}</div>` : ''}
        ${outgoingMessageFeedback(message.outgoing, 'chat')}${retryStatus}${controls}</article>`;
    }) : viewHtml`<div class="communication-empty" role="${state.latestError ? 'alert' : 'status'}">${state.latestError ? $t("聊天记录读取失败，正在重连。") : state.loaded ? $t("从一句话开始沟通。消息将持续保留。") : skeleton($t("正在读取聊天记录…"))}</div>`;
    const running = (state.conversation?.members || []).filter(member => member.running);
    const rendered = viewHtml`${html}${running.length ? viewHtml`<div class="communication-typing" role="status">${messageMemberButton(running[0], viewHtml`<span class="communication-member-avatar">${renderAvatar(running[0])}<span class="member-running-dot" aria-hidden="true"></span></span>`)}<span>${running.map((member,i) => viewHtml`${i ? '、' : ''}${messageMemberButton(member)}`)}${$t("正在回复…")}</span></div>` : ''}`;
    if (state.renderedMessages !== String(rendered) || state.messageList !== list) {
      state.renderedMessages = String(rendered); state.messageList = list;
      // Older pages can evict the newest rows at the 200-message limit.
      // Keep the original first message in place even if the total height shrinks.
      const anchor = state.loadingOlder && list.querySelector('[data-chat-message]');
      const anchorTop = anchor && anchor.getBoundingClientRect().top;
      setHtml(list, rendered);
      bindMemberMentions(list);
      const base = '/api/communications/' + encodeURIComponent(currentId) + '/working-directory/content';
      for (const message of list.querySelectorAll('.communication-markdown')) void bindFlowcharts(message, api);
      bindMessageFileReferences(list, {base, onOpen: path => openFilePreview(base, path)});
      if (state.loadingOlder) {
        const match = anchor && [...list.querySelectorAll('[data-chat-message]')].find(row => row.dataset.chatMessage === anchor.dataset.chatMessage);
        list.scrollTop = match ? list.scrollTop + match.getBoundingClientRect().top - anchorTop : top + list.scrollHeight - height;
      } else list.scrollTop = bottom ? list.scrollHeight : top;
    }
    syncHistoryLoader(state);
    query(".communication-latest").hidden = !state.browsingHistory;
    queryAll('[data-recover-chat-message]').forEach(button => button.onclick = () => {
      const entry=state.outbox.get(button.dataset.recoverChatMessage); if (!entry || state.sending) return;
      if (state.draft && state.draft !== entry.content) { notify($t("输入框已有新草稿，请先保存或清空，再恢复这条消息。"),true); return; }
      if(state.attachments.some(item=>!entry.attachments.includes(item))){notify($t("输入框已有新附件，请先保存或移除，再恢复这条消息。"),true);return;}
      state.draft=entry.content;state.mentions=entry.mentions;state.requestId=entry.id;state.requestSignature=entry.signature;
      state.draftRevision=(state.draftRevision || 0)+1;entry.draftRevision=state.draftRevision;
      entry.attachments.forEach(item=>{if(!item.previewURL && imageAttachment(item.file.name))item.previewURL=URL.createObjectURL(item.file);});
      state.attachments=[...state.attachments,...entry.attachments.filter(item=>!state.attachments.includes(item))];
      const input=query('textarea');if(input){input.value=state.draft;paintMentions(input,state.mentions);input.focus();}renderAttachments();
    });
  }
  function applyMessagePage(state, result, older, sentMessages) {
    if(older)state.browsingHistory=true;
    if (!older && state.loaded && result.messages.length && !result.messages.some((message) => state.readMessageIds.has(message.id))) {
      // A missed window is re-anchored, never joined across a hidden history gap.
      // POST confirms one message, not coverage of intervening history.
      state.messages.clear(); state.readMessageIds.clear(); state.deliveries.clear(); state.loaded = false; state.browsingHistory = false;
      // POST acknowledgements received after this GET began are newer facts.
      sentMessages.forEach((message) => state.messages.set(message.id, message));
      state.historyEpoch++;
      state.olderRequest = null;
      state.olderError = "";
    }
    if (!older) {
      if (state.consoleAgentId && state.conversation?.members.some(member => member.id === state.consoleAgentId) && !result.conversation.members.some(member => member.id === state.consoleAgentId)) {
        state.consoleOpen = false; state.consoleAgentId = null; state.consoleMembers = []; state.consoleRequest = null; state.consoleRenderKey = null; state.consoleError = '';
        renderConsolePanel();
      }
      const stale = state.conversation?.updatedAt && result.conversation.updatedAt && result.conversation.updatedAt < state.conversation.updatedAt;
      if (!stale) state.conversation = result.conversation;
      state.latestVisibleMessageId = result.messages.at(-1)?.id;
    }
    result.messages.forEach((message) => { state.messages.set(message.id, message); state.readMessageIds.add(message.id); });
    const ordered=[...state.messages.values()].sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
    const removed=older?ordered.slice(200):ordered.slice(0,Math.max(0,ordered.length-200));
    for(const {id}of removed){state.messages.delete(id);state.readMessageIds.delete(id);}
    for(const [id,delivery]of state.deliveries)if(!state.messages.has(delivery.messageId)&&['done','cancelled'].includes(delivery.status))state.deliveries.delete(id);
    result.deliveries.forEach((delivery) => state.deliveries.set(delivery.id, delivery));
    if (!state.loaded || older) { state.before = result.nextBefore; state.hasMore = result.hasMore; }
    else if (removed.length) { state.before = ordered[removed.length].id; state.hasMore = true; }
    state.loaded = true; state.loadingOlder = older;
    state[older ? "olderError" : "latestError"] = "";
    renderHeading();
    renderRoster(); renderMessages(); state.loadingOlder = false;
    if (!older) void markVisibleRead();
    renderReadErrors();
  }
  async function loadMessages(older = false, liveChange = false) {
    const key = currentId, token = generation;
    if (!key) return;
    const state = view(key);
    const slot = older ? "olderRequest" : "latestRequest";
    const errorSlot = older ? "olderError" : "latestError";
    if (state[slot]?.generation === token) {
      if (liveChange) state[slot].refreshQueued = true;
      return;
    }
    if (older && (!state.loaded || !state.hasMore || !state.before)) return;
    const request = { generation: token, epoch: state.historyEpoch, before: state.before, sentMessages: [] };
    state[slot] = request;
    if (older) syncHistoryLoader(state);
    try {
      const [result] = await Promise.all([
        api(`/api/communications/${key}${older ? "?before=" + encodeURIComponent(request.before) : state.revision ? "?since="+encodeURIComponent(state.revision) : ""}`),
        prepareContent().catch(() => {}) // A missing display dependency must not hide messages.
      ]);
      if (!isCurrent(key, token) || state[slot] !== request || (older && request.epoch !== state.historyEpoch)) return;
      if (!older) state.loadedAt=Date.now();
      if(result.unchanged)return;
      if (!older) {
        state.revision = result.revision;
        const list = query(".communication-messages");
        const endInView = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
        const newCount = result.messages.filter(message => !state.messages.has(message.id)).length;
        const gap = result.messages.length && !result.messages.some(message => state.readMessageIds.has(message.id));
        // Keep the reader's page if a burst or a gap would evict it. The tail
        // is already fetched and can be displayed immediately on reaching the end.
        if (state.browsingHistory && !endInView && (gap || state.messages.size + newCount > 200)) {
          state.pendingLatest = result;
          state.conversation = result.conversation;
          state.latestError = "";
          renderHeading(); renderRoster(); renderMessages(); renderReadErrors();
          return;
        }
        state.pendingLatest = null;
      }
      applyMessagePage(state, result, older, request.sentMessages);
    } catch (error) {
      if (!isCurrent(key, token) || state[slot] !== request || (older && request.epoch !== state.historyEpoch)) return;
      state[errorSlot] = older ? $t("更早消息读取失败：{0}（历史和草稿保留，可再次加载更早消息）", [error.message]) : $t("聊天记录读取失败：{0}（历史和草稿保留，正在重连）", [error.message]);
      renderReadErrors(); renderMessages();
    } finally {
      if (state[slot] === request) {
        state[slot] = null;
        if (request.refreshQueued && isCurrent(key, token)) void loadMessages();
      }
      if (older && isCurrent(key, token)) syncHistoryLoader(state);
    }
  }
  async function poll(liveChange = false) {
    if (!host) return;
    if (listRequest?.generation === generation) {
      if (liveChange) listRequest.refreshQueued = true;
      return;
    }
    const request = { generation }; listRequest = request;
    const token = generation;
    try {
      const result = await api(`/api/communications?page=${listPage}`);
      if (!host || token !== generation) return;
      listAt=Date.now();listPagination=result;conversations = result.conversations; listLoaded = true; listError = ""; renderList(); renderReadErrors();
      if(!currentId){const latest=latestConversationId(conversations);if(latest)navigate(latest);}
    } catch (error) { if (host && token === generation) { listError = $t("会话列表读取失败：{0}（历史和草稿保留，正在重连）", [error.message]); renderList(); renderReadErrors(); } }
    finally {
      if (listRequest === request) {
        listRequest = null;
        if (request.refreshQueued && token === generation) void poll();
      }
    }
  }
  function consolePage(state) {
    if (!state.consolePages.has(state.consoleAgentId)) state.consolePages.set(state.consoleAgentId, { events: [], traces: [], loaded: false, hasMore: false, nextBefore: null });
    return state.consolePages.get(state.consoleAgentId);
  }
  function renderConsolePanel() {
    if (!currentId) return;
    const state = view(currentId), panel = query('[data-communication-console]');
    if (state.consoleOpen && !panel.open) panel.showModal();
    else if (!state.consoleOpen && panel.open) panel.close();
    query('[data-toggle-communication-console]').setAttribute('aria-expanded', String(state.consoleOpen));
    query('[data-chat-roster]').querySelectorAll('[data-chat-member-console]').forEach(button => { const selected = state.consoleOpen && button.dataset.chatMemberConsole === state.consoleAgentId; button.setAttribute('aria-pressed', String(selected)); button.closest('.communication-roster-member').classList.toggle('is-selected', selected); });
    if (!state.consoleOpen) return;
    query('[data-communication-console-error]').textContent = state.consoleError;
    const page = consolePage(state);
    const stream = query('[data-communication-stream]');
    onHistoryStart(stream, page.loaded && page.hasMore && !state.consoleError ? page.nextBefore : null, () => loadConsole(true));
    const agent = state.consoleMembers.find(row => row.id === state.consoleAgentId);
    setHtml(query("[data-chat-stop]"), viewHtml`${stopExecutionButton(agent?.runningTraceId, agent?.name)}`);
    const profile = state.conversation?.members.find(member => member.id === state.consoleAgentId) || contacts.find(member => member.id === state.consoleAgentId);
    const identity = profile || agent;
    renderProfileLabel(query('[data-chat-console-name]'), profile, agent?.name || identity?.name || $t("控制台"));
    const avatar = query('[data-chat-console-avatar]');
    if (avatar.dataset.memberId !== (identity?.id || '')) {
      avatar.dataset.memberId = identity?.id || '';
      setHtml(avatar, viewHtml`${identity ? messageMemberButton(profile, renderAvatar(identity)) : ''}`);
      avatar.onclick = profile ? () => renderMemberDetail(profile.id, true) : null;
    }
    query('[data-chat-console-runtime]').textContent = [identity?.runtime?.provider ? runtimeLabel(identity.runtime.provider) : null, identity?.runtime?.model].filter(Boolean).join(' · ');
    if (!agent || !page.loaded) { stream.textContent = state.consoleError ? "" : page.loaded ? $t("此会话尚无执行记录。") : $t("正在读取控制台…"); return; }
    const key = JSON.stringify([agent.id, page.events.map(event => event.id), page.traces, page.hasMore, Boolean(state.consoleError), page.windowStart, Boolean(page.liveEvents), Boolean(page.forceLatest)]);
    if (state.consoleRenderKey === key) return;
    state.consoleRenderKey = key;
    const reading = page.reading || { following: true, top: 0, open: [], closed: [] };
    if (stream.dataset.agentId === agent.id && stream.children.length) {
      Object.assign(reading, captureConsoleReading(stream));
      reading.open = [...stream.querySelectorAll('details[open][data-console-key]')].map(node => node.dataset.consoleKey);
      reading.closed = [...stream.querySelectorAll('details[data-default-open]:not([open])')].map(node => node.dataset.consoleKey);
    }
    if (stream.dataset.agentId !== agent.id) followConsoleLatest(stream);
    onConsoleLatest(stream, () => { if (page.browsingHistory) { state.consoleRequest = null; void loadConsole(false, { latest: true }); } });
    const position = page.forceLatest ? { following: true, top: 0 } : captureConsoleReading(stream);
    stream.dataset.agentId = agent.id;
    renderConsole(stream, { events: page.events, traces: page.traces, hasMore: page.hasMore, boundary: page.windowStart, historical: Boolean(page.liveEvents), showEmpty: !page.hasMore && !state.consoleError, refresh: Boolean(state.consoleRefresh), basePath: `/api/communications/${encodeURIComponent(currentId)}` }, agent);
    state.consoleRefresh = false;
    for (const details of stream.querySelectorAll('details[data-console-key]')) details.open = reading.open.includes(details.dataset.consoleKey) || (details.dataset.defaultOpen !== undefined && !reading.closed.includes(details.dataset.consoleKey));
    restoreConsoleReading(stream, position, { prepend: state.consolePrepend, latest: page.forceLatest });
    page.forceLatest = false; state.consolePrepend = false; page.reading = reading;
  }
  async function loadConsole(older = false, { latest = false } = {}) {
    const key = currentId, token = generation;
    if (!key) return;
    const state = view(key), page = consolePage(state);
    if (!state.consoleOpen || (state.consoleRequest && !(older && state.consoleRequest.silent)) || older && (!page.hasMore || !page.nextBefore)) return;
    const stream = query('[data-communication-stream]');
    const request = { agentId: state.consoleAgentId, silent: page.loaded && !older && !latest }; state.consoleRequest = request;
    renderConsolePanel();
    try {
      const params = new URLSearchParams({ limit: '50', ...(request.agentId ? { agentId: request.agentId } : {}) });
      const fetchPage = (before, limit = 50) => { const query = new URLSearchParams(params); query.set('limit', String(limit)); if (before) query.set('before', before); return api(`/api/communications/${key}/console?${query}`); };
      const stillOpen = () => isCurrent(key, token) && state.consoleOpen && state.consoleRequest === request;
      const result = request.agentId ? await readConsoleTail(older || latest ? [] : page.liveEvents || page.events, fetchPage, {
        headId: !older && !latest ? page.headId : null, before: older ? page.nextBefore : undefined, isCurrent: stillOpen
      }) : await fetchPage();
      if (!result || !stillOpen()) return;
      state.consoleMembers = result.agents.filter(agent => !request.agentId || agent.id === request.agentId);
      if (!request.agentId && result.agents.length) {
        state.consoleAgentId = (result.agents.find(agent => agent.running) || result.agents[0]).id;
        state.consoleRequest = null; state.consoleRenderKey = null; renderConsolePanel(); void loadConsole(); return;
      }
      applyConsoleRead(page, result, { older, latest, holdReading: !captureConsoleReading(stream).following });
      page.forceLatest = latest;
      state.consoleError = ''; page.retryOptions = null; state.consolePrepend = older;
    } catch (error) {
      if (isCurrent(key, token) && state.consoleRequest === request) {
        state.consoleError = $t("控制台读取失败：{0}；记录保留，可刷新重试。", [error.message]);
        page.retryOptions = { older, latest };
      }
    }
    finally { if (state.consoleRequest === request) state.consoleRequest = null; if (isCurrent(key, token)) renderConsolePanel(); }
  }
  function renderAttachments() {
    const state = view(currentId);
    const container = query('[data-chat-attachments]');
    setHtml(container, viewHtml`${draftAttachments(state.attachments, 'chat', state.sending)}`);
    container.onclick = event => {
      const image = event.target.closest('[data-chat-image]');
      if (image) { openImage(image); return; }
      const button = event.target.closest('[data-remove-chat-attachment]');
      if (!button || state.sending) return;
      const item = state.attachments.find(item => item.id === button.dataset.removeChatAttachment);
      if (item?.previewURL) { URL.revokeObjectURL(item.previewURL); item.previewURL=null; }
      state.attachments = state.attachments.filter(value => value !== item);
      state.requestId = null; renderAttachments();
      query('#communication-input')?.focus({preventScroll:true});
    };
    for (const button of host.querySelectorAll('.composer-icon-button')) button.disabled = state.sending;
  }

  const imageError = attachmentImageError;
  function openImage(trigger) {
    imageViewer?.close();
    imageViewer = openAttachmentImage(trigger, () => { if (!trigger.isConnected) query('#communication-input')?.focus(); });
  }

  function mentionMenu() {
    const input = query("textarea"), state = view(currentId), menu = query(".communication-mentions");

    const start = input.selectionStart - 1;
    const members = state.conversation?.kind === "group" ? state.conversation.members.filter(member => member.status === "active") : [];
    if (!members.length) return closeFloatingList(menu);
    menu.dataset.caret = String(input.selectionStart);
    setHtml(menu, viewHtml`${members.map((member, index) => viewHtml`<button type="button" role="option" aria-selected="${String(index === 0)}" data-chat-mention="${member.id}" title="${
      member.name}"><span class="check-avatar color-${identityColor(member.color)}">${(Array.from(member.name)[0] || "?").toLocaleUpperCase()}</span><span class="mention-name">${member.name}</span></button>`)}`);
    createFloatingList(input,menu,{width:MENTION_LIST_WIDTH,anchorRect:composerCaretRect}).open();
    menu.scrollTop = 0;
    menu.querySelectorAll("button").forEach((button) => button.onclick = () => {
      const member = members.find((item) => item.id === button.dataset.chatMention);
      pickMention(input,state,start,member);
      state.draftRevision=(state.draftRevision || 0)+1; state.requestId = null; closeFloatingList(menu); input.focus();
    });
  }
  function renderProfileLabel(host, member, text) {
    if (!member) {
      host.textContent = text;
      host.onclick = null;
      return;
    }
    if (host.textContent !== text || host.firstElementChild?.dataset.recordMember !== member.id) {
      setHtml(host, messageMemberButton(member, text));
      host.onclick = () => renderMemberDetail(member.id, true);
    }
  }
  function renderHeading() {
    const state = view(currentId), conversation = state.conversation, heading = query('.communication-heading');
    const group = conversation?.kind === 'group';
    const member = !group && conversation?.members?.find(member => member.id === conversation.targetId);
    renderProfileLabel(heading, member, conversation?.name || $t("沟通"));
    heading.hidden = Boolean(state.nameEditing);
    heading.setAttribute('tabindex', group ? '0' : '-1');
    heading.setAttribute('title', conversation?.name || '');
    query('[data-chat-name-input]').hidden = !state.nameEditing;
    setHtml(query('[data-chat-heading-avatar]'), viewHtml`${!group && member ? renderAvatar(member) : ''}`);
    query('[data-chat-heading-avatar]').hidden = group || !member;
    query('[data-chat-heading-avatar]').setAttribute('aria-label', $t("员工详情") + ' · ' + (member?.name || ''));
    query('[data-chat-heading-avatar]').onclick = () => { if (member) renderMemberDetail(member.id, true); };
    query('[data-chat-topics]').hidden = !group;
    query('[data-chat-rename]').hidden = !group;
    query('[data-chat-mention]').hidden = !group;
    query('.communication-subtitle').textContent = conversation ? (group ? [conversation.parentName || $t("群聊"), $t("{0} 位成员",[conversation.members.length])].join(' · ') : [member?.runtime?.provider ? runtimeLabel(member.runtime.provider) : null, member?.runtime?.model].filter(Boolean).join(' · ') || $t("长期私聊")) : '';
    query('textarea').placeholder = group ? $t("输入消息，@ 提及成员…") : $t("输入消息…");
  }
  function beginRename() {
    const state = view(currentId);
    if (state.conversation?.kind !== 'group' || state.renaming) return;
    state.nameEditing = true; renderHeading();
    const input = query('[data-chat-name-input]'); input.value = state.conversation.name; input.setCustomValidity(''); input.focus(); input.select();
  }
  function cancelRename() {
    const state = view(currentId);
    if (state.renaming) return;
    state.nameEditing = false; renderHeading();
  }
  async function saveName() {
    const key = currentId, token = generation, state = view(key), input = query('[data-chat-name-input]');
    if (state.renaming) return;
    const name = input.value.trim();
    if (name === state.conversation.name) { cancelRename(); return; }
    input.setCustomValidity(!name ? $t("请输入群聊名称") : name.length > 100 ? $t("群聊名称最多 100 字符") : '');
    if (!input.reportValidity()) return;
    state.renaming = true; input.disabled = true;
    try {
      const result = await api(`/api/communications/${key}`, {method:'PUT',body:JSON.stringify({name})});
      state.conversation = {...state.conversation,name:result.conversation.name,updatedAt:result.conversation.updatedAt};
      state.nameEditing = false;
      if (isCurrent(key,token)) { renderHeading(); conversations = conversations.map(item => item.id === key ? {...item,name:result.conversation.name,updatedAt:result.conversation.updatedAt} : item); renderList(); }
    } catch(error) { if (isCurrent(key,token)) { notify(error.message,true); input.focus(); } }
    finally { state.renaming = false; input.disabled = false; if (isCurrent(key,token) && state.nameEditing) input.focus(); }
  }
  function setupConversation() {
    const area = query(".communication-main");
    if (!currentId) { setHtml(area, viewHtml`<div class="communication-empty"><h2>${$t("沟通")}</h2><p>${$t("选择数字员工开始私聊，或新建一个群聊。")}</p><small>${$t("历史长期保存 · 不受任务归档影响")}</small></div>`); return; }
    const state = view(currentId);
    state.consoleRenderKey = null;
    setHtml(area, viewHtml`<div class="communication-panes">
      <section class="communication-chat">
        <header class="communication-header"><button type="button" class="text-action conversation-list-toggle" data-toggle-conversation-list aria-label="${$t("显示会话列表")}" aria-expanded="false">${$t(
          "会话")}</button><button type="button" class="communication-heading-avatar" data-chat-heading-avatar hidden></button><div class="communication-heading-text"><h2 class="communication-heading"></h2><input
          class="communication-name-input" data-chat-name-input aria-label="${$t("群聊名称")}" maxlength="100" required hidden><p class="communication-subtitle"></p></div><button type="button"
          class="text-action" data-toggle-chat-members aria-expanded="false" hidden>${$t("成员")}</button><button type="button" class="text-action communication-console-toggle"
          data-toggle-communication-console aria-label="${$t("控制台")}" title="${$t("控制台")}" aria-controls="communication-console-panel" aria-expanded="${String(state.consoleOpen)}" hidden>${
          consoleIcon}</button><button type="button" class="text-action communication-latest" hidden>${$t("回到最新")}</button><button type="button" class="text-action" data-chat-topics hidden>${$t("话题")}</button><button type="button" class="text-action" data-chat-rename aria-label="${$t("编辑群名")}" title="${$t("编辑群名")}" hidden>⋯</button></header>
        <div class="collaboration-history-loading communication-history-loading" role="status" hidden><span>${$t("正在加载中…")}</span></div>
        <div class="communication-messages" tabindex="0" aria-label="${$t("聊天记录")}"></div>
        <form class="communication-composer"><div class="communication-mentions" role="listbox" aria-label="${$t("@ 成员")}" hidden></div><div class="message-composer-card"><div
          class="message-composer-input"><div class="communication-draft-attachments" data-chat-attachments></div><div class="mention-editor"><div aria-hidden="true" class="mention-layer"></div><textarea id="communication-input" aria-label="${$t("输入消息")}" placeholder="${$t(
          "输入消息…")}" rows="2">${state.draft}</textarea></div></div><p class="field-hint" data-chat-upload-status role="status"></p><input type="file" multiple data-chat-file hidden><input type="file"
          multiple accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp" data-chat-image-file hidden><div class="communication-composer-actions">${attachmentControls('chat',
          state.sending)}<button type="button" class="composer-icon-button" data-chat-mention aria-label="${$t("提及成员")}" title="${$t("提及成员")}" hidden>@</button><span class="composer-hint">${$t(
          "Enter 发送 · Shift + Enter 换行")}</span><button class="primary-button" type="submit"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>${$t("发送")}</button></div></div></form>
      </section>
      <aside class="communication-roster" aria-label="${$t("聊天成员")}" hidden><header><strong data-chat-member-count>${$t("成员")}</strong><button type="button" class="text-action" data-edit-chat-group aria-label="${$t("编辑群聊")}" title="${$t("编辑群聊")}">${settingsIcon}</button><button type="button" class="text-action" data-close-chat-members aria-label="${$t("关闭成员列表")}">×</button></header><div data-chat-roster></div></aside>
      <dialog class="communication-picker communication-member-detail" aria-label="${$t("员工详细信息")}"></dialog>
      <dialog id="communication-console-panel" class="communication-console console-dialog" aria-label="${$t("沟通控制台")}" data-communication-console>
        <div class="communication-console-toolbar"><span class="communication-console-avatar" data-chat-console-avatar></span><div class="communication-console-identity"><strong data-chat-console-name></strong><small data-chat-console-runtime></small></div><div class="communication-console-actions"><span data-chat-stop></span><button type="button" class="text-action" data-communication-console-latest>${$t("↓ 最新")}</button><button type="button" class="text-action" data-communication-console-refresh>${$t("刷新")}</button><button type="button" class="text-action" data-close-chat-console autofocus aria-label="${$t("关闭控制台")}">×</button></div></div><p class="communication-console-error" data-communication-console-error role="alert"></p><div class="communication-trace-stream" data-communication-stream tabindex="0" role="log" aria-label="${$t("沟通控制台")}"></div>
      </dialog>
    </div>`);
    state.nameEditing = false; renderHeading();
    query('[data-chat-topics]').onclick = () => {
      const room = state.conversation, parentId = room.parentId || room.id;
      const dialog = document.createElement('dialog');
      dialog.className = 'communication-picker';
      setHtml(dialog,viewHtml`<header><h2>${$t("群聊话题")}</h2><button class="text-action" data-close>${$t("关闭")}</button></header>
        <div class="chat-topics">${[{id:parentId,name:room.parentName||room.name},...(room.topics||[])].map(row=>viewHtml`<button class="small-button" data-topic="${row.id}">${row.name}${row.id===room.id?' ✓':''}</button>`)}</div>
        <form><label>${$t("新话题")}<input name="topic" maxlength="100" required></label><p role="alert"></p>
        <button class="primary-button" type="submit">${$t("创建话题")}</button></form>`);
      host.append(dialog);
      dialog.onclose = () => dialog.remove();
      dialog.querySelector('[data-close]').onclick = () => dialog.close();
      for (const button of dialog.querySelectorAll('[data-topic]')) button.onclick = () => { dialog.close(); navigate(button.dataset.topic); };
      dialog.querySelector('form').onsubmit = async e => {
        e.preventDefault();
        const button = e.submitter; button.disabled = true;
        try {
          const name = new FormData(e.target).get('topic');
          const result = await api('/api/communications',{method:'POST',body:JSON.stringify({kind:'group',name,parentId})});
          dialog.close(); navigate(result.conversation.id);
        } catch(error) {dialog.querySelector('[role=alert]').textContent=error.message;button.disabled=false;}
      };
      dialog.showModal();
    };
    query('[data-chat-rename]').onclick = beginRename;
    query('[data-chat-mention]').onclick = () => { const input = query('textarea'); input.focus(); input.setRangeText('@', input.selectionStart, input.selectionEnd, 'end'); input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'@'})); };
    query('.communication-header').ondblclick = event => { if (!event.target.closest('button,input')) beginRename(); };
    query('.communication-heading').onkeydown = event => { if (event.target === event.currentTarget && ['Enter','F2'].includes(event.key)) { event.preventDefault(); beginRename(); } };
    query('[data-chat-name-input]').onkeydown = event => { if (event.isComposing || event.keyCode === 229) return; if(event.key === 'Enter') { event.preventDefault(); void saveName(); } else if(event.key === 'Escape') { event.preventDefault(); cancelRename(); query('.communication-heading').focus(); } };
    query('[data-chat-name-input]').onblur = cancelRename;
    renderMessages();
    if (state.reading != null) query('.communication-messages').scrollTop=state.reading;
    renderAttachments(); renderRoster(); renderConsolePanel();
    query('[data-toggle-chat-members]').onclick = () => setMembersOpen(!query('.communication-panes').classList.contains('members-open'));
    query('[data-close-chat-members]').onclick = () => { setMembersOpen(false); query('[data-toggle-chat-members]').focus(); };
    query('[data-toggle-conversation-list]').onclick = event => { const open=query('.communication-layout').classList.toggle('conversation-list-open');event.currentTarget.setAttribute('aria-expanded',String(open)); };
    query('.communication-roster').onkeydown = event => { if(event.key === 'Escape') { event.preventDefault(); setMembersOpen(false); query('[data-toggle-chat-members]').focus(); } };
    query('[data-edit-chat-group]').onclick = () => showGroupEditor(state.conversation);
    const closeConsole = () => { state.consoleOpen = false; state.consoleRequest = null; renderConsolePanel(); };
    query('[data-close-chat-console]').onclick = closeConsole;
    query('[data-communication-console]').oncancel = closeConsole;
    query('[data-toggle-communication-console]').onclick = () => { state.consoleOpen = !state.consoleOpen; state.consoleRequest = null; state.consoleRenderKey = null; renderConsolePanel(); if (state.consoleOpen) void loadConsole(); };
    query('[data-chat-stop]').onclick = async event => {
      const button = event.target.closest('[data-stop-execution]');
      if (!button) return;
      const key = currentId;
      button.disabled = true;
      try {
        await api(`/api/communications/${key}/stop-execution`, {method:'POST', body:JSON.stringify({traceId:button.dataset.stopExecution})});
        if (currentId === key) await Promise.all([loadMessages(), loadConsole()]);
      } catch (error) { notify(error.message, true); }
      finally { button.disabled = false; }
    };
    query('[data-communication-console-refresh]').onclick = () => { state.consoleRenderKey = null; state.consoleRefresh = true; state.consoleRequest = null; const retry = consolePage(state).retryOptions; void loadConsole(Boolean(retry?.older), { latest: Boolean(retry?.latest) }); };
    query('[data-communication-console-latest]').onclick = () => { state.consoleRequest = null; void loadConsole(false, { latest: true }); };
    const fileInput = query('[data-chat-file]');
    query('[data-chat-attach]').onclick = () => { if (!state.sending) fileInput.click(); };
    const imageInput = query('[data-chat-image-file]');
    query('[data-chat-attach-image]').onclick = () => { if (!state.sending) imageInput.click(); };
    query('.communication-messages').addEventListener('error', imageError, true);
    query('[data-chat-attachments]').addEventListener('error', imageError, true);
    const addFiles = files => {
      if (state.sending) return;
      for (const file of files) {
        if (file.size > 20 * 1024 * 1024) { notify($t("「{0}」超过单文件 20 MiB 上限。", [file.name]), true); continue; }
        const item = { id:newRequestId(), file, uploaded:null, previewURL:imageAttachment(file.name) ? URL.createObjectURL(file) : null };
        state.attachments.push(item);
        if (item.previewURL) preuploadImage(item, '/api/communications/' + encodeURIComponent(currentId), api,
          error => { if (state.attachments.includes(item)) notify(error.message,true); });
      }
      state.requestId = null; renderAttachments();
    };
    fileInput.onchange = imageInput.onchange = event => {
      addFiles(event.currentTarget.files);
      event.currentTarget.value = '';
    };
    bindImagePaste(query('#communication-input'), addFiles);
    query('.communication-messages').onclick = async event => {
      const profile = event.target.closest('button[data-record-member]');
      if (profile) { renderMemberDetail(profile.dataset.recordMember, true); return; }
      const image = event.target.closest('[data-chat-image]');
      if (image) { openImage(image); return; }
      const consoleButton = event.target.closest('[data-chat-failure-console]');
      if (consoleButton) { openMemberConsole(consoleButton.dataset.chatFailureConsole); return; }
      const retry = event.target.closest('[data-retry-chat-delivery]');
      if (retry) {
        const key = currentId; retry.disabled = true;
        try { await api(`/api/communications/${key}/deliveries/${retry.dataset.retryChatDelivery}/retry`, {method:'POST',body:'{}'}); if(currentId===key)await loadMessages(); }
        catch(error){notify(error.message,true);}finally{retry.disabled=false;} return;
      }
      const link = event.target.closest('[data-attachment-download]');
      if (!link) return;
      event.preventDefault();
      try {
        await downloadAttachment(link);
      } catch (error) { notify(error.message, true); }
    };
    const showLatest = () => {
      const list = query(".communication-messages");
      const latest = state.pendingLatest;
      state.browsingHistory = false;
      state.pendingLatest = null;
      state.historyEpoch++;
      state.olderRequest = null;
      state.olderError = "";
      if (latest) applyMessagePage(state, latest, false, []);
      list.scrollTop = list.scrollHeight;
      renderMessages();
      void loadMessages();
      void markVisibleRead();
    };
    const history = query(".communication-messages");
    const loadAtTop = () => {
      if (history.scrollTop <= 0 && state.hasMore) void loadMessages(true);
    };
    history.onscroll = () => {
      syncHistoryLoader(state);
      if (state.pendingLatest && history.scrollHeight - history.scrollTop - history.clientHeight < 80) showLatest();
      else {
        loadAtTop();
        void markVisibleRead();
      }
    };
    // A short page or a failed request can already be at the top with no scroll event.
    history.addEventListener("wheel", event => { if (event.deltaY < 0) loadAtTop(); }, {passive:true});
    history.onkeydown = event => {
      if (event.target === history && ["Home","PageUp","ArrowUp"].includes(event.key)) loadAtTop();
    };
    query('.communication-latest').onclick = () => {
      // An older page may have evicted the tail before the next poll.
      if (!state.pendingLatest) state.revision = null;
      showLatest();
    };
    const form = query("form"), input = query("textarea"), submit = form.querySelector('[type="submit"]');
    submit.disabled = state.sending;
    paintMentions(input,state.mentions);
    const menu = query(".communication-mentions");
    input.oninput = event => {
      updateComposerText(input,state);
      state.draftRevision=(state.draftRevision || 0)+1;
      state.requestId = null;
      if (activeMention(event)) mentionMenu();
      else closeFloatingList(menu);
    };
    const mentionNames = () => view(currentId).mentions;
    input.onclick = () => { keepCaretOutsideMention(input, mentionNames()); closeFloatingList(menu); };
    input.onselectionchange = () => closeMovedMention(input,menu);
    input.onkeydown = (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (selectMentionForDeletion(event, mentionNames()) || skipMentionWithArrow(event, mentionNames())) return;
      const modified = event.shiftKey || event.metaKey || event.altKey || event.ctrlKey;
      const menu = query(".communication-mentions");
      if (!modified && !menu.hidden && handleMentionKey(event, menu)) return;
      if (event.key === "Escape") closeFloatingList(menu);
      if (event.key === "Enter") {
        if (modified) insertComposerLineBreak(event);
        else { event.preventDefault(); form.requestSubmit(); }
      }
    };
    form.onsubmit = async (event) => {
      event.preventDefault(); const key = currentId, token = generation, content = input.value;
      if (state.sending || (!content.trim() && !state.attachments.length)) return;
      if (content.length > 32000) { notify($t("消息最多 32000 字符。"), true); return; }
      const room = state.conversation;
      const {ids:mentionAgentIds,issue} = room.kind === 'group' ? resolveAddresses(content,room.members,state.mentions) : {ids:[]};
      if (issue) return notify($t("请核对 @ 的成员，或从列表中选择。"),true);
      const audienceRevision = room.audienceRevision;
      const attachments = [...state.attachments];
      const signature=JSON.stringify({content,mentionAgentIds,attachments:attachments.map(item=>item.id)});
      if(state.requestSignature!==signature)state.requestId=null;
      state.requestId ||= newRequestId();state.requestSignature=signature;
      const requestId = state.requestId;
      const draftRevision=state.draftRevision || 0;
      state.outbox ||= new Map();
      const outgoing={id:requestId,key,signature,content,draftRevision,createdAt:new Date().toISOString(),status:'sending',attachments,mentions:[...state.mentions]};
      state.outbox.set(requestId,outgoing);
      state.draft = ''; state.mentions = []; state.attachments = []; state.requestId = null;
      input.value = ''; paintMentions(input); input.focus({preventScroll:true}); closeFloatingList(query('.communication-mentions'));
      state.sending = true; submit.disabled = true; renderAttachments();
      renderMessages();const messages=query('.communication-messages');messages.scrollTop=messages.scrollHeight;
      const accept = message => {
        confirmOutgoingMessage(state,outgoing,message);
        if(host && currentId===key){closeFloatingList(query('.communication-mentions'));renderMessages();const list=query('.communication-messages');list.scrollTop=list.scrollHeight;}
      };
      try {
        for (const item of attachments) {
          if (item.uploaded) continue;
          if (isCurrent(key, token)) query('[data-chat-upload-status]').textContent = $t("正在上传 {0}…", [item.file.name]);
          if (item.previewURL) {
            await preuploadImage(item, '/api/communications/' + encodeURIComponent(key), api);
            continue;
          }
          const result = await api(`/api/communications/${key}/attachments?name=${encodeURIComponent(item.file.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: item.file });
          item.uploaded = result.attachment;
        }
        const { message } = await api(`/api/communications/${key}/messages`, { method: "POST", body: JSON.stringify({ content:encodeMentions(content,outgoing.mentions), mentionAgentIds, audienceRevision, attachmentIds: attachments.map(item => item.uploaded.id), clientRequestId: requestId }) });
        accept(message);
      } catch (error) {
        // A concurrent GET can confirm this exact idempotency key even when
        // the POST response was lost. Never match acknowledgements by content.
        const confirmed=outgoing.message || [...state.messages.values()].find(message=>message.clientRequestId===requestId);
        if(confirmed)accept(confirmed);
        else {outgoing.status='unconfirmed';outgoing.error=error.message;notify(error.message,true);}
      }
      finally { state.sending = false; if (host && currentId === key) { query('form [type="submit"]').disabled = false; query('[data-chat-upload-status]').textContent = ''; renderAttachments();renderMessages(); } }
    };
  }
  function setMembersOpen(open) { query('.communication-panes').classList.toggle('members-open',open);query('[data-toggle-chat-members]').setAttribute('aria-expanded',String(open)); }
  function openMemberConsole(agentId) {
    const state = view(currentId); const closing=state.consoleOpen && state.consoleAgentId===agentId; state.consoleAgentId = agentId; state.consoleOpen = !closing; state.consoleError = ''; state.consoleRequest = null; state.consoleRenderKey = null;
    if (query('.communication-member-detail').open) query('.communication-member-detail').close();
    setMembersOpen(false); renderConsolePanel(); if(state.consoleOpen) void loadConsole();
  }
  function renderRoster() {
    const state = view(currentId), container = query('[data-chat-roster]'); if (!container || !state.conversation) return;
    const group = state.conversation.kind === 'group', members = state.conversation.members || [];
    query('.communication-panes').classList.toggle('has-group',group);
    query('.communication-roster').hidden = !group;
    query('[data-toggle-chat-members]').hidden = !group;
    query('[data-toggle-chat-members]').textContent = $t("成员 {0}", [members.length]);
    query('[data-toggle-communication-console]').hidden = group;
    query('[data-chat-member-count]').textContent = $t("成员 {0}", [members.length]);
    const html = viewHtml`${members.length ? members.map(member => viewHtml`<div class="communication-roster-member ${state.consoleOpen && state.consoleAgentId === member.id ?
      'is-selected' : ''}"><button type="button" class="text-action communication-member-identity" data-chat-member-detail="${member.id}" title="${
      member.name}"><span class="communication-member-avatar">${renderAvatar(member)}${member.running ? viewHtml`<span class="member-running-dot" role="status" aria-label="${$t("正在运行")}" title="${
      $t("正在运行")}"></span>` : ''}</span><span class="communication-member-name">${member.name}</span></button><button type="button" class="text-action member-console-icon"
      data-chat-member-console="${member.id}" aria-pressed="${String(state.consoleOpen && state.consoleAgentId === member.id)}" aria-label="${$t("查看 {0} 的控制台",
      [member.name])}" title="${$t("查看控制台")}"><span class="member-console-avatar">${renderAvatar(member)}${member.running ? viewHtml`<span class="member-running-dot" aria-label="${$t(
      "正在运行")}"></span>` : ''}</span>${consoleIcon}</button></div>`) : viewHtml`<p class="field-hint">${$t("暂无员工")}</p>`}`;
    if (container.innerHTML !== String(html)) setHtml(container, html);
    container.onclick = event => {
      const detail = event.target.closest('[data-chat-member-detail]'), consoleButton = event.target.closest('[data-chat-member-console]');
      if (consoleButton) return openMemberConsole(consoleButton.dataset.chatMemberConsole);
      if (!detail) return;
      renderMemberDetail(detail.dataset.chatMemberDetail, true);
    };
    const panel = query('.communication-member-detail');
    if (panel.open) renderMemberDetail(panel.dataset.memberId);
  }
  function renderMemberDetail(memberId, focus = false) {
    const member = view(currentId).conversation?.members?.find(row => row.id === memberId) || contacts.find(row => row.id === memberId), panel = query('.communication-member-detail');
    if (!member) { if (panel.open) panel.close(); return; }
    const html = employeeDetailMarkup(member,{renderAvatar,renderContent,closeControl:viewHtml`<button type="button" class="ghost-button" data-close-member-detail aria-label="${$t(
      "关闭员工详情")}">×</button>`});
    if (panel.innerHTML !== String(html)) setHtml(panel, html);
    panel.dataset.memberId = memberId;
    panel.querySelector('[data-close-member-detail]').onclick = () => panel.close();
    // Native dialog focus restoration keeps the reader at the message they opened.
    panel.onclose = () => {
      if (document.activeElement === document.body) (view(currentId).conversation?.kind === 'agent'
        ? query('[data-chat-heading-avatar]') : query(`[data-chat-member-detail="${CSS.escape(memberId)}"]`))?.focus({preventScroll:true});
    };
    if (focus && !panel.open) panel.showModal();
  }

  // A deleted chat leaves no local draft, upload preview or reading state.
  function forgetConversation(key) {
    for (const item of views.get(key)?.attachments || []) if (item.previewURL) URL.revokeObjectURL(item.previewURL);
    views.delete(key);
  }
  async function startConversation(memberAgentIds) {
    if (!memberAgentIds.length) throw new Error($t("请至少选择一位数字员工"));
    const input = memberAgentIds.length === 1 ? {kind:'agent',targetId:memberAgentIds[0]} : {kind:'group',memberAgentIds};
    const result = await api('/api/communications',{method:'POST',body:JSON.stringify(input)});
    return result;
  }
  function showGroupEditor(existing = null) {
    const trigger = query('[data-new-chat]'), key = currentId;
    const dialog = document.createElement('dialog'); dialog.className = 'communication-picker'; dialog.setAttribute('aria-labelledby','communication-picker-title');
    setHtml(dialog, viewHtml`<header><h2 id="communication-picker-title">${existing ? $t("编辑群聊") : $t("新建对话")}</h2></header><form>${existing ? viewHtml`<div class="form-field"><label
      for="chat-group-name">${$t("群聊名称")}</label><input id="chat-group-name" name="name" maxlength="100" required value="${existing.name}"></div>` : ''}<div class="form-field"
      data-group-member-picker></div><p role="alert" data-group-error></p><div class="form-actions">${existing ? viewHtml`<button type="button" class="small-button danger" data-delete-group>${$t(
      "删除群聊")}</button>` : ''}<button type="button" class="small-button" data-close-group autofocus>${$t("关闭")}</button><button type="submit" class="primary-button">${existing ? $t("保存") : $t(
      "开始沟通")}</button></div></form>`);
    host.append(dialog);
    const employees = contacts.filter(item => item.contactKind === 'agent'), teams = contacts.filter(item => item.contactKind === 'team');
    const selection = createEmployeeMultiSelect(dialog.querySelector('[data-group-member-picker]'), { id:'chat-group-members', label:$t("成员"), placeholder:$t("添加团队或数字员工"), items:[...teams,
      ...employees], selectedIds:existing?.members.map(member=>member.id) || [], detail:item=>viewHtml`<small>${item.contactKind === 'team' ? $t("团队 · {0} 位员工",
      [item.memberAgentIds.length]) : item.description || $t("数字员工@@item")}</small>`, expand:item=>item.contactKind === 'team' ? item.memberAgentIds.filter(id=>employees.some(member=>member.id===
      id)) : [item.id] });
    dialog.querySelector('[data-group-member-picker]').hidden = !!existing?.parentId;
    dialog.querySelector('[data-close-group]').onclick = () => dialog.close();
    const remove = dialog.querySelector('[data-delete-group]');
    if (remove) remove.onclick = async () => {
      const error = dialog.querySelector('[data-group-error]');
      if (!await confirmDialog({ title: $t("删除群聊"), message: $t("删除「{0}」后，群聊从会话列表移除且不能再发送消息；已有消息、附件和执行记录保留为历史。", [existing.name]), confirmLabel: $t("删除群聊"), danger: true })) { if (dialog.open) remove.focus(); return; }
      remove.disabled = true; error.textContent = '';
      try {
        await api(`/api/communications/${key}`, { method: 'DELETE' });
        dialog.close(); conversations = conversations.filter(item => item.id !== key); renderList();
        if (currentId === key) navigate(null);
        forgetConversation(key); onRead();
      } catch (problem) { error.textContent = problem.message; remove.disabled = false; }
    };
    dialog.oncancel = event => event.preventDefault();
    dialog.onclose = () => { closeFloatingLists(dialog); dialog.remove(); trigger?.focus(); };
    dialog.querySelector('form').onsubmit = async event => {
      event.preventDefault(); const button = dialog.querySelector('[type=submit]'); button.disabled = true;
      try {
        if (existing) {
          const name = dialog.querySelector('[name=name]').value;
          await api(`/api/communications/${key}`,{method:'PUT',body:JSON.stringify({...(!existing.parentId && {memberAgentIds:selection.value()}),...(name !== existing.name ? {name} : {})})});
          dialog.close(); if (key === currentId) await loadMessages();
        } else { const result = await startConversation(selection.value()); dialog.close(); navigate(result.conversation.id); }
        void poll();
      } catch(error) { dialog.querySelector('[data-group-error]').textContent = error.message; button.disabled = false; }
    };
    dialog.showModal(); dialog.querySelector('[data-close-group]').focus();
  }
  const update = (liveChange = false) => { if (!host) return; if(globalThis.document?.visibilityState==='hidden')return; poll(liveChange); loadMessages(false, liveChange); if (currentId && view(currentId).consoleOpen) {
        const retry = consolePage(view(currentId)).retryOptions;
        if (!retry?.older && !retry?.latest) void loadConsole();
      } };
  return {
    conversationSummary,
    refreshLive: () => update(true),
    newConversation() { if (!host) return false; showGroupEditor(); return true; },
    async open(kind, targetId) {
      if (kind === 'team') {
        try { const team = (await api('/api/teams')).teams.find(item => item.id === targetId); if (!team) throw new Error($t("团队不存在")); const result = await startConversation(team.memberAgentIds); navigate(result.conversation.id); } catch(error) { notify(error.message,true); } return;
      }
      const existing = conversations.find((item) => item.kind === kind && item.targetId === targetId);
      if (existing) { navigate(existing.id); return; }
      try { const result = await api("/api/communications", { method: "POST", body: JSON.stringify({ kind, targetId }) }); navigate(result.conversation.id); }
      catch (error) { notify(error.message, true); }
    },
    mount(element, state, selectedId, version=0) {
      if (liveVersion!==version) {
        liveVersion=version;listAt=0;
        for(const chat of views.values()) chat.loadedAt=0;
      }
      const fresh = host !== element; host = element;
      contacts = [...state.agents.map((item) => ({ ...item, contactKind: "agent" })), ...state.teams.map((item) => ({ ...item, contactKind: "team" }))];
      if (fresh) {
        setHtml(host, viewHtml`<header class="communication-page-header"><h1><span class="nav-icon topbar-icon" data-view-icon="communication" aria-hidden="true"></span>${$t(
          "沟通")}</h1><button type="button" class="header-icon-action create-icon" data-new-chat aria-label="${$t("发起沟通")}" title="${$t("发起沟通")}"></button></header><div class="communication-error" role="status"></div><div
          class="communication-layout"><aside class="communication-sidebar" aria-label="${$t("会话列表")}"><button type="button" class="text-action conversation-list-close" data-close-conversation-list
          aria-label="${$t("关闭会话列表")}">${$t("‹ 返回会话")}</button><div class="communication-list"></div><div class="communication-pager"></div></aside><section class="communication-main"></section>\
</div>`);
        query("[data-new-chat]").onclick = () => showGroupEditor();
        query("[data-close-conversation-list]").onclick = () => { query(".communication-layout").classList.remove("conversation-list-open"); const trigger=query("[data-toggle-conversation-list]"); trigger?.setAttribute("aria-expanded","false"); trigger?.focus(); };
        query(".communication-pager").onclick = (event) => { const button = event.target.closest("[data-page]"); if (button) { listPage = Number(button.dataset.page); poll(); } };
      }
      const changed = fresh || currentId !== selectedId;
      if (changed) { query('.communication-layout').classList.remove('conversation-list-open'); imageViewer?.close(); rememberChat(); generation++; currentId = selectedId; if(currentId){view(currentId).consoleOpen=false;view(currentId).consoleRequest=null;} setupConversation(); }
      renderList(); renderReadErrors();
      if (changed || !timer) { clearInterval(timer); timer = setInterval(update, 15000);
        if (listRequest || !listLoaded || listError || Date.now()-listAt>=30000) void poll();
        else if (!currentId && latestConversationId(conversations)) navigate(latestConversationId(conversations));
        if (currentId) {
          const chat=view(currentId);
          if (chat.latestRequest || !chat.loaded || chat.latestError || Date.now()-(chat.loadedAt||0)>=30000) void loadMessages();
        } }
    },
    unmount() { if (!host) return; rememberChat();query('[data-communication-console]')?.close(); markdownCache.clear(); imageViewer?.close(); for(const state of views.values()){state.consoleOpen=false;state.consoleRequest=null;} clearInterval(timer); timer = null; closeFloatingLists(host); host = null; currentId = null; generation++; }
  };
}

export function employeeRolePrompts(roles, renderContent) {
  return roles.map(role => viewHtml`<section class="employee-role-prompt"><h5>${role.name}</h5>${renderContent(role.prompt || $t("未填写"))}</section>`);
}

export function employeeDetailMarkup(member, {renderAvatar = () => '', renderContent = String, closeControl = '', showRuntime = true, extraSections = ''} = {}) {
  const roles=member.roles || member.roleSnapshots || [];
  return viewHtml`<section class="employee-profile"><header class="employee-profile-identity">${renderAvatar(member)}<div class="employee-profile-name"><h3>${member.name}</h3>${member.taskRole===
    'manager'?viewHtml`<span class="employee-profile-kind">${$t("本次经理")}</span>`:''}<p class="employee-profile-roles">${roles.map(role=>role.name).join(' · ')}</p></div>${closeControl}</header>
    <div class="employee-profile-body">
    ${showRuntime ? viewHtml`<section class="employee-profile-section" data-member-runtime><h4>${$t("运行配置")}</h4>${member.runtime?.provider ? viewHtml`<dl class="employee-runtime-details"><dt>${$t("运行时")}</dt><dd>${runtimeLabel(member.runtime.provider)}</dd><dt>${$t("模型")}</dt><dd>${member.runtime.model || $t("CLI 默认模型")}</dd><dt>${$t("思考等级")}</dt><dd>${member.runtime.effort || $t("默认")}</dd></dl>` : viewHtml`<p class="field-hint">${$t("当前 Runtime 配置不可用")}</p>`}</section>` : ''}
    <section class="employee-profile-section"><h4>${$t("简介")}</h4><p class="employee-profile-description">${member.description || $t("暂无简介")}</p></section>
    ${member.capabilities?.length ? viewHtml`<section class="employee-profile-section"><h4>${$t("能力标签")}</h4><div class="capabilities">${member.capabilities.map(capability =>
      viewHtml`<span class="capability">${capability}</span>`)}</div></section>` : ''}
    <section class="employee-profile-section"><h4>${$t("工作提示词")}</h4><div class="employee-profile-prompt communication-markdown">${renderContent(member.systemPrompt || $t("未填写"))}${employeeRolePrompts(roles,renderContent)}</div></section>
    ${extraSections}
    </div>
  </section>`;
}
