import { identityColor, safeUrl, html, setHtml } from "../html.mjs";
// Collaboration records, swimlanes, attachments, drafts and history paging.
import { requestId as newRequestId } from "../workspace/request-id.mjs";
import { ByteCache } from "/client/byte-cache.mjs";
import { $t, $tm } from "/client/i18n.mjs";
import { onHistoryStart } from "../console-stream.mjs";
import { createFloatingList, closeFloatingList } from "../floating-list.mjs";
import { composerCaretRect, MENTION_LIST_WIDTH, revealMention, communicationDayLabel, imageAttachment, bindImagePaste, attachmentControls, draftAttachments, messageAttachments, outgoingMessageFeedback, outgoingAttachmentMarkup, attachmentImageError, openAttachmentImage,
  downloadAttachment, bindMessageFileReferences, plainMentions, memberMentionMarkup } from "../communication.js";
import { mentionables, workspaceAgents, collaborationRecords, formatExactTime as exactTime, formatMessageTime, partyName } from "/client/console-projections.mjs";
import { state, session, workspaceView, pendingHumanQuestions } from "./state.mjs";
import { failedRunRecovery, laneRecovery } from "./recovery.mjs";
import { $, toast, roleColor, initialsOf } from "./components.mjs";
import { api } from "./api.mjs";
import { openModal } from "./dialogs.mjs";
import { markdownReady, ensureMarkdownVendors, markdownContent } from "./console-content.mjs";
import { showSnapshotMedia } from "./files.mjs";

export function showTaskMentions(input, selectedId) {
  /* @ 提及：光标前文本以 @xxx 结尾时弹出角色建议 */
  const list = $("#mention-list");
  if (!list || !state.workspace) return;
  const upto = input.value.slice(0, input.selectionStart);
  const match = upto.match(/@([^\s@]{0,12})$/);
  if (!match || input.selectionStart !== input.selectionEnd) { list.classList.remove("show"); closeFloatingList(list); return; }
  const items = mentionables(workspaceAgents(state.workspace, state.agents)).filter((item) => item.name.includes(match[1]));
  const active = Math.max(0, items.findIndex(item => item.id === selectedId));
  setHtml(list, html`${items.length ? items.map((item, index) => html`
  <button type="button" class="mention-item" aria-selected="${String(index === active)}" data-mention-id="${item.id}" data-mention-insert="${item.name}" title="${
    item.description ? `${item.name} · ${item.description}` : item.name}">
    <span class="check-avatar color-${identityColor(item.color)}">${item.name.slice(0, 1)}</span>
    <span class="mention-name">${item.name}</span>${item.description ? html`<small>${item.description}</small>` : ""}
  </button>`) : html`<div class="mention-empty">${$t("没有匹配的角色")}</div>`}`);
  list.classList.add("show");
  createFloatingList(input,list,{width:MENTION_LIST_WIDTH,anchorRect:composerCaretRect,onClose:()=>list.classList.remove('show')}).open();
  if (active === 0) list.scrollTop = 0;
  else revealMention(list.querySelector('[aria-selected="true"]'));
}

/** Wire collaboration records, swimlanes, attachments, drafts and history paging. */
export function createCollaboration({ lanes, renderWorkspace, openCollaborationTurn, sendInstruction, openCompletionModal, retryFailedWorkspace, retryFailedOrchestration }) {
  const markdown = new ByteCache({maxEntries: 500, maxBytes: 4 * 1024 * 1024});

  /** Render message text with its recorded mentions. */
  function collaborationMessageMarkup(content, mentions = []) {
    // Same parse/sanitize/fallback path as the communication view; when the
    // vendored Markdown runtime is not loaded yet the honest escaped text shows
    // first and is upgraded in place once loading finishes.
    if (!markdownReady()) { ensureMarkdownVendors(); return html`<p class="collaboration-plain">${plainMentions(content, mentions)}</p>`; }
    const run = state.workspace.run;
    const key = JSON.stringify([run.id, run.task.workspacePath, document.documentElement.lang, content, mentions]);
    let body = markdown.get(key);
    if (!body) {
      body = memberMentionMarkup(html`<div class="communication-markdown collaboration-markdown">${markdownContent(content, run.task.workspacePath || null, run.id)}</div>`, mentions);
      markdown.set(key, body);
    }
    return body;
  }

  /** Bind attachment selection, previews and removal to the Run draft. */
  function bindTaskAttachments(dock, view, workspace, agents, messagingBlocked) {
    const form = dock.querySelector('#instruction-form');
    if (form) {
      const filesInput = form.querySelector('input[type="file"][data-task-file]');
      const imagesInput = form.querySelector('input[type="file"][data-task-image-file]');
      form.querySelector('[data-task-attach]').onclick = () => filesInput.click();
      form.querySelector('[data-task-attach-image]').onclick = () => imagesInput.click();
      const addFiles = files => {
        if (view.sending || messagingBlocked) return;
        for (const file of files) {
          if (view.attachments.length >= 10) { toast($t("每条消息最多 10 个附件"), true); break; }
          if (file.size > 20*1024*1024) { toast($t("「{0}」超过单文件 20 MiB 上限", [file.name]), true); continue; }
          view.attachments.push({id:newRequestId(),file,uploaded:null,previewURL:imageAttachment(file.name) ? URL.createObjectURL(file) : null});
        }
        renderCollaboration(workspace, agents);
      };
      filesInput.onchange = imagesInput.onchange = event => addFiles(event.currentTarget.files);
      bindImagePaste(form.querySelector('#instruction-text'), addFiles);
    }
    dock.addEventListener('error', attachmentImageError, true);
    dock.onclick = async event => {
      const image = event.target.closest('[data-chat-image]');
      if (image) { openAttachmentImage(image); return; }
      const remove = event.target.closest('[data-remove-task-attachment]');
      if (remove && !view.sending && !messagingBlocked) {
        const item = view.attachments.find(item => item.id === remove.dataset.removeTaskAttachment);
        if (item?.previewURL) { URL.revokeObjectURL(item.previewURL); item.previewURL=null; }
        view.attachments = view.attachments.filter(item => item.id !== remove.dataset.removeTaskAttachment);
        renderCollaboration(workspace, agents); $("#instruction-text")?.focus({preventScroll:true}); return;
      }
      const link = event.target.closest('[data-attachment-download]');
      if (link) { event.preventDefault(); try { await downloadAttachment(link); } catch (error) { toast(error.message, true); } }
    };
  }

  /** Reconcile an accepted local draft with its exact recorded message. */
  function confirmTaskOutgoing(view, entry, {message, record} = {}) {
    if(message)entry.message=message;
    if(record)entry.record=record;
    if (entry.replyToMessageId) (view.answeredQuestions ||= new Set()).add(entry.replyToMessageId);
    entry.status='confirmed';
    if(entry.settled)return;
    entry.settled=true;
    view.attachments=(view.attachments || []).filter(item=>!entry.attachments.includes(item));
    for(const item of entry.attachments)if(item.previewURL){URL.revokeObjectURL(item.previewURL);item.previewURL=null;}
    if(view.draft===entry.draft && (view.draftRevision || 0)===entry.draftRevision)view.draft='';
    if(view.sendRequest?.id===entry.id)view.sendRequest=null;
  }


  /** Resolve the active details tab for a workspace view. */
  function detailsTab(view) {
    return view.tab === 'collaboration' && view.collabView === 'lanes' ? 'lanes' : view.tab;
  }

  /** Route a swimlane action to its message, file, console or recovery operation. */
  async function handleLaneAction(action, row, runId, lastFailedId) {
    if (state.currentView !== 'workspace' || state.selectedRunId !== runId) return;
    const view = workspaceView(runId);
    if (action === 'console') return openCollaborationTurn(row.traceId, row.startMessageId);
    if (action === 'acceptance') return openCompletionModal(runId);
    if (action === 'recover') {
      const recovery=laneRecovery(state.workspace,row,lastFailedId);
      if (recovery==='orchestration') return retryFailedOrchestration(runId);
      const nodes=failedRunRecovery(state.workspace)?.nodeIds || [];
      if (recovery==='node' && (row.workflowNodeId || nodes.length===1)) return retryFailedWorkspace(runId,row.workflowNodeId || nodes[0]);
      return;
    }
    if (action === 'reply') {
      if (!pendingHumanQuestions(state.workspace, view).some(question => question.id === row.messageId)) return toast($t("此问题已不再等待答复。"), true);
      view.replyToMessageId = row.messageId; view.sendRequest = null;
      renderWorkspace(); $('#instruction-text')?.focus({preventScroll:true});
      return;
    }
    if (action === 'record') {
      view.collabView = 'records'; view.jumpLatest = false; renderWorkspace();
      const active = () => state.currentView==='workspace' && state.selectedRunId===runId && view.tab==='collaboration' && view.collabView==='records';
      if (!view.collaborationLoaded || view.collaborationPending) await loadCollaboration(runId);
      while (active() && !view.collaborationItems?.some(item=>item.id===row.messageId) && view.collaborationHasMore) {
        const cursor=view.collaborationBefore;
        await loadCollaboration(runId,{older:true});
        if (view.collaborationBefore===cursor) break;
      }
      if (!active()) return;
      const found=document.querySelector(`[data-collaboration-record="${CSS.escape(row.messageId)}"]`);
      if (!found) return toast(view.collaborationError || $t("找不到这条协作记录"),true);
      requestAnimationFrame(()=>{
        if (!found.isConnected) return;
        found.tabIndex=-1;found.focus({preventScroll:true});found.scrollIntoView({block:'center'});
        found.classList.add('tl-located'); setTimeout(()=>found.classList.remove('tl-located'),2200);
      });
      return;
    }
    if (action === 'snapshot') {
      const base=`/api/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(row.artifactId)}`;
      openModal(html`<h2>${row.name}</h2><p class="modal-intro">${$t("查看已保存的交付快照")} · ${$t("版本 {0}",
        [row.version])}</p><div data-lane-snapshot role="status">${$t("正在读取…")}</div><div class="form-actions"><button type="button" class="ghost-button" data-close-modal>${$t("关闭")}</button></div>`);
      const host=$('[data-lane-snapshot]');
      if (row.deleted) { host.textContent=$t("文件删除快照"); return; }
      try {
        if (/^image\/(png|jpeg|gif|webp)$/.test(row.mediaType)) {
          const img=document.createElement('img');img.className='tl-snapshot-image';img.alt=row.name;
          img.onerror=()=>{host.textContent=$t("快照读取失败");host.setAttribute('role','alert');};
          img.src=safeUrl(base+'/raw');host.replaceChildren(img);return;
        }
        const result=await api(base+'/content');
        if (!host.isConnected) return;
        if (result.audio || result.video) return showSnapshotMedia(host, result, base);
        if ((row.mediaType && !/^(text\/|application\/(json|xml|javascript))/.test(row.mediaType)) && (result.content.includes('\u0000') || result.content.includes('\uFFFD'))) {
          host.textContent=$t("二进制文件不支持文本预览");return;
        }
        const pre=document.createElement('pre');pre.className='tl-snapshot';pre.textContent=result.content;host.replaceChildren(pre);
        const diff=result.diff;
        if (diff && Number.isSafeInteger(diff.added) && Number.isSafeInteger(diff.removed)) {
          const line=document.createElement('p');line.className='tl-snapshot-diff';
          line.textContent=`v${diff.fromVersion} → v${diff.toVersion}　+${diff.added} / −${diff.removed}`;
          host.prepend(line);
        }
      } catch(error) {if(host.isConnected){host.setAttribute('role','alert');host.textContent=error.message;}}
    }
  }

  // The article itself caches sanitized Markdown, hydrated images and disclosure
  // state. Keys belong to a single list, never to a global message ID.
  const renderedLists = new WeakMap();
  function updateRecords(list, records, renderRow, context, scope, notices) {
    const previous = renderedLists.get(list);
    const rows = new Map();
    const template = document.createElement("template");
    const header = list.querySelector("[data-record-notices]");
    if (previous?.notices !== String(notices)) setHtml(header, notices);
    let cursor = header.nextElementSibling;
    let lastDay;
    for (const item of records) {
      const day = new Date(item.timestamp).toDateString();
      const divider = day !== lastDay;
      lastDay = day;
      let entry = previous?.rows.get(item.id);
      if (!entry || entry.item !== item || entry.divider !== divider || previous.context !== context || item.outgoing) {
        setHtml(template, renderRow(item, divider));
        const article = template.content.lastElementChild;
        bindMessageFileReferences(article, scope);
        entry = { item, divider, article, nodes: [...template.content.children] };
      }
      rows.set(item.id, entry);
    }
    // Remove superseded nodes first so prepends and one-row updates do not
    // detach the unchanged suffix (which may contain the keyboard focus).
    for (const [key, old] of previous?.rows || []) {
      if (rows.get(key) === old) continue;
      if (cursor && old.nodes.includes(cursor)) cursor = old.article.nextElementSibling;
      for (const node of old.nodes) node.remove();
    }
    for (const entry of rows.values()) {
      for (const node of entry.nodes) {
        if (node === cursor) cursor = cursor.nextElementSibling;
        else list.insertBefore(node, cursor);
      }
    }
    list.classList.toggle("long-history", rows.size > 90);
    renderedLists.set(list, { context, rows, notices: String(notices) });
  }

  /** Render the active collaboration lane or chronological records and composer. */
  function renderCollaboration(workspace, agents, { readingCaptured = false, draftFocused = false } = {}) {
    const { run } = workspace, dock = $("#collaboration-panel"), view = workspaceView(run.id);
    const restoreLaneFocus = lanes.captureFocus();
    const previousInput = dock.querySelector('#instruction-text');
    const draftReading = previousInput && previousInput.value === view.draft ? {
      focused: draftFocused || document.activeElement === previousInput, top: previousInput.scrollTop,
      selection: [previousInput.selectionStart, previousInput.selectionEnd, previousInput.selectionDirection],
    } : null;
    const previousList = dock.querySelector('.human-message-list');
    const listFocused = previousList && document.activeElement === previousList;
    if(view.collaborationRestore){view.collaborationScroll=view.collaborationRestore;view.collaborationRestore=null;view.jumpLatest=false;}
    else if (!readingCaptured && previousList?.clientHeight) view.collaborationScroll = {
      top: previousList.scrollTop,
      following: previousList.scrollHeight - previousList.scrollTop - previousList.clientHeight < 48,
    };
    const reading = view.jumpLatest ? null : view.collaborationScroll;
    const prepending = view.collaborationPrependReading;
    view.collaborationPrependReading = null;
    view.disclosures ||= {};
    view.attachments ||= [];
    view.outbox ||= new Map();
    const records = [...(view.collaborationItems || [])];
    const savedById=new Map(records.map(item=>[item.id,item])), savedByRequest=new Map(records.filter(item=>item.clientRequestId).map(item=>[item.clientRequestId,item]));
    for(const [id,entry] of view.outbox){
      const saved=savedByRequest.get(id) || savedById.get(entry.message?.id);
      if(saved){confirmTaskOutgoing(view,entry,{record:saved});view.outbox.delete(id);continue;}
      if(entry.message)records.push(...collaborationRecords({run,messages:[entry.message]}, {includeCreation:false}));
      else if(entry.record)records.push(entry.record);
      else records.push({id:entry.id,timestamp:entry.createdAt,senderType:'human',from:$t("你"),to:entry.recipientName,title:entry.replyToMessageId?$t("回复"):$t("消息"),content:entry.content,tone:'info',
        statusCode:'local',outgoing:entry});
    }
    const questions = pendingHumanQuestions(workspace, view);
    const awaitingReply = !view.answeredQuestions?.has(view.replyToMessageId) && [...view.outbox.values()].find(
      entry => entry.status !== "confirmed" && entry.replyToMessageId === view.replyToMessageId);
    if (view.replyToMessageId === undefined || (view.replyToMessageId && !questions.some(item => item.id === view.replyToMessageId) && !awaitingReply)) view.replyToMessageId = questions[0]?.id || "";
    const replyQuestion=questions.find(item=>item.id===view.replyToMessageId) || awaitingReply?.replyQuestion;
    records.sort((a,b)=>Number(b.interactionKind === 'task_created') - Number(a.interactionKind === 'task_created') || Date.parse(a.timestamp)-Date.parse(b.timestamp));
    const messagingBlocked = Boolean(run.task.archivedAt || run.status === "failed");
    const visibleRecords = records.map(item => item.canReply && view.answeredQuestions?.has(item.id)
      ? { ...item, canReply: false, status: $t("当前：已回答"), statusCode: "answered", tone: "teal" }
      : item);
    /** Frozen participant (or current employee) a record addresses, by saved ID, else by its saved name. */
    const recipientOf = item => {
      if (!item.to || item.recipientType === "human" || item.recipientType === "team") return null;
      const id = item.addressedRecipientId;
      return (id && (run.participants?.find(agent => agent.id === id || agent.sourceAgentId === id) || agents.find(agent => agent.id === id)))
        || run.participants?.find(agent => agent.type !== "human" && agent.name === item.to) || (run.manager?.name === item.to ? run.manager : null);
    };
    /** The recipient reads like a sender: an employee gets its avatar and bold name in its own color. */
    const recipientMarkup = item => {
      if (item.addressedRecipients?.length) return item.addressedRecipients.map(member =>
        recipientMarkup({recipientType: 'agent', addressedRecipientId: member.id, to: member.name}));
      const member = recipientOf(item);
      // A human (or unknown) recipient keeps the human sender style: bold, system color, no avatar.
      if (!member) return html`<span class="collaboration-recipient" data-party-color="system"><strong>${partyName(item.recipientType, item.to)}</strong></span>`;
      return html`<span class="collaboration-recipient" data-party-color="${identityColor(member.color)}"><span class="agent-card-avatar collaboration-recipient-avatar ${
        roleColor(member)}" aria-hidden="true">${initialsOf(member)}</span><strong>${partyName("agent", item.to)}</strong></span>`;
    };
    const consoleLinks = item => {
      if (session.presentationPreferences?.showRecordConsole === false) return '';
      const links = item.addressedRecipients?.length
        ? item.deliveries.map(delivery => ({id:delivery.executionTraceId, start:item.id, label:delivery.recipientName + ' · ' + $t("本轮控制台")}))
        : [{id:item.traceId || item.executionTraceId, start:item.startMessageId, label:$t("本轮控制台")}];
      return links.filter(link => link.id).map(link => html`<button type="button" class="record-console-icon" data-open-collaboration-trace="${link.id}" data-start-message-id="${link.start}"
        title="${link.label}" aria-label="${link.label}"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"
        stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m6 9 3 3-3 3m6 0h5"/></svg></button>`);
    };
    const body = (content, key) => html`<div class="collaboration-body" data-collaboration-body="${key}">
      <div class="collaboration-body-content">${collaborationMessageMarkup(content, agents.map(agent => agent.name))}</div></div>`;
    const renderRow = (item, startsDay) => {
      // Sender identity is saved with the Message. Frozen participants also
      // cover historical members missing from the compact latest Trace page.
      const sender = item.senderId && (run.participants?.find(agent => agent.id === item.senderId || agent.sourceAgentId === item.senderId)
        || agents.find(agent => agent.id === item.senderId)) || { name: item.from };
      const divider = startsDay ? html`<div class="communication-day-divider"><time datetime="${item.timestamp}">${
        communicationDayLabel(item.timestamp)}</time></div>` : "";
      return html`${divider}<article class="collaboration-row ${item.senderType === "human" ? "from-human" : ""} ${item.canReply ? "needs-answer" : ""}" data-collaboration-record="${item.id}"${
        item.outgoing ? html` data-outgoing-state="${item.outgoing.status}"` : ''} data-tone="${item.tone}" data-sender-color="${sender.color
        || 'system'}" data-record-status="${item.statusCode}">
    ${item.senderType === "human" ? "" : html`<span class="agent-card-avatar collaboration-avatar ${roleColor(sender)}" aria-hidden="true">${initialsOf(
      sender)}</span>`}<div class="collaboration-message-main">
    <header><strong>${partyName(item.senderType, item.from)}</strong>${item.sequence ? html`<small>#${item.sequence}</small>` : ''}<span class="collaboration-kind">${$tm(item.title)}</span>${item.to ? html`<span class="collaboration-arrow" aria-label="${
      $t("交给")}">→</span>${recipientMarkup(item)}` : ""}<time datetime="${item.timestamp}" title="${exactTime(item.timestamp)}">${formatMessageTime(item.timestamp)}</time>${consoleLinks(item)}${item.status && !item.replyProgress ?
      html`<span class="collaboration-status">${$tm(item.status)}</span>` : ""}</header>
    <div class="collaboration-content">
      ${item.canReply ? html`<div class="collaboration-question-heading">${$t("需要你回答")}</div>` : ""}${body(item.content, item.id)}${item.outgoing
        ? outgoingAttachmentMarkup(item.outgoing) : messageAttachments(item.attachments || [], run.id, "runs")}
      ${item.reason ? html`<p>${$tm(item.reason)}</p>` : ""}
      ${item.canReply ? html`<button class="small-button primary" data-answer-message="${item.replyId}">${$t("回复此问题")}</button>` : ""}
      ${item.addressedRecipients?.length ? item.deliveries.filter(d=>!d.executionTraceId).map(d => html`<span class="collaboration-status">${d.recipientName} · ${$tm(d.currentStatus)}</span>`) : ''}
    </div>${outgoingMessageFeedback(item.outgoing,'task')}</div></article>`;
    };
    const notices = html`
      ${view.collaborationLoading && view.collaborationLoadingOlder ? html`<div class="collaboration-history-loading" role="status"><span>${$t("正在加载更早记录…")}</span></div>` : ''}
      ${view.collaborationError ? html`<div class="collaboration-read-error" role="alert">${view.collaborationError}<button type="button" class="text-action" data-retry-collaboration ${
        view.collaborationLoading ? 'disabled' : ''}>${$t("重试")}</button></div>` : ''}
      ${records.length || view.collaborationError ? '' : !view.collaborationItems || view.collaborationLoading
          ? html`<div class="human-empty" role="status">${$t("正在读取协作记录…")}</div>` : html`<div class="human-empty"><strong>${$t("暂无协作消息")}</strong><p>${$t("角色之间的沟通会按时间出现在这里；执行细节请查看控制台。")}</p></div>`}
`;
    const composer = html`
    <form class="instruction-form" id="instruction-form">
      <input type="hidden" name="replyToMessageId" value="${view.replyToMessageId || ''}">
      <label class="sr-only" for="instruction-text">${$t("消息内容")}</label><div class="message-composer-card">
      ${view.replyToMessageId && awaitingReply?.status !== "sending" ? html`<div class="reply-context"><span title="${replyQuestion?.content || ''}">${$t("回复")} <strong>${partyName(replyQuestion?.sender.type,replyQuestion?.sender.name) || ''}</strong>：${
        replyQuestion?.content || ''}</span><button type="button" class="text-action" data-clear-reply aria-label="${$t("取消当前回复")}">×</button></div>` : ''}
      <div class="mention-wrap"><div class="message-composer-input"><div class="communication-draft-attachments" data-task-attachments>${draftAttachments(view.attachments, "task",
        view.sending || messagingBlocked)}</div><textarea id="instruction-text" name="content" rows="2" placeholder="${$t("输入消息…")}"></textarea></div><div class="mention-list"
        id="mention-list"></div></div>
      <input type="file" multiple data-task-file hidden><input type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp" data-task-image-file hidden>
      <div class="communication-composer-actions">${attachmentControls("task", messagingBlocked || view.sending)}<button type="button" class="composer-icon-button" data-task-mention aria-label="${
        $t("提及成员")}" title="${$t("提及成员")}" ${messagingBlocked || view.sending ? "disabled" : ""}>@</button><span class="composer-hint">${$t("Enter 发送 · Shift + Enter 换行")}</span><button
        class="primary-button" type="submit" data-send-instruction ${messagingBlocked || view.sending ? 'disabled' : ''}><svg width="14" height="14" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>${$t("发送")}</button></div></div>

    </form>`;
    const showLanes = view.collabView === "lanes";
    const oldForm = dock.querySelector("#instruction-form");
    // Live record updates replace the form. Keep the chosen member, not their
    // list index, since the roster may have changed with the update.
    const openList = oldForm?.querySelector("#mention-list.show");
    const selectedId = openList?.querySelector('[aria-selected="true"]')?.dataset.mentionId;
    if (openList) closeFloatingList(openList);
    if (oldForm) {
      const template = document.createElement("template");
      setHtml(template, composer);
      oldForm.replaceWith(template.content);
    } else setHtml(dock, composer);
    let messageList = previousList;
    if (messageList) messageList.hidden = showLanes;
    if (showLanes) {
      if (!dock.querySelector("[data-task-lane-mount]")) {
        const mount = document.createElement("div");
        mount.dataset.taskLaneMount = "";
        dock.prepend(mount);
      }
      messageList = null;
    } else {
      dock.querySelector("[data-task-lane-mount]")?.remove();
      if (!messageList) {
        messageList = document.createElement("div");
        messageList.className = "human-message-list";
        messageList.tabIndex = 0;
        setHtml(messageList, html`<div data-record-notices></div>`);
        dock.prepend(messageList);
      }
      messageList.setAttribute("aria-label", $t("协作记录"));
      messageList.setAttribute("aria-busy", String(Boolean(view.collaborationLoading)));
      const identity = ({id, sourceAgentId, name, color}) => [id, sourceAgentId, name, color];
      const context = JSON.stringify([run.id, run.task.workspacePath, document.documentElement.lang, new Date().toDateString(),
        markdownReady(), session.presentationPreferences?.showRecordConsole, agents.map(identity), run.participants?.map(identity)]);
      updateRecords(messageList, visibleRecords, renderRow, context, {runId:run.id, workspacePath:run.task.workspacePath}, notices);
    }
    const laneMount = dock.querySelector('[data-task-lane-mount]');
    if (laneMount) lanes.mount(laneMount, {
      ...workspace,
      pendingQuestions: (workspace.pendingQuestions || []).filter(question => !view.answeredQuestions?.has(question.id)),
    }, $("#run-workspace .workspace-tools"));
    restoreLaneFocus?.();
    $("#instruction-form")?.addEventListener("submit", sendInstruction);
    $("#reply-question")?.addEventListener("change", event => { view.replyToMessageId = event.target.value; });
    if ($("#instruction-text")) { $("#instruction-text").value = view.draft; $("#instruction-text").disabled = messagingBlocked; $("#instruction-text").addEventListener('input',()=>{
      view.draftRevision=(view.draftRevision || 0)+1;view.sendRequest=null;}); }
    bindTaskAttachments(dock, view, workspace, agents, messagingBlocked);
    dock.querySelectorAll('[data-recover-task-message]').forEach(button=>button.onclick=()=>{
      const entry=view.outbox.get(button.dataset.recoverTaskMessage);if(!entry || view.sending)return;
      if(view.draft && view.draft!==entry.content){toast($t("输入框已有新草稿，请先保存或清空，再恢复这条消息。"),true);return;}
      if(view.attachments.some(item=>!entry.attachments.includes(item))){toast($t("输入框已有新附件，请先保存或移除，再恢复这条消息。"),true);return;}
      view.draft=entry.content;view.draftRevision=(view.draftRevision || 0)+1;view.replyToMessageId=entry.replyToMessageId || '';
      entry.draft=view.draft;entry.draftRevision=view.draftRevision;
      entry.attachments.forEach(item=>{if(!item.previewURL && imageAttachment(item.file.name))item.previewURL=URL.createObjectURL(item.file);});
      view.attachments=[...entry.attachments];view.sendRequest={id:entry.id,signature:entry.signature};
      renderCollaboration(workspace,agents);$('#instruction-text')?.focus({preventScroll:true});
    });
    // Sending also renders this panel directly, outside renderWorkspace. Restore
    // reading state here so every replacement of the list follows the same rule.
    if (listFocused) messageList?.focus({ preventScroll:true });
    const readingRevision=view.collaborationReadingRevision || 0;
    const readingIntent=()=>{view.collaborationReadingRevision=(view.collaborationReadingRevision || 0)+1;view.jumpLatest=false;};
    if (messageList && !previousList) {
      for(const type of ['wheel','touchmove','pointerdown'])messageList?.addEventListener(type,readingIntent,{passive:true});
      messageList?.addEventListener('keydown',event=>{if(['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(event.key))readingIntent();});
    }
    const restoreReading = () => {
      if (!messageList?.isConnected || !messageList.clientHeight || (view.collaborationReadingRevision || 0)!==readingRevision) return;
      if (prepending) {
        const anchor = [...messageList.querySelectorAll('[data-collaboration-record]')].find(row => row.dataset.collaborationRecord === prepending.anchorId);
        messageList.scrollTop = anchor ? messageList.scrollTop + anchor.getBoundingClientRect().top - messageList.getBoundingClientRect().top - prepending.offset : prepending.top + messageList
          .scrollHeight - prepending.height;
      } else messageList.scrollTop = !reading || reading.following ? messageList.scrollHeight : reading.top;
    };
    restoreReading();
    requestAnimationFrame(restoreReading);
    if (messageList) onHistoryStart(messageList, view.collaborationHasMore && !view.collaborationError ? view.collaborationBefore : null, () => {
      readingIntent();
      return loadCollaboration(run.id, { older:true });
    });
    const input = dock.querySelector('#instruction-text');
    if (input && draftReading) {
      if (draftReading.focused && !input.disabled) input.focus({ preventScroll: true });
      input.setSelectionRange(...draftReading.selection);
      input.scrollTop = draftReading.top;
      if (openList && draftReading.focused && !input.disabled) showTaskMentions(input, selectedId);
    }
  }

  /* ---------- 任务空间数据与动作 ---------- */
  /** Load collaboration history while preserving the reader's current window. */
  async function loadCollaboration(runId=state.selectedRunId,{older=false,latest=false,render:paint=true}={}) {
    if(!runId || state.currentView!=='workspace' || state.selectedRunId!==runId)return;
    const view=workspaceView(runId);
    if(latest){view.collaborationRequest=(view.collaborationRequest||0)+1;view.collaborationPending=null;view.collaborationRefreshQueued=false;view.collaborationBrowsing=false;
      view.collaborationPrependReading=null;view.collaborationRetryOlder=false;}
    if(older && (!view.collaborationHasMore || !view.collaborationBefore))return;
    if(view.collaborationPending && (!older || view.collaborationLoadingOlder)){if(!older)view.collaborationRefreshQueued=true;return view.collaborationPending;}
    const query=new URLSearchParams({limit:'30',human:'false'});
    if(older&&view.collaborationBefore)query.set('before',view.collaborationBefore);
    const token=(view.collaborationRequest||0)+1;view.collaborationRequest=token;
    view.collaborationLoading=true;view.collaborationLoadingOlder=older;if(!view.collaborationRetryOlder)view.collaborationError=null;
    const current=()=>state.currentView==='workspace' && state.selectedRunId===runId && token===view.collaborationRequest;
    const background = !older && !latest && view.collaborationLoaded && !view.collaborationError;
    let unchanged = false;
    const pending=(async()=>{
      try {
        const result=await api(`/api/runs/${runId}/collaboration?${query}`);
        if(!current())return;
        // Reconnect the newest page to the retained window before publishing it.
        // A burst or a foreground resume can span more than one page.
        const retained = view.collaborationItems || [];
        const append = !older && !latest && retained.length > 0;
        let incoming = result.items;
        if (append) {
          const known = new Set(retained.map(item => item.id));
          const pages = [incoming], cursors = new Set();
          let page = result;
          while (page.hasMore && !page.items.some(item => known.has(item.id))) {
            if (!page.nextBefore || cursors.has(page.nextBefore)) throw new Error($t("分页游标无效"));
            cursors.add(page.nextBefore);
            query.set('before', page.nextBefore);
            page = await api(`/api/runs/${runId}/collaboration?${query}`);
            if (!current()) return;
            pages.push(page.items);
          }
          incoming = pages.reverse().flat();
        }
        for (const item of incoming) {
          if (item.senderType === "human" && item.interactionKind === "answer" && item.replyToMessageId) {
            (view.answeredQuestions ||= new Set()).add(item.replyToMessageId);
          }
        }
        if(older){
          const list=$('#collaboration-panel .human-message-list');
          if(list?.clientHeight){
            const bounds=list.getBoundingClientRect(),anchor=[...list.querySelectorAll('[data-collaboration-record]')].find(row=>{const rect=row.getBoundingClientRect();
              return rect.bottom>bounds.top && rect.top<bounds.bottom;});
            view.collaborationPrependReading={top:list.scrollTop,height:list.scrollHeight,anchorId:anchor?.dataset.collaborationRecord,offset:anchor
              ? anchor.getBoundingClientRect().top-bounds.top : 0};
          }
          view.collaborationItems=[...new Map([...result.items,...(view.collaborationItems || [])].map(item=>[item.id,item])).values()];
        } else if (append) {
          const merged = new Map(retained.map(item => [item.id, item]));
          unchanged = background;
          for (const item of incoming) {
            const old = merged.get(item.id);
            if (old && JSON.stringify(old) === JSON.stringify(item)) continue;
            unchanged = false;
            merged.set(item.id, item);
          }
          if (!unchanged) view.collaborationItems = [...merged.values()];
        } else view.collaborationItems = incoming;
        view.collaborationLoaded=true;
        if (!append || !view.collaborationRetryOlder) {
          view.collaborationError=null;
          view.collaborationRetryOlder=false;
        }
        if (!append) {
          view.collaborationHasMore=result.hasMore;view.collaborationBefore=result.nextBefore;view.collaborationBrowsing=older;
        }
      } catch(error) {unchanged=false;if(current() && (older || !view.collaborationRetryOlder)){view.collaborationError=error.message;view.collaborationRetryOlder=older;}}
      finally {
        if(token===view.collaborationRequest){
          view.collaborationLoading=false;view.collaborationPending=null;
          if (current() && paint && view.tab === "collaboration" && view.collabView !== "lanes") {
            if (unchanged) $("#collaboration-panel .human-message-list")?.setAttribute("aria-busy", "false");
            else renderWorkspace();
          }
          if(view.collaborationRefreshQueued){view.collaborationRefreshQueued=false;if(current() && view.tab==='collaboration')void loadCollaboration(runId);}
        }
      }
    })();
    view.collaborationPending=pending;
    if (paint && !background) renderWorkspace();
    else if (paint) $("#collaboration-panel .human-message-list")?.setAttribute("aria-busy", "true");
    return pending;
  }

  return { confirmTaskOutgoing, detailsTab, handleLaneAction, renderCollaboration, loadCollaboration };
}
