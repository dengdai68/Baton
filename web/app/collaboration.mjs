import { mentionMarkdown, messageMentions } from '../../client/contracts/addresses.mjs';
import { skeleton, identityColor, safeUrl, html, setHtml } from "../html.mjs";
// Collaboration records, swimlanes, attachments, drafts and history paging.
import { requestId as newRequestId } from "../workspace/request-id.mjs";
import { ByteCache } from "/client/byte-cache.mjs";
import { $t, $tm } from "/client/i18n.mjs";
import { onHistoryStart } from "../console-stream.mjs";
import { createFloatingList, closeFloatingList } from "../floating-list.mjs";
import { paintMentions, composerCaretRect, MENTION_LIST_WIDTH, revealMention, communicationDayLabel, imageAttachment, bindImagePaste, attachmentControls, draftAttachments, messageAttachments, outgoingMessageFeedback, outgoingAttachmentMarkup, attachmentImageError, openAttachmentImage,
  downloadAttachment, bindMessageFileReferences, plainMentions, memberMentionMarkup } from "../communication.js";
import { mentionables, workspaceAgents, collaborationRecords, clarificationConversationRecords, formatExactTime as exactTime, formatMessageTime, partyName } from "/client/console-projections.mjs";
import { rememberCollaboration, state, session, workspaceView, pendingHumanQuestions } from "./state.mjs";
import { failedRunRecovery, laneRecovery } from "./recovery.mjs";
import { $, toast, roleColor, initialsOf } from "./components.mjs";
import { api } from "./api.mjs";
import { openModal } from "./dialogs.mjs";
import { markdownReady, ensureMarkdownVendors, markdownContent } from "./console-content.mjs";
import { showSnapshotMedia } from "./files.mjs";

export { taskAttachmentInputs, addTaskFiles, releaseTaskFile };

/** Resolve a current employee by Run/source ID without merging same-name identities. */
export function currentAgentOf(run, agents, party) {
  return (party?.type === 'agent' && party.id
    ? run.participants?.find(agent => agent.id === party.id || agent.sourceAgentId === party.id) || agents.find(agent => agent.id === party.id) : null) || null;
}

const taskAttachmentInputs = html`<input type="file" multiple data-task-file hidden><input type="file" multiple
  accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp" data-task-image-file hidden>`;

function addTaskFiles(attachments, files) {
  for (const file of files) {
    if (attachments.length >= 10) { toast($t("每条消息最多 10 个附件"), true); break; }
    if (file.size > 20*1024*1024) { toast($t("「{0}」超过单文件 20 MiB 上限", [file.name]), true); continue; }
    attachments.push({id:newRequestId(),file,uploaded:null,previewURL:imageAttachment(file.name) ? URL.createObjectURL(file) : null});
  }
}

function releaseTaskFile(item) {
  if (item?.previewURL) { URL.revokeObjectURL(item.previewURL); item.previewURL = null; }
}

export async function uploadTaskAttachments(runId, attachments) {
  const base = runId ? `/api/runs/${encodeURIComponent(runId)}` : '/api/tasks';
  for (const item of attachments) if (!item.uploaded) {
    const result = await api(`${base}/attachments?name=${encodeURIComponent(item.file.name)}`, {
      method:'POST', headers:{'Content-Type':'application/octet-stream'}, body:item.file,
    });
    item.uploaded = result.attachment;
  }
  return attachments.map(item => item.uploaded.id);
}

function clarificationDraft(view, questionId) {
  view.clarificationDrafts ||= new Map();
  if (!view.clarificationDrafts.has(questionId)) view.clarificationDrafts.set(questionId, {
    content:'', selectedIndices:[], attachments:[], sending:false, error:'', request:null,
  });
  return view.clarificationDrafts.get(questionId);
}

export function finishClarification(view, questionId) {
  (view.answeredQuestions ||= new Set()).add(questionId);
  const draft = view.clarificationDrafts?.get(questionId);
  draft?.attachments.forEach(releaseTaskFile);
  view.clarificationDrafts?.delete(questionId);
}

export function clarificationMetadata(clarification) {
  return html`${clarification.reason ? html`<p class="clarification-reason">${clarification.reason}</p>` : ''}`;
}

export function clarificationBatchForm(questions, disabled = false, renderContent = content => html`<p>${content}</p>`) {
  const batchId = questions.map(question => question.id).join(':');
  const parent = questions[0];
  if (parent.clarification?.questions) questions = parent.clarification.questions.map(({question,...clarification},i) => ({
    id:i ? parent.id + ':' + i : parent.id, content:question, clarification,
  }));
  return html`<form class="clarification-form" data-clarification-batch="${batchId}">
    <div class="clarification-form-heading"><strong>${questions.length > 1 ? $t("需要你回答 · 共 {0} 题", [questions.length]) : $t("需要你回答")}</strong></div>
    <div class="clarification-batch-list">${questions.map((question, index) => {
      const clarification = question.clarification || {reason:'', options:[], multiSelect:false};
      return html`<section class="clarification-question" data-clarification-question="${question.id}">
        <div class="clarification-question-heading"><span>${index + 1}.</span><div class="clarification-question-content">${renderContent(question.content)}</div>${
          question.sequence ? html`<small>#${question.sequence}</small>` : ''}</div>
        ${clarificationMetadata(clarification)}
        ${clarification.options.length ? html`<fieldset class="clarification-options" ${disabled ? 'disabled' : ''}>
          <legend class="sr-only">${clarification.multiSelect ? $t("可选择多项") : $t("可选择一项")}</legend>
          ${clarification.options.map((option, optionIndex) => html`<label class="clarification-option"><input name="option-${question.id}" data-clarification-option type="${
            clarification.multiSelect ? 'checkbox' : 'radio'}" value="${optionIndex}"><span><strong>${option.label}</strong>${
            option.description ? html`<small>${option.description}</small>` : ''}</span></label>`)}
        </fieldset>` : ''}
        ${clarification.allowInput === false ? '' : html`<div class="message-composer-input"><div class="communication-draft-attachments" data-clarification-attachments></div><input type="text" name="content" aria-label="${$t("答复第 {0} 题", [index + 1])}" placeholder="${
          clarification.options.length ? $t("可自填答复或补充说明…") : $t("输入答复…")}" ${disabled ? 'disabled' : ''}></div>${taskAttachmentInputs}`}
        <p role="alert" data-clarification-error hidden></p>
      </section>`;
    })}</div>
    <div class="clarification-batch-actions"><span class="field-hint">${questions.length > 1 ? $t("全部回答后一次提交 · 对任务成员可见") : $t("答复对本任务成员可见")}</span><button
      class="clarification-submit" type="submit" disabled><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.3333 4L6 11.3333L2.6667 8" fill="none" stroke="currentColor" stroke-width="1.3333" stroke-linecap="round" stroke-linejoin="round"/></svg>${questions.length > 1 ? $t("提交全部答复") : $t("提交答复")}</button></div>
  </form>`;
}

export function clarificationForm(questionId, clarification, disabled = false) {
  return clarificationBatchForm([{id:questionId,content:'',clarification}], disabled);
}

export function bindClarificationForm(form, runId, onSaved, { disabled = false } = {}) {
  const view = workspaceView(runId);
  const sections = form.matches('[data-clarification-question]') ? [form] : [...form.querySelectorAll('[data-clarification-question]')];
  const submit = form.querySelector('[type=submit]');
  if (typeof ResizeObserver !== 'undefined') {
    const layout = fieldset => {
      fieldset.classList.remove('stacked');
      const options = fieldset.querySelectorAll('label');
      if (options.length > 1 && options[0].offsetTop !== options[options.length - 1].offsetTop) fieldset.classList.add('stacked');
    };
    const observer = new ResizeObserver(entries => entries.forEach(entry => layout(entry.target)));
    const fields = form.querySelectorAll('.clarification-options');
    fields.forEach(field => observer.observe(field));
    document.fonts.ready.then(() => fields.forEach(layout));
  }
  const states = sections.map(section => {
    const questionId = section.dataset.clarificationQuestion, draft = clarificationDraft(view, questionId);
    return {section, questionId, draft,
      input:section.elements?.content || section.querySelector('[name=content]'), options:[...section.querySelectorAll('[data-clarification-option]')],
      clear:section.querySelector('[data-clarification-clear]'), fieldset:section.querySelector('fieldset'),
      error:section.querySelector('[data-clarification-error]'), attachments:section.querySelector('[data-clarification-attachments]'),
      fileButton:section.querySelector('[data-task-attach]'), imageButton:section.querySelector('[data-task-attach-image]'),
      filePicker:section.querySelector('[data-task-file]'), imagePicker:section.querySelector('[data-task-image-file]')};
  });
  const sending = () => states.some(state => state.draft.sending);
  const unavailable = state => disabled || sending() || view.answeredQuestions?.has(state.questionId);
  const hasAnswer = state => Boolean(state.draft.content.trim() || state.draft.selectedIndices.length || state.draft.attachments.length);
  const sync = ({files = false} = {}) => {
    for (const state of states) {
      const {section,draft,input,options,fieldset,clear,error,attachments,fileButton,imageButton} = state, locked = unavailable(state);
      if (fieldset) fieldset.disabled = locked;
      if (input) {
        input.disabled = disabled || Boolean(view.answeredQuestions?.has(state.questionId));
        input.readOnly = sending();
      }
      if (fileButton) fileButton.disabled = locked;
      if (imageButton) imageButton.disabled = locked;
      if (clear) clear.hidden = !draft.selectedIndices.length;
      for (const control of options) control.checked = draft.selectedIndices.includes(Number(control.value));
      section.setAttribute('aria-busy', String(Boolean(draft.sending)));
      error.hidden = !draft.error;
      error.textContent = draft.error;
      if (files && attachments) setHtml(attachments, html`${draftAttachments(draft.attachments, 'task', locked)}`);
    }
    const active = states.filter(state => !view.answeredQuestions?.has(state.questionId));
    submit.disabled = disabled || sending() || !active.length || active.some(state => !hasAnswer(state));
    form.setAttribute('aria-busy', String(sending()));
  };
  for (const state of states) {
    const {section,draft,input,options,clear,fileButton,imageButton,filePicker,imagePicker} = state;
    // If a refresh replaces the form during a POST, settle the newest controls.
    draft.boundForm = new WeakRef(section);
    section.syncClarification = sync;
    if (input) {
      input.value = draft.content;
      input.oninput = () => {
        draft.content = input.value;
        if (draft.content.trim()) draft.selectedIndices = [];
        sync();
      };
    }
    for (const option of options) option.onchange = () => {
      draft.selectedIndices = options.filter(control => control.checked).map(control => Number(control.value));
      if (input && draft.selectedIndices.length) input.value = draft.content = '';
      sync();
    };
    if (!input) continue;
    if (clear) clear.onclick = () => { draft.selectedIndices = []; sync(); options[0]?.focus(); };
    const addFiles = files => { if (!unavailable(state)) { addTaskFiles(draft.attachments, files); sync({files:true}); } };
    if (fileButton) fileButton.onclick = () => filePicker.click();
    if (imageButton) imageButton.onclick = () => imagePicker.click();
    if (filePicker) filePicker.onchange = event => { addFiles(event.currentTarget.files); event.currentTarget.value = ''; };
    if (imagePicker) imagePicker.onchange = event => { addFiles(event.currentTarget.files); event.currentTarget.value = ''; };
    bindImagePaste(input, addFiles);
    section.onclick = event => {
      const image = event.target.closest('[data-chat-image]');
      if (image) { event.stopPropagation(); openAttachmentImage(image); return; }
      const remove = event.target.closest('[data-remove-task-attachment]');
      if (!remove || unavailable(state)) return;
      event.stopPropagation();
      releaseTaskFile(draft.attachments.find(item => item.id === remove.dataset.removeTaskAttachment));
      draft.attachments = draft.attachments.filter(item => item.id !== remove.dataset.removeTaskAttachment);
      sync({files:true}); input.focus({preventScroll:true});
    };
  }
  form.addEventListener('error', attachmentImageError, true);
  form.syncClarification = sync;
  sync({files:true});
  form.onsubmit = async event => {
    event.preventDefault();
    const active = states.filter(state => !view.answeredQuestions?.has(state.questionId));
    if (disabled || sending() || !active.length || active.some(state => !hasAnswer(state))) return;
    const {draft,questionId} = active[0];
    const signature = JSON.stringify(active.map(({draft}) => [draft.content.trim(),draft.selectedIndices,draft.attachments.map(item => item.id)]));
    if (draft.request?.signature !== signature) draft.request = {id:newRequestId(),signature};
    for (const state of active) { state.draft.sending = true; state.draft.error = ''; }
    sync({files:true});
    const results = [];
    try {
      const attachmentIds = [], answers = [];
      for (const {draft} of active) {
        const ids = await uploadTaskAttachments(runId, draft.attachments);
        answers.push({content:draft.content.trim(), ...(draft.selectedIndices.length && {selectedIndices:[...draft.selectedIndices]}),
          ...(active.length > 1 && ids.length && {attachmentIndices:ids.map((_,i)=>attachmentIds.length+i)})});
        attachmentIds.push(...ids);
      }
      const result = await api(`/api/runs/${encodeURIComponent(runId)}/messages`, {method:'POST',body:JSON.stringify({
        replyToMessageId:questionId, ...(answers.length === 1 ? answers[0] : {answers}), attachmentIds, clientRequestId:draft.request.id,
      })});
      results.push({questionId,result});
      for (const state of active) finishClarification(view,state.questionId);
    } catch (error) {
      if (!view.answeredQuestions?.has(questionId)) draft.error = error.message;
    }
    for (const state of active) state.draft.sending = false;
    const latest = new Set(states.map(state => state.draft.boundForm.deref()?.syncClarification || sync));
    for (const synchronize of latest) synchronize({files:true});
    if (results.length) {
      toast($t("答复已保存"));
      onSaved({results,error:null});
    }
  };
}

export function showTaskMentions(input, selectedId) {
  const list = $("#mention-list");
  if (!list || !state.workspace) return;
  const items = mentionables(workspaceAgents(state.workspace, state.agents));
  if (!items.length || input.value[input.selectionStart-1] !== "@" || input.selectionStart !== input.selectionEnd) return closeFloatingList(list);
  list.dataset.caret = String(input.selectionStart);
  const active = Math.max(0, items.findIndex(item => item.id === selectedId));
  setHtml(list, html`${items.map((item, index) => html`
  <button type="button" class="mention-item" aria-selected="${String(index === active)}" data-mention-id="${item.id}" data-mention-insert="${item.name}" title="${
    item.description ? `${item.name} · ${item.description}` : item.name}">
    <span class="check-avatar color-${identityColor(item.color)}">${item.name.slice(0, 1)}</span>
    <span class="mention-name">${item.name}</span>${item.description ? html`<small>${item.description}</small>` : ""}
  </button>`)}`);
  list.classList.add("show");
  createFloatingList(input,list,{width:MENTION_LIST_WIDTH,anchorRect:composerCaretRect,onClose:()=>list.classList.remove('show')}).open();
  if (active === 0) list.scrollTop = 0;
  else revealMention(list.querySelector('[aria-selected="true"]'));
}

/** Wire collaboration records, swimlanes, attachments, drafts and history paging. */
export function createCollaboration({ lanes, renderWorkspace, loadWorkspace, openCollaborationTurn, sendInstruction, openCompletionModal, retryFailedWorkspace, retryFailedOrchestration }) {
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
      body = memberMentionMarkup(html`<div class="communication-markdown collaboration-markdown">${markdownContent(mentionMarkdown(content), run.task.workspacePath || null, run.id)}</div>`, mentions);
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
        addTaskFiles(view.attachments, files);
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
    if(view.draft===entry.draft && (view.draftRevision || 0)===entry.draftRevision){view.draft='';view.mentions=[];}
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
    if (action === 'reply' && !pendingHumanQuestions(state.workspace, view).some(question => question.id === row.messageId)) {
      return toast($t("此问题已不再等待答复。"), true);
    }
    if (action === 'record' || action === 'reply') {
      view.collabView = 'records'; view.jumpLatest = false; renderWorkspace();
      const active = () => state.currentView==='workspace' && state.selectedRunId===runId && view.tab==='collaboration' && view.collabView==='records';
      if (!view.collaborationLoaded || view.collaborationPending) await loadCollaboration(runId);
      while (active() && !view.collaborationItems?.some(item=>item.id===row.messageId) && view.collaborationHasMore) {
        const cursor=view.collaborationBefore;
        await loadCollaboration(runId,{older:true});
        if (view.collaborationBefore===cursor) break;
      }
      if (!active()) return;
      const questionSection = document.querySelector(`[data-clarification-question="${CSS.escape(row.messageId)}"],[data-clarification-static-question="${CSS.escape(row.messageId)}"],[data-clarification-answer="${CSS.escape(row.messageId)}"]`);
      const found = questionSection?.closest('[data-collaboration-record]') || document.querySelector(`[data-collaboration-record="${CSS.escape(row.messageId)}"]`);
      if (!found) return toast(view.collaborationError || $t("找不到这条协作记录"),true);
      requestAnimationFrame(()=>{
        if (!found.isConnected) return;
        found.tabIndex=-1;
        (action === 'reply' && questionSection?.querySelector('[name=content]') || action === 'reply' && questionSection?.querySelector('[data-clarification-option]') || found).focus({preventScroll:true});
        found.scrollIntoView({block:'center'});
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
      const batchKey = item.clarificationBatch ? JSON.stringify(item.clarificationBatch.map(question => [question.id,question.clarification || null])) : '';
      if (!entry || entry.item !== item || entry.divider !== divider || previous.context !== context || item.outgoing) {
        setHtml(template, renderRow(item, divider));
        const article = template.content.lastElementChild;
        bindMessageFileReferences(article, scope);
        const form = entry?.article.querySelector('[data-clarification-batch]');
        const replacement = form && article.querySelector('[data-clarification-batch]');
        if (replacement && entry.context === context && entry.batchKey === batchKey) {
          // Keep live controls through a status-only record replacement.
          const focused = document.activeElement;
          replacement.replaceWith(form);
          if (form.contains(focused)) article.clarificationFocus = focused;
        }
        entry = { item, divider, article, context, batchKey, nodes: [...template.content.children] };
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
      entry.article.clarificationFocus?.focus({preventScroll:true});
      delete entry.article.clarificationFocus;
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
    else if (!readingCaptured && previousList) rememberCollaboration(view,previousList);
    const reading = view.jumpLatest ? null : view.collaborationScroll;
    const prepending = view.collaborationPrependReading;
    view.collaborationPrependReading = null;
    view.disclosures ||= {};
    view.attachments ||= [];
    view.outbox ||= new Map();
    const records = [...(view.collaborationItems || [])];
    const savedById=new Map(records.map(item=>[item.id,item])), savedByRequest=new Map(records.filter(item=>item.clientRequestId).map(item=>[item.clientRequestId,item]));
    for(const [id,entry] of view.outbox){
      const saved=savedByRequest.get(id) || savedById.get(entry.message?.id || entry.record?.id);
      if(saved){confirmTaskOutgoing(view,entry,{record:saved});view.outbox.delete(id);continue;}
      if(entry.message)records.push(...collaborationRecords({run,messages:[entry.message]}, {includeCreation:false}));
      else if(entry.record)records.push(entry.record);
      else records.push({id:entry.id,timestamp:entry.createdAt,senderType:'human',from:$t("你"),to:entry.recipientName,title:entry.replyToMessageId?$t("回复"):$t("消息"),content:entry.content,tone:'info',
        statusCode:'local',outgoing:entry});
    }
    const pendingQuestions = pendingHumanQuestions(workspace, view);
    const questions = pendingQuestions.filter(question => !question.clarification);
    const pendingIds = new Set(pendingQuestions.map(question => question.id));
    if (pendingIds.has(view.replyToMessageId)) view.replyToMessageId = undefined;
    const awaitingReply = !view.answeredQuestions?.has(view.replyToMessageId) && [...view.outbox.values()].find(
      entry => entry.status !== "confirmed" && entry.replyToMessageId === view.replyToMessageId);
    if (view.replyToMessageId === undefined || (view.replyToMessageId && !questions.some(item => item.id === view.replyToMessageId) && !awaitingReply)) view.replyToMessageId = questions[0]?.id || "";
    const replyQuestion=questions.find(item=>item.id===view.replyToMessageId) || awaitingReply?.replyQuestion;
    const replySender = currentAgentOf(run,agents,replyQuestion?.sender);
    records.sort((a,b)=>Number(b.interactionKind === 'task_created') - Number(a.interactionKind === 'task_created') || Date.parse(a.timestamp)-Date.parse(b.timestamp));
    const messagingBlocked = Boolean(run.task.archivedAt || run.status === "failed");
    const composerBlocked = messagingBlocked || pendingQuestions.length > 0;
    const batches = new Map();
    for (const question of pendingQuestions) {
      const key = question.traceId || question.id;
      if (!batches.has(key)) batches.set(key, []);
      batches.get(key).push(question);
    }
    const insertedBatches = new Set(), visibleRecords = [];
    for (const item of clarificationConversationRecords(records)) {
      const key = item.clarificationBatchId || item.traceId || item.id, batch = item.interactionKind === 'question' && batches.get(key);
      if (batch) {
        if (!insertedBatches.has(key)) visibleRecords.push({...item,id:`clarification-batch:${key}`,sequence:item.sequence || batch[0].sequence,
          content:'',attachments:[],canReply:true,statusCode:'waiting',tone:'warning',clarificationQuestions:undefined,clarificationBatch:batch});
        insertedBatches.add(key);
        continue;
      }
      if (pendingIds.has(item.id)) continue;
      visibleRecords.push(item.canReply && view.answeredQuestions?.has(item.id)
        ? {...item,canReply:false,status:"",statusCode:"answered",tone:"teal"} : item);
    }
    /** Frozen participant (or current employee) a record addresses, by saved ID, else by its saved name. */
    const recipientOf = item => {
      if (!item.to || item.recipientType === "human" || item.recipientType === "team") return null;
      const id = item.addressedRecipientId;
      return currentAgentOf(run,agents,{type:'agent',id}) || run.participants?.find(agent => agent.type !== "human" && agent.name === item.to) || (run.manager?.name === item.to ? run.manager : null);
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
    const body = (content, key, mentions) => html`<div class="collaboration-body" data-collaboration-body="${key}">
      <div class="collaboration-body-content">${collaborationMessageMarkup(content, mentions)}</div></div>`;
    const staticQuestions = questions => html`<ol class="clarification-static-list">${questions.map((question,index) => html`<li data-clarification-static-question="${question.id}">
      <span>${index + 1}.</span><div>${collaborationMessageMarkup(question.content, agents.map(agent => agent.name))}${question.clarification?.reason
        ? html`<p class="clarification-reason">${question.clarification.reason}</p>` : ''}${messageAttachments(question.attachments || [], run.id, "runs")}</div>
    </li>`)}</ol>`;
    const staticAnswers = answers => html`<ol class="clarification-answer-list">${answers.map((answer,index) => html`<li data-clarification-answer="${answer.id}">
      ${answer.question ? html`<p class="clarification-answer-question">${index + 1}. ${answer.question}</p>` : html`<span>${index + 1}.</span>`}
      <div>${collaborationMessageMarkup(answer.content, agents.map(agent => agent.name))}${messageAttachments(answer.attachments || [], run.id, "runs")}</div>
    </li>`)}</ol>`;
    const renderRow = (item, startsDay) => {
      // Sender identity is saved with the Message. Frozen participants also
      // cover historical members missing from the compact latest Trace page.
      const sender = currentAgentOf(run,agents,{type:item.senderType,id:item.senderId}) || { name: item.from };
      const divider = startsDay ? html`<div class="communication-day-divider"><time datetime="${item.timestamp}">${
        communicationDayLabel(item.timestamp)}</time></div>` : "";
      const clarification = item.clarification;
      const clarificationBatch = item.clarificationBatch;
      return html`${divider}<article class="collaboration-row ${item.senderType === "human" ? "from-human" : ""} ${item.canReply ? "needs-answer" : ""}" data-collaboration-record="${item.id}"${
        item.outgoing ? html` data-outgoing-state="${item.outgoing.status}"` : ''} data-tone="${item.tone}" data-sender-color="${sender.color
        || 'system'}" data-record-status="${item.statusCode}">
    ${item.senderType === "human" ? "" : html`<span class="agent-card-avatar collaboration-avatar ${roleColor(sender)}" aria-hidden="true">${initialsOf(
      sender)}</span>`}<div class="collaboration-message-main">
    <header><strong>${partyName(item.senderType, item.from)}</strong>${item.sequence ? html`<small>#${item.sequence}</small>` : ''}<span class="collaboration-kind">${$tm(item.title)}</span>${item.to ? html`<span class="collaboration-arrow" aria-label="${
      $t("交给")}">→</span>${recipientMarkup(item)}` : ""}<time datetime="${item.timestamp}" title="${exactTime(item.timestamp)}">${formatMessageTime(item.timestamp)}</time>${consoleLinks(item)}${item.status && !item.replyProgress ?
      html`<span class="collaboration-status">${$tm(item.status)}</span>` : ""}</header>
    <div class="collaboration-content">
      ${item.clarificationQuestions ? staticQuestions(item.clarificationQuestions) : item.clarificationAnswers ? staticAnswers(item.clarificationAnswers)
        : clarificationBatch ? '' : body(item.content, item.id, messageMentions(item.content,agents))}${item.outgoing
        ? outgoingAttachmentMarkup(item.outgoing) : clarificationBatch || item.clarificationQuestions || item.clarificationAnswers ? '' : messageAttachments(item.attachments || [], run.id, "runs")}
      ${item.reason ? html`<p>${$tm(item.reason)}</p>` : ""}
      ${clarification && !clarificationBatch && !item.clarificationQuestions && !item.canReply ? clarificationMetadata(clarification) : ''}
      ${item.replyToSequence ? html`<span class="field-hint clarification-reply-reference">${$t("回复 #{0}", [item.replyToSequence])}</span>` : ''}
      ${clarificationBatch ? clarificationBatchForm(clarificationBatch, messagingBlocked, content => collaborationMessageMarkup(content, agents.map(agent => agent.name)))
        : item.canReply ? clarification ? clarificationBatchForm([{id:item.id,content:item.content,sequence:item.sequence,clarification}], messagingBlocked, content => collaborationMessageMarkup(content, agents.map(agent => agent.name)))
        : html`<button class="small-button primary" data-answer-message="${item.replyId}">${$t("回复此问题")}</button>` : ''}
      ${item.addressedRecipients?.length ? item.deliveries.filter(d=>!d.executionTraceId).map(d => html`<span class="collaboration-status">${d.recipientName} · ${$tm(d.currentStatus)}</span>`) : ''}
    </div>${outgoingMessageFeedback(item.outgoing,'task')}</div></article>`;
    };
    const notices = html`
      ${view.collaborationLoading && view.collaborationLoadingOlder ? html`<div class="collaboration-history-loading" role="status"><span>${$t("正在加载更早记录…")}</span></div>` : ''}
      ${view.collaborationError ? html`<div class="collaboration-read-error" role="alert">${view.collaborationError}<button type="button" class="text-action" data-retry-collaboration ${
        view.collaborationLoading ? 'disabled' : ''}>${$t("重试")}</button></div>` : ''}
      ${records.length || view.collaborationError ? '' : !view.collaborationItems
          ? skeleton($t("正在读取协作记录…")) : html`<div class="human-empty"><strong>${$t("暂无协作消息")}</strong><p>${$t("角色之间的沟通会按时间出现在这里；执行细节请查看控制台。")}</p></div>`}
`;
    const composer = html`
    <form class="instruction-form" id="instruction-form">
      <input type="hidden" name="replyToMessageId" value="${view.replyToMessageId || ''}">
      <label class="sr-only" for="instruction-text">${$t("消息内容")}</label><div class="message-composer-card">
      ${view.replyToMessageId && awaitingReply?.status !== "sending" ? html`<div class="reply-context"><span title="${replyQuestion?.content || ''}">${$t("回复")} <strong>${partyName(replyQuestion?.sender.type,replySender?.name || replyQuestion?.sender.name) || ''}</strong>：${
        replyQuestion?.content || ''}</span><button type="button" class="text-action" data-clear-reply aria-label="${$t("取消当前回复")}">×</button></div>` : ''}
      <div class="mention-wrap"><div class="message-composer-input"><div class="communication-draft-attachments" data-task-attachments>${draftAttachments(view.attachments, "task",
        view.sending || composerBlocked)}</div><div class="mention-editor"><div aria-hidden="true" class="mention-layer"></div><textarea id="instruction-text" name="content" rows="2" placeholder="${pendingQuestions.length ? $t("请先回答上方待答问题…") : $t("输入消息…")}" ${
        composerBlocked ? 'disabled' : ''}></textarea></div></div><div class="mention-list"
        id="mention-list"></div></div>
      ${taskAttachmentInputs}
      <div class="communication-composer-actions">${attachmentControls("task", composerBlocked || view.sending)}<button type="button" class="composer-icon-button" data-task-mention aria-label="${
        $t("提及成员")}" title="${$t("提及成员")}" ${composerBlocked || view.sending ? "disabled" : ""}>@</button><span class="composer-hint">${pendingQuestions.length ? $t("回答全部待答问题后可继续协作") : $t("Enter 发送 · Shift + Enter 换行")}</span><button
        class="primary-button" type="submit" data-send-instruction ${composerBlocked || view.sending ? 'disabled' : ''}><svg width="14" height="14" viewBox="0 0 24 24" fill="none"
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
        markdownReady(), session.presentationPreferences?.showRecordConsole, agents.map(identity), run.participants?.map(identity), messagingBlocked]);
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
    if ($("#instruction-text")) { $("#instruction-text").value = view.draft; paintMentions($("#instruction-text"),view.mentions); $("#instruction-text").disabled = composerBlocked; $("#instruction-text").addEventListener('input',()=>{
      view.draftRevision=(view.draftRevision || 0)+1;view.sendRequest=null;}); }
    bindTaskAttachments(dock, view, workspace, agents, composerBlocked);
    messageList?.querySelectorAll?.('[data-clarification-batch]').forEach(form => {
      if (form.onsubmit) return;
      bindClarificationForm(form, run.id, ({results}) => {
        for (const {questionId,result} of results) {
          if (result.message && !view.collaborationItems?.some(item => item.id === result.message.id)) {
            // Compact workspaces keep pending questions separate from messages.
            const question = pendingQuestions.find(item => item.id === questionId)
              || workspace.messages?.find(item => item.id === questionId);
            const messages = question ? [question,result.message] : [result.message];
            const record = collaborationRecords({...workspace,run,messages}, {includeCreation:false}).find(item => item.id === result.message.id);
            if (record) view.outbox.set(result.message.id, {record,status:'confirmed',settled:true});
          }
        }
        if (state.currentView === 'workspace' && state.workspace?.run.id === run.id && view.tab === 'collaboration') {
          renderCollaboration(state.workspace, workspaceAgents(state.workspace, state.agents));
          void loadCollaboration(run.id);
          void loadWorkspace(run.id,{quiet:true}).catch(error=>toast($t("答复已保存，任务状态刷新失败：{0}",[error.message]),true));
        }
      }, {disabled:messagingBlocked});
    });
    dock.querySelectorAll('[data-recover-task-message]').forEach(button=>button.onclick=()=>{
      const entry=view.outbox.get(button.dataset.recoverTaskMessage);if(!entry || view.sending)return;
      if(view.draft && view.draft!==entry.content){toast($t("输入框已有新草稿，请先保存或清空，再恢复这条消息。"),true);return;}
      if(view.attachments.some(item=>!entry.attachments.includes(item))){toast($t("输入框已有新附件，请先保存或移除，再恢复这条消息。"),true);return;}
      view.draft=entry.draft;view.mentions=entry.mentions || [];view.draftRevision=(view.draftRevision || 0)+1;view.replyToMessageId=entry.replyToMessageId || '';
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
            finishClarification(view, item.replyToMessageId);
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
