import { communications } from "../client/contracts/communications.mjs";
import { resolveAddresses } from "../client/contracts/addresses.mjs";
import { assertContract } from "./store/inputs.mjs";
import {openingUsage} from './runtime/usage.mjs';
import { nextProviderRetry, pendingProviderRetry, providerRetryMessage, providerRetriesExhausted } from './provider-retry.mjs';
import {nativeSessionId,runtimeDisplayName} from "../client/runtime-providers.mjs";
import { runtimeTraceMetadata } from '../client/baton-trace.mjs';
import { copyState } from "./state-journal.mjs";
import { randomUUID, createHash } from "node:crypto";
import {isAbsolute,resolve,basename} from "node:path";
import { communicationMessagePage, communicationVisibility } from "./history/index.mjs";

const copy = copyState;
const now = () => new Date().toISOString();
const id = (prefix) => prefix + "_" + randomUUID();

/**
 * One definition of "the same native conversation" for chats and task members:
 * Provider, executable and provider profile. Model, persona, effort and
 * extensions are reapplied per invocation and keep the native memory.
 */
// Compare the saved fingerprint using its original model, then refresh it on each turn.
export const runtimeConnectionKey = (runtime, model = runtime.model) => createHash('sha256').update(JSON.stringify([runtime.provider, runtime.executable || null, model || '', runtime.profile || ''])).digest('hex');
/**
 * A fresh native session that keeps the platform delivery watermarks has lost
 * the member's private working memory. The marker survives failed attempts and
 * clears at the first confirmed input receipt; the first cause is kept.
 */
export const sessionHandover = (reason, session, previousSessionId = null) => ({ reason, from: { provider: session.provider || null, model: session.model || '' }, previousSessionId, at: now() });

// Invoked only inside createStore. No IO, Provider calls or external domain writes.
export function communicationCommands(state, save, employeeSnapshot, journal, persistence, notify = () => {}) {
  for (const key of ["communicationConversations", "communicationMessages", "communicationDeliveries", "communicationEvents", "communicationAttachments"]) state[key] ||= [];
  let migratedReadState = false;
  for (const thread of state.communicationConversations) if (!Object.hasOwn(thread, "humanReadThroughMessageId")) {
    thread.humanReadThroughMessageId = journal.select("communicationMessages", "conversationId", thread.id).at(-1)?.id || null;
    migratedReadState = true;
  }
  if (migratedReadState) save();
  // Deleted group chats keep their facts as history but accept no operation.
  const conversation = (key) => {
    const item = journal.get("communicationConversations", key);
    if (!item) throw new Error("沟通会话不存在");
    if (item.status === "deleted") throw new Error("群聊已删除");
    return item;
  };
  const listed = thread => thread.status !== "deleted" && (thread.kind !== "agent" || journal.get("agents", thread.targetId)?.status !== "deleted");
  const delivery = (conversationId, key) => {
    conversation(conversationId);
    const item = journal.get("communicationDeliveries", key);
    if (!item || item.conversationId !== conversationId) throw new Error("沟通投递不存在");
    return item;
  };
  const rosterIds = thread => {
    if (thread.kind === "agent") return [thread.targetId];
    if (thread.memberAgentIds) return thread.memberAgentIds;
    // Read saved legacy conversations without rewriting messages or sessions.
    const recorded = journal.select("communicationMessages", "conversationId", thread.id).flatMap(row => row.visibleToAgentIds || []);
    const team = journal.get("teams", thread.targetId);
    return [...new Set(recorded.length ? recorded : [...(team?.memberAgentIds || []), team?.managerAgentId].filter(Boolean))];
  };
  const members = thread => rosterIds(thread).map(value => journal.get("agents", value)).filter(row => row && row.status !== "deleted").map(row => ({
    id: row.id, name: row.name, kind: row.kind, status: row.status, description: row.description, color: row.color, initials: row.initials,
    runtime: { provider: row.runtime.provider, model: row.runtime.model, effort: row.runtime.effort },
    systemPrompt: row.systemPrompt, capabilities: copy(row.capabilities || []),
    roles: (row.roleIds || []).map(value => journal.get("roles", value)).filter(Boolean).map(role => ({ id: role.id, name: role.name, prompt: role.prompt }))
  }));
  const validateMembers = ids => {
    if (!Array.isArray(ids) || ids.some(value => typeof value !== "string") || new Set(ids).size !== ids.length) throw new Error("群聊成员必须是不重复的数字员工 ID 数组");
    if (ids.some(value => !state.agents.some(row => row.id === value && row.status !== "deleted"))) throw new Error("群聊成员不存在或已删除");
    return [...ids];
  };
  const groupName = value => { if (typeof value !== "string" || !value.trim() || value.trim().length > 100) throw new Error("群聊名称需为 1–100 字符"); return value.trim(); };
  const detachTeam = teamId => {
    for (const thread of state.communicationConversations.filter(row => row.kind === "team" && row.targetId === teamId)) {
      thread.memberAgentIds = rosterIds(thread); thread.kind = "group"; delete thread.targetId;
    }
  };
  // Failed replies remain visible and require explicit retry after the cause is fixed.
  const pending = (item) => !["done", "cancelled"].includes(item.status);
  // Each recipient of a new message starts with its own full retry allowance.
  const newDelivery = (key, messageId, rootMessageId, agentId) => ({
    id:id("chat_delivery"), conversationId:key, messageId, rootMessageId, agentId, agentSnapshot:withRole(journal.get("agents", agentId)),
    status:"queued", attempts:0, autoRetryCount:0, createdAt:now(), updatedAt:now(), nextAttemptAt:null, error:null
  });
  // Messages are append-only. Derive a missing ordinal from the conversation index.
  const messageIdsFor = key => journal.select('communicationMessages','conversationId',key,{idsOnly:true});
  const appendMessage = message => {
    const last = journal.select('communicationMessages','conversationId',message.conversationId,{last:1})[0];
    message.sequence = last ? (last.sequence ?? messageIdsFor(message.conversationId).length) + 1 : 1;
    state.communicationMessages.push(message);
  };
  const unread = thread => {
    if(!journal.changes.has('communicationMessages'))return persistence.communicationUnread(thread);
    const rows=journal.select('communicationMessages','conversationId',thread.id);
    const readIndex=rows.findIndex(row=>row.id===thread.humanReadThroughMessageId);
    let count=0;for(let i=readIndex+1;i<rows.length;i++)if(rows[i].sender.type==='agent')count++;
    return count;
  };
  const topics = key => state.communicationConversations.filter(row => row.parentId === key && listed(row));
  const audienceRevision = thread => createHash('sha256').update(JSON.stringify([rosterIds(thread).map(id => { const member = journal.get('agents',id); return [id,member?.name,member?.status]; })])).digest('hex');
  const groupDetails = (thread, details) => {
    if (thread.kind === 'agent') return {};
    const parent = thread.parentId && conversation(thread.parentId);
    const fields = {audienceRevision:audienceRevision(thread), ...(parent && {parentId:parent.id,parentName:parent.name})};
    if (!details) return fields;
    const linkedTasks = (thread.linkedTaskIds || []).flatMap(id => {
      const task = journal.get('tasks',id);
      if (!task || task.sourceChat?.conversationId !== thread.id) return [];
      const run = journal.select('runs','taskId',id,{last:1})[0];
      return [{id,title:task.title,messageId:task.sourceChat.messageId,status:run?.status || task.status,
        runId:run?.id,questions:run?.status==='awaiting_human' ? journal.select('dispatches','status','waiting')
          .filter(row=>row.runId===run.id).flatMap(row=>row.waitingQuestionIds || [row.waitingMessageId]).map(id=>journal.get('messages',id))
          .filter(m=>m?.recipient?.type==='human').map(m=>m.content.slice(0,240)) : [],
        summary:run?.acceptanceRequest ? (persistence.acceptanceReport(run) || run.acceptanceRequest.summary)?.slice(0,600) : undefined}];
    });
    return {...fields,linkedTasks,topics:topics(parent?.id || thread.id).map(({id,name})=>({id,name}))};
  };
  const summary = (thread, details = false) => {
    const target = thread.kind === "agent" ? journal.get("agents", thread.targetId) : null;
    const last = journal.select("communicationMessages", "conversationId", thread.id,{last:1})[0];
    const roster = members(thread);
    let preview = last?.content || last?.attachments?.map(row => row.name).join('、') || '';
    if (thread.kind !== 'agent' && last?.content.includes('<mention:')) {
      const names = new Map(roster.map(member => [member.id, member.name]));
      preview = preview.replace(/<mention:([^<>\s/]+)\/>/g, (_, id) => '@' + (names.get(id) || '…'));
    }
    const unreadCount=unread(thread),pendingRows=['queued','claimed','running','failed'].flatMap(status=>journal.select('communicationDeliveries','status',status)).filter(row=>row.conversationId===thread.id);
    return { ...groupDetails(thread, details), ...(thread.access ? {access:copy(thread.access)} : {}), id: thread.id, kind: thread.kind === "agent" ? "agent" : "group", ...(thread.kind === "agent" ? { targetId: thread.targetId } : {}), name: target?.name || thread.name, ...(details?{workspacePath:thread.workspacePath || null}:{}), unreadCount, createdAt: thread.createdAt, updatedAt: thread.updatedAt, members: roster.map(({systemPrompt,roles,...member}) => ({ ...(details ? { ...member, systemPrompt, roles } : member), running: pendingRows.some(row => row.agentId === member.id && row.status === "running") })), preview: preview.slice(0, 100), pending: pendingRows.length };
  };
  const event = (item, type, content, data = {}, recordId = id("chat_event")) => {
    state.communicationEvents.push({ id: recordId, conversationId: item.conversationId, deliveryId: item.id, agentId: item.agentId, attempt: item.attempts, type, content, data: copy(data), createdAt: now() });
    return recordId;
  };
  const attachment = (key, attachmentId) => {
    conversation(key);
    const item = journal.get("communicationAttachments", attachmentId);
    if (!item || item.conversationId !== key) throw new Error("附件不属于当前会话或不存在");
    return item;
  };
  const callId = row => `${row.deliveryId}_${row.attempt}`;
  // Delivery snapshots embed the bound role's text at send/retry time, exactly
  // like the employee's own systemPrompt: later role edits apply to subsequent
  // deliveries, never rewrite queued or historical snapshots.
  const withRole = (agent) => {
    if (!agent) return agent;
    if(employeeSnapshot)return employeeSnapshot(copy(agent));
    const roleSnapshots=(agent.roleIds || []).map(roleId=>{const role=(state.roles || []).find(row=>row.id===roleId);if(!role)throw new Error('绑定的角色不存在');return {id:role.id,name:role.name,prompt:role.prompt};});
    return {...copy(agent),roleSnapshots};
  };
  return {
    communicationUnreadCount() { return state.communicationConversations.filter(listed).reduce((sum,thread)=>sum+unread(thread),0); },
    registerCommunicationAttachment(key, record) {
      conversation(key);
      if (!record || !/^attachment_[a-f0-9-]{36}$/.test(record.id) || typeof record.name !== 'string' || !record.name || /[/\\\0]/.test(record.name) || record.path !== `attachments/${record.id}/${record.name}` || !Number.isSafeInteger(record.bytes) || record.bytes < 0 || record.bytes > 20 * 1024 * 1024 || !/^[a-f0-9]{64}$/.test(record.sha256)) throw new Error('附件元数据无效');
      if (journal.get("communicationAttachments", record.id)) throw new Error('附件已存在');
      const item = { id: record.id, name: record.name, path: record.path, bytes: record.bytes, sha256: record.sha256, conversationId: key, createdAt: now() };
      state.communicationAttachments.push(item); save(); return copy(item);
    },
    getCommunicationAttachment(key, attachmentId) { return copy(attachment(key, attachmentId)); },
    openCommunication(input = {}, access = null) {
      const { kind, targetId } = input;
      if (kind === "agent") {
        if (input.parentId || input.memberAgentIds || input.name) throw Error('私聊不支持话题或群成员设置');
        const target = state.agents.find(row => row.id === targetId && row.status !== "deleted");
        if (!target) throw new Error("沟通对象不存在或已删除");
        let thread = state.communicationConversations.find(row => row.kind === "agent" && row.targetId === targetId && (row.access?.ownerId || "human_operator") === (access?.ownerId || "human_operator"));
        if (!thread) { thread = { id: id("chat"), ...(access ? {access:copy(access)} : {}), kind, targetId, name: target.name, createdAt: now(), updatedAt: now(), sessions: {}, humanReadThroughMessageId: null }; state.communicationConversations.push(thread); save(); }
        return summary(thread);
      }
      if (kind !== "group" || Object.hasOwn(input, "targetId")) throw new Error("群聊独立创建，请提交 kind=group、name 和 memberAgentIds，不再绑定团队");
      const parent = input.parentId && conversation(input.parentId);
      if (parent && (parent.kind !== 'group' || parent.parentId || input.memberAgentIds || !input.name ||
          (parent.access?.ownerId || 'human_operator') !== (access?.ownerId || 'human_operator'))) throw Error('话题须指定本人的根群和话题名，成员随群同步');
      const memberAgentIds = validateMembers(parent ? rosterIds(parent) : input.memberAgentIds);
      if (!memberAgentIds.length) throw new Error("新群聊至少选择一位数字员工");
      const name = input.name === undefined ? memberAgentIds.map(value => journal.get("agents", value).name).join("，") : groupName(input.name);
      const thread = { id: id("chat"), ...(access ? {access:copy(access)} : {}), kind: "group", name, memberAgentIds, ...(parent && {parentId:parent.id}), createdAt: now(), updatedAt: now(), sessions: {}, humanReadThroughMessageId: null };
      state.communicationConversations.push(thread); save(); return summary(thread);
    },
    updateCommunication(key, input = {}) {
      const thread = conversation(key);
      if (thread.kind === "agent") throw new Error("私聊不能编辑群名称或成员");
      assertContract(input, communications.update.body);
      const name = input.name === undefined ? thread.name : groupName(input.name), ids = input.memberAgentIds === undefined ? rosterIds(thread) : validateMembers(input.memberAgentIds);
      return this.transaction(() => {
        if (thread.parentId && input.memberAgentIds) throw Error('请在根群编辑成员');
        thread.name = name;
        for (const room of [thread, ...topics(key)]) {
          const removed = rosterIds(room).filter(id => !ids.includes(id));
          if (room !== thread && !input.memberAgentIds) continue;
          Object.assign(room,{kind:'group',memberAgentIds:[...ids],updatedAt:now()});
          delete room.targetId;
          for (const id of removed) delete room.sessions[id];
          for (const item of journal.select("communicationDeliveries", "conversationId", room.id).filter(row => !ids.includes(row.agentId) && pending(row))) {
            if (['running','claimed'].includes(item.status)) throw Error('移除的成员正在回复，请先终止');
            item.status = "cancelled"; item.nextAttemptAt = null; item.updatedAt = now(); event(item, "cancelled", "成员已离开群聊，待回复取消；历史保留");
          }
        }
        save(); return summary(thread);
      });
    },
    // Only group chats can be deleted. Messages, attachments, sessions and
    // events stay as history; unstarted replies are cancelled with an audit.
    deleteCommunication(key) {
      if (topics(key).length) throw Error('请先删除群内话题');
      const thread = conversation(key);
      if (thread.kind === "agent") throw new Error("私聊不能删除，仅可删除群聊");
      if (["claimed", "running"].some(status => journal.select("communicationDeliveries", "status", status).some(row => row.conversationId === key))) throw new Error("群聊成员正在回复，请等待回复结束后再删除");
      return this.transaction(() => {
        for (const item of journal.select("communicationDeliveries", "conversationId", key).filter(row => ["queued", "failed"].includes(row.status))) {
          item.status = "cancelled"; item.nextAttemptAt = null; item.updatedAt = now(); event(item, "cancelled", "群聊已删除，待回复取消；历史保留");
        }
        thread.status = "deleted"; thread.deletedAt = now(); save();
        return { ...(thread.access ? {access:copy(thread.access)} : {}), id: thread.id, kind: "group", name: thread.name, status: thread.status, deletedAt: thread.deletedAt, historyRetained: true };
      });
    },
    detachCommunicationTeam(teamId) { detachTeam(teamId); },
    detachCommunicationMember(agentId) {
      for (const thread of state.communicationConversations.filter(row => row.kind !== "agent" && rosterIds(row).includes(agentId))) {
        thread.memberAgentIds = rosterIds(thread).filter(value => value !== agentId); thread.kind = "group"; delete thread.targetId;
      }
      for (const item of state.communicationDeliveries.filter(row => row.agentId === agentId && ["queued", "failed"].includes(row.status))) {
        item.status = "cancelled"; item.nextAttemptAt = null; item.updatedAt = now(); event(item, "cancelled", "员工已删除，待回复取消；历史保留");
      }
    },
    listCommunications(query) {
      if(query){const page=persistence.queryEntities('communicationConversations',query);return {...page,items:page.items.map(id=>summary(conversation(id)))};}
      return state.communicationConversations.filter(listed).map(thread=>summary(thread)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
    },
    markCommunicationRead(key, messageId) {
      const thread = conversation(key),target=journal.get('communicationMessages',messageId),next=target?.conversationId===key?journal.entry('communicationMessages',messageId).position:-1;
      if (next < 0) throw new Error("已读消息不属于当前会话");
      const previous = journal.entry('communicationMessages',thread.humanReadThroughMessageId)?.position??-1;
      if (next > previous) { thread.humanReadThroughMessageId = messageId; save(); }
      return summary(thread);
    },
    getCommunication(key, { before = null, limit = 100, since = null } = {}) {
      const thread = conversation(key);
      const related = thread.linkedTaskIds?.length ? ['tasks','runs','dispatches'] : [];
      const revision=['communicationConversations','communicationMessages','communicationDeliveries','agents','roles',...related].map(name=>journal.version(name)).join(':');
      if(since===revision&&!before) return {unchanged:true,revision};
      assertContract(limit, communications.get.query.properties.limit, 'query.limit');
      const page = communicationMessagePage(journal, key, {before, limit});
      const messageIds = new Set(page.messages.map(row => row.id));
      const active = ['queued','claimed','running','failed'].flatMap(status=>journal.select('communicationDeliveries','status',status)).filter(row=>row.conversationId===key);
      const rows = [...messageIds].flatMap(id=>journal.select('communicationDeliveries','messageId',id)).concat(active);
      const deliveries = [...new Map(rows.map(row=>[row.id,row])).values()].map(({ agentSnapshot, invocations, ...row }) => {
        const autoRetry = pendingProviderRetry(row);
        return autoRetry ? { ...row, autoRetry } : row;
      });
      return { revision, conversation: summary(thread, true), ...page, deliveries:copy(deliveries) };
    },
    sendCommunication(key, input = {}, actor = { type:"human", id:"human_operator", name:"你" }) {
      assertContract(input, communications.message.body);
      const { content = '', attachmentIds = [], clientRequestId } = input;
      const thread = conversation(key);
      const attachments = attachmentIds.map(value => copy(attachment(key, value)));
      if (!content.trim() && !attachments.length) throw new Error("消息需为 1–32000 字符，或包含附件");
      const previous = journal.select("communicationMessages", "clientRequestId", clientRequestId).find(row => row.conversationId === key && row.sender.id === actor.id);
      // An explicit list (including broadcast []) is authoritative. A retry keeps its original audience.
      let mentionAgentIds = input.mentionAgentIds ?? previous?.mentionAgentIds;
      if (!mentionAgentIds && thread.kind === 'group') {
        const parsed = resolveAddresses(content, members(thread));
        if (parsed.issue) throw Error('群聊点名不明确，请核对成员名称或提供 mentionAgentIds');
        mentionAgentIds = parsed.ids;
      }
      mentionAgentIds ??= [];
      if (previous) {
        const previousAttachments = (previous.attachments || []).map(row => row.id);
        if (previous.content !== content || JSON.stringify(previous.mentionAgentIds) !== JSON.stringify(mentionAgentIds) ||
            JSON.stringify(previousAttachments) !== JSON.stringify(attachmentIds)) throw new Error("发送标识已用于另一条消息");
        return copy(previous);
      }
      if (input.audienceRevision && audienceRevision(thread) !== input.audienceRevision) throw Error('群成员已变化，请核对后再发送');
      const mentioned = [...mentionAgentIds], roster = members(thread);
      if (mentioned.some((key) => !roster.some((member) => member.id === key && member.status === "active"))) throw new Error("@ 成员不在当前群聊或已停用");
      const recipients = thread.kind === "agent" ? [thread.targetId] : mentioned.length ? mentioned : roster.filter((member) => member.status === "active").map((member) => member.id);
      if (recipients.some((key) => !roster.some((member) => member.id === key && member.status === "active"))) throw new Error("数字员工已停用");
      if (!recipients.length) throw new Error("没有可回复的群聊成员，请先添加可用员工");
      for (const agentId of recipients) this.assertRuntimeEnabled(journal.get("agents", agentId).runtime);
      const message = { id: id("chat_message"), conversationId: key, clientRequestId, sender: copy(actor), content, attachments, mentionAgentIds: mentioned, visibleToAgentIds: roster.map(member => member.id), createdAt: now(), replyToMessageId: null };
      const deliveries = recipients.map(agentId => newDelivery(key, message.id, message.id, agentId));
      appendMessage(message); state.communicationDeliveries.push(...deliveries); thread.updatedAt = now(); save();
      return copy(message);
    },
    claimCommunication(key, finishingAgents = []) {
      // A pump that finishes after deletion stops quietly instead of failing.
      if (journal.get("communicationConversations", key)?.status === "deleted") return null;
      const thread = conversation(key), queue = ['queued','claimed','running','failed'].flatMap(status=>journal.select('communicationDeliveries','status',status)).filter(row=>row.conversationId===key).sort((a,b)=>journal.entry('communicationDeliveries',a.id).position-journal.entry('communicationDeliveries',b.id).position);
      // FIFO per member; an unavailable member must not block other group members.
      for (const candidate of queue) if (["queued", "failed"].includes(candidate.status) && !members(thread).some(member => member.id === candidate.agentId && member.status === "active")) { candidate.status = "cancelled"; candidate.nextAttemptAt = null; event(candidate, "cancelled", "成员已离开或不可用，待回复取消"); save(); }
      // An older retry can precede an already running reply in storage order.
      const busy = new Set(finishingAgents);
      for (const row of queue) {
        if (row.status === "running" || row.status === "claimed") busy.add(row.agentId);
      }
      const item = queue.find(candidate => candidate.status === "queued" &&
        !busy.has(candidate.agentId) && (!candidate.nextAttemptAt || Date.parse(candidate.nextAttemptAt) <= Date.now()));
      if (!item) return null;
      item.status = "running"; item.nextAttemptAt = null; item.attempts++; item.updatedAt = now(); event(item, "started", "开始回复"); save();
      return copy({ ...item, available: members(thread).some((member) => member.id === item.agentId && member.status === "active") });
    },
    communicationContext(key, deliveryId, { includeHistory = false } = {}) {
      const thread = conversation(key), item = delivery(key, deliveryId);
      const all = messageIdsFor(key), cutoff = all.indexOf(item.messageId);
      const session = thread.sessions[item.agentId];
      const received = new Set(session?.inputMessageIds || []);
      const targetReceived = received.has(item.messageId);
      const positions = new Map(all.map((id,i) => [id,i+1]));
      const project = i => {
        const row = journal.get('communicationMessages',all[i]);
        return { ...row, sequence:i+1, ...(row.replyToMessageId && {replyToSequence:positions.get(row.replyToMessageId)}) };
      };
      const current = project(cutoff);
      if (!communicationVisibility(state,thread,current).includes(item.agentId)) throw Error('当前员工不在会话中');
      const messages = [];
      let hasEarlierUnread = false;
      // Scan backwards so own replies and independent pending requests never consume a slot.
      // Older overflow is available on demand, never injected as a later turn's new activity.
      const previous = session?.inputThroughMessageId ? all.indexOf(session.inputThroughMessageId) : -1;
      for (let i=cutoff-1; !targetReceived && i>previous; i--) {
        if (received.has(all[i])) continue;
        const row = journal.get('communicationMessages',all[i]);
        if (row.sender.id===item.agentId || !communicationVisibility(state,thread,row).includes(item.agentId)) continue;
        if (journal.select('communicationDeliveries','messageId',row.id)
          .some(d => d.agentId===item.agentId && pending(d))) continue;
        if (messages.length===20) { hasEarlierUnread=true; break; }
        messages.push(project(i));
      }
      messages.reverse();
      if (!targetReceived) messages.push(current);
      // A queued mention can predate a human correction. Show it without
      // consuming the separate human delivery or moving the unread cursor.
      const laterHuman = [];
      if (thread.kind === 'group' && current.sender.type === 'agent') {
        for (let i=all.length-1; i>cutoff && laterHuman.length<20; i--) {
          const row = journal.get('communicationMessages',all[i]);
          if (row.sender.type === 'human' && communicationVisibility(state,thread,row).includes(item.agentId)) {
            laterHuman.push({sequence:i+1, sender:row.sender, content:row.content});
          }
        }
        laterHuman.reverse();
      }
      // Provider handover rebuilds the native session separately from normal unread input.
      const history = includeHistory ? all.slice(0,cutoff).map((_,i)=>project(i))
        .filter(row => communicationVisibility(state,thread,row).includes(item.agentId)) : null;
      return copy({ ...(laterHuman.length && {laterHuman}), ...(history && {history}), conversation: summary(thread,true), messages, message:current, targetReceived, hasEarlierUnread });
    },
    getCommunicationWorkspace(key) { return conversation(key).workspacePath || null; },
    prepareCommunicationWorkspace(key, workspaceRoot) {
      const thread=conversation(key);
      if(!thread.workspacePath){
        if(typeof workspaceRoot!=='string'||!isAbsolute(workspaceRoot)||workspaceRoot.includes('\0')||resolve(workspaceRoot)==='/')throw new Error('沟通工作根目录无效');
        thread.workspacePath=resolve(workspaceRoot,key);save();
      }
      if(!isAbsolute(thread.workspacePath)||basename(thread.workspacePath)!==key)throw new Error('沟通工作目录归属无效');
      return thread.workspacePath;
    },
    prepareCommunicationSession(key, deliveryId, cwd) {
      const thread = conversation(key), item = delivery(key, deliveryId);
      if (item.status !== "running") throw new Error("投递未执行");
      const provider = item.agentSnapshot.runtime.provider;
      const runtime = item.agentSnapshot.runtime;
      const connectionKey = runtimeConnectionKey(runtime);
      let session = thread.sessions[item.agentId];
      const inputThroughMessageId = session?.inputThroughMessageId;
      let handover = session?.handover || null;
      // Persona and selected extensions are reapplied to each invocation. They
      // do not change native conversation identity or erase its memory.
      if (session && (session.provider !== provider || session.cwd !== cwd || session.connectionKey !== runtimeConnectionKey(runtime, session.model))) {
        const moved = session.cwd !== cwd;
        event(item, "session_reset", moved ? "启动目录变化，重建模型上下文；先回顾控制台历史再回复，聊天记录保留" : `Runtime 连接变化（${runtimeDisplayName(session)} → ${runtimeDisplayName(runtime)}），重建模型上下文；聊天记录保留`);
        if (session.provider !== provider || !handover) handover = sessionHandover(moved ? 'workspace_changed' : 'runtime_changed', session, session.sessionId);
        session = null;
      }
      const resume = Boolean(session?.confirmed);
      if (!session?.sessionId) session = {
        sessionId:randomUUID(), usageBaseline:null, provider, cwd, confirmed:false, connectionKey,
        ...(inputThroughMessageId ? {inputThroughMessageId} : {}), ...(handover ? {handover} : {})
      };
      session.connectionKey = connectionKey; session.model = runtime.model || '';
      item.invocations ||= [];
      if (!item.invocations.some(row => row.attempt === item.attempts)) {
        item.invocations.push({attempt:item.attempts,provider,usage:openingUsage(runtime,session,resume),
          sessionMode:resume ? 'resume' : 'create',providerSessionId:session.confirmed ? session.sessionId : null});
      }
      thread.sessions[item.agentId] = session; save(); return { ...copy(session), resume };
    },
    // Match the exact attempt so delayed accounting cannot overwrite a retried call.
    recordCommunicationUsage(key,deliveryId,attempt,usage,cumulative) {
      const item = delivery(key,deliveryId);
      const invocation = item.invocations?.find(row => row.attempt === attempt);
      if (!invocation || invocation.provider !== usage.provider) throw Error('用量与沟通调用不匹配');
      invocation.usage = {...copy(usage),scope:'invocation'};
      if (cumulative && item.attempts === attempt && item.status === 'running') {
        const session = conversation(key).sessions[item.agentId];
        if (session && invocation.providerSessionId === session.sessionId) session.usageBaseline = copy(cumulative);
      }
      save();
    },
    confirmCommunicationSession(key, deliveryId, sessionId) {
      const thread = conversation(key), item = delivery(key, deliveryId), session = thread.sessions[item.agentId];
      if (item.status !== "running" || !session || typeof sessionId !== "string" || !nativeSessionId(sessionId)) throw new Error("沟通会话绑定无效");
      if ((session.provider === "claude-code" || session.confirmed) && session.sessionId !== sessionId) throw new Error("沟通会话绑定不一致");
      session.sessionId = sessionId; session.confirmed = true;
      const invocation = item.invocations?.find(row => row.attempt === item.attempts);
      if (invocation) invocation.providerSessionId = sessionId;
      save();
    },
    confirmCommunicationInput(key, deliveryId, messageIds, instructionsSha) {
      const thread = conversation(key), item = delivery(key, deliveryId), session = thread.sessions[item.agentId];
      if (item.status !== 'running' || !session || !Array.isArray(messageIds) || messageIds.some(id => journal.get('communicationMessages',id)?.conversationId !== key)) throw new Error('沟通输入回执无效');
      session.inputMessageIds = [...new Set([...(session.inputMessageIds || []), ...messageIds])];
      const all = journal.select('communicationMessages','conversationId',key,{idsOnly:true});
      if (all.indexOf(item.messageId) > all.indexOf(session.inputThroughMessageId)) session.inputThroughMessageId = item.messageId;
      if (instructionsSha) session.instructionsSha = instructionsSha;
      // The handover request reached a native session that made progress.
      delete session.handover;
      save();
    },
    appendCommunicationEvent(key, deliveryId, input) {
      const item = delivery(key, deliveryId); event(item, input.providerEventType || "output", input.message || "", input.data || {}, input.data?.batonTrace?.ref?.id); save();
    },
    validateGroupAction(key, deliveryId, mentionAgentIds, action) {
      if (!Array.isArray(mentionAgentIds) || mentionAgentIds.some(value => typeof value !== "string") || new Set(mentionAgentIds).size !== mentionAgentIds.length) throw new Error("群聊 @ 必须是不重复的员工 ID 数组，不支持转交参数");
      const item = delivery(key, deliveryId), thread = conversation(key), roster = members(thread);
      const source = journal.get('communicationMessages',item.messageId);
      const responseTo = {answer:'ask',report:'delegate'}[action];
      if (responseTo && source.action !== responseTo) throw Error('答复必须关联对应的咨询或派工');
      if (!['ask','delegate','tell','answer','report','reply'].includes(action) ||
        (['ask','delegate'].includes(action) && !mentionAgentIds.length)) throw Error('动作与点名对象不匹配');
      if (mentionAgentIds.length && thread.kind === "agent") throw new Error("私聊不能 @ 其他员工");
      if (mentionAgentIds.some(value => value === item.agentId || !roster.some(member => member.id === value && member.status === "active"))) throw new Error("@ 对象必须是群聊中其他可用员工");
      return responseTo;
    },

    completeCommunication(key, deliveryId, content, mentionAgentIds = [], action = mentionAgentIds.length ? 'ask' : 'reply') {
      return this.transaction(() => {
        const item = delivery(key, deliveryId), thread = conversation(key);
        if (item.status === "done") return;
        if (item.status !== "running" || typeof content !== "string" || !content.trim() || content.length > 128000) throw new Error("沟通回复无效");
        const roster = members(thread), rootMessageId = item.rootMessageId || item.messageId;
        const source = journal.get('communicationMessages',item.messageId);
        const responseTo = this.validateGroupAction(key, deliveryId, mentionAgentIds, action);
        const message = { id: id("chat_message"), conversationId: key, sender: { type: "agent", id: item.agentId, name: item.agentSnapshot.name }, content, mentionAgentIds, ...(thread.kind !== 'agent' && {action,...(responseTo && {recipientId:source.sender.id})}), visibleToAgentIds: [...new Set([...roster.map(member => member.id), item.agentId])], createdAt: now(), replyToMessageId: item.messageId, deliveryId, rootMessageId };
        if (thread.sessions[item.agentId]) this.confirmCommunicationInput(key, deliveryId, [...this.communicationContext(key, deliveryId).messages.map(message => message.id), item.messageId]);
        appendMessage(message); item.status = "done"; item.autoRetryCount = 0; item.error = null; item.nextAttemptAt = null; item.updatedAt = now(); thread.updatedAt = now();
        const senderPresent = roster.some(member => member.id === item.agentId && member.status === "active");
        // Threading records a relationship. Only explicit mentions enqueue a new turn.
        const followups = senderPresent ? mentionAgentIds.filter(id =>
          roster.some(member => member.id === id && member.status === 'active') &&
          !thread.stoppedMembers?.[rootMessageId]?.includes(id)) : [];
        for (const agentId of followups) {
          state.communicationDeliveries.push(newDelivery(key, message.id, rootMessageId, agentId));
        }
        event(item, "completed", "回复已保存"); save();
        notify({id:message.id,type:'communication.message',conversationId:key,title:thread.kind==='agent'?item.agentSnapshot.name:thread.name,senderName:item.agentSnapshot.name});
      });
    },
    failCommunication(key, deliveryId, reason, resetSession = false, retryDelayMs = null) {
      const item = delivery(key, deliveryId);
      if (item.status !== "running") return;
      const eligible = !resetSession && retryDelayMs !== null;
      if (!eligible && !resetSession) item.autoRetryCount = 0;
      const autoRetry = eligible && nextProviderRetry(item.autoRetryCount, retryDelayMs);
      item.error = String(reason).slice(0, 2000); item.updatedAt = now();
      const failureId = event(item, "failed", item.error);
      item.status = autoRetry ? "queued" : "failed";
      item.nextAttemptAt = autoRetry?.nextRetryAt || null;
      if (autoRetry) {
        item.autoRetryCount = autoRetry.attempt;
        event(item, "retry_scheduled", providerRetryMessage(autoRetry), { autoRetry });
      } else if (eligible) event(item, "retry_stopped", providerRetriesExhausted, { autoRetryExhausted: true });
      if (resetSession) {
        const session = conversation(key).sessions[item.agentId];
        if (session) {
          session.handover ||= sessionHandover('session_lost', session, session.sessionId);
          session.sessionId = null; session.confirmed = false;
          delete session.usageBaseline; delete session.inputMessageIds; delete session.instructionsSha;
        }
        event(item, "session_reset", "模型会话不存在，创建新会话但不重放已确认消息；先回顾控制台历史再回复");
      }
      save();
      if (!autoRetry) {
        const thread = conversation(key);
        notify({id:failureId,type:'communication.failed',conversationId:key,
          title:thread.kind === 'agent' ? item.agentSnapshot.name : thread.name,senderName:item.agentSnapshot.name});
      }
    },
    retryCommunication(key, deliveryId) {
      const item = delivery(key, deliveryId);
      if (item.status !== "failed") throw new Error("只能重试失败回复");
      const current = journal.get("agents", item.agentId);
      if (!current || current.status !== "active" || !members(conversation(key)).some(member => member.id === current.id)) throw new Error("成员已离开群聊、停用或删除，不能重试");
      this.assertRuntimeEnabled(current.runtime);
      item.agentSnapshot = withRole(current);
      item.status = "queued"; item.autoRetryCount = 0; item.nextAttemptAt = null; event(item, "retry", "请求重试"); save();
    },
    communicationAttemptRunning(key, deliveryId, attempt) {
      const item = delivery(key, deliveryId);
      return item.status === "running" && item.attempts === attempt;
    },
    linkCommunicationTask(source, task) {
      const thread = conversation(source.conversationId);
      const message = journal.get('communicationMessages',source.messageId);
      if (thread.kind !== 'group' || message?.conversationId !== thread.id ||
          (thread.access?.ownerId || 'human_operator') !== (task.access?.ownerId || 'human_operator')) throw Error('任务来源必须是本群消息');
      thread.linkedTaskIds ||= [];
      if (thread.linkedTaskIds.some(id => journal.get('tasks',id)?.sourceChat?.messageId === message.id)) throw Error('这条消息已关联任务');
      task.sourceChat = copy(source);
      thread.linkedTaskIds.push(task.id);
      thread.updatedAt = now();
    },
    stopDiscussion(key, messageId) {
      return this.transaction(() => {
        const thread = conversation(key), message = journal.get('communicationMessages', messageId);
        if (thread.kind !== 'group' || message?.conversationId !== key) throw Error('请选择本群消息');
        const rootMessageId = message.rootMessageId || message.id, traces = [];
        for (const row of journal.select('communicationDeliveries','conversationId',key)) {
          if (row.rootMessageId !== rootMessageId || !pending(row)) continue;
          if (row.status === 'running') traces.push(row.id + '_' + row.attempts);
          row.status = 'cancelled'; row.nextAttemptAt = null; row.updatedAt = now();
          event(row,'cancelled','本轮讨论已手动终止');
        }
        thread.updatedAt = now(); save();
        return {rootMessageId,traces};
      });
    },
    stopCommunicationExecution(key, traceId) {
      return this.transaction(() => {
        const item = delivery(key, traceId.slice(0, traceId.lastIndexOf("_")));
        if (traceId !== callId({deliveryId:item.id,attempt:item.attempts})) throw Error("该执行已结束");
        if (item.manualStopMessageId) return {traceId,messageId:item.manualStopMessageId,stopped:false};
        if (item.status !== "running") throw Error("该执行已结束");
        const thread = conversation(key), time = now(), content = "本次执行已手动终止。";
        const message = {id:id("chat_message"),conversationId:key,sender:{type:"agent",id:item.agentId,name:item.agentSnapshot.name},
          content,createdAt:time,mentionAgentIds:[],visibleToAgentIds:[...new Set([...members(thread).map(agent=>agent.id),item.agentId])],
          replyToMessageId:item.messageId,deliveryId:item.id,rootMessageId:item.rootMessageId || item.messageId};
        appendMessage(message);
        if (thread.kind === 'group') {
          thread.stoppedMembers ||= {};
          (thread.stoppedMembers[message.rootMessageId] ||= []).push(item.agentId);
          for (const other of journal.select('communicationDeliveries','conversationId',key)) {
            if (other.rootMessageId === message.rootMessageId && other.agentId === item.agentId && ['queued','failed'].includes(other.status)) {
              other.status = 'cancelled'; other.nextAttemptAt = null; event(other,'cancelled',content);
            }
          }
        }
        item.status = "cancelled"; item.manualStopMessageId = message.id; item.nextAttemptAt = null;
        thread.updatedAt = item.updatedAt = time;
        event(item,"cancelled",content); save();
        return {traceId,messageId:message.id,stopped:true};
      });
    },
    cancelCommunication(key, deliveryId) {
      const item = delivery(key, deliveryId);
      if (!["queued", "failed"].includes(item.status)) throw new Error("只能取消排队或失败回复");
      item.status = "cancelled"; item.nextAttemptAt = null; item.updatedAt = now(); event(item, "cancelled", "人类取消待回复，消息和操作记录保留"); save();
    },
    recoverCommunications() {
      for (const item of journal.select("communicationDeliveries", "status", "running")) {
        item.status = "queued"; item.updatedAt = now(); event(item, "recovered", "服务重启，恢复未完成回复");
      }
      save();
    },
    pendingCommunications() { return [...new Set(journal.select("communicationDeliveries", "status", "queued").map((row) => row.conversationId))]; },
    getCommunicationConsole(key, { agentId, before = null, limit = 50 } = {}) {
      const thread = conversation(key), deliveries = persistence.communicationConsoleMembers(key).map(row=>journal.get('communicationDeliveries',row.id));
      const roster = new Map(members(thread).map(row => [row.id, { id: row.id, name: row.name }]));
      for (const row of deliveries.filter(item => {const agent=journal.get('agents',item.agentId);return agent&&agent.status!=='deleted';})) roster.set(row.agentId, { id: row.agentId, name: row.agentSnapshot.name, runtime: { provider: row.agentSnapshot.runtime.provider } });
      const running=new Map(journal.select('communicationDeliveries','status','running').filter(row=>row.conversationId===key).map(row=>[row.agentId,callId({deliveryId:row.id,attempt:row.attempts})]));
      const agents = [...roster.values()].map(row => ({ ...row, running: running.has(row.id), runningTraceId: running.get(row.id) || null }));
      if (agentId && !roster.has(agentId)) throw new Error('控制台成员不属于当前会话');
      const result = persistence.communicationEventPage(key,{agentId,before,limit,excludePrompts:true});
      const calls=new Map(result.items.map(row=>[callId(row),row]));
      const traces = [...calls.values()].flatMap(event => {
        const own=persistence.communicationCallEvents(key,event.deliveryId,event.attempt),row=own.find(item=>item.type==='started');
        if(!row)return [];
        const ending = own.findLast(item => ['completed', 'failed', 'cancelled'].includes(item.type));
        const item = journal.get('communicationDeliveries',row.deliveryId), invocation = item?.invocations?.find(item => item.attempt === row.attempt);
        const active = item?.attempts === row.attempt && item.status === 'running';
        return { id: callId(row), agentId: row.agentId, type: '沟通调用', startedAt: row.createdAt, status: ending?.type === 'cancelled' ? 'cancelled' : ending?.type === 'failed' ? 'failed' : ending ? 'completed' : active ? 'running' : 'interrupted',
          usage: invocation?.usage ?? null,
          providerSessionId: invocation?.providerSessionId || null, sessionMode: invocation?.sessionMode || null, agent: { runtime: { provider: invocation?.provider } },
          promptRef: own.find(item => item.type === 'prompt.snapshot')?.data.contentRef || null };
      });
      const events = result.items.map(row => {
        const type = row.type.startsWith('session.') ? row.type : row.data?.auditVersion === 2 ? 'runtime.event' : `communication.${row.type}`;
        const data = { ...row.data, traceId: callId(row), providerEventType: row.type };
        if (type === 'runtime.event') {
          const metadata = runtimeTraceMetadata({ id: row.id, data }, 'communicationEvent');
          if (metadata) data.batonTrace = metadata;
        }
        return { id: row.id, timestamp: row.createdAt, actor: { type: 'agent', id: row.agentId, name: roster.get(row.agentId)?.name || '数字员工' }, type, message: row.content, data };
      });
      return { agents, traces, events, hasMore: result.hasMore, nextBefore: result.nextBefore };
    },
    getCommunicationContentReference(key, eventId, { prompt = false } = {}) {
      conversation(key);
      const call=prompt?/^(.+)_([1-9]\d*)$/.exec(eventId):null;
      const row=prompt?(call?persistence.communicationCallEvents(key,call[1],Number(call[2])).find(item=>item.type==='prompt.snapshot'):null):journal.get('communicationEvents',eventId);
      const reference = row?.data?.contentRef;
      if (!reference || row.conversationId!==key || (!prompt&&row.data?.auditVersion!==2) || !reference.storagePath.startsWith(`communications/${key}/.baton/`)) throw new Error('沟通执行内容不存在或不属于当前会话');
      return copy(reference);
    },
    getCommunicationEvents(key, deliveryId, { before = null, limit = 100 } = {}) {
      delivery(key, deliveryId); return persistence.communicationEventPage(key,{deliveryId,before,limit});
    }
  };
}
