import { lexer } from 'marked';

// Marked represents the literal tag as a URI autolink. Ignore code, quotes,
// links with custom labels and HTML, even when they contain a valid ID.
export function mentionedEmployees(text, members, senderId) {
  if (!text.includes('<mention:')) return [];
  const valid = new Set(members.filter(m => m.id !== senderId && m.type !== 'human' &&
    (!m.status || m.status === 'active')).map(m => m.id));
  const ids = new Set();
  function visit(tokens) {
    for (const token of tokens) {
      if (token.type === 'link' && token.autolink) {
        const id = /^<mention:([a-zA-Z0-9_-]+)\/>$/.exec(token.raw)?.[1];
        if (valid.has(id)) ids.add(id);
      } else if (token.type === 'list') visit(token.items);
      else if (token.type === 'table') {
        for (const cell of [...token.header,...token.rows.flat()]) visit(cell.tokens);
      } else if (token.tokens && !['blockquote','link','image','html'].includes(token.type)) visit(token.tokens);
    }
  }
  visit(lexer(text));
  return [...ids];
}

// Application-owned instructions are separate from current business input.
// This module does not read history, choose staff or mutate execution state.
import { createHash } from 'node:crypto';
import { runtimeDisplayName } from '../client/runtime-providers.mjs';
import { loadTemplates } from './prompt-templates/index.mjs';

// Match neither delimiter anywhere inside quoted data, including pasted transcripts.
export function quotedContext(text) {
  let width = 3;
  for (const match of text.matchAll(/<+|>+/g)) width = Math.max(width, match[0].length + 1);
  return ['<'.repeat(width), text, '>'.repeat(width)].join('\n');
}

function memberLabel(roster, text) {
  const names = new Map(roster.map(row => [row.id,row.name]));
  return actor => {
    if (!actor) return '';
    if (actor.type === 'human' || actor.id === 'human_operator') return text('human');
    const name = actor.name || names.get(actor.id);
    if (!name) return actor.id;
    const label = name.replace(/[\r\n]+/g,' ');
    return roster.filter(row => row.name === name).length > 1 ? `${label}（${actor.id}）` : label;
  };
}

function messageText(row, label, material, { directRecipient, referenced = false } = {}) {
  const {text} = material;
  const type = row.action || row.kind;
  const recipients = row.mentionAgentIds?.map(id => label({id})).join('、') || label(row.recipient || directRecipient);
  const heading = [label(row.sender), recipients && '→ ' + recipients, ['inquiry','inquiry_answer','agent_consultation','consultation_answer','handoff','reply'].includes(type) ? '' : text.label('action',type), row.questionType].filter(Boolean).join(' ');
  return text('message', {
    heading: [row.sequence && '#'+row.sequence, heading].filter(Boolean).join(' '),
    messageId: referenced && !row.sequence && row.id,
    replyNumber: row.replyToMessageId && !row.originalRequest && messageNumber(row.replyToSequence, row.replyToMessageId),
    content: row.content && material.value(row.content, text('messageLabel')),
    attachments: attachments(row, text),
  });
}

function messageNumber(sequence, id) {
  return sequence ? '#' + sequence : id;
}

function attachments(row, text) {
  return (row.attachments || []).map(({name,path}) =>
    text(path ? 'attachmentPath' : 'attachment', {name,path})).join('\n');
}

function clarificationAnswerText(row, material) {
  const pairs = row.clarificationAnswer?.answers?.map((answer,i) => ({
    originalRequest:row.originalQuestions[i].question, content:answer.content,
    attachments:answer.attachmentIndices.map(index => row.attachments[index]),
  })) || [row];
  return pairs.map((row,index) => material.text('clarification', {
    number:index+1, question:material.value(row.originalRequest, material.text('questionLabel',{number:index+1})),
    answer:material.value(row.content, material.text('answerLabel',{number:index+1})), attachments:attachments(row,material.text),
  })).join('\n\n');
}

function messageBatch(rows, label, render, material) {
  const body = rows.map(render).join('\n\n');
  return body.length > 8192 ? material.value(body, material.text('readFirst',{label})) : body;
}

function unreadHistory(rows, render, material, earlier) {
  return {
    earlier: rows.length && earlier || '',
    history: rows.length ? quotedContext(messageBatch(rows.slice(-20), material.text('historyLabel'), render, material)) : material.text('emptyHistory'),
  };
}

function identity(agent, text) {
  const roles = agent.roleSnapshots ?? (agent.roleSnapshot ? [agent.roleSnapshot] : []);
  const prompts = roles.filter(role => role.prompt).map(role =>
    text('role', {roleName:role.name, rolePrompt:role.prompt})).join('\n');
  return {
    identity:`「${agent.name}」${agent.id ? `（${agent.id}）` : ''}`,
    roles:[agent.systemPrompt,prompts].filter(Boolean).join('\n'),
  };
}

function permissions(access = {}) {
  const {leader, resume, manager, coordinate, acceptance, automation, askUser, memoryEnabled} = access;
  return {leader, resume, manager, canMention:coordinate || acceptance, acceptance,
    canFail:automation, askUser, memoryEnabled, hasWorkflow:leader};
}

// Keep the same template snapshot until the bridge knows the actual permissions.
function compose(text, values) {
  const renderPrompts = (flags = permissions(), memory = '') => ({
    systemPrompt:text('system',{...values,...flags,hasWorkflow:values.workflowPath || flags.leader}),
    prompt:text('user',{...values,memory}),
  });
  return {...renderPrompts(), promptTemplate:{renderPrompts,text}};
}

export function finishPrompts(input, access, memories) {
  const {promptTemplate, ...invocation} = input;
  const {renderPrompts, text = loadTemplates(access.task ? 'leader' : 'direct')} = promptTemplate || {};
  const flags = permissions(access);
  const memory = memories.length ? text('memory', {records:quotedContext(memories.map(({id,source,content}) =>
    text('memoryItem',{id,content,origin:[source?.runId,source?.traceId,source?.executionKey].filter(Boolean).join(' / ')})
  ).join('\n\n'))}) : '';
  const prompts = renderPrompts ? renderPrompts(flags,memory) : {
    // Isolated tools and diagnostics can provide an already composed prompt.
    systemPrompt:[input.systemPrompt, text('system',{...flags,workflowPath:''},['hasWorkflow','canMention'])].filter(Boolean).join('\n\n'),
    prompt:[input.prompt,memory].filter(Boolean).join('\n\n'),
  };
  prompts.systemPrompt = [prompts.systemPrompt, text('tools',flags)].filter(Boolean).join('\n\n');
  return {prepared:{...invocation,...prompts}, memory};
}

const hashText = value => createHash('sha256').update(value).digest('hex');

// Hash the final application instructions, including history guidance, for the
// member input receipt. Provider-specific synchronization belongs to Runtime.
export function prepareSessionInput(input) {
  return { ...input, instructionsSha: hashText(input.systemPrompt) };
}
// Pure materialization plan. Run Files writes these before invoking a Provider;
// hashes and receipts always describe the original text, not its file reference.
function inputMaterials(directory, text) {
  const materials = new Map();
  const reference = content => {
    const sha256 = hashText(content), name = `input-${sha256}.txt`, path = `${directory}/${name}`;
    materials.set(name, { name, path, sha256, content });
    return { path, sha256, characters: content.length };
  };
  return {
    materials, reference, text,
    value: (value, label) => value.length > 4096 ? text('material',{label,path:reference(value).path}) : value,
  };
}

// Runtime handover: a new native session that has lost the member's private
// working memory while the platform keeps its delivery receipts (no replay).
// It is turn input, never system instructions, so those stay byte-stable.
function handoverBlock(handover, runtime, scope, ids, history, material) {
  if (!handover) return '';
  const {text} = material;
  const from = handover.from || {}, to = {provider:runtime?.provider, model:runtime?.model || ''};
  const context = {scope:text(scope+'Scope'), next:text(scope+'Next')};
  if (from.provider && from.provider !== to.provider) {
    if (!history) throw new Error('缺少运行时交接记录');
    return text('historyHandover', {
      ...context, cause:text('changedProvider',{from:runtimeDisplayName(from),to:runtimeDisplayName(to)}),
      count:history.count, history:quotedContext(history.text), full:!history.original,
      original:history.original && material.reference(history.original).path,
      recent:history.recent && quotedContext(history.recent),
    });
  }
  const reason = {runtime_changed:'runtimeChanged',workspace_changed:'workspaceChanged',session_lost:'sessionLost'};
  return text('newSession', {
    ...context, cause:text(reason[handover.reason] || 'rebuilt',{to:runtimeDisplayName(to)}),
    resend:text(scope+'Resend'), consoleTool:text(scope+'Console',ids), detailTool:text(scope+'Detail',ids),
  });
}

function memberDirectory(roster, agentId, text) {
  return roster.map(member => member.type === 'human' ? {...member, name:text('human')} : member.id === agentId ? { id: member.id, name: member.name, type: member.type, taskRole: member.taskRole } : member);
}

export function taskMessageWindow(messages, delivery) {
  const targets = new Set(delivery.messageIds || []);
  const background = messages.filter(row => !targets.has(row.id));
  const recent = new Set(background.slice(-20));
  return { messages:messages.filter(row => targets.has(row.id) || recent.has(row)), hasEarlierUnread:background.length>20 };
}

export function taskPrompt({ hasEarlierUnread = false, task, run, node, trace, agent, directory, cwd, messages, roster, mode: fallbackMode, delivery, session, workflowContext, history, materialDirectory = `${directory}/input-materials` }) {
  const mode = delivery.purpose ?? fallbackMode;
  const manager = agent.id === run.manager?.id;
  const autonomous = task.kind === "automation";
  const text = loadTemplates(manager ? 'leader' : 'member');
  const material = inputMaterials(materialDirectory,text);
  const inputContext = { ...(session.inputContext || {}) };
  delete inputContext.lists;
  function changed(key, section, label, value) {
    const hash = hashText(value), previous = inputContext[key];
    inputContext[key] = hash;
    return previous === hash ? '' : text(section,{content:material.value(value,label)});
  }
  const goal = changed('goal','goal',text('goalLabel'),text('goalText',{
    taskTitle:task.title, objective:task.objective, attachments:attachments(task,text),
  }));
  const responsibility = !manager && mode === 'node' ? changed('node:'+node.id,'node',text('nodeLabel'),text('nodeText',{
    nodeTitle:node.title, condition:node.type === 'condition', description:node.description,
    deliverable:node.deliverable, paths:node.artifactPaths?.join('、') || text('defaultPaths'),
  })) : '';
  const assignments = messages.filter(row => row.sender?.type === 'human' && row.recipient?.type === 'agents' && delivery.messageIds?.includes(row.id))
    .map(row => text('assignment',{recipients:row.recipient.name})).join('\n\n');
  // During a switch the complete public log already supplies background.
  // Keep the precise actionable messages even when the log was summarized.
  const targets = new Set(delivery.messageIds || []);
  const work = messages.filter(row => targets.has(row.id));
  const background = history ? [] : messages.filter(row => !targets.has(row.id));
  const label = memberLabel(roster,text);
  const referenced = new Set(messages.map(row => row.replyToMessageId).filter(Boolean));
  const render = row => messageText(row, label, material, { referenced: referenced.has(row.id) });
  const request = work.length ? messageBatch(work, text('requestLabel'), row => row.kind === 'clarification_answer' && row.originalRequest
    ? clarificationAnswerText(row, material)
    : [
      row.originalRequest && text('original',{question:quotedContext(material.value(row.originalRequest,text('originalLabel')))}),
      render(row)
    ].filter(Boolean).join('\n\n'), material) : '';
  const acceptanceInquiry = mode === 'inquiry' && run.status === 'awaiting_acceptance';
  const purpose = mode === 'manager' ? '' : text.label('purpose',mode);
  const lastError = delivery.lastError && delivery.lastErrorKind !== 'routing' && delivery.lastError.replace(/[\r\n]+/g,' · ');
  const patrol = delivery.patrol ? text(autonomous ? 'autoPatrol' : 'patrol') : '';
  const received = Boolean(targets.size && !work.length);
  const hasRequest = Boolean(purpose || lastError || delivery.continueRequested || patrol || received || request);
  const prompts = compose(text, {
    ...identity(agent,text), acceptanceInquiry, ordinaryTurn:!acceptanceInquiry,
    automation:autonomous, humanAcceptance:!autonomous,
    members:JSON.stringify(memberDirectory(roster,agent.id,text)), workflowPath:manager && workflowContext?.path,
    taskTitle:task.title?.replace(/[\r\n]+/g,' '), taskId:task.id, runId:run.id, workspace:task.workspacePath,
    cwd, separateCwd:cwd !== task.workspacePath,
    repositories:task.repositorySources?.length ? JSON.stringify(task.repositorySources) : '',
    binding:JSON.stringify(task.repositoryBindings?.[agent.id] || null),
    handover:handoverBlock(session.handover,agent.runtime,'task',{runId:run.id},history,material),
    routingError:delivery.routingError ? text('routingError',{traceId:delivery.routingError.traceId,error:delivery.routingError.message}) : '',
    goal, responsibility, assignments, ...unreadHistory(background,render,material,
      (hasEarlierUnread || background.length > 20) && text('earlierTask')),
    hasRequest:hasRequest || !delivery.routingError, defaultRequest:!hasRequest && !delivery.routingError,
    purpose, mode, nodeId:mode === 'node' && node.id, lastError, retry:delivery.continueRequested, patrol, received, request,
  });
  const memoryQuery = work.at(-1)?.content || (!delivery.patrol && !session.inputContext ? task.objective || task.title : "");
  return {...prompts, memoryQuery, inputContext, materials:[...material.materials.values()]};
}

export function communicationPrompt({ agent, context, cwd, messages, session = null, history, materialDirectory = `${cwd}/.baton/input-materials` }) {
  const { message, conversation, targetReceived } = context;
  const group = conversation.kind === "group";
  const peers = group && conversation.members.filter(m => m.id !== agent.id && (!m.status || m.status === 'active'));
  const text = loadTemplates(group ? 'group' : 'direct');
  const material = inputMaterials(materialDirectory,text);
  const label = memberLabel(conversation.members || [],text);
  const unread = history ? [] : messages.filter(item => item.id !== message.id);
  const referenced = new Set([...unread, message].map(row => row.replyToMessageId).filter(Boolean));
  const render = row => messageText(row, label, material, { directRecipient: !group && row.sender?.type === "human" ? agent : undefined, referenced: referenced.has(row.id) });
  const prompts = compose(text, {
    ...identity(agent,text),
    members:group ? JSON.stringify(peers.map(({id,name,capabilities}) => ({id,name,capabilities:capabilities?.length ? capabilities : undefined}))) : '',
    groupName:conversation.name?.replace(/[\r\n]+/g,' ') || text('unnamedGroup'), conversationId:conversation.id, cwd,
    handover:handoverBlock(session?.handover,agent.runtime,'chat',{conversationId:conversation.id},history,material),
    ...(group && unreadHistory(unread,render,material,(context.hasEarlierUnread || unread.length > 20) && text('earlierGroup',{conversationId:conversation.id}))),
    laterHuman:group && context.laterHuman?.length
      ? quotedContext(messageBatch(context.laterHuman,text('historyLabel'),render,material)) : '',
    received:targetReceived, messageNumber:messageNumber(message.sequence,message.id),
    replyNumber:targetReceived && messageNumber(message.replyToSequence,message.replyToMessageId),
    request:targetReceived ? '' : render(message),
  });
  return {...prompts, memoryQuery:message.content, materials:[...material.materials.values()]};
}
