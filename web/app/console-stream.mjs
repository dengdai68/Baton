// Console rows, trace headings, audit summaries and incremental updates.
import { usageSummary } from "/client/usage.mjs";
import { $t, $tm } from "/client/i18n.mjs";
import { runtimeLabel, RUNTIME_IDS } from "/client/runtime-providers.mjs";
import { isShellTool, EVENT_KIND_LABEL as KIND_LABEL, buildConsoleEntries, classifyEvent, displayText, formatExactTime as exactTime, isTransportFrame,
  workflowDisplay } from "/client/console-projections.mjs";
import { state } from "./state.mjs";
import { $, esc } from "./components.mjs";
import { consoleContentMarkup, observeConsoleContent } from "./console-content.mjs";

// The console shows the redacted snapshot of the exact prompt each Trace was
// dispatched with, as a per-invocation entry inside the timeline: browsing
// older invocations keeps every entry bound to its own Trace. Records predating
// the capability (or whose snapshot save failed) say so instead of
// fabricating content.
function tracePromptMarkup(trace, runId, agent = null) {
  const label = $t("本次提示词 · {0}", [trace.workflowNodeId || trace.type || $t("调用")]);
  const provider = trace.agent?.runtime?.provider || agent?.runtime?.provider;
  const sessionLabel = $t("{0} 会话 ID", [runtimeLabel(provider)]);
  const session = `<div class="console-session-id"><span>${esc(sessionLabel)}</span><code>${esc(trace.providerSessionId || $t("未记录"))}</code></div>`;
  const body = trace.promptRef
    ? `<div class="prompt-snapshot-body" data-prompt-snapshot="${esc(trace.id)}" data-content-run="${esc(runId)}"${trace.contentBase ? ` data-content-url="${esc(trace.contentBase)}/traces/${esc(
      trace.id)}/prompt"` : ""}>` +
      `<span class="muted">${$t("正在读取提示词快照…")}</span></div>${session}`
    : `<p class="tool-audit-note">${$t("该次调用未保存提示词快照。")}</p>${session}`;
  return `<div class="log-row log-row-trace-prompt"><div class="log-meta"><time class="log-time">${esc(exactTime(trace.startedAt))}</time>` +
    `<span class="log-level system">TRACE</span></div><div class="log-body">` +
    `<details data-console-key="prompt:${esc(trace.id)}" data-turn-message-id="${esc(trace.inputMessageId || trace.id)}" class="prompt-snapshot">` +
    `<summary><span class="console-tool-chevron">▶</span><strong>${esc(label)}</strong><small>${$t("本次调用提示词 · 已脱敏")}</small></summary>${body}` +
    `</details></div></div>`;
}

/** Explain when no saved prompt is available for an invocation. */
function tracePromptFallbackMarkup(traceId) {
  return `<div class="log-row log-row-trace-prompt"><div class="log-meta"><span class="log-level system">TRACE</span></div><div class="log-body">` +
    `<p class="tool-audit-note">${$t("调用的 Trace 记录不在当前读取范围内，其提示词快照不可定位。")}</p></div></div>`;
}

/** Recognize the current public audit format. */
function isCurrentRuntimeAudit(event) {
  return event?.type === "runtime.event" && event.data?.auditVersion === 2;
}

/** Choose the public summary for a runtime event. */
function runtimeAuditText(event) {
  if (event?.type === "runtime.event" && !isCurrentRuntimeAudit(event)) return $t("历史运行记录已按当前审计边界隐藏原始内容。");
  if (event?.type === "trace.failed" && event.data?.auditVersion !== 2) return $t("历史调用记录 失败原因已按当前审计边界隐藏原始内容。");
  return $tm(displayText(event)) || $t("收到运行时事件");
}

/** Identify console entries that use the historical audit format. */
function historicalAuditEntry(entry) {
  const event = entry?.type === "event" ? entry.event : null;
  return event?.type === "runtime.event" && !isCurrentRuntimeAudit(event) ? event : null;
}

/** Group adjacent historical audit entries before rendering. */
function summarizeHistoricalAuditEntries(entries) {
  const summarized = [];
  for (const entry of entries) {
    const event = historicalAuditEntry(entry);
    if (!event) { summarized.push(entry); continue; }
    const previous = summarized.at(-1);
    if (previous?.type === "historical-audit-summary") {
      previous.count += 1;
      previous.lastTimestamp = event.timestamp;
      continue;
    }
    summarized.push({ type: "historical-audit-summary", count: 1, firstTimestamp: event.timestamp, lastTimestamp: event.timestamp });
  }
  return summarized;
}

/** Render a folded historical audit group. */
function renderHistoricalAuditSummary(summary) {
  const first = exactTime(summary.firstTimestamp);
  const last = exactTime(summary.lastTimestamp);
  const time = first === last ? first : `${first} — ${last}`;
  return `<div class="log-row log-row-historical-audit"><div class="log-meta"><time class="log-time">${esc(time)}</time>` +
    `<span class="log-level">HISTORICAL</span></div><div class="log-body"><div class="historical-audit-summary">` +
    `<strong>${$t("已隐藏 {0} 条历史运行明细", [summary.count])}</strong><span>${$t("这些记录产生于当前审计边界前；原始内容不会在控制台回显。")}</span></div></div></div>`;
}

/** Render one tool call with its public facts and deferred content. */
function renderToolCall(entry, { compact = false } = {}) {
  const event = entry.event;
  const result = entry.result;
  const current = isCurrentRuntimeAudit(event);
  const toolName = current ? event.data?.toolName || result?.data?.toolName || $t("本机工具") : $t("历史工具调用");
  const resultType = String(result?.data?.providerEventType || result?.data?.presentation || "");
  const status = /error|failed/i.test(resultType) || ["failed", "error"].includes(result?.data?.status) || event.data?.status === "failed" || event.data?.status === "error"
    ? "failed" : result || event.data?.status === "completed" ? "completed" : "running";
  const rightStatus = status === "running" ? `<span class="console-tool-running" title="${$t("运行中")}"></span><span class="console-tool-lines">${$t("运行中")}</span>`
    : status === "failed" ? `<span class="console-tool-failed">${$t("失败")}</span>`
    : `<span class="console-tool-lines">${$t("已完成")}</span>`;
  const hasContent = Boolean(event.data?.contentRef || result?.data?.contentRef);
  const direct = toolName === "StructuredOutput" && hasContent;
  const tag = direct ? "div" : "details", heading = direct ? "div" : "summary";
  // Edit invocations open by default so the real diff is visible without a
  // click; data-default-open lets refresh logic respect a manual collapse.
  const defaultOpen = !direct && toolName === "Edit";
  const summary = current && event.data?.contentRef && (isShellTool(toolName) || ["read", "write"].includes(toolName.toLowerCase()))
    ? `<code class="console-tool-summary" data-console-summary="${esc(event.id)}" data-content-run="${esc(event.runId)}"${event.contentBase
      ? ` data-content-url="${esc(event.contentBase)}/console-content/${esc(event.id)}"` : ""}></code>` : "";
  const body = current && toolName.toLowerCase() === "read" && status === "completed"
    ? '<p class="tool-audit-note">Done</p>'
    : `${consoleContentMarkup(event)}${result ? consoleContentMarkup(result) : ""}`;
  const call = `<${tag} data-console-key="tool:${esc(event.id)}" data-tool-name="${esc(toolName)}"${defaultOpen ? " data-default-open open" : ""} class="console-tool-call ${direct
    ? "structured-output" : ""} ${status === "running" ? "pending" : ""} ${status === "failed" ? "failed" : ""}"><${heading}${direct ? ' class="console-tool-heading"' : ""}>${direct
    ? "" : '<span class="console-tool-chevron">▶</span>'}` +
    `<strong>${esc(toolName)}</strong>${summary}${rightStatus}</${heading}>` +
    `<div class="console-tool-body">${body}${!hasContent ? `<p class="tool-audit-note">${$t("此记录当时仅保存工具名称、状态与关联；参数和输出未保存。")}</p>` : ""}</div>` +
    `</${tag}>`;
  if (compact) return `<div class="console-tool-group-item">${call}</div>`;
  const time = exactTime(event.timestamp);
  return `<div class="log-row log-row-tool"><div class="log-meta"><time class="log-time">${esc(time)}</time><span class="log-level tool">TOOL</span></div><div class="log-body">${call}</div></div>`;
}

/** Render a standalone tool entry and its recorded result. */
function renderToolEntry(entry) {
  return renderToolCall(entry);
}

/** Render related tool calls as a single console group. */
function renderToolGroup(group) {
  const toolName = isCurrentRuntimeAudit(group.tools[0].event) ? group.toolName : $t("历史工具调用");
  const time = exactTime(group.timestamp);
  const defaultOpen = isShellTool(toolName) || ["read", "write"].includes(toolName.toLowerCase());
  return `<div class="log-row log-row-tool-group"><div class="log-meta"><time class="log-time">${esc(time)}</time>` +
    `<span class="log-level tool">TOOL ×${group.tools.length}</span></div><div class="log-body">` +
    `<details data-console-key="group:${esc(group.tools[0].event.id)}"${defaultOpen ? " data-default-open open" : ""} class="console-tool-group">` +
    `<summary><span class="console-tool-chevron">▶</span><span class="console-tool-symbol">›</span><strong>${esc(toolName)}</strong>` +
    `<span class="tool-group-count">×${group.tools.length}</span><code class="console-tool-preview">${$t("状态摘要")}</code></summary>` +
    `<div class="console-tool-group-body">${group.tools.map((entry) => renderToolCall(entry, { compact: true })).join("")}</div></details></div>` +
    `</div>`;
}

/** Show the recorded session metadata for a console entry. */
function consoleSessionMarkup(event, trace, agent) {
  const created = event.type === 'session.created', resumed = event.type === 'session.resumed';
  const initialized = event.type === 'runtime.event' && event.data?.auditVersion === 2 && (event.data.providerEventType === 'thread.started' || (event.data.providerEventType === 'system'
    && event.data.subtype === 'init'));
  if (!created && !resumed && !initialized) return '';
  if (trace && (trace.id !== event.data?.traceId || trace.agentId !== event.actor?.id)) return '';
  const provider = trace?.agent?.runtime?.provider || agent?.runtime?.provider;
  if (!RUNTIME_IDS.includes(provider)) return '';
  const label = runtimeLabel(provider);
  let id = trace?.providerSessionId || (provider === 'claude-code' || resumed ? event.data?.sessionId : null);
  // Codex allocates its native thread ID only on thread.started. Its initial
  // platform placeholder must never be presented as a resumable provider ID.
  if (provider === 'codex' && created && (!trace?.providerSessionId || (trace.sessionMode !== 'resume' && trace.providerSessionId === event.data?.sessionId))) id = null;
  if (!id) return `<small class="console-session-id">${$t("{0} 会话 ID：{1}", [label, created ? $t("等待 Provider 初始化") : $t("未记录")])}</small>`;
  return `<div class="console-session-id"><span>${$t("{0} 会话 ID", [label])}</span><code>${esc(id)}</code></div>`;
}

/** Render an event according to its public presentation type. */
function renderChatEvent(event, trace, agent) {
  const kind = event.type === "trace.failed" ? "error" : classifyEvent(event);
  const time = exactTime(event.timestamp);
  const text = runtimeAuditText(event);
  const providerType = event.data?.providerEventType || "system";
  const legacyRuntime = event.type === "runtime.event" && !isCurrentRuntimeAudit(event);
  const recordType = legacyRuntime ? "HISTORICAL EVENT" : event.data?.presentation === "thinking" ? "THINKING" : providerType === "assistant" ? "TEXT" : providerType === "user"
    ? "USER EVENT" : providerType === "stderr" ? "STDERR" : (KIND_LABEL[kind] || providerType).toUpperCase();
  const meta = `<time class="log-time">${esc(time)}</time><span class="log-level ${kind}">${esc(recordType)}</span>`;
  let body = "";
  if (legacyRuntime) {
    body = `<div class="log-message">${esc(text)}</div>`;
  } else if (kind === "tool") {
    return renderToolEntry({ type: "tool", event, result: null });
  } else if (event.data?.contentRef) {
    body = consoleContentMarkup(event);
  } else if (event.type === "runtime.event" && providerType === "assistant") {
    body = `<div class="log-message">${esc(text)}</div><small class="tool-audit-note">${$t("此记录当时未保存正文或思考内容，仅有状态摘要。")}</small>`;
  } else if (kind === "deliver") {
    body = `<div class="log-message deliver">✓ ${esc(text)}</div>`;
  } else if (kind === "thinking") {
    body = `<div class="log-message">${esc(text)}</div>`;
  } else if (kind === "error") {
    body = `<div class="log-message error">${esc(text)}</div>`;
  } else {
    body = `<div class="log-message">${esc(text)}</div>`;
  }
  return `<div class="log-row"><div class="log-meta">${meta}</div><div class="log-body">${body}${consoleSessionMarkup(event, trace, agent)}</div></div>`;
}

/* 初次进入跟随最新；后续由 Run 的本地阅读状态决定是否跟随。 */
function updateConsoleRows(stream, rows, identity, traceById, showEmpty) {
  if (stream.dataset.consoleIdentity !== identity) { stream.replaceChildren(); stream.dataset.consoleIdentity = identity; }
  // An empty console is a plain centered state, not an execution card.
  if (!rows.length) {
    stream.querySelectorAll(':scope > .console-execution').forEach(node => node.remove());
    const empty = stream.querySelector(':scope > .console-empty-state');
    if (!showEmpty) empty?.remove();
    else if (!empty) stream.insertAdjacentHTML("beforeend", `<div class="directory-empty console-empty-state" role="status"><strong>${$t("尚无执行内容")}</strong><span>${$t(
      "正文、思考、工具调用和异常将在这里显示。")}</span></div>`);
    return;
  }
  stream.querySelector(':scope > .console-empty-state')?.remove();
  const existing = new Map([...stream.querySelectorAll('[data-console-row]')].map(node => [node.dataset.consoleRow, node]));
  const existingGroups = new Map([...stream.children].filter(node => node.dataset.consoleExecution).map(node => [node.dataset.consoleExecution, node]));
  const groups = [], occurrences = new Map();
  for (const row of rows) {
    // Keep chronological order, even if two invocations interleave. A later
    // contiguous segment gets its own card, not a reordered or synthetic Trace.
    let group = groups.at(-1);
    if (!group || group.traceId !== row.traceId) {
      const id = row.traceId || 'unlinked', occurrence = occurrences.get(id) || 0;
      occurrences.set(id, occurrence + 1);
      group = {key:`${id}:${occurrence}`, traceId:row.traceId, rows:[]}; groups.push(group);
    }
    group.rows.push(row);
  }
  let previousGroup = stream.querySelector('.console-history-controls');
  for (const group of groups) {
    let card = existingGroups.get(group.key);
    if (!card) {
      card = document.createElement('details'); card.className = 'console-execution';
      card.dataset.consoleExecution = group.key; card.dataset.consoleKey = `execution:${group.key}`;
      card.dataset.defaultOpen = ''; card.open = true;
      card.innerHTML = '<summary class="console-execution-heading"></summary><div class="console-execution-rows"></div>';
    }
    const trace = traceById.get(group.traceId), start = trace?.startedAt || trace?.createdAt;
    const status = trace?.status ? ({running:$t("执行中"),completed:$t("已结束"),failed:$t("失败"),cancelled:$t("已取消")}[trace.status] || trace.status) : '';
    const nodeId = trace?.workflowNodeId;
    const nodeTitle = nodeId && (workflowDisplay(state.workspace?.run?.task.workflowSnapshot)?.nodes?.find(node => node.id === nodeId)?.title || nodeId);
    const header = `<span class="console-tool-chevron">▶</span><strong>${group.traceId ? $t("执行") : $t("记录")}</strong>
      ${trace ? `<small>${esc(usageSummary(trace.usage,trace.sessionMode))}</small>` : ''}
      ${nodeTitle ? `<span class="console-execution-node">${esc(nodeTitle)}</span>` : ''}
      ${start ? `<time title="${esc(exactTime(start))}">${esc(exactTime(start))}</time>` : ''}
      <small>${$t("当前已加载 {0} 条", [group.rows.filter(row=>!row.prompt && row.key !== 'empty').length])}</small>
      ${status ? `<span class="console-execution-status" data-status="${esc(trace.status)}">${esc(status)}</span>` : ''}`;
    const heading = card.querySelector(':scope > summary');
    if (heading.innerHTML !== header) heading.innerHTML = header;
    if (card !== (previousGroup ? previousGroup.nextSibling : stream.firstChild)) stream.insertBefore(card, previousGroup ? previousGroup.nextSibling : stream.firstChild);
    previousGroup = card; existingGroups.delete(group.key);
    const container = card.querySelector(':scope > .console-execution-rows');
    let previous = null;
    for (const row of group.rows) {
      let node = existing.get(row.key);
      if (!node || node.consoleSource !== row.html) {
        const template = document.createElement('template'); template.innerHTML = row.html;
        const fresh = template.content.firstElementChild;
        // Log metadata keeps the full timestamp as an accessible tooltip while
        // the row uses the design's right-aligned clock and a small type glyph.
        const meta = fresh.querySelector(':scope > .log-meta'), body = fresh.querySelector(':scope > .log-body');
        if (meta && body) {
          const time = meta.querySelector('time'), level = meta.querySelector('.log-level');
          if (time) { time.title = time.textContent; time.textContent = time.textContent.split(' ').at(-1); fresh.append(time); }
          if (level) { const kind = level.textContent; level.title = kind; level.setAttribute('aria-label',kind); level.textContent = level.classList.contains('tool')
            ? '⌘' : level.classList.contains('error') ? '!' : level.classList.contains('thinking') ? '◌' : '·'; }
        }
        if (node) {
          for (const content of node.querySelectorAll('[data-console-content], [data-console-summary], [data-prompt-snapshot]')) {
            const attr = content.hasAttribute('data-console-content') ? 'data-console-content' : content.hasAttribute('data-console-summary') ? 'data-console-summary' : 'data-prompt-snapshot';
            const replacement = [...fresh.querySelectorAll(`[${attr}]`)].find(item => item.getAttribute(attr) === content.getAttribute(attr) && item.dataset.contentRun === content.dataset.contentRun);
            if (replacement) replacement.replaceWith(content);
          }
          for (const details of fresh.querySelectorAll('details[data-console-key]')) {
            const old = [...node.querySelectorAll('details[data-console-key]')].find(item => item.dataset.consoleKey === details.dataset.consoleKey);
            if (old) details.open = old.open;
          }
          node.replaceWith(fresh);
        }
        node = fresh; node.dataset.consoleRow = row.key; node.consoleSource = row.html;
      }
      if (node !== (previous ? previous.nextSibling : container.firstChild)) container.insertBefore(node, previous ? previous.nextSibling : container.firstChild);
      previous = node; existing.delete(row.key);
    }
  }
  for (const node of existing.values()) node.remove();
  for (const node of existingGroups.values()) node.remove();
}

/** Build the chronological console from saved events and trace boundaries. */
function renderChatStream(events, agent, { traceId = null, hasMore = false, boundary = null, historical = false, showEmpty = true, stream = $("#trace-stream"), runId = state.selectedRunId,
  traces = null } = {}) {
  if (!stream) return;
  // Collaboration content has its own view; echoing message.sent here repeats
  // the Provider's final TEXT as a second, misleading "system" response.
  const list = events.filter((event) => event.actor?.id === agent.id && event.type !== "message.sent" && !isTransportFrame(event)).sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  const entries = summarizeHistoricalAuditEntries(buildConsoleEntries(list));
  const workspaceTraces = traces || (state.workspace?.run?.id === runId ? state.workspace.traces || [] : []);
  const traceById = new Map(workspaceTraces.map((trace) => [trace.id, trace]));
  const entryTraceId = (entry) => entry.type === "tool-group" ? entry.tools[0].event.data?.traceId : entry.event?.data?.traceId || null;
  const timestamp = (value) => { const time = Date.parse(value); return Number.isFinite(time) ? time : null; };
  const entryTime = (entry) => timestamp(entry.event?.timestamp || entry.timestamp || entry.firstTimestamp);
  // Page boundaries come from the raw member page, including hidden transport
  // frames. A prompt is an ordinary timestamped entry, not a header for a
  // partially loaded invocation. Reveal it only when history reaches its time.
  const pageTimes = events.filter((event) => event.actor?.id === agent.id).map((event) => timestamp(event.timestamp)).filter((time) => time !== null);
  const windowStart = timestamp(boundary) ?? (pageTimes.length ? Math.min(...pageTimes) : null);
  const windowEnd = historical && pageTimes.length ? Math.max(...pageTimes) : null;
  const starts = new Set(events.filter(event => ["trace.started", "communication.started"].includes(event.type)).map(event => event.data?.traceId));
  const encountered = new Map();
  const rows = [];
  for (const entry of entries) {
    const currentTraceId = entryTraceId(entry);
    if (currentTraceId && !encountered.has(currentTraceId)) encountered.set(currentTraceId, entryTime(entry));
    const firstEvent = entry.type === "tool-group" ? entry.tools[0].event : entry.event;
    const callId = firstEvent?.data?.toolUseId || firstEvent?.data?.toolResultId;
    const key = callId ? `tool:${currentTraceId}:${callId}` : firstEvent?.id || `historical:${currentTraceId}:${entryTime(entry)}`;
    rows.push({ key, traceId: currentTraceId, time: entryTime(entry), html: entry.type === "historical-audit-summary" ? renderHistoricalAuditSummary(entry) : entry.type === "tool"
      ? renderToolEntry(entry) : entry.type === "tool-group" ? renderToolGroup(entry) : renderChatEvent(entry.event, traceById.get(currentTraceId), agent) });
  }
  const candidates = new Set([...encountered.keys(), ...workspaceTraces.filter((trace) => trace.agentId === agent.id).map((trace) => trace.id)]);
  for (const id of candidates) {
    if (traceId && id !== traceId) continue;
    const trace = traceById.get(id);
    const time = timestamp(trace?.startedAt) ?? encountered.get(id) ?? null;
    if (!traceId && windowEnd !== null && time > windowEnd) continue;
    if (!traceId && hasMore && !starts.has(id) && (time === null || (windowStart !== null && time < windowStart))) continue;
    rows.push({ key: `prompt:${id}`, traceId: id, time, prompt: true, html: trace ? tracePromptMarkup(trace, runId, agent) : tracePromptFallbackMarkup(id) });
  }
  rows.sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity) || Number(Boolean(b.prompt)) - Number(Boolean(a.prompt)));
  updateConsoleRows(stream, rows, `${runId}:${agent.id}:${traceId || ""}`, traceById, showEmpty);
  queueMicrotask(() => observeConsoleContent(stream));
}

export { runtimeAuditText, renderChatStream };
