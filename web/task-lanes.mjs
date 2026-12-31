import { htmlSlots, html, setHtml } from "./html.mjs";
// Collaboration lanes: the sequence view of one Run, following the approved
// design in .interface-design/redesign/pages/task-lanes.html. Every member owns
// a lifeline; messages are arrows between lifelines, executions are activation
// bars and file snapshots are marks on the bars, while the trailing column
// explains each row. The timeline endpoint owns classification, ordering and
// cross-record IDs; this module only lays facts out and never changes state.
import { $t, $tm, intlLocale } from '/client/i18n.mjs';
import { formatExactTime, inquiryMemberLabel, partyName } from '/client/console-projections.mjs';
import { communicationDayLabel } from './communication.js';

const PAGE = 40;
const ROW_H = { more: 34, day: 34, gap: 26, msg: 52, file: 30, fail: 52 };
const NOW_H = 44;
const HEAD_H = 63; // sticky lane header: 7 + 47 + 8 plus its 1px rule
const GAP_MS = 15 * 60 * 1000; // quieter periods get a "N 分钟后" row
const FULL_DRAW = 6000; // bodies up to this height are drawn at once
const SNAP = 480; // taller bodies redraw in steps around the viewport
const NS = 'http://www.w3.org/2000/svg';
const identityColors = new Set(['violet', 'blue', 'cyan', 'orange', 'green', 'system']);
/** Accept only CSS variables produced by the identity palette. */
function laneColor(value) {
  return /^(?:var\(--accent\)|var\(--av-(?:violet|blue|cyan|orange|green|system)\))$/.test(value) ? value : "var(--av-system)";
}
const questionKinds = new Set(['question', 'consult', 'inquiry']);

/** Stroke icons shared with the design prototype (assets/icons.js). */
const ICONS = {
  list: html`<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01" stroke-width="2.4"/>`,
  branch: html`<circle cx="7" cy="6" r="2.2"/><circle cx="7" cy="18" r="2.2"/><circle cx="17" cy="8" r="2.2"/><path d="M7 8.2v7.6M17 10.2c0 3.5-4.5 3-8.3 6"/>`,
  file: html`<path d="M6.5 3.5h7l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-9.5A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M13.5 3.5v4h4"/>`,
  folder: html`<path d="M3.5 6.5a1.5 1.5 0 0 1 1.5-1.5h4.5l2 2H19a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/>`,
  play: html`<path d="M8 5.5v13l10.5-6.5z"/>`,
  stop: html`<rect x="6.5" y="6.5" width="11" height="11" rx="1.5"/>`,
  'arrow-down': html`<path d="M12 5v14M6 13l6 6 6-6"/>`,
  'arrow-right': html`<path d="M5 12h14M13 6l6 6-6 6"/>`,
  flag: html`<path d="M5.5 20.5V4.5"/><path d="M5.5 5h11l-2 3.5 2 3.5h-11"/>`,
  message: html`<path d="M4.5 5h15A1.5 1.5 0 0 1 21 6.5v9a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5V17h-1A1.5 1.5 0 0 1 3 15.5v-9A1.5 1.5 0 0 1 4.5 5z"/>`,
  handoff: html`<path d="M4 12h12M12 7l5 5-5 5"/><path d="M20 5v14"/>`,
  question: html`<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.7M12 16.8v.2"/>`,
  reply: html`<path d="M9.5 14.5L5 10l4.5-4.5"/><path d="M5 10h9a5 5 0 0 1 5 5v3"/>`,
  'user-check': html`<circle cx="10" cy="8.5" r="3.5"/><path d="M3.5 19.5a6.5 6.5 0 0 1 11.6-4"/><path d="M15.5 18l2 2 3.5-4"/>`,
  clock: html`<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>`,
  check: html`<path d="M5.5 12.5l4.2 4.2 8.8-9.2"/>`,
  x: html`<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>`,
  'x-circle': html`<circle cx="12" cy="12" r="8.5"/><path d="M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6"/>`,
  pause: html`<circle cx="12" cy="12" r="8"/><path d="M10 9v6M14 9v6" stroke-width="1.9"/>`,
  terminal: html`<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M7.5 9.5l3 2.5-3 2.5M12.5 15h4"/>`,
  'st-attention': html`<circle cx="12" cy="12" r="8"/><path d="M12 7.8v5M12 16.2v.1" stroke-width="2"/>`,
  'st-review': html`<circle cx="12" cy="12" r="8"/><path d="M8.6 12.2l2.3 2.3 4.4-4.6" stroke-width="1.9"/>`,
  'st-failed': html`<circle cx="12" cy="12" r="9" fill="currentColor" stroke="none"/><path d="M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6" style="stroke:var(--bg-raised)" stroke-width="2"/>`,
};

/** Inline SVG icon (sized by CSS); used by the lanes and the Run workspace toolbar. */
export function laneIcon(name, extra = '') {
  return html`<svg class="tl-icon ${extra}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name] || ''}</svg>`;
}

/**
 * Presentation of one timeline kind: arrow label, tag icon and tone, line style
 * (return = dashed, consult = dotted) and the label floated over the receiving
 * lane. Classification itself stays on the server.
 */
function kindStyle(kind) {
  switch (kind) {
    case 'mention': return { arrow: $t("点名"), icon: 'message', tone: 'accent', float: $t("点名") };
    case 'handoff': return { arrow: $t("交接"), icon: 'handoff', tone: '', line: 'return', packet: 'check' };
    case 'consult': return { arrow: $t("咨询"), icon: 'question', tone: 'violet', line: 'consult', float: $t("咨询") };
    case 'reply': return { arrow: $t("答复"), icon: 'reply', tone: '', line: 'return' };
    case 'question': return { arrow: $t("提问"), icon: 'question', tone: 'attention', line: 'consult', attention: true, float: $t("新问题") };
    case 'answer': return { arrow: $t("答复"), icon: 'reply', tone: 'accent', line: 'return' };
    case 'inquiry': return { arrow: $t("咨询"), icon: 'question', tone: 'accent', line: 'consult' };
    case 'inquiry_answer': return { arrow: $t("答复"), icon: 'reply', tone: '', line: 'return' };
    case 'decision': return { arrow: $t("决策"), icon: 'flag', tone: '' };
    case 'run_started': return { arrow: $t("任务开始"), icon: 'flag', tone: 'accent', milestone: true };
    case 'run_awaiting_acceptance': return { icon: 'user-check', tone: 'attention', attention: true, milestone: true, float: $t("待验收") };
    case 'run_completed': return { icon: 'check', tone: 'done', milestone: true };
    case 'run_failed': return { icon: 'x-circle', tone: 'failed', milestone: true };
    case 'run_paused': case 'run_blocked': return { icon: 'pause', tone: '', milestone: true };
    default: return kind.startsWith('run_') ? { icon: 'flag', tone: '', milestone: true } : { arrow: $t("消息"), icon: 'message', tone: '' };
  }
}

const FILE_TYPES = { md: 'md', markdown: 'md', js: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js', jsx: 'js', css: 'css', scss: 'css', less: 'css', json: 'json' };
const FILE_LABELS = { md: 'MD', js: 'JS', css: 'CS', test: 'T', json: 'JN' };
/** File type badge for a snapshot path; tests and specs share one type as in the design. */
function fileType(name) {
  const base = String(name || '').split('/').pop().toLowerCase();
  if (/\.(test|spec)\.[a-z0-9]+$/.test(base)) return { ft: 'test', label: FILE_LABELS.test };
  const extension = base.includes('.') ? base.split('.').pop() : '';
  const ft = FILE_TYPES[extension];
  return ft ? { ft, label: FILE_LABELS[ft] } : { ft: 'other', label: (extension || '?').slice(0, 2).toUpperCase() };
}
/** Operation shown for a snapshot: a deletion, the first version, or a later revision. */
function fileOperation(row) {
  if (row.deleted) return $t("删除@@file");
  return Number(row.version) > 1 ? $t("修改") : $t("新增");
}
/** Live duration as in the design: 45 秒 · 3 分 05 秒 · 1 小时 5 分. */
function formatDuration(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return $t("{0} 秒", [seconds]);
  if (seconds < 3600) return $t("{0} 分 {1} 秒", [Math.floor(seconds / 60), String(seconds % 60).padStart(2, '0')]);
  return $t("{0} 小时 {1} 分", [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60)]);
}
/** Quiet period before a row, in whole minutes. */
function formatQuietPeriod(ms) {
  const minutes = Math.max(1, Math.round(ms / 60000));
  return minutes < 60 ? $t("{0} 分钟后", [minutes]) : $t("{0} 小时 {1} 分钟后", [Math.floor(minutes / 60), minutes % 60]);
}
/** Hour and minute of a timestamp in the interface locale. */
function clockTime(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
}
/** Rounds SVG coordinates to one decimal to keep paths short. */
function round(value) { return Math.round(value * 10) / 10; }

function svg(tag, attrs = {}) {
  const el = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  return el;
}

/** The document mark used for file snapshots (legend and graph). */
function fileMark(root, id, stroke) {
  const pen = { stroke, strokeWidth: 1.15, jiggle: .55 };
  window.drawSketchShape(root, id, ['path', 'M-5.5 -7 H1 L5.5 -2.5 V7 H-5.5 Z'], { ...pen, fill: 'var(--tl-board)' });
  window.drawSketchShape(root, id + '-fold', ['path', 'M1 -7 V-2.5 H5.5 M-3 1 H2.8 M-3 3.6 H1'], pen);
}

/** Lane order follows the design: the human first, then the manager, then members in Run order. */
function membersFor(workspace) {
  const run = workspace.run || {}, list = run.participants || [], managerId = run.manager?.id;
  const ordered = [...list.filter(person => person.type === 'human'),
    ...list.filter(person => person.type !== 'human' && person.id === managerId),
    ...list.filter(person => person.type !== 'human' && person.id !== managerId)];
  const seen = new Set(), members = [];
  for (const person of ordered) {
    if (!person.id || seen.has(person.id)) continue;
    seen.add(person.id);
    const human = person.type === 'human';
    const tone = person.color === 'amber' ? 'orange' : identityColors.has(person.color) ? person.color : 'system';
    members.push({ id: person.id, human, manager: person.id === managerId,
      name: human ? $t("你") : partyName(person.type, person.name || person.id),
      color: human ? 'var(--accent)' : `var(--av-${tone})` });
  }
  return members;
}

// Keep the original facts and trace IDs for details and console jumps. A
// continuation must consume a failure of the same delivery, never a previous
// assignment to the same employee. Recompute across page boundaries.
function laneFacts(items, pending = new Set()) {
  const facts = items.slice(), attempts = new Map(), previous = new Map();
  const runFailures = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind === 'run_failed') runFailures.push(i);
    if (item.kind === 'run_retry_requested' || item.kind === 'run_orchestration_retry_requested') {
      for (const index of runFailures) facts[index] = {...items[index], recovered:true};
      runFailures.length = 0;
    }
    if (!item.dispatchId || !item.actorId || !item.traceId) continue;
    if (item.kind === 'trace_started') attempts.set(item.traceId, {start:i});
    if (item.kind === 'trace_ended') {
      const attempt = attempts.get(item.traceId) || {};
      attempt.end = i;
      attempts.set(item.traceId, attempt);
      if (item.status === 'failed' && pending.has(item.traceId)) facts[i] = {...item, retryPending:true};
    }
  }
  // At identical timestamps the timeline sorts starts before ends. Match
  // attempts in start order so a same-millisecond retry still joins.
  for (const attempt of attempts.values()) {
    const item = items[attempt.start ?? attempt.end];
    const key = item.actorId + ':' + item.dispatchId;
    const end = previous.get(key);
    if (attempt.start !== undefined && items[end]?.status === 'failed' && items[end].timestamp <= item.timestamp) {
      facts[end] = {...items[end], recovered:true};
      facts[attempt.start] = {...item, continuationOf:items[end].traceId};
    }
    previous.set(key, attempt.end);
  }
  return facts;
}

// A tag alone is not delivery evidence (it can occur in quoted text or code).
// Keep the immutable timeline and replay data untouched.
function deliveredMention(item, id) {
  return Boolean(item.messageId && id && item.summary?.includes('<mention:' + id + '/>') &&
    item.deliveries?.some(d => d.sourceMessageId === item.messageId && d.recipientAgentId === id));
}

function laneMessage(item, members) {
  if (!item.messageId || !item.summary?.includes('<mention:')) return item;
  const summary = item.summary.replace(/<mention:([^<>\s/]+)\/>/g, (tag, id) => {
    const member = members.get(id);
    return member ? '@' + member.name : tag;
  });
  const directed = (item.messageKind === 'handoff' || item.kind === 'instruction' || item.kind === 'dispatch') &&
    deliveredMention(item, item.recipientId);
  return {...item, summary, ...(directed && {kind:'mention', title:'点名'})};
}


function pendingRetryIds(workspace) {
  return new Set((workspace.dispatches || []).filter(d => d.status === 'queued' || d.status === 'claimed')
    .flatMap(d => d.traceIds || []));
}

// Several executions can share a row after filtering or can actually overlap.
// Union their painted extents per member before clipping to the viewport.
function activationLayout(intervals, count, y, nowY) {
  const spans = [], lastByMember = new Map();
  for (const item of intervals) {
    const open = item.end >= count;
    const start = item.clipped ? 0 : y(item.trigger ?? item.start);
    const end = open ? nowY : y(item.end);
    const top = start - 9, bottom = Math.max(top + 16, open ? end : end + 9);
    spans.push(item.waiting ? {...item, open, top:start, bottom:end} :
      {...item, open, top, bottom, failures:item.failed ? [bottom] : []});
  }
  const result = [];
  for (const span of spans.sort((a,b) => a.top - b.top)) {
    const previous = lastByMember.get(span.member);
    if (!span.waiting && previous && span.top <= previous.bottom) {
      if (span.bottom >= previous.bottom) previous.failed = span.failed;
      previous.bottom = Math.max(previous.bottom, span.bottom);
      previous.open ||= span.open;
      previous.failures.push(...span.failures);
    } else {
      if (!span.waiting) lastByMember.set(span.member, span);
      result.push(span);
    }
  }
  return result;
}

/** Which row a fact occupies; execution starts and ordinary ends are drawn only as bars. */
function rowType(item, changes) {
  if (item.recovered || item.retryPending || ['run_recovered','run_retry_requested','run_orchestration_retry_requested'].includes(item.kind)) return null;
  if (item.kind === 'artifact') {
    const status = changes?.get(item.name);
    return status && (status === 'D' ? item.deleted : item.workspaceVisible && !item.deleted) ? 'file' : null;
  }
  // A tagged delivery becomes a mention after splitting recipients. Omit
  // legacy assignments and instructions from pagination and replay as well.
  if (item.kind === 'dispatch' || item.kind === 'instruction') {
    return deliveredMention(item, item.recipientId) || item.recipients?.some(m => deliveredMention(item, m.id)) ? 'msg' : null;
  }
  if (item.kind === 'trace_started' || item.kind.startsWith('runtime_')) return null;
  if (item.kind === 'trace_ended') return item.status === 'failed' ? 'fail' : null;
  return 'msg';
}

/**
 * Display rows with their offsets: an optional "earlier records" row, a divider
 * per calendar day, a quiet-period row after 15 minutes, then one row per shown
 * fact. anchor[i] is the last row at or before fact i (-1 before any row).
 */
function buildLayout(items, changes, more) {
  const rows = [], anchor = new Array(items.length).fill(-1);
  let top = 0, day = null, previous = null, latest = -1;
  const push = row => { row.top = top; row.cy = top + row.h / 2; rows.push(row); top += row.h; return rows.length - 1; };
  if (more) push({ type: 'more', key: 'more', h: ROW_H.more });
  items.forEach((item, index) => {
    const type = rowType(item, changes);
    if (type) {
      const time = Date.parse(item.timestamp), date = new Date(time).toDateString();
      if (date !== day) push({ type: 'day', key: 'day:' + date, h: ROW_H.day, timestamp: item.timestamp });
      else if (previous !== null && time - previous >= GAP_MS) push({ type: 'gap', key: 'gap:' + item.id, h: ROW_H.gap, span: time - previous });
      day = date; previous = time;
      latest = push({ type, key: item.id, h: ROW_H[type], item, index });
    }
    anchor[index] = latest;
  });
  return { rows, anchor, height: top };
}

/** Executions (activation bars) and questions waiting for the human, as fact indices. */
function intervalsFor(items, humanIds, historical) {
  const joined = new Set(), traces = new Map(), incoming = new Map(), outgoing = new Map(), waits = new Map(), intervals = [];
  let kickoff = null, managerTraceId = null;
  for (let i = 0; i < items.length; i++) {
    const row = items[i];
    if (row.kind === 'run_started') kickoff = { index:i, recipient:row.recipientId };
    if (row.kind === 'trace_started') {
      const previous = traces.get(row.continuationOf);
      if (previous) { traces.delete(row.continuationOf); joined.add(row.continuationOf); }
      traces.set(row.traceId, previous || { id:row.traceId, member:row.actorId, start:i });
      if (kickoff?.recipient === row.actorId && !managerTraceId) managerTraceId = row.traceId;
    }
    if (row.kind === 'trace_ended' && !joined.has(row.traceId)) {
      const trace = traces.get(row.traceId) || { id:row.traceId, member:row.actorId, start:0, clipped:true };
      if (!row.recovered) {
        trace.end = i;
        trace.failed = row.status === 'failed' && !row.retryPending;
      }
      traces.set(row.traceId,trace);
    }
    // A resumed delivery retains its first incoming arrow.
    for (const delivery of row.deliveries || []) {
      const traceId = delivery.history?.[0]?.traceId;
      if (traceId && !incoming.has(traceId) && row.messageId === delivery.sourceMessageId && row.recipientId === delivery.recipientAgentId)
        incoming.set(traceId, { index:i, member:delivery.recipientAgentId });
    }
    // Orchestration can persist the directed output after completing the
    // producer's Trace. Join by Trace ID independently of that ordering.
    if (row.traceId && row.recipientId && (row.messageId || row.kind === 'run_awaiting_acceptance'))
      outgoing.set(row.traceId, { index:i, member:row.actorId });
    if (row.kind === 'question' && humanIds.has(row.recipientId)) {
      waits.set(row.messageId, { id: row.messageId, member: row.actorId, start: i, waiting: true, open: historical || row.status === 'waiting' });
    }
    if (row.replyToMessageId && waits.has(row.replyToMessageId)) {
      intervals.push({ ...waits.get(row.replyToMessageId), end: i });
      waits.delete(row.replyToMessageId);
    }
  }
  for (const [lastId, trace] of traces) {
    const source = incoming.get(trace.id), output = outgoing.get(lastId);
    const trigger = source?.member === trace.member ? source.index : trace.id === managerTraceId ? kickoff.index : trace.start;
    const end = trace.end === undefined ? items.length :
      Math.max(trace.end, !trace.failed && output?.member === trace.member ? output.index : trace.end);
    intervals.push({ ...trace, trigger, end });
  }
  for (const wait of waits.values()) if (wait.open) intervals.push({ ...wait, end:items.length });
  return intervals;
}

export function createTaskLanes({ api, loadVendor, onAction, canRecover = () => false, isCurrent }) {
  let current = null;

  function dispose() {
    if (!current) return;
    current.observer.disconnect();
    clearTimeout(current.timer);
    clearInterval(current.ticker);
    cancelAnimationFrame(current.frame);
    document.removeEventListener('mousedown', current.outside, true);
    current.root.remove();
    current.toolbar.remove();
    current = null;
  }

  // Keep a settled timeline and its scroll position across tabs. Never park
  // a replay or an unfinished setup whose callbacks require an active tab.
  function suspend() {
    if (!current || current.suspended) return;
    if (!current.ready || current.replay || current.loading || current.older) return dispose();
    current.suspended = true;
    current.observer.disconnect();
    clearInterval(current.ticker);
    document.removeEventListener('mousedown', current.outside, true);
  }

  function valid(s) { return current === s && !s.suspended && isCurrent(s.id); }
  // The surrounding workspace also rerenders on stream updates. Restore the
  // keyboard target only when that rebuild detached the original control.
  function captureFocus() {
    const target = document.activeElement, s = current;
    const container = s?.toolbar.contains(target) ? s.toolbar : s?.root;
    if (!container?.contains(target)) return;
    const attr = ['data-lane-row', 'data-lane-member', 'data-lane-action', 'data-lane-speed'].find(key => target.hasAttribute(key));
    const selector = attr ? `[${attr}="${CSS.escape(target.getAttribute(attr))}"]`
      : target === s.detail ? '.tl-detail' : target === s.scroll ? '.tl-scroll' : null;
    if (selector) return () => {
      if (valid(s) && document.activeElement === document.body)
        container.querySelector(selector)?.focus({ preventScroll: true });
    };
  }
  // Reuse the Changes tab's paths across pages, including pages made up
  // entirely of untouched clone files. Never scan Git once per snapshot.
  async function readChanges(s) {
    const changes = new Map();
    try {
      const data = await api(`/api/runs/${encodeURIComponent(s.id)}/working-directory/changes`);
      for (const repo of data.repositories) {
        for (const change of repo.changes) changes.set(change.path, change.status);
      }
    } catch {
      // If the worktree is unavailable, still show the conversation and execution history.
    }
    const previous = s.changes;
    if (previous?.size === changes.size && [...changes].every(([path,status]) => previous.get(path) === status)) return;
    s.changes = changes;
  }
  const shownChanges = s => s.files ? s.changes : undefined;
  async function page(s, query = {}, recheck = false) {
    const params = new URLSearchParams({ limit: String(PAGE), ...query });
    const read = async () => {
      const chunk = await api(`/api/runs/${encodeURIComponent(s.id)}/timeline?${params}`);
      const newHead = !params.has('before') && !query.at && chunk.items.at(-1)?.id !== s.live.items.at(-1)?.id;
      if (valid(s) && (s.changes ? recheck || newHead : chunk.items.some(item => item.kind === 'artifact'))) {
        await readChanges(s);
      }
      recheck = false;
      return chunk;
    };
    let chunk = await read();
    // A whole page can consist of hidden snapshots. Keep raw cursors and
    // facts so a refresh can still reconnect and the file toggle can reopen.
    const last = !query.before && !s.replay && s.live.items.at(-1)?.id;
    const pages = [chunk.items];
    while (!query.at && chunk.hasMore && valid(s) &&
      !chunk.items.some(item => item.id === last || rowType(item, shownChanges(s)))) {
      params.set('before', chunk.nextBefore);
      params.set('limit', '100');
      chunk = await read();
      pages.push(chunk.items);
    }
    return {...chunk, items:pages.reverse().flat()};
  }
  const range = s => s.history || s.live;
  const visible = s => s.replay ? s.replay.items.slice(0, s.replay.count) : range(s).items;

  async function refresh(s, recheck = false) {
    if (!valid(s)) return;
    if (s.loading) { s.queued = true; return; }
    s.loading = true;
    try {
      const previousChanges = s.changes;
      const head = await page(s, {}, recheck);
      if (!valid(s)) return;
      const previous = s.live.items;
      const last = previous.at(-1)?.id;
      let collected = head.items, cursor = head;
      // A reconnect may have skipped more than one page; keep a continuous range.
      while (last && cursor.hasMore && !collected.some(row => row.id === last)) {
        cursor = await page(s, { before: cursor.nextBefore });
        if (!valid(s)) return;
        collected = [...cursor.items, ...collected];
      }
      const added = last ? collected.slice(collected.findIndex(row => row.id === last) + 1) : [];
      const following = s.follow;
      const known = new Map(collected.map(row => [row.id, row]));
      const prefix = previous.filter(row => !known.has(row.id));
      const changed = !s.loaded || previousChanges !== s.changes || Boolean(added.length) || previous.some(row => known.has(row.id) && JSON.stringify(row) !== JSON.stringify(known.get(row.id)));
      s.live = { ...head, items: [...prefix, ...collected], hasMore: prefix.length ? s.live.hasMore : cursor.hasMore,
        nextBefore: prefix.length ? s.live.nextBefore : cursor.nextBefore };
      s.loaded = true;
      if (s.retryKind === 'refresh') { s.error = ''; s.retryKind = null; }
      if (!s.replay && !s.history) {
        if (following) s.arrivals = new Set(added.map(row => row.id));
        else s.unseen += added.filter(row => rowType(row, shownChanges(s))).length;
        if (changed) render(s, following ? 'bottom' : null); else controls(s);
      } else { s.unseen += added.filter(row => rowType(row, shownChanges(s))).length; controls(s); }
    } catch (error) {
      if (valid(s)) { s.error = error.message; s.retryKind = 'refresh'; s.loaded = true; render(s); }
    } finally {
      s.loading = false;
      if (s.queued && valid(s)) { s.queued = false; void refresh(s); }
    }
  }

  /** Loads the previous page and keeps the row being read in place. */
  async function earlier(s) {
    const target = range(s), history = s.history;
    if (s.older || !target.hasMore || s.replay) return;
    s.older = true; controls(s); refreshMoreRow(s);
    try {
      const older = await page(s, { before: target.nextBefore });
      if (!valid(s) || history !== s.history || s.replay) return;
      const reading = readingAnchor(s);
      const all = range(s);
      const merged = [...new Map([...older.items, ...all.items].map(row => [row.id, row])).values()];
      Object.assign(all, { items: merged, nextBefore: older.nextBefore, hasMore: older.hasMore });
      s.error = ''; s.retryKind = null;
      s.older = false;
      render(s, reading);
    } catch (error) { if (valid(s)) { s.error = error.message; s.retryKind = 'earlier'; } }
    finally { s.older = false; if (valid(s)) { controls(s); refreshMoreRow(s); } }
  }

  /** The first fact row below the sticky header and its offset, to restore after a re-layout. */
  function readingAnchor(s) {
    const top = s.scroll.scrollTop;
    const row = s.layout.rows.find(item => item.item && item.top + item.h > top);
    return row ? { anchor: row.key, offset: top - row.top } : null;
  }

  function stopReplay(s) {
    clearTimeout(s.timer); s.playToken++; s.replay = null;
    s.follow = true;
  }

  async function replay(s) {
    if (s.replay) { stopReplay(s); s.history = null; s.unseen = 0; closeDetail(s); render(s, 'bottom'); return; }
    const token = ++s.playToken;
    s.replay = { items: [], count: 0, loading: true };
    s.error = ''; closeDetail(s); render(s);
    try {
      let chunk = await page(s, {}, true), items = chunk.items;
      while (valid(s) && token === s.playToken && chunk.hasMore) {
        chunk = await page(s, { before: chunk.nextBefore });
        items = [...chunk.items, ...items];
      }
      if (!valid(s) || token !== s.playToken) return;
      items = laneFacts(items, pendingRetryIds(s.workspace));
      s.replay = { items, count: 0, loading: false };
      s.scroll.scrollTop = 0;
      const tick = () => {
        if (!valid(s) || token !== s.playToken) return;
        if (s.replay.count === items.length) { stopReplay(s); s.history = null; s.unseen = 0; render(s, 'bottom'); return; }
        // Hidden facts (execution start/end) advance together with the next shown row.
        let next = s.replay.count;
        do next++; while (next < items.length && !rowType(items[next - 1], shownChanges(s)));
        s.replay.count = next;
        s.arrivals = new Set(items.slice(0, next).slice(-1).map(item => item.id));
        render(s, 'bottom');
        s.timer = setTimeout(tick, (items[next - 1].kind === 'artifact' ? 720 : 1150) / s.speed);
      };
      tick();
    } catch (error) {
      if (valid(s) && token === s.playToken) { stopReplay(s); s.error = error.message; s.retryKind = 'replay'; render(s); }
    }
  }

  /** Per-member execution, waiting and failure facts used by the heads and the "now" row. */
  function memberStates(s, historical) {
    const states = new Map(s.members.map(member => [member.id, { runs: 0, running: null, failed: false, waiting: null }]));
    let questions = 0, acceptance = false;
    if (historical) {
      for (const item of s.items) {
        const state = states.get(item.actorId);
        if (!state) continue;
        if (item.kind === 'trace_started') { if (!item.continuationOf) state.runs++; state.running = item.timestamp; state.failed = false; }
        if (item.kind === 'trace_ended' && !item.recovered) { state.running = null; state.failed = item.status === 'failed' && !item.retryPending; }
      }
      for (const wait of s.intervals) {
        if (!wait.waiting || wait.end !== s.items.length) continue;
        const state = states.get(wait.member);
        if (state) state.waiting = s.items[wait.start].timestamp;
        questions++;
      }
      acceptance = s.items.findLast(item => item.kind.startsWith('run_'))?.kind === 'run_awaiting_acceptance';
    } else {
      const run = s.workspace.run || {}, latest = new Map(), counts = run.traceCounts || null;
      for (const trace of s.workspace.traces || []) {
        const known = latest.get(trace.agentId);
        if (!known || Date.parse(trace.startedAt) >= Date.parse(known.startedAt)) latest.set(trace.agentId, trace);
        if (!counts && states.has(trace.agentId)) states.get(trace.agentId).runs++;
      }
      if (counts) for (const [id, count] of Object.entries(counts)) if (states.has(id)) states.get(id).runs = count;
      for (const [id, trace] of latest) {
        const state = states.get(id);
        if (!state) continue;
        state.running = trace.status === 'running' ? trace.startedAt : null;
        state.failed = trace.status === 'failed' && !s.pendingRetries.has(trace.id);
      }
      for (const question of s.workspace.pendingQuestions || []) {
        if (question.recipient?.type !== 'human') continue;
        questions++;
        const state = states.get(question.sender?.id);
        if (state) state.waiting = question.createdAt || state.waiting;
      }
      acceptance = run.status === 'awaiting_acceptance';
    }
    s.states = states;
    s.summary = { attention: questions + (acceptance ? 1 : 0), acceptance };
  }

  /** Head caption: only running, waiting and failure are coloured; the rest stays quiet. */
  function headState(s, member) {
    const state = s.states.get(member.id);
    if (!s.loaded) return { text: '—', cls: '' };
    if (member.human) return s.summary.attention
      ? { text: $t("待处理 {0}", [s.summary.attention]), cls: 'is-attention' } : { text: '—', cls: '', title: $t("暂无待你处理的事项") };
    if (state.failed) return { text: $t("执行中断"), cls: 'is-failed' };
    if (state.running) return { text: $t("执行中"), cls: 'is-live', dot: true };
    if (state.waiting) return { text: $t("等待你"), cls: 'is-attention' };
    if (!state.runs) return { text: $t("未参与"), cls: '' };
    return { text: $t("{0} 次执行", [state.runs]), compact: $t("{0} 次", [state.runs]), cls: '' };
  }

  /** Sizes the graph and record columns as the design does; wide canvases only appear once both are compact. */
  function measure(s) {
    const width = s.scroll.clientWidth || s.root.clientWidth || 800;
    const count = Math.max(1, s.members.length);
    const pad = Math.min(16, Math.max(8, Math.floor(width / 64)));
    const minNotes = Math.min(224, Math.floor(width / 2));
    const preferred = Math.min(count * 116, Math.max(count * 72, Math.round(width / 2) - pad));
    const graph = Math.max(count * 56, Math.min(preferred, width - pad - minNotes));
    Object.assign(s, { pad, graphW: graph, laneW: graph / count });
    s.xs = new Map(s.members.map((member, index) => [member.id, (index + .5) * s.laneW]));
    for (const [name, value] of [['--tl-viewport', width + 'px'], ['--tl-pad', pad + 'px'], ['--tl-graph', graph + 'px'], ['--tl-notes', Math.max(minNotes, width - pad - graph) + 'px'],
      ['--tl-lane', s.laneW + 'px'], ['--tl-count', String(count)]]) s.root.style.setProperty(name, value);
  }

  /** Lane heads are built once per member list and updated in place, so arrival effects are not cut off. */
  function renderHeads(s) {
    const signature = s.members.map(member => [member.id, member.name, member.color].join('|')).join('\n');
    if (signature !== s.headSignature) {
      s.headSignature = signature; s.frameWidth = null;
      s.head.replaceChildren(...s.members.map(member => {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'tl-member tl-c'; button.dataset.laneMember = member.id;
        button.style.setProperty('--lane-c', member.color);
        setHtml(button, html`<svg class="tl-member__frame" aria-hidden="true"></svg><span class="tl-member__name"></span><span class="tl-member__state"></span>`);
        return button;
      }));
    }
    const width = Math.max(8, Math.min(94, s.laneW - 6)), redraw = s.ready && s.frameWidth !== width;
    if (redraw) s.frameWidth = width;
    const compact = s.laneW < 64;
    for (const member of s.members) {
      const el = s.head.querySelector(`[data-lane-member="${CSS.escape(member.id)}"]`);
      if (!el) continue;
      if (redraw) {
        const frame = el.querySelector('.tl-member__frame');
        frame.setAttribute('viewBox', `0 0 ${width} 47`);
        frame.replaceChildren();
        window.drawSketchShape(frame, member.id, ['rectangle', 3, 3, width - 6, 41], { fill: 'var(--tl-card)', fillStyle: 'hachure', hachureGap: 7, fillWeight: .8 });
      }
      el.querySelector('.tl-member__name').textContent = member.manager && compact ? $t("经理") : member.name;
      const state = headState(s, member), caption = compact && state.compact ? state.compact : state.text;
      const stateEl = el.querySelector('.tl-member__state');
      stateEl.className = `tl-member__state ${state.cls}`;
      setHtml(stateEl, html`${state.dot ? html`<span class="tl-live-dot"></span>` : ''}<span>${caption}</span>`);
      el.title = `${member.name} · ${state.title || state.text}`;
      el.setAttribute('aria-label', `${member.name}，${state.text}`);
      el.setAttribute('aria-pressed', String(s.focus === member.id));
      el.classList.toggle('is-focused', s.focus === member.id);
    }
  }

  /** A member name in its identity colour; facts from outside the lanes (Baton) keep the neutral ink. */
  function who(member, fallback) {
    if (member) return html`<span class="tl-who tl-c" style="--lane-c:${laneColor(member.color)}">${member.name}</span>`;
    return fallback ? html`<span class="tl-who">${fallback}</span>` : '';
  }
  function nodeTitle(s, nodeId) {
    return nodeId ? (s.workspace.run?.task?.workflowSnapshot?.nodes || []).find(node => node.id === nodeId)?.title || '' : '';
  }
  function timeMarkup(item) {
    return html`<time datetime="${item.timestamp}" title="${formatExactTime(item.timestamp)}">${clockTime(item.timestamp)}</time>`;
  }
  /** Waiting/answered state of a question row, as of the shown history. */
  function questionState(s, item) {
    if (!questionKinds.has(item.kind)) return null;
    if (item.replyProgress) {
      const member = item.replyProgress.members.find(member => member.id === item.recipientId);
      let state = member?.state;
      if (s.replay || s.history) {
        const replied = s.items.some(reply => reply.kind === 'inquiry_answer' && reply.replyToMessageId === item.messageId && reply.actorId === item.recipientId);
        state = replied ? 'answered' : 'pending';
      }
      return {text: inquiryMemberLabel(state), cls: state === 'answered' ? '' : 'is-attention'};
    }
    const answered = s.replay || s.history ? s.answered.has(item.messageId) : item.status === 'answered';
    if (answered) return { text: $t("已回答"), cls: '' };
    return s.replay || s.history || item.status === 'waiting' ? { text: $t("等待答复"), cls: 'is-attention' } : null;
  }
  /** Whether this row is the acceptance request the human still has to review. */
  function awaitingReview(s, item) {
    if (item.kind !== 'run_awaiting_acceptance' || s.replay || s.history) return false;
    return s.workspace.run?.status === 'awaiting_acceptance' && s.items.findLast(entry => entry.kind.startsWith('run_'))?.id === item.id;
  }

  /** The record column of one row (design: two lines for messages, one compact line for files). */
  function noteMarkup(s, row) {
    if (row.type === 'more') return html`<button type="button" class="tl-more" data-lane-action="earlier" ${s.older ? html`disabled aria-busy="true"` : ''}>${s.older ? $t("正在加载…") : $t(
      "加载更早记录")}</button>`;
    if (row.type === 'day') return html`<span class="tl-day">${communicationDayLabel(row.timestamp)}</span>`;
    if (row.type === 'gap') return html`${laneIcon('clock', 'is-sm')}<span>${formatQuietPeriod(row.span)}</span>`;
    const item = row.item, actor = s.memberById.get(item.actorId);
    if (row.type === 'file') {
      const type = fileType(item.name);
      return html`<span class="tl-ft tl-ft--${type.ft}" aria-hidden="true">${type.label}</span>${who(actor,
        item.actorName)}<span class="tl-op">${fileOperation(item)}</span><span class="tl-path" title="${item.name}">${item.name}</span><span class="tl-tag tl-tag--mono">v${item.version}</span>${
        timeMarkup(item)}`;
    }
    const node = nodeTitle(s, item.workflowNodeId);
    const nodeMarkup = node ? html`<span class="tl-node">${node}</span>` : '';
    if (row.type === 'fail') {
      return html`<span class="tl-l1">${who(actor, item.actorName)}<span class="tl-tag tl-tag--failed">${laneIcon('x-circle')}${$t("执行中断")}</span>${nodeMarkup}${timeMarkup(
        item)}</span><span class="tl-l2 is-failed">${$t("本轮执行中断，可在控制台查看原因。")}</span>`;
    }
    const style = kindStyle(item.kind);
    const target = item.recipientId && item.recipientId !== item.actorId ? s.memberById.get(item.recipientId) : null;
    const targetName = target ? null : item.recipientId && item.recipientId !== item.actorId ? item.recipientName : null;
    const route = html`${who(actor, item.actorName)}${target || targetName ? html`<span class="tl-to">${laneIcon('arrow-right', 'is-sm')}</span>${who(target, targetName)}` : ''}`;
    const state = awaitingReview(s, item) ? { text: $t("待你验收"), cls: 'is-attention' } : questionState(s, item);
    const summary = item.summary && item.summary !== item.title ? item.summary : '';
    return html`<span class="tl-l1">${route}<span class="tl-tag${style.tone ? ' tl-tag--' + style.tone : ''}">${laneIcon(style.icon)}${$tm(item.title || '')}</span>${nodeMarkup}${state ?
      html`<span class="tl-state ${state.cls}">${state.text}</span>` : ''}${timeMarkup(item)}</span>${summary ? html`<span class="tl-l2">${summary}</span>` : ''}`;
  }
  /** Screen-reader description: who → whom · kind · time: content. */
  function ariaLabel(s, row) {
    const item = row.item, actor = s.memberById.get(item.actorId)?.name || item.actorName || '';
    const target = item.recipientId && item.recipientId !== item.actorId ? s.memberById.get(item.recipientId)?.name || item.recipientName : '';
    const title = row.type === 'file' ? `${fileOperation(item)} ${item.name} v${item.version}` : row.type === 'fail' ? $t("执行中断") : $tm(item.title || '');
    const summary = row.type === 'msg' && item.summary !== item.title ? `：${item.summary}` : '';
    return `${actor}${target ? ' → ' + target : ''}，${title}，${clockTime(item.timestamp)}${summary}`;
  }
  /** Whether a fact involves the focused member. */
  function involves(item, memberId) { return item.actorId === memberId || item.recipientId === memberId; }

  function rowElement(s, row) {
    const el = document.createElement(row.item ? 'button' : 'div');
    el.className = `tl-row tl-row--${row.type}`;
    el.style.height = row.h + 'px';
    if (row.item) {
      el.type = 'button';
      el.dataset.laneRow = row.item.id; el.dataset.laneKind = row.item.kind;
      el.setAttribute('aria-label', ariaLabel(s, row));
      if (s.focus && !involves(row.item, s.focus)) el.classList.add('is-muted');
      if (s.selection?.id === row.item.id) el.classList.add('is-selected');
    }
    setHtml(el, html`<span class="tl-row__graph" aria-hidden="true"></span><span class="tl-note">${noteMarkup(s, row)}</span>`);
    return el;
  }

  /** The "now" row: who is running or waiting for you, with live durations. */
  function nowElement(s) {
    const el = document.createElement('div');
    el.className = 'tl-row tl-row--now tl-now';
    el.style.height = NOW_H + 'px';
    const historical = Boolean(s.replay || s.history), stamp = historical ? s.items.at(-1)?.timestamp : null;
    const label = s.replay ? $t("回放") : s.history ? $t("历史记录") : $t("现在");
    const time = stamp || new Date().toISOString();
    const since = value => historical ? '' : html`<span class="tl-chip__time"> · <span class="tnum" data-since="${value}">${formatDuration(Date.now() - Date.parse(value))}</span></span>`;
    const chips = [];
    if (s.summary.acceptance) chips.push(html`<span class="tl-chip is-attention">${laneIcon('st-review')}${$t("待你验收")}</span>`);
    for (const member of s.members) {
      const state = s.states.get(member.id), name = html`<b class="tl-c" style="--lane-c:${laneColor(member.color)}">${member.name}</b>`;
      if (state.failed) chips.push(html`<span class="tl-chip is-failed">${laneIcon('st-failed')}${name}${$t("执行中断")}</span>`);
      else if (state.running) chips.push(html`<span class="tl-chip"><span class="tl-live-dot"></span>${name}${$t("执行中")}${since(state.running)}</span>`);
      else if (state.waiting) chips.push(html`<span class="tl-chip is-attention">${laneIcon('st-attention')}${name}${$t("等待你回答")}${since(state.waiting)}</span>`);
    }
    setHtml(el, html`<span class="tl-row__graph" aria-hidden="true"></span><span class="tl-note"><span class="tl-now__label">${laneIcon('clock',
      'is-sm')}${label} <span class="tnum" data-now-clock="${historical ? '' : '1'}">${clockTime(time)}</span></span>${chips.length ? chips : html`<span>${$t("成员均已空闲")}</span>`}</span>`);
    return el;
  }

  /** Y of a fact's row centre; facts before every shown row sit at the top. */
  function anchorY(s, index, fallback) {
    const row = s.layout.rows[s.layout.anchor[index]];
    return row ? row.cy : fallback;
  }

  /** Arrow, origin dot or file mark for one row (design: eventGroup). */
  function eventMark(s, row) {
    const item = row.item, y = row.cy, actor = s.memberById.get(item.actorId), target = s.memberById.get(item.recipientId);
    if (row.type === 'fail') return null;
    const group = svg('g', { class: `tl-ev tl-ev--${row.type} tl-c`, 'data-ev': item.id });
    const owner = actor || target;
    if (owner) group.style.setProperty('--lane-c', owner.color);
    if (s.focus && !involves(item, s.focus)) group.classList.add('is-muted');
    if (row.type === 'file') {
      if (!actor) return null;
      const type = fileType(item.name);
      const anchor = svg('g', { transform: `translate(${round(s.xs.get(actor.id))} ${y}) scale(1.4)` });
      const page = svg('g', { class: 'tl-ev__file' });
      fileMark(page, item.id, type.ft === 'other' ? 'var(--tl-pen)' : `color-mix(in srgb, var(--ft-${type.ft}) 65%, var(--tl-pen))`);
      anchor.append(page); group.append(anchor);
      return group;
    }
    const style = kindStyle(item.kind), pen = { stroke: 'var(--tl-event-ink)' };
    group.classList.toggle('tl-ev--attention', Boolean(style.attention));
    const from = s.xs.get(item.actorId), to = s.xs.get(item.recipientId);
    if (from == null || to == null || from === to) {
      // A fact on a single lane, or from outside the lanes (Baton): an origin dot.
      const x = from ?? to;
      if (x == null) return null;
      const node = svg('g', { class: 'tl-ev__node' });
      window.drawSketchShape(node, item.id + '-origin', ['ellipse', x, y, 5, 5], { ...pen, jiggle: .5, fill: 'var(--tl-board)' });
      group.append(node);
      return group;
    }
    const dir = Math.sign(to - from), start = round(from + dir * 3.5), end = round(to - dir * 3.5);
    const open = Boolean(style.line);
    group.classList.toggle('tl-ev--left', dir < 0);
    group.classList.toggle('tl-ev--return', style.line === 'return');
    group.classList.toggle('tl-ev--consult', style.line === 'consult');
    const line = svg('g', { class: 'tl-ev__path' }), head = svg('g', { class: 'tl-ev__head' }), node = svg('g', { class: 'tl-ev__node' });
    window.drawSketchShape(line, item.id, ['line', start, y, end, y], { ...pen, disableMultiStroke: open });
    const back = round(end - dir * 8);
    window.drawSketchShape(head, item.id + '-head', ['path', `M${back} ${y - 4.1} L${end} ${y} L${back} ${y + 4.1}${open ? '' : ' Z'}`],
      { ...pen, jiggle: .6, fill: open ? 'none' : pen.stroke });
    window.drawSketchShape(node, item.id + '-origin', ['ellipse', from, y, 5, 5], { ...pen, jiggle: .5, fill: 'var(--tl-board)' });
    // Rough may draw a stroke twice; the arrival packet follows this single path.
    group.append(svg('path', { class: 'tl-ev__motion', d: `M${start} ${y} H${end}`, fill: 'none', stroke: 'none' }), line, head, node);
    if (style.arrow && from != null && to != null) {
      const lanes = Math.abs(s.memberIndex.get(item.recipientId) - s.memberIndex.get(item.actorId));
      const middle = Math.floor((lanes - 1) / 2) + .5;
      const label = svg('text', { class: 'tl-ev__label', x: round(from + dir * middle * s.laneW), y: y - (s.laneW < 60 ? 11 : 7) });
      label.textContent = style.arrow;
      group.append(label);
    }
    return group;
  }

  /** Lifelines, milestones, executions, waits, events and the now line between winTop and winBottom. */
  function drawGraph(s, root, first, last, winTop, winBottom, withNow) {
    const { rows, height } = s.layout, nowY = height + NOW_H / 2;
    const lineTop = Math.max(0, winTop), lineBottom = Math.min(winBottom, nowY);
    for (const member of s.members) {
      const x = s.xs.get(member.id), group = svg('g', { class: 'tl-lifeline tl-c' + (s.focus === member.id ? ' is-focused' : ''), 'data-member': member.id });
      group.style.setProperty('--lane-c', member.color);
      if (lineBottom > lineTop) window.drawSketchShape(group, 'life:' + member.id, ['line', x, lineTop, x, lineBottom],
        { jiggle: .45, bowing: Math.min(.2, 120 / (lineBottom - lineTop)), disableMultiStroke: true });
      root.append(group);
    }
    for (const row of rows.slice(first, last)) {
      if (row.type !== 'msg') continue;
      const style = kindStyle(row.item.kind);
      if (style.milestone) root.append(svg('line', { class: 'tl-mile' + (style.attention ? ' is-attention' : ''), x1: 0, x2: s.graphW, y1: row.cy, y2: row.cy }));
    }
    const clipTop = winTop - 40, clipBottom = winBottom + 40;
    for (const item of s.layout.activations || []) {
      const x = s.xs.get(item.member), member = s.memberById.get(item.member);
      if (x == null || !member) continue;
      const {open, top, bottom} = item;
      const muted = s.focus && s.focus !== item.member ? ' is-muted' : '';
      if (item.waiting) {
        const from = Math.max(top, clipTop), to = Math.min(bottom, clipBottom);
        if (to <= from) continue;
        const wait = svg('g', { class: 'tl-wait' + (open ? ' is-open' : '') + muted, 'data-member': item.member });
        wait.append(svg('line', { x1: x, x2: x, y1: from, y2: to }));
        if (open && bottom <= clipBottom) {
          const mark = svg('g', { class: 'tl-wait__mark', transform: `translate(${x} ${bottom})` });
          const text = svg('text', { y: 4 }); text.textContent = '?';
          mark.append(svg('circle', { class: 'tl-pulse', r: 8 }), svg('circle', { r: 8 }), text);
          wait.append(mark);
        }
        root.append(wait);
        continue;
      }
      const drawTop = Math.max(top, clipTop), drawBottom = Math.min(bottom, clipBottom);
      if (drawBottom - drawTop < 2) continue;
      const bar = svg('g', { class: 'tl-bar tl-c' + (open ? ' is-running' : '') + (item.failed ? ' is-failed' : '') + muted, 'data-member': item.member });
      bar.style.setProperty('--lane-c', member.color);
      window.drawSketchShape(bar, 'bar:' + item.id, ['rectangle', x - 5.5, drawTop + 1, 11, drawBottom - drawTop - 2], {
        fill: 'color-mix(in srgb, currentColor 52%, var(--tl-board))', strokeWidth: 1,
        fillStyle: 'hachure', hachureGap: 5, fillWeight: .85, jiggle: .65,
      });
      if (open && bottom <= clipBottom) bar.append(svg('circle', { class: 'tl-bar__live tl-pulse', cx: x, cy: bottom + 1, r: 4 }), svg('circle', { class: 'tl-bar__live', cx: x, cy: bottom + 1, r: 4 }));
      for (const failureY of item.failures) {
        if (failureY < clipTop || failureY > clipBottom) continue;
        const fail = svg('g', { class: 'tl-bar__fail', transform: `translate(${x} ${failureY})` });
        fail.append(svg('circle', { r: 8 }), svg('path', { d: 'M-2.8 -2.8L2.8 2.8M2.8 -2.8L-2.8 2.8' }));
        bar.append(fail);
      }
      root.append(bar);
    }
    for (const row of rows.slice(first, last)) {
      if (!row.item) continue;
      const mark = eventMark(s, row);
      if (mark) root.append(mark);
    }
    if (withNow) root.append(svg('line', { class: 'tl-nowline', x1: -8, x2: s.graphW + 8, y1: nowY, y2: nowY }));
  }

  /** Draws the rows (and graph) around the viewport; short histories are drawn whole. */
  function drawWindow(s, force = false) {
    const { rows, height } = s.layout, total = height + NOW_H;
    let winTop = 0, winBottom = total;
    if (total > FULL_DRAW) {
      const view = s.scroll.scrollTop, size = Math.max(0, s.scroll.clientHeight - HEAD_H);
      winTop = Math.max(0, Math.floor((view - SNAP) / SNAP) * SNAP);
      winBottom = Math.min(total, Math.ceil((view + size + SNAP) / SNAP) * SNAP);
    }
    const key = `${s.version}:${winTop}:${winBottom}`;
    if (!force && key === s.windowKey) return;
    s.windowKey = key;
    let first = rows.findIndex(row => row.top + row.h > winTop), last = rows.findIndex(row => row.top >= winBottom);
    if (first < 0) first = rows.length;
    if (last < 0) last = rows.length;
    const empty = !rows.some(row => row.item) && !s.replay;
    const withNow = s.loaded && !empty && winBottom > height;
    const focusedRow = document.activeElement?.dataset?.laneRow;
    const layer = svg('svg', { class: 'tl-layer' + (s.hot ? ' has-hot' : ''), width: s.graphW, height: Math.max(0, winBottom - winTop), 'aria-hidden': 'true' });
    layer.style.top = winTop + 'px';
    if (s.ready && s.loaded && !empty) {
      const root = svg('g', { transform: `translate(0 ${-winTop})` });
      drawGraph(s, root, first, last, winTop, winBottom, withNow);
      layer.append(root);
    }
    const fragment = document.createDocumentFragment();
    for (const row of rows.slice(first, last)) fragment.append(rowElement(s, row));
    if (withNow) fragment.append(nowElement(s));
    s.window.style.top = (rows[first]?.top ?? height) + 'px';
    s.window.replaceChildren(fragment);
    s.layer.replaceChildren(layer);
    if (s.hot) setHot(s, s.hot, true);
    if (focusedRow) s.window.querySelector(`[data-lane-row="${CSS.escape(focusedRow)}"]`)?.focus({ preventScroll: true });
  }

  /** Hovering a row highlights its arrow and the two lanes; everything else fades (design: setHot). */
  function setHot(s, id, force = false) {
    if (s.hot === id && !force) return;
    s.hot = id;
    const layer = s.layer.firstElementChild;
    layer?.classList.toggle('has-hot', Boolean(id));
    s.layer.querySelectorAll('.tl-ev.is-hot').forEach(group => group.classList.remove('is-hot'));
    s.head.querySelectorAll('.tl-member.is-hot').forEach(head => head.classList.remove('is-hot'));
    if (!id) return;
    s.layer.querySelector(`g[data-ev="${CSS.escape(id)}"]`)?.classList.add('is-hot');
    const item = s.items.find(entry => entry.id === id);
    for (const memberId of [item?.actorId, item?.recipientId]) if (memberId) s.head.querySelector(`[data-lane-member="${CSS.escape(memberId)}"]`)?.classList.add('is-hot');
  }

  /** Loading skeleton or empty state inside the lanes body. */
  function renderState(s) {
    const empty = s.loaded && !s.error && !s.replay && !s.layout.rows.some(row => row.item);
    const markup = !s.loaded
      ? Array.from({ length: 6 }, (_, index) => html`<div class="tl-skeleton"><span class="tl-skeleton__graph"></span><span class="tl-skeleton__text"><span style="width:${40 + ((
        index * 17) % 30)}%"></span><span style="width:${60 + ((index * 23) % 30)}%"></span></span></div>`)
      : empty ? html`<div class="tl-empty">${laneIcon('branch')}<strong>${$t("还没有协作动态")}</strong></div>` : '';
    if (String(html`${markup}`) !== s.placeholderMarkup) { setHtml(s.placeholder, html`${markup}`); s.placeholderMarkup = String(html`${markup}`); }
    s.placeholder.hidden = !markup;
    s.placeholder.setAttribute('role', !s.loaded ? 'status' : 'presentation');
    s.placeholder.setAttribute('aria-label', !s.loaded ? $t("正在读取协作记录…") : '');
  }

  /** Re-renders only the "earlier records" row while its page loads. */
  function refreshMoreRow(s) {
    const row = s.layout?.rows.find(item => item.type === 'more'), el = s.window.querySelector('.tl-row--more .tl-note');
    if (row && el) setHtml(el, html`${noteMarkup(s, row)}`);
  }

  /** Toolbar tools, focus chip, error banner, replay progress and the new-activity pill. */
  function controls(s) {
    const replaying = Boolean(s.replay);
    const tools = html`${[
      html`<button type="button" class="collab-btn" data-lane-action="files" aria-pressed="${String(s.files)}" aria-label="${$t("文件更新")}" title="${$t("在泳道中显示文件更新")}">${laneIcon('file')}<span class="collab-btn__label">${$t(
        "文件更新")}</span></button>`,
      html`<span class="collab-vdivider" aria-hidden="true"></span>`,
      replaying ? html`<span class="tl-replay-ctl"><span class="tl-replay-count tnum" role="status">${s.replay.loading ? $t("正在加载…") : `${s.replay.count} / ${s.replay.items.length}`}</span><span
        class="collab-seg" role="group" aria-label="${$t("回放速度")}">${[1, 2, 4].map(speed => html`<button type="button" data-lane-speed="${speed}" aria-pressed="${String(speed === s.speed)}">${
        speed}×</button>`)}</span></span>` : '',
      html`<button type="button" class="collab-btn" data-lane-action="replay" aria-pressed="${String(replaying)}" ${!replaying && !s.live.items.length ? 'disabled' : ''} aria-label="${replaying ? $t("停止回放") : $t("回放")}" title="${replaying
        ? $t("停止回放") : $t("从头回放本任务的协作过程")}">${laneIcon(replaying ? 'stop' : 'play')}<span class="collab-btn__label">${replaying ? $t("停止回放") : $t("回放")}</span></button>`,
      html`<button type="button" class="collab-btn" data-lane-action="latest" ${!s.loaded ? 'disabled' : ''}>${laneIcon('arrow-down')}${$t("最新")}</button>`,
    ]}`;
    if (s.toolsMarkup !== String(tools)) { const restore = captureFocus(); setHtml(s.tools, html`${tools}`); s.toolsMarkup = String(tools); restore?.(); }
    const focus = s.focus && s.members.find(member => member.id === s.focus);
    const chip = focus ? html`<span class="tl-focus-label" title="${$t("只看 {0} 相关", [focus.name])}">${htmlSlots($t("只看 {0} 相关"), html`<b class="tl-c"
      style="--lane-c:${laneColor(focus.color)}">${focus.name}</b>`)}</span><button type="button" data-lane-action="clear" aria-label="${$t("取消聚焦")}">${laneIcon('x')}</button>` : '';
    if (s.chipMarkup !== String(chip)) { const restore = captureFocus(); setHtml(s.chip, html`${chip}`); s.chipMarkup = String(chip); restore?.(); }
    s.chip.hidden = !chip;
    const banner = s.error ? html`<div class="tl-callout" role="alert">${laneIcon('x-circle')}<span class="tl-callout__body"><strong>${$t("泳道读取失败")}</strong><span>${s.error}</span></span><button
      type="button" class="small-button" data-lane-action="retry">${$t("重试")}</button></div>` : '';
    if (s.bannerMarkup !== String(banner)) { setHtml(s.banner, html`${banner}`); s.bannerMarkup = String(banner); }
    s.banner.hidden = !banner;
    s.progress.hidden = !replaying;
    s.progress.style.width = replaying && s.replay.items.length ? `${(s.replay.count / s.replay.items.length) * 100}%` : '0';
    s.pill.hidden = !s.unseen || replaying;
    setHtml(s.pill, html`${laneIcon('arrow-down', 'is-sm')}${$t("{0} 条新动态", [s.unseen])}`);
  }

  function render(s, position) {
    if (!s.root.isConnected) return;
    const historical = Boolean(s.replay || s.history);
    s.members = membersFor(s.workspace);
    const human = s.workspace.run.task?.kind === 'automation' ? null : s.members.find(member=>member.human);
    // For a manually started Run the operator hands the task to the manager.
    // Keep the stored milestone ID and use the same sender for ink, focus,
    // screen readers, details and the arrival animation.
    s.pendingRetries = pendingRetryIds(s.workspace);
    const facts = s.replay ? visible(s) : laneFacts(visible(s), s.pendingRetries);
    s.memberById = new Map(s.members.map(member => [member.id, member]));
    s.items = facts.flatMap(item => item.recipients?.length
      ? item.recipients.map((member, index) => ({...item, id:index ? item.id + ':' + member.id : item.id,
          recipientId:member.id, recipientName:member.name,
          ...(item.replyProgress && {answerMessageId:item.replyProgress.members.find(recipient => recipient.id === member.id)?.answerId || null}),
          deliveries:item.deliveries.filter(d => d.recipientAgentId === member.id)}))
      : [item]).map(item=>item.kind === 'run_started' && human
      ? { ...item, actorId:human.id, actorName:human.name } : laneMessage(item, s.memberById));
    s.memberIndex = new Map(s.members.map((member, index) => [member.id, index]));
    const humans = new Set(s.members.filter(member => member.human).map(member => member.id));
    s.intervals = intervalsFor(s.items, humans, historical);
    s.answered = new Set(s.items.map(item => item.replyToMessageId).filter(Boolean));
    measure(s);
    s.layout = buildLayout(s.items, shownChanges(s), Boolean(!s.replay && s.loaded && range(s).hasMore));
    s.layout.activations = activationLayout(s.intervals, s.items.length, index => anchorY(s, index, 0), s.layout.height + NOW_H / 2);
    s.drawn = s.layout.rows.filter(row => row.item).map(row => row.item);
    memberStates(s, historical);
    renderHeads(s);
    renderState(s);
    s.body.style.height = (s.layout.height + (s.layout.rows.length || s.replay ? NOW_H : 0)) + 'px';
    s.version = (s.version || 0) + 1;
    if (position === 'bottom') s.scroll.scrollTop = s.scroll.scrollHeight;
    else if (position?.anchor) {
      const row = s.layout.rows.find(item => item.key === position.anchor);
      if (row) s.scroll.scrollTop = row.top + position.offset;
    } else if (Number.isFinite(position?.top)) s.scroll.scrollTop = position.top;
    drawWindow(s, true);
    controls(s);
    if (s.selection) {
      const selected = s.drawn.find(item => item.id === s.selection.id);
      if (selected) showDetail(s, selected, false); else closeDetail(s);
    }
    animateArrivals(s);
  }

  /* ----------------------------- detail popover ----------------------------- */
  function closeDetail(s) {
    if (s.selection) s.window.querySelector(`[data-lane-row="${CSS.escape(s.selection.id)}"]`)?.classList.remove('is-selected');
    s.detail.hidden = true; s.selection = null;
  }
  /** One execution with its time span, e.g. "Kai 执行 · 10:26–10:53 · 27 分 05 秒". */
  function executionFact(s, traceId) {
    if (!traceId) return null;
    const started = s.items.find(item => item.kind === 'trace_started' && item.traceId === traceId);
    const ended = s.items.find(item => item.kind === 'trace_ended' && item.traceId === traceId);
    const source = started || ended;
    if (!source) return null;
    const member = s.memberById.get(source.actorId), begin = source.startedAt || started?.timestamp;
    const finish = ended ? ended.endedAt || ended.timestamp : null;
    const span = finish ? `${clockTime(begin)}–${clockTime(finish)} · ${formatDuration(Date.parse(finish) - Date.parse(begin))}`
      : s.replay || s.history ? clockTime(begin) : html`<span class="is-live">${$t("执行中")} · ${formatDuration(Date.now() - Date.parse(begin))}</span>`;
    const status = ended?.status === 'failed' ? html` · <span class="is-failed">${$t("失败")}</span>` : ended?.status === 'cancelled' ? ` · ${$t("已停止")}` : '';
    return html`${who(member, source.actorName)}<span>${finish ? span : span}</span>${status}`;
  }
  function detailMarkup(s, row) {
    const action = (id, label, cls = 'small-button') => html`<button type="button" class="${cls}" data-lane-action="${id}">${label}</button>`;
    const actor = s.memberById.get(row.actorId), target = row.recipientId && row.recipientId !== row.actorId ? s.memberById.get(row.recipientId) : null;
    const historical = Boolean(s.replay || s.history), facts = [];
    let tag, route, body;
    if (row.kind === 'artifact') {
      tag = html`<span class="tl-tag tl-tag--mono">${fileOperation(row)} · v${row.version}</span>`;
      route = html`${who(actor, row.actorName)}<span class="tl-faint">${$t("写入文件")}</span>`;
      body = html`<span class="tl-mono">${row.name}</span>`;
      const execution = executionFact(s, row.traceId);
      if (execution) facts.push([$t("所属执行"), execution]);
      facts.push([$t("来源"), $t("文件快照（绑定该次执行，不可变）")]);
    } else if (row.kind === 'trace_ended') {
      tag = html`<span class="tl-tag tl-tag--failed">${laneIcon('x-circle')}${$t("执行中断")}</span>`;
      route = who(actor, row.actorName);
      body = html`<span class="is-failed">${$t("本轮执行中断，可在控制台查看原因。")}</span>`;
      const execution = executionFact(s, row.traceId);
      if (execution) facts.push([$t("中断执行"), execution]);
    } else {
      const style = kindStyle(row.kind), node = nodeTitle(s, row.workflowNodeId);
      tag = html`<span class="tl-tag${style.tone ? ' tl-tag--' + style.tone : ''}">${laneIcon(style.icon)}${$tm(row.title || '')}</span>${node ? html`<span class="tl-node">${node}</span>` : ''}`;
      const targetName = target ? null : row.recipientId && row.recipientId !== row.actorId ? row.recipientName : null;
      route = html`${who(actor, row.actorName)}${target || targetName ? html`<span class="tl-to">${laneIcon('arrow-right', 'is-sm')}</span>${who(target, targetName)}` : ''}`;
      body = (row.summary !== row.title ? row.summary : '');
      const state = awaitingReview(s, row) ? { text: $t("待你验收"), cls: 'is-attention' } : questionState(s, row);
      if (state) {
        const end = s.items.find(item => item.replyToMessageId === row.messageId)?.timestamp || (state.cls ? (historical ? s.items.at(-1)?.timestamp : new Date().toISOString()) : null);
        const waited = questionKinds.has(row.kind) && end ? ` · ${$t("等待时长")} ${formatDuration(Date.parse(end) - Date.parse(row.timestamp))}` : '';
        facts.push([$t("状态"), html`<span class="tl-state ${state.cls}">${state.text}</span>${waited}`]);
      }
      const original = row.replyToMessageId && s.items.find(item => item.messageId === row.replyToMessageId);
      const answer = row.answerMessageId && (!s.replay || s.answered.has(row.messageId)) && s.items.find(item => item.messageId === row.answerMessageId);
      if (row.replyToMessageId) facts.push([$t("原问题"), html`<button type="button" class="tl-link" data-lane-action="question">${original ? `${clockTime(original.timestamp)} · ${
        original.summary}` : $t("定位原问题")}</button>`]);
      if (row.answerMessageId && (!s.replay || s.answered.has(row.messageId))) facts.push([$t("对应答复"), html`<button type="button" class="tl-link" data-lane-action="answer">${answer ? `${clockTime(
        answer.timestamp)} · ${answer.summary}` : $t("定位答复")}</button>`]);
      const sent = row.messageId && executionFact(s, row.traceId);
      if (sent) facts.push([$t("所属执行"), sent]);
      const delivery = (row.deliveries || []).find(entry => entry.recipientAgentId === row.recipientId);
      const taken = delivery && executionFact(s, delivery.history?.[0]?.traceId || delivery.executionTraceId);
      if (taken) facts.push([$t("接手执行"), taken]);
      const evidence = [row.messageKind, ...new Set((row.deliveries || [])
        .filter(delivery => !s.replay || Date.parse(delivery.createdAt) <= Date.parse(s.items.at(-1)?.timestamp))
        .map(delivery => delivery.purposeCode))].filter(Boolean);
      if (evidence.length) facts.push([$t("类型依据"), html`${$t("消息类型")} <code>${evidence[0]}</code>${evidence.length > 1 ? html` · ${$t("投递用途")} <code>${evidence.slice(1).join(', ')}</code>` : ''}`]);
    }
    const pending = (s.workspace.pendingQuestions || []).some(question => question.id === row.messageId && question.recipient?.type === 'human');
    const recovery = !s.replay && canRecover(s.workspace, row, s.live.items.findLast(item => item.kind === 'run_failed')?.id);
    const primary = 'small-button primary';
    const actions = [
      row.messageId ? action('record', html`${laneIcon('list', 'is-sm')}${$t("在记录中查看")}`) : '',
      row.traceId ? action('console', html`${laneIcon('terminal', 'is-sm')}${$t("本轮控制台")}`) : '',
      row.artifactId && !row.deleted ? action('snapshot', html`${laneIcon('file', 'is-sm')}${$t("查看历史快照")}`) : '',
      pending && row.canReply && !s.replay ? action('reply', html`${laneIcon('reply', 'is-sm')}${$t("回复此问题")}`, primary) : '',
      recovery ? action('recover', html`${laneIcon('refresh', 'is-sm')}${recovery === 'orchestration' ? $t("修复后重新尝试") : $t("恢复任务")}`, primary) : '',
      row.kind === 'run_awaiting_acceptance' && s.workspace.run?.status === 'awaiting_acceptance' && !s.replay ? action('acceptance', html`${laneIcon('check', 'is-sm')}${$t("去验收")}`, primary) : '',
    ];
    return html`<div class="tl-detail__head">${tag}<time title="${formatExactTime(row.timestamp)}">${formatExactTime(row.timestamp)}</time><button type="button" class="tl-detail__close"
      data-lane-action="close" aria-label="${$t("关闭")}">${laneIcon('x', 'is-sm')}</button></div>
      <div class="tl-detail__route">${route}</div>${body ? html`<div class="tl-detail__body">${body}</div>` : ''}
      ${facts.length ? html`<dl class="tl-kv">${facts.map(([key, value]) => html`<dt>${key}</dt><dd>${value}</dd>`)}</dl>` : ''}
      ${actions.some(Boolean) ? html`<div class="tl-detail__actions">${actions}</div>` : ''}`;
  }
  function showDetail(s, row, moveFocus = true) {
    if (s.selection?.id !== row.id) s.window.querySelectorAll('.tl-row.is-selected').forEach(el => el.classList.remove('is-selected'));
    s.selection = row;
    s.window.querySelector(`[data-lane-row="${CSS.escape(row.id)}"]`)?.classList.add('is-selected');
    const markup = detailMarkup(s, row);
    if (String(html`${markup}`) !== s.detailMarkup || s.detail.hidden) {
      const restore = captureFocus();
      setHtml(s.detail, html`${markup}`); s.detailMarkup = String(html`${markup}`);
      restore?.();
    }
    s.detail.hidden = false;
    positionDetail(s);
    if (moveFocus) (s.detail.querySelector('.small-button.primary, .small-button') || s.detail).focus({ preventScroll: true });
  }
  /** Anchors the popover under the row's record column (above it when there is no room); closes once the row scrolls away. */
  function positionDetail(s) {
    if (s.detail.hidden || !s.selection) return;
    const rowEl = s.window.querySelector(`[data-lane-row="${CSS.escape(s.selection.id)}"]`);
    if (!rowEl) { closeDetail(s); return; }
    const root = s.root.getBoundingClientRect(), rect = rowEl.getBoundingClientRect(), view = s.scroll.getBoundingClientRect();
    if (rect.bottom <= view.top + HEAD_H || rect.top >= view.bottom) { closeDetail(s); return; }
    const note = rowEl.querySelector('.tl-note').getBoundingClientRect();
    const width = s.detail.offsetWidth, height = s.detail.offsetHeight;
    const left = Math.min(Math.max(8, note.left - root.left), root.width - width - 8);
    const below = rect.bottom - root.top + 4;
    const top = below + height > root.height - 8 ? Math.max(8, rect.top - root.top - height - 4) : below;
    s.detail.style.left = `${Math.max(8, left)}px`;
    s.detail.style.top = `${top}px`;
  }

  async function locate(s, id) {
    if (!valid(s)) return;
    stopReplay(s); closeDetail(s);
    const token = s.playToken;
    if (!range(s).items.some(row => row.id === id)) {
      const found = await page(s, { at: id });
      if (!valid(s) || s.playToken !== token) return;
      if (!found.items.some(row => row.id === id)) throw new Error($t("找不到这条时序记录"));
      s.history = found;
    }
    s.follow = false;
    const fact = range(s).items.find(row => row.id === id);
    if (fact.kind === 'artifact') s.files = true;
    render(s);
    const row = s.layout.rows.find(item => item.item?.id === id);
    if (!row) return;
    s.scroll.scrollTop = Math.max(0, row.top + row.h / 2 - (s.scroll.clientHeight - HEAD_H) / 2);
    drawWindow(s, true);
    s.window.querySelector(`[data-lane-row="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
    showDetail(s, row.item);
  }

  /* ------------------------------- arrival effects ------------------------------- */
  /** Moves a point along an SVG path, easing in and out; stops when the lanes are gone. */
  function travel(s, path, ms, onFrame, done) {
    const length = path.getTotalLength(), started = performance.now();
    const ease = t => (t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const frame = now => {
      if (!s.root.isConnected) return;
      const t = Math.min(1, (now - started) / ms), eased = ease(t);
      onFrame(path.getPointAtLength(length * eased), eased);
      if (t < 1) requestAnimationFrame(frame); else done();
    };
    requestAnimationFrame(frame);
  }
  /** Lights up a lane head and optionally floats a short label ("新任务") over it. */
  function pulseHead(s, memberId, text, attention = false) {
    const el = memberId && s.head.querySelector(`[data-lane-member="${CSS.escape(memberId)}"]`);
    if (!el) return;
    el.classList.remove('is-receiving'); void el.offsetWidth; el.classList.add('is-receiving');
    setTimeout(() => el.classList.remove('is-receiving'), 950);
    if (!text) return;
    const tag = document.createElement('span');
    tag.className = 'tl-float' + (attention ? ' is-attention' : '');
    tag.textContent = text;
    tag.addEventListener('animationend', () => tag.remove());
    el.append(tag);
  }
  /** A packet travels the arrow while the line draws itself; the receiver lights up on arrival. */
  function animateMessage(s, row, group) {
    const style = kindStyle(row.item.kind), path = group.querySelector('.tl-ev__motion'), line = group.querySelector('.tl-ev__path');
    const actor = s.memberById.get(row.item.actorId);
    group.classList.add('is-new');
    const packet = document.createElement('div');
    packet.className = 'tl-packet tl-c' + (style.attention ? ' is-attention' : '') + (actor?.human ? ' is-human' : '');
    packet.style.setProperty('--lane-c', actor?.color || 'var(--text-secondary)');
    setHtml(packet, html`${laneIcon(style.packet || style.icon)}`);
    const place = point => { packet.style.transform = `translate(${s.pad + point.x}px, ${point.y}px)`; };
    place(path.getPointAtLength(0));
    s.fx.append(packet);
    const ms = Math.max(260, (420 + path.getTotalLength() * .9) / s.speed);
    setTimeout(() => {
      packet.classList.add('is-moving');
      travel(s, path, ms, (point, progress) => { place(point); line.style.setProperty('--tl-untraced', `${(1 - progress) * 100}%`); }, () => {
        packet.remove();
        group.classList.add('is-arrived');
        line.style.removeProperty('--tl-untraced');
        pulseHead(s, row.item.recipientId, style.float, Boolean(style.attention));
        setTimeout(() => group.classList.remove('is-new', 'is-arrived'), 420);
      });
    }, 160 / s.speed);
  }
  /** File mark pops with two ripples; the file name flies toward the record column. */
  function animateFile(s, row, group) {
    pulseHead(s, row.item.actorId, null);
    const x = s.xs.get(row.item.actorId);
    if (!group || x == null) return;
    group.classList.add('is-new');
    const type = fileType(row.item.name), y = row.cy, left = s.pad + x;
    for (let index = 0; index < 2; index++) {
      const ring = document.createElement('div');
      ring.className = 'tl-ripple';
      Object.assign(ring.style, { left: `${left}px`, top: `${y}px`, animationDelay: `${(index * 200) / s.speed}ms`, animationDuration: `${900 / s.speed}ms` });
      ring.style.setProperty('--tl-ft', type.ft === 'other' ? 'var(--tl-pen)' : `var(--ft-${type.ft})`);
      ring.addEventListener('animationend', () => ring.remove());
      s.fx.append(ring);
    }
    const chip = document.createElement('div');
    chip.className = 'tl-fly';
    setHtml(chip, html`<span class="tl-ft tl-ft--${type.ft}">${type.label}</span>${String(row.item.name).split('/').pop()}`);
    Object.assign(chip.style, { left: `${left + 12}px`, top: `${y - 11}px`, animationDuration: `${1300 / s.speed}ms` });
    chip.style.setProperty('--tl-fly-x', `${Math.max(48, s.graphW - x + 8)}px`);
    chip.addEventListener('animationend', () => chip.remove());
    s.fx.append(chip);
    setTimeout(() => group.classList.remove('is-new'), 520 / s.speed);
  }
  /** Plays the arrival effect only for facts that just arrived (live stream or replay). */
  function animateArrivals(s) {
    if (!s.arrivals.size) return;
    const ids = [...s.arrivals];
    s.arrivals.clear();
    if (!s.ready || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (const id of ids) {
      const row = s.layout.rows.find(item => item.item?.id === id);
      if (!row) continue;
      const rowEl = s.window.querySelector(`[data-lane-row="${CSS.escape(id)}"]`);
      if (rowEl) {
        rowEl.classList.add('is-entering', 'is-flash');
        rowEl.addEventListener('animationend', event => { if (event.target === rowEl) rowEl.classList.remove('is-entering'); }, { once: true });
      }
      const group = s.layer.querySelector(`g[data-ev="${CSS.escape(id)}"]`);
      if (row.type === 'file') animateFile(s, row, group);
      else if (row.type === 'fail') pulseHead(s, row.item.actorId, $t("中断"), true);
      else if (group?.querySelector('.tl-ev__motion')) animateMessage(s, row, group);
      else pulseHead(s, row.item.recipientId || row.item.actorId, kindStyle(row.item.kind).float, Boolean(kindStyle(row.item.kind).attention));
    }
  }

  /** Updates the live clock and durations in the "now" row once a second. */
  function tick(s) {
    if (!valid(s) || s.replay || s.history) return;
    const clock = s.window.querySelector('[data-now-clock="1"]');
    if (clock) clock.textContent = clockTime(new Date().toISOString());
    s.window.querySelectorAll('.tl-now [data-since]').forEach(el => { el.textContent = formatDuration(Date.now() - Date.parse(el.dataset.since)); });
  }

  /** Keeps a focused row (or lane head) fully visible below the sticky header. */
  function revealRow(s, row) {
    if (row.top < s.scroll.scrollTop) s.scroll.scrollTop = row.top;
    else if (row.top + row.h + HEAD_H > s.scroll.scrollTop + s.scroll.clientHeight) s.scroll.scrollTop = row.top + row.h + HEAD_H - s.scroll.clientHeight;
    drawWindow(s);
  }

  function attach(s) {
    setHtml(s.toolbar, html`<span class="tl-focus" hidden></span><span class="tl-tools"></span><span class="tl-progress" aria-hidden="true" hidden></span>`);
    setHtml(s.root, html`<div class="tl-banner" hidden></div>
      <div class="tl-scroll" tabindex="0" role="region" aria-label="${$t("协作时序图")}">
        <div class="tl-header">
          <div class="tl-members" role="group" aria-label="${$t("成员泳道，点击聚焦成员")}"></div>
          <div class="tl-notes-head" role="group" aria-label="${$t("时序图图例")}">
            <span class="tl-notes-title">${$t("协作记录")}</span>
            ${['mention', 'question', 'reply'].map(kind => { const style = kindStyle(kind);
              return html`<span class="tl-lg">${laneIcon(style.icon, 'is-sm')}${style.arrow}</span>`; })}
            <span class="tl-lg"><svg viewBox="0 0 22 12" aria-hidden="true"><rect x="7" y=".75" width="8" height="10.5" rx=".6" style="fill:var(--bg-active);stroke:currentColor;stroke-width:1.5"/>\
</svg>${$t("执行")}</span>
            <span class="tl-lg"><svg class="tl-file-legend" viewBox="-12 -8 24 16" aria-hidden="true"></svg>${$t("文件")}</span>
            <span class="tl-lg"><svg viewBox="0 0 22 12" aria-hidden="true"><path d="M11 0V12" style="stroke:var(--st-attention);stroke-width:2;stroke-dasharray:3 2"/></svg>${$t("等待你")}</span>
          </div>
        </div>
        <div class="tl-body"><div class="tl-placeholder" hidden></div><div class="tl-layer-box"></div><div class="tl-window"></div><div class="tl-fx" aria-hidden="true"></div></div>
      </div>
      <button type="button" class="tl-pill" data-lane-action="latest" hidden></button>
      <section class="tl-detail" role="dialog" aria-label="${$t("事件详情")}" tabindex="-1" hidden></section>`);
    const q = selector => s.root.querySelector(selector);
    Object.assign(s, { tools: s.toolbar.querySelector('.tl-tools'), chip: s.toolbar.querySelector('.tl-focus'), progress: s.toolbar.querySelector('.tl-progress'),
      banner: q('.tl-banner'), scroll: q('.tl-scroll'),
      head: q('.tl-members'), body: q('.tl-body'), placeholder: q('.tl-placeholder'), layer: q('.tl-layer-box'), window: q('.tl-window'), fx: q('.tl-fx'),
      pill: q('.tl-pill'), detail: q('.tl-detail') });
    s.layout = { rows: [], anchor: [], height: 0 };
    s.scroll.addEventListener('scroll', () => {
      if (!s.root.isConnected) return;
      s.follow = !s.history && s.scroll.scrollHeight - s.scroll.clientHeight - s.scroll.scrollTop < 30;
      if (s.follow && s.unseen) { s.unseen = 0; controls(s); }
      const movedUp = s.scroll.scrollTop < s.top;
      s.top = s.scroll.scrollTop; s.left = s.scroll.scrollLeft;
      if (movedUp && s.top <= 4 && s.ready && !s.error) void earlier(s);
      positionDetail(s);
      if (!s.frame) s.frame = requestAnimationFrame(() => { s.frame = 0; if (valid(s)) drawWindow(s); });
    }, { passive: true });
    s.scroll.addEventListener('wheel', event => {
      if (event.deltaY < 0 && s.scroll.scrollTop <= 4 && s.ready && !s.error) void earlier(s);
    }, {passive:true});
    s.window.addEventListener('mouseover', event => setHot(s, event.target.closest('[data-lane-row]')?.dataset.laneRow || null));
    s.window.addEventListener('mouseleave', () => setHot(s, null));
    s.head.addEventListener('focusin', event => {
      const member = event.target.closest('[data-lane-member]');
      if (!member) return;
      const notes = s.root.querySelector('.tl-notes-head').getBoundingClientRect().left, rect = member.getBoundingClientRect();
      const left = s.scroll.getBoundingClientRect().left + 3;
      if (rect.right > notes - 3) s.scroll.scrollLeft += rect.right - notes + 3;
      else if (rect.left < left) s.scroll.scrollLeft += rect.left - left;
    });
    s.outside = event => {
      if (!s.detail.hidden && !s.detail.contains(event.target) && !event.target.closest?.('[data-lane-row]')) closeDetail(s);
    };
    document.addEventListener('mousedown', s.outside, true);
    s.root.addEventListener('keydown', event => {
      const member = event.target.closest('[data-lane-member]');
      if (member && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const buttons = [...s.head.children], index = buttons.indexOf(member);
        const target = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : index + (event.key === 'ArrowLeft' ? -1 : 1);
        buttons[Math.max(0, Math.min(buttons.length - 1, target))]?.focus({ preventScroll: true });
        return;
      }
      const focused = event.target.closest('[data-lane-row]');
      if (focused && ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const rows = s.layout.rows.filter(row => row.item), index = rows.findIndex(row => row.item.id === focused.dataset.laneRow);
        const pageSize = Math.max(1, Math.floor((s.scroll.clientHeight - HEAD_H) / ROW_H.msg));
        const step = { ArrowUp: -1, ArrowDown: 1, PageUp: -pageSize, PageDown: pageSize };
        const target = rows[event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, index + step[event.key]))];
        if (!target) return;
        revealRow(s, target);
        s.window.querySelector(`[data-lane-row="${CSS.escape(target.item.id)}"]`)?.focus({ preventScroll: true });
        return;
      }
      if (event.key === 'Escape' && !s.detail.hidden) {
        event.preventDefault(); event.stopPropagation();
        const id = s.selection?.id;
        closeDetail(s);
        if (id) s.window.querySelector(`[data-lane-row="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
      }
    });
    const handleClick = async event => {
      const target = event.target.closest('button');
      if (!target) return;
      const { laneMember, laneSpeed, laneAction, laneRow } = target.dataset;
      try {
        if (laneMember) {
          s.focus = s.focus === laneMember ? null : laneMember;
          render(s);
          s.head.querySelector(`[data-lane-member="${CSS.escape(laneMember)}"]`)?.focus({ preventScroll: true });
        } else if (laneSpeed) { s.speed = Number(laneSpeed); controls(s); }
        else if (laneRow) {
          const row = s.drawn.find(item => item.id === laneRow);
          if (row && s.selection?.id === row.id && !s.detail.hidden) closeDetail(s);
          else if (row) showDetail(s, row);
        } else if (laneAction === 'clear') { s.focus = null; render(s); }
        else if (laneAction === 'files') {
          s.files = !s.files;
          render(s, s.follow ? 'bottom' : readingAnchor(s));
          if (!s.drawn.length && range(s).hasMore) void earlier(s);
        }
        else if (laneAction === 'earlier') await earlier(s);
        else if (laneAction === 'latest') { stopReplay(s); s.history = null; s.unseen = 0; closeDetail(s); render(s, 'bottom'); await refresh(s, true); }
        else if (laneAction === 'retry') {
          s.error = ''; controls(s);
          if (!s.ready) await prepare(s); else if (s.retryKind === 'earlier') await earlier(s);
          else if (s.retryKind === 'replay') await replay(s); else await refresh(s);
        } else if (laneAction === 'replay') await replay(s);
        else if (laneAction === 'close') {
          const id = s.selection?.id;
          closeDetail(s);
          if (id) s.window.querySelector(`[data-lane-row="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
        } else if (s.selection && laneAction) {
          const row = s.selection;
          closeDetail(s);
          if (laneAction === 'question' || laneAction === 'answer') await locate(s, 'message:' + (laneAction === 'question' ? row.replyToMessageId : row.answerMessageId));
          else await onAction(laneAction, row, s.id, s.live.items.findLast(item => item.kind === 'run_failed')?.id);
        }
      } catch (error) { if (valid(s)) { s.error = error.message; controls(s); } }
    };
    s.root.addEventListener('click', handleClick);
    s.toolbar.addEventListener('click', handleClick);
    s.observer = new ResizeObserver(() => {
      if (valid(s) && s.root.isConnected && (s.width !== s.scroll.clientWidth || s.height !== s.scroll.clientHeight)) {
        s.width = s.scroll.clientWidth; s.height = s.scroll.clientHeight;
        render(s, s.follow ? 'bottom' : readingAnchor(s));
      }
    });
    s.observer.observe(s.scroll);
    s.ticker = setInterval(() => tick(s), 1000);
  }

  async function prepare(s) {
    try {
      for (const file of ['rough.min', 'drawio-rough', 'sketch-shape']) await loadVendor('drawio-sketch/' + file);
      if (!valid(s)) return;
      s.ready = true; s.frameWidth = null;
      fileMark(s.root.querySelector('.tl-file-legend'), 'legend-file', 'currentColor');
      await refresh(s);
    } catch (error) { if (valid(s)) { s.error = error.message; s.loaded = true; render(s); } }
  }

  return {
    mount(host, workspace, toolsHost) {
      if (!current || current.id !== workspace.run.id) {
        dispose();
        const root = document.createElement('div'); root.className = 'task-lanes';
        const toolbar = document.createElement('div'); toolbar.className = 'tl-toolbar';
        current = { id: workspace.run.id, root, toolbar, workspace, live: { items: [], hasMore: false }, items: [], drawn: [], members: [], intervals: [],
          playToken: 0, speed: 1, files: true, follow: true, unseen: 0, arrivals: new Set(), top: 0, left: 0,
          states: new Map(), summary: { attention: 0, acceptance: false } };
        attach(current); host.append(root); toolsHost.append(toolbar);
        render(current);
        void prepare(current);
      }
      const s = current; s.workspace = workspace;
      if (s.suspended) {
        s.suspended = false;
        s.observer.observe(s.scroll);
        s.ticker = setInterval(() => tick(s), 1000);
        document.addEventListener('mousedown', s.outside, true);
        void refresh(s, true);
      }
      if (s.root.parentNode !== host) { host.append(s.root); s.scroll.scrollLeft = s.left; s.scroll.scrollTop = s.top; }
      if (s.toolbar.parentNode !== toolsHost) toolsHost.append(s.toolbar);
      const signature = JSON.stringify([workspace.run.status, workspace.run.participants, workspace.run.failure, workspace.run.traceCounts, [...pendingRetryIds(workspace)],
        (workspace.traces || []).map(trace => [trace.id, trace.status]), (workspace.pendingQuestions || []).map(item => item.id)]);
      if (signature !== s.workspaceSignature) {
        s.workspaceSignature = signature;
        render(s, s.follow ? 'bottom' : readingAnchor(s));
      }
    },
    refresh() { if (current && valid(current) && current.ready) return refresh(current); },
    locate(id) { if (current) return locate(current, id); },
    captureFocus,
    suspend,
    dispose,
  };
}
