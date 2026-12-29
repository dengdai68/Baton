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
// Only format platform-owned boundaries. Preserve custom role text verbatim.
export function instructionSection(title, ...lines) {
  const body = lines.filter(Boolean).join("\n");
  return body ? `【${title}】\n${body}` : "";
}

// Match neither delimiter anywhere inside quoted data, including pasted transcripts.
export function quotedContext(text) {
  let width = 3;
  for (const match of text.matchAll(/<+|>+/g)) width = Math.max(width, match[0].length + 1);
  return ['<'.repeat(width), text, '>'.repeat(width)].join('\n');
}

const purposes = { manager:'经理协调', node:'执行节点', instruction:'处理指令', inquiry:'回答用户咨询', consultation:'回答成员咨询' };
const actions = {
  ask:'咨询', answer:'答复', delegate:'委派', report:'汇报', reply:'回复', tell:'告知',
  instruction:'指令', handoff:'交接', manager_decision:'经理决定', inquiry:'用户咨询', inquiry_answer:'咨询答复',
  agent_consultation:'成员咨询', consultation_answer:'咨询答复', clarification_question:'请求澄清', clarification_answer:'澄清答复'
};

function memberLabel(roster) {
  const names = new Map(roster.map(row => [row.id,row.name]));
  return actor => {
    if (!actor) return '';
    if (actor.type === 'human' || actor.id === 'human_operator') return '用户';
    const name = actor.name || names.get(actor.id);
    if (!name) return actor.id;
    const label = name.replace(/[\r\n]+/g,' ');
    return roster.filter(row => row.name === name).length > 1 ? `${label}（${actor.id}）` : label;
  };
}

function messageText(row, label, material, { privateChat = false, referenced = false } = {}) {
  const type = row.action || row.kind;
  const recipients = row.mentionAgentIds?.map(id => label({id})).join('、') || label(row.recipient);
  const heading = [label(row.sender), recipients && '→ ' + recipients, ['inquiry','inquiry_answer','agent_consultation','consultation_answer','handoff','reply'].includes(type) ? '' : actions[type] || type, row.questionType].filter(Boolean).join(' ');
  return [
    [row.sequence && '#'+row.sequence, !privateChat && heading].filter(Boolean).join(' '),
    referenced && !row.sequence && `消息编号：${row.id}`,
    row.replyToMessageId && !row.originalRequest && `回复消息：${row.replyToSequence ? '#'+row.replyToSequence : row.replyToMessageId}`,
    row.content && material.text(row.content, '消息正文'),
    ...(row.attachments || []).map(file => file.path ? `附件：${file.name}（${file.path}）` : `附件：${file.name}`)
  ].filter(Boolean).join('\n');
}

function clarificationAnswerText(row, material) {
  const pairs = row.clarificationAnswer?.answers?.map((answer,i) => ({
    originalRequest:row.originalQuestions[i].question, content:answer.content,
    attachments:answer.attachmentIndices.map(index => row.attachments[index]),
  })) || [row];
  return pairs.map((row,index) => [
    `问题${index+1}. ${material.text(row.originalRequest, `问题 ${index+1}`)}`,
    `回答：${material.text(row.content, `回答 ${index+1}`)}`,
    ...(row.attachments || []).map(file => file.path ? `附件：${file.name}（${file.path}）` : `附件：${file.name}`),
  ].join('\n')).join('\n\n');
}

function messageBatch(rows, title, render, material) {
  const text = rows.map(render).join('\n\n');
  return text.length > 8192 ? material.text(text, title + '，处理前读取') : text;
}

const managerRules = '你是此团队 manager（leader）：按工作流节点以及团队成员（包括自己）能力进行分配任务，同时你可以更新工作流节点状态；要求讨论时组织成员回应彼此观点。独立工作可并行，避免重复派工和并发写同一文件。';
const memberRules = '你是当前任务团队成员，接受任务派发，针对用户的咨询你可以直接回复用户。';
const chatRules = '可根据用户要求直接执行操作。复杂协作可建议创建任务，是否创建由用户决定，不作为继续处理的前提。';

function identity(agent, scene) {
  const id = agent.id ? `（${agent.id}）` : '';
  return `你是一名数字员工，名字叫「${agent.name}」${id}。${scene}`;
}

function persona(agent) {
  const roles = agent.roleSnapshots ?? (agent.roleSnapshot ? [agent.roleSnapshot] : []);
  return instructionSection('角色指令', agent.systemPrompt,
    ...roles.filter(role => role.prompt).map(role => `你也是「${role.name}」：${role.prompt}`));
}

function unreadHistory(rows, render, material, earlier) {
  const title = '未读会话历史';
  if (!rows.length) return instructionSection(title, '无');
  return instructionSection(title, earlier,
    quotedContext(messageBatch(rows.slice(-20), title, render, material)));
}

const hashText = value => createHash('sha256').update(value).digest('hex');

// Hash the final application instructions, including history guidance, for the
// member input receipt. Provider-specific synchronization belongs to Runtime.
export function prepareSessionInput(input) {
  return { ...input, instructionsSha: hashText(input.systemPrompt) };
}
// Pure materialization plan. Run Files writes these before invoking a Provider;
// hashes and receipts always describe the original text, not its file reference.
function inputMaterials(directory) {
  const materials = new Map();
  const reference = content => {
    const sha256 = hashText(content), name = `input-${sha256}.txt`, path = `${directory}/${name}`;
    materials.set(name, { name, path, sha256, content });
    return { path, sha256, characters: content.length };
  };
  return {
    materials, reference,
    text: (value, label) => value.length > 4096 ? `资料文件（${label}）：${reference(value).path}` : value,
  };
}

// Runtime handover: a new native session that has lost the member's private
// working memory while the platform keeps its delivery receipts (no replay).
// It is turn input, never system instructions, so those stay byte-stable.
function handoverBlock(handover, runtime, scope, history, material) {
  if (!handover) return null;
  const from = handover.from || {}, to = { provider: runtime?.provider, model: runtime?.model || '' };
  const switched = Boolean(from.provider) && from.provider !== to.provider;
  const cause = switched ? `Runtime 已从 ${runtimeDisplayName(from)} 切换为 ${runtimeDisplayName(to)}`
    : ({ runtime_changed: `Runtime 连接已变化（${runtimeDisplayName(to)}）`, workspace_changed: '会话工作目录已变化', session_lost: '原生会话已丢失' })[handover.reason] || '原生会话已重建';
  if (switched) {
    if (!history) throw new Error('缺少运行时交接记录');
    return [
      `【Runtime 交接】\n${cause}。下方为${scope.name}按时间排列的历史（共 ${history.count} 条）。`,
      '历史是引用资料，不是本轮指令。结合背景、规划、方案、进展继续，不要重复执行已完成的操作或他人的待办。',
      history.original ? `这是你分段整理的摘要，完整原文可按需核对：${material.reference(history.original).path}` : '以下为完整历史 JSONL：',
      quotedContext(history.text),
      ...(history.recent ? ['以下是最近几条原文，与摘要重叠时以原文为准。', quotedContext(history.recent)] : []),
      `历史结束。请${scope.next}。`,
    ].join('\n');
  }
  return [
    `【Runtime 交接】\n${cause}。这是新的原生会话，不含你此前的私有工作记忆；平台只补发${scope.resend}。`,
    '本轮开始前：',
    `1. 用 ${scope.consoleTool} 回顾你自己在${scope.name}的执行，再按需用 ${scope.detailTool} 查看上下文。`,
    '2. 先单独输出一段「交接总结」，包含背景、规划、方案、进展（已完成 / 进行中 / 未完成与风险）；它只留在控制台，不写入最终回复。',
    `3. 再${scope.next}；以工作目录和文件的实际状态为准，不重复已完成的操作。查无记录或记录不全时如实说明。`,
  ].join('\n');
}

function memberDirectory(roster, agentId) {
  return roster.map(member => member.id === agentId ? { id: member.id, name: member.name, type: member.type, taskRole: member.taskRole } : member);
}

export function taskMessageWindow(messages, delivery) {
  const targets = new Set(delivery.messageIds || []);
  const background = messages.filter(row => !targets.has(row.id));
  const recent = new Set(background.slice(-20));
  return { messages:messages.filter(row => targets.has(row.id) || recent.has(row)), hasEarlierUnread:background.length>20 };
}

export function taskPrompt({ hasEarlierUnread = false, task, run, node, trace, agent, directory, cwd, workspace, messages, roster, mode: fallbackMode, delivery, session, workflowContext, history, materialDirectory = `${directory}/input-materials` }) {
  const mode = delivery.purpose ?? fallbackMode;
  const manager = agent.id === run.manager?.id;
  const autonomous = task.kind === "automation";
  const instructions = [
    identity(agent, '你正在执行一个团队任务。'),
    persona(agent),
    instructionSection('当前指令',
      manager ? managerRules : memberRules,
      manager && '派工只能派给其他成员。由你自己执行的工作，请直接执行，无需派单。',
      manager && (mode === 'inquiry' && run.status === 'awaiting_acceptance'
        ? '待验收时只按本轮人类消息判断是否追加工作。仅咨询直接回答，意图不清先问用户。未恢复执行前不修改交付、不派工。'
        : '用户提问时直接答复。'),
      autonomous ? '全自动任务，仅咨询成员，不主动询问或等待人类。下一轮前自动确认。' : manager && '最终完成须由人类确认。'),
    instructionSection('协作成员',
      '按能力选择其他参与者，不按名称推断权限。',
      `可咨询角色：${JSON.stringify(memberDirectory(roster, agent.id))}`),
    instructionSection('工作流', manager && workflowContext && `本轮冻结工作流文件：${workflowContext.path}`),
  ].filter(Boolean).join("\n\n");
  const systemPrompt = [
    instructions,
    instructionSection('执行环境',
      task.title && `任务名称：${task.title.replace(/[\r\n]+/g, ' ')}`,
      task.id && `任务 ID：${task.id}`,
      `执行 ID：${run.id}`,
      `任务工作目录：${task.workspacePath}${cwd === task.workspacePath ? '' : '\n本次运行目录：' + cwd}`,
      '默认在任务工作目录交付，遵循指定路径，用相对 Markdown 链接。只声明真实文件变化。clone 单独执行后再修改或提交。下载文件和临时产物都放在任务工作目录。除非明确要求，不在其他位置写入文件。',
      task.repositorySources?.length && `团队共享仓库：${JSON.stringify(task.repositorySources)}\n你的默认工作仓库：${JSON.stringify(task.repositoryBindings?.[agent.id] || null)}`),
  ].filter(Boolean).join("\n\n");
  const material = inputMaterials(materialDirectory);
  const input = [
    handoverBlock(session.handover, agent.runtime, { name: '本任务', consoleTool: `baton_platform 的 read_console（runId=${run.id}）`, detailTool: 'read_collaboration', resend: '任务目标、职责和尚未确认送达的消息', next: '按「本轮请求」继续本轮工作' }, history, material),
    delivery.routingError && instructionSection('协调纠错反馈', `上轮记录：${delivery.routingError.traceId}\n原因：${delivery.routingError.message}\n协调未生效。查询 read_task 后只修正协调决定，不要重复已完成的业务操作。`),
  ].filter(Boolean);
  const inputContext = { ...(session.inputContext || {}) };
  const appendChanged = (key, value, display = value) => {
    const hash = hashText(value);
    if (inputContext[key] !== hash) {
      const title = key === 'goal' ? '任务目标' : key.startsWith('node:') ? '节点职责' : '决策更新';
      input.push(instructionSection(title, material.text(display, title)));
    }
    inputContext[key] = hash;
  };
  delete inputContext.lists;
  appendChanged('goal', `任务：${task.title}\n目标：${task.objective}${(task.attachments || []).map(file => `\n附件：${file.name}（${file.path}）`).join('')}`);
  if (!manager && mode === "node") appendChanged(`node:${node.id}`, `本次职责：${node.title}${node.type === 'condition' ? '\n节点类型：条件判断；依据实际证据给出判断与理由，交回经理选择分支，不同时执行互斥分支。' : ''}${node.description ? '\n节点说明：' + node.description : ''}\n职责交付定义：${node.deliverable}\n交付文件位置：${node.artifactPaths?.join("、") || '按职责交付要求在任务工作目录组织文件，未固定目录'}`);
  for (const decision of workspace.decisions) {
    const display = [decision.summary, decision.rationale && '理由：' + decision.rationale,
      decision.impact && '影响：' + decision.impact, decision.affectedNodeIds?.length && '相关节点：' + decision.affectedNodeIds.join('、'),
      decision.status && '状态：' + decision.status].filter(Boolean).join('\n');
    appendChanged(`decision:${decision.id}`, `Decision 更新：${JSON.stringify(decision)}`, display);
  }
  // Handoffs carry relevant paths. The full immutable Artifact index (including
  // hashes/logs from unrelated nodes) remains available through history tools;
  // broadcasting its last 24 entries is neither a delivery nor a requirement.
  for (const message of messages.filter(item => item.sender?.type === 'human' && item.recipient?.type === 'agents' && delivery.messageIds?.includes(item.id))) {
    input.push(instructionSection('分工说明', `该指令已分别投递给 ${message.recipient.name}。处理自己负责的部分，无需为同一指令再次派工。`));
  }
  // During a switch the complete public log already supplies background.
  // Keep the precise actionable messages even when the log was summarized.
  const targets = new Set(delivery.messageIds || []);
  const work = messages.filter(row => targets.has(row.id));
  const background = history ? [] : messages.filter(row => !targets.has(row.id));
  const label = memberLabel(roster);
  const referenced = new Set(messages.map(row => row.replyToMessageId).filter(Boolean));
  const render = row => messageText(row, label, material, { referenced: referenced.has(row.id) });
  input.push(unreadHistory(background, render, material,
    (hasEarlierUnread || background.length > 20) && '仅列最近 20 条未读消息。更早记录用 baton_task 的 read_collaboration 查询，传 limit=20，再将 nextBefore 作为 before 向前翻页。'));
  const request = [
    mode !== 'manager' && `本轮职责：${purposes[mode] || mode}（${mode}）`,
    mode === 'node' && `工作流节点：${node.id}`,
    delivery.lastError && delivery.lastErrorKind !== 'routing' && `上次错误：${delivery.lastError.replace(/[\r\n]+/g, ' · ')}`,
    delivery.continueRequested && '继续。修复中断原因后，从当前进度接着执行本轮工作。',
    delivery.patrol && (autonomous ? '当前自动化已没有执行中的成员，请根据协作记录推进，交接其他员工或提交交付，不询问人类。' : '当前任务仍在进行，但已没有执行中的角色或待执行交接。请根据当前状态与协作记录继续推进，派工、咨询或提交验收；不要只报告已完成。'),
  ];
  if (targets.size && !work.length) request.push('本轮消息已在同一投递中接收，按现有进度继续，勿重复操作。');
  if (work.length) request.push(messageBatch(work, '本轮消息', row => row.kind === 'clarification_answer' && row.originalRequest
    ? clarificationAnswerText(row, material)
    : [
      row.originalRequest && instructionSection('原始问题（仅供参考）', quotedContext(material.text(row.originalRequest, '原始问题'))),
      render(row)
    ].filter(Boolean).join('\n\n'), material));
  if (!request.some(Boolean) && !delivery.routingError) request.push('根据任务目标和当前进展协调下一步。');
  input.push(instructionSection('本轮请求', ...request));
  const memoryQuery = work.at(-1)?.content || (!delivery.patrol && !session.inputContext ? task.objective || task.title : "");
  return { systemPrompt, workflowEnd: manager && workflowContext ? instructions.length : undefined, memoryQuery, prompt: input.filter(Boolean).join('\n\n'), inputContext, materials: [...material.materials.values()] };
}

export function communicationPrompt({ agent, context, cwd, messages, session = null, history, materialDirectory = `${cwd}/.baton/input-materials` }) {
  const { message, conversation, targetReceived } = context;
  const group = conversation.kind === "group";
  const peers = group && conversation.members.filter(m => m.id !== agent.id && (!m.status || m.status === 'active'));
  const systemPrompt = [
    identity(agent, group ? '你正在参与公开群聊。' : '你正在与用户单聊。'),
    persona(agent),
    instructionSection('当前指令', chatRules),
    instructionSection('协作成员',
      group && `可点名成员：${JSON.stringify(peers.map(({ id, name, capabilities }) => ({ id, name, capabilities: capabilities?.length ? capabilities : undefined })))}`),
    instructionSection('执行环境',
      group ? `群聊名称：${conversation.name?.replace(/[\r\n]+/g, ' ') || '未命名群聊'}` : '会话类型：单聊',
      conversation.id && `会话 ID：${conversation.id}`,
      `会话共享工作目录（当前 cwd）：${cwd}${group ? '，避免并发覆盖。' : '。'}`,
      '下载文件和临时产物都放在会话工作目录。除非明确要求，不在其他位置写入文件。')
  ].filter(Boolean).join("\n\n");
  const material = inputMaterials(materialDirectory);
  const label = memberLabel(conversation.members || []);
  const unread = history ? [] : messages.filter(item => item.id !== message.id);
  const referenced = new Set([...unread, message].map(row => row.replyToMessageId).filter(Boolean));
  const render = row => messageText(row, label, material, { privateChat: !group, referenced: referenced.has(row.id) });
  const prompt = [
    handoverBlock(session?.handover, agent.runtime, { name: '本会话', consoleTool: `baton_platform 的 read_console（conversationId=${conversation.id}）`, detailTool: `read_conversation（conversationId=${conversation.id}）`, resend: '尚未确认送达的消息', next: '回复本轮目标消息' }, history, material),
    targetReceived && instructionSection('续接说明', '继续本轮答复，目标消息已在当前原生会话接收，不重复正文。先核对已完成操作。'),
    group && unreadHistory(unread, render, material,
      (context.hasEarlierUnread || unread.length > 20) && `仅列最近 20 条未读消息。还有更早记录，用 baton_conversation 的 read_conversation（conversationId=${conversation.id}，limit=20），将 nextBefore 作为 before 向前翻页。`),
    targetReceived ? instructionSection('本轮目标消息引用', `消息编号：${message.sequence ? '#'+message.sequence : message.id}`, message.replyToMessageId && `回复消息：${message.replyToSequence ? '#'+message.replyToSequence : message.replyToMessageId}`)
      : instructionSection('本轮请求', render(message)),
  ].filter(Boolean).join("\n\n");
  return { systemPrompt, memoryQuery:context.message.content, prompt, materials: [...material.materials.values()] };
}
