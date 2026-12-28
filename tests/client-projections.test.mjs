import { readRendererSource } from "./helpers/renderer-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { consoleContentTokens, consoleEventWindow, editDiff, isShellTool, shellCommandText, shellTokens, toolCommandSummary, toolEditInput, toolFileInput, workingDirectoryIcon } from "../client/console-projections.mjs";
import { autoRetryLabel, formatMessageTime, withProjectColors } from '../client/console-projections.mjs';
import { setLocale } from '../client/i18n.mjs';

test('message times include local seconds and identify other years', () => {
  const now=new Date(2026,0,1,0,5);
  assert.equal(formatMessageTime(new Date(2026,0,1,0,1),now),'1月1日 00:01:00');
  assert.equal(formatMessageTime(new Date(2025,11,31,23,59,59),now),'2025年12月31日 23:59:59');
  assert.equal(formatMessageTime(new Date(2027,0,1,12,30,7),now),'2027年1月1日 12:30:07');
  assert.equal(formatMessageTime('bad',now),'');assert.equal(formatMessageTime(null,now),'');
});

test('message seconds distinguish events in the same minute across locales', () => {
  try {
    for (const locale of ['zh-CN', 'zh-TW', 'en']) {
      setLocale(locale, {});
      for (const seconds of [7, 8]) {
        assert.ok(formatMessageTime(new Date(2026, 0, 2, 0, 1, seconds)).endsWith(`00:01:0${seconds}`));
      }
    }
  } finally { setLocale('zh-CN', {}); }
});

test('task and chat retry events use the viewer clock and calendar from structured event data', async t => {
  t.mock.timers.enable({ apis:['Date'], now:new Date(2026, 11, 6, 23, 57) });
  const original = '原文 1999-12-31T01:34:31.704Z';
  try {
    for (const locale of ['zh-CN', 'zh-TW', 'en']) {
      const catalog = locale === 'zh-CN' ? {} : JSON.parse(await readFile(new URL(`../client/locales/${locale}.json`, import.meta.url), 'utf8'));
      setLocale(locale, catalog);
      for (const [day, expected] of [[6, '23:59'], [7, null]]) {
        const due = new Date(2026, 11, day, day === 6 ? 23 : 0, day === 6 ? 59 : 1);
        const local = expected || new Intl.DateTimeFormat(locale, { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' }).format(due);
        const autoRetry = { attempt:2, limit:3, nextRetryAt:due.toISOString() };
        assert.ok(autoRetryLabel(autoRetry).endsWith(local));
        for (const type of ['dispatch.retry_scheduled', 'communication.retry_scheduled']) {
          const event = { type, message:original, data:{autoRetry} };
          const label = displayText(event);
          assert.ok(label.includes(local) && label.includes('2/3'), label);
          assert.doesNotMatch(label, /原文|T\d\d:|Z/);
          assert.equal(event.message, original);
          assert.equal(displayText({ ...event, type:'message.sent' }), original);
        }
        t.diagnostic(`${locale} deadline ${autoRetry.nextRetryAt} → ${local}`);
      }
    }
  } finally { setLocale('zh-CN'); }
});

test("console history keeps adjacent content, bounds both directions and never bridges a missed page", () => {
  const rows = (from, to) => Array.from({ length: to - from }, (_, i) => ({ id: `event-${from + i}`, timestamp: '2026-11-07T00:00:00.000Z' }));
  let window = consoleEventWindow(rows(250, 300), rows(200, 250), { older: true });
  assert.deepEqual(window.events, rows(200, 300), 'older prompt does not remove the current text and tool results');
  for (const start of [150, 100, 50]) window = consoleEventWindow(window.events, rows(start, start + 50), { older: true });
  assert.deepEqual(window.events, rows(50, 250), 'old pages evict the newest tail at the 200-event boundary');
  window = consoleEventWindow(window.events, rows(225, 275));
  assert.equal(window.trimmedBefore, true);
  assert.deepEqual(window.events, rows(75, 275), 'live overlap is deduplicated in stable server order even with equal timestamps');
  window = consoleEventWindow(window.events, rows(500, 550));
  assert.equal(window.reset, true);
  assert.deepEqual(window.events, rows(500, 550), 'missing live pages reset coverage instead of joining unrelated windows');
  assert.deepEqual(consoleEventWindow([], rows(600, 650)).events, rows(600, 650), 'return to latest starts from a fresh server page');
});

test("tool command summaries restate redacted input and never invent fragments", () => {
  assert.equal(toolCommandSummary("Bash", '{"command":"ls \\"/Users/a b/Library\\""}'), 'ls "/Users/a b/Library"');
  assert.equal(toolCommandSummary("Bash", '{"command":"npm test","description":"run"}'), "npm test");
  assert.equal(toolCommandSummary("bash", '{"command":"cat a\\ncat b"}'), "cat a ⏎ cat b");
  // Codex command_execution input is the raw command string, not JSON.
  assert.equal(toolCommandSummary("command_execution", "git status --short"), "git status --short");
  // Truncated JSON cannot be parsed: fall back to no summary, never a half command.
  assert.equal(toolCommandSummary("Bash", '{"command":"git commit -m \\"unclosed'), null);
  assert.equal(toolCommandSummary("Bash", '{"file_path":"src/a.js"}'), null);
  assert.equal(toolCommandSummary("Edit", '{"command":"echo no"}'), null);
  assert.equal(toolCommandSummary("Bash", ""), null);
  assert.equal(toolCommandSummary("Bash", null), null);
});

test("file tool summaries and Write content use only complete recorded input", () => {
  assert.equal(toolCommandSummary("Read", '{"file_path":"docs/a b.md","offset":3}'), "docs/a b.md");
  assert.equal(toolCommandSummary("write", '{"path":"src/例子.js","content":""}'), "src/例子.js");
  assert.deepEqual(toolFileInput("Write", '{"file_path":"a.js","content":"<script>\\nconst x = 1;"}'), { filePath: "a.js", content: "<script>\nconst x = 1;" });
  assert.equal(toolFileInput("Write", '{"file_path":"empty.txt","content":""}').content, "");
  assert.equal(toolFileInput("Write", '{"file_path":"a","content":42}').content, null);
  for (const input of ['{"file_path":"a","content":"unclosed', '{"file_path":1}', 'null', '[]', '{}']) {
    assert.equal(toolFileInput("Read", input), null);
    assert.equal(toolCommandSummary("Write", input), null);
  }
  assert.equal(toolFileInput("Bash", '{"file_path":"a"}'), null);
});

test("edit inputs and diffs are truthful for real, empty and broken records", () => {
  const input = toolEditInput("Edit", '{"file_path":"src/a b.js","old_string":"line1\\nline2\\nline3","new_string":"line1\\nchanged\\nline3"}');
  assert.deepEqual(input, { filePath: "src/a b.js", oldText: "line1\nline2\nline3", newText: "line1\nchanged\nline3" });
  const diff = editDiff(input.oldText, input.newText);
  assert.deepEqual(diff.lines, [
    { type: "context", text: "line1" },
    { type: "del", text: "line2" },
    { type: "add", text: "changed" },
    { type: "context", text: "line3" },
  ]);
  assert.equal(diff.aligned, true);
  const insertion = editDiff("", "added line");
  assert.deepEqual(insertion.lines, [{ type: "del", text: "" }, { type: "add", text: "added line" }]);
  // Broken or empty records refuse a diff instead of fabricating one.
  assert.equal(toolEditInput("Edit", '{"file_path":"x","old_string":"a","new_string":"b"'.slice(0, 30)), null);
  assert.equal(toolEditInput("Edit", '{"old_string":"","new_string":""}'), null);
  assert.equal(toolEditInput("Edit", '{"old_string":1,"new_string":"b"}'), null);
  assert.equal(toolEditInput("Bash", '{"old_string":"a","new_string":"b"}'), null);
  assert.equal(editDiff("a", 42), null);
  const huge = editDiff("x\n".repeat(2000), "y\n".repeat(2000), { maxCells: 100 });
  assert.equal(huge.aligned, false);
  assert.ok(huge.lines.some((line) => line.type === "del") && huge.lines.some((line) => line.type === "add"));
});

test("console JSON formatting preserves exact tokens and degrades without invention", () => {
  const original = '{"large":9007199254740993,"s":"<img src=x>\\n","a":[true,null,{},[]],"n":1e+09}';
  const result = consoleContentTokens(original);
  assert.equal(result.json, true);
  assert.match(result.tokens.map(t => t.text).join(""), /\n  "large": 9007199254740993,/);
  assert.ok(result.tokens.some(t => t.kind === "number" && t.text === "1e+09"));
  for (const kind of ["attr", "string", "literal"]) assert.ok(result.tokens.some(t => t.kind === kind));
  assert.deepEqual(JSON.parse(result.tokens.map(t => t.text).join("")), JSON.parse(original));
  for (const value of ['{"broken":', 'plain <script>', '['.repeat(41) + '0' + ']'.repeat(41)]) assert.equal(consoleContentTokens(value).json, false);
  assert.equal(consoleContentTokens(original, { truncated: true }).json, false);
  assert.equal(consoleContentTokens(original, { json: false }).json, false);
});

test("shell projections expose raw commands and honest fallbacks", () => {
  assert.equal(isShellTool("Bash"), true);
  assert.equal(isShellTool("command_execution"), true);
  assert.equal(isShellTool("Edit"), false);
  assert.equal(isShellTool(""), false);
  // The raw multi-line command is preserved verbatim, never summary-joined.
  assert.equal(shellCommandText("Bash", '{"command":"cd /tmp && ls\\n  cat a.txt","description":"x"}'), "cd /tmp && ls\n  cat a.txt");
  assert.equal(shellCommandText("command_execution", "git status --short"), "git status --short");
  assert.equal(shellCommandText("Bash", '{"command":"git commit -m \\"unclosed'), null, "truncated JSON never yields a half command");
  assert.equal(shellCommandText("Bash", '{"file_path":"a.js"}'), null);
  assert.equal(shellCommandText("Bash", ""), null);
  assert.equal(shellCommandText("Edit", '{"command":"echo no"}'), null);
});

test("shell tokens re-segment the original text without loss or invention", () => {
  const samples = [
    "npm test -- --grep 'a b' # run it\n  echo \"hi $HOME\" && git log -p",
    "cat <<'EOF'\nline\nEOF",
    "printf '%s' \"$x\" | grep -e foo > out.txt; echo $?",
    "unicode 命令 && echo 完成",
    "",
  ];
  for (const sample of samples) assert.equal(shellTokens(sample).map((token) => token.text).join(""), sample, "token text must rejoin exactly");
  const tokens = shellTokens("npm test # note\nls -la \"a b\" && pwd");
  assert.deepEqual(tokens.find((token) => token.kind === "command")?.text, "npm");
  assert.ok(tokens.some((token) => token.kind === "comment" && token.text === "# note"));
  assert.ok(tokens.some((token) => token.kind === "option" && token.text === "-la"));
  assert.ok(tokens.some((token) => token.kind === "string" && token.text === '"a b"'));
  assert.ok(tokens.some((token) => token.kind === "operator"));
  assert.equal(shellTokens("echo $HOME")[2]?.kind, "variable");
});

test("working directory icons map common types and fall back honestly", () => {
  assert.deepEqual(workingDirectoryIcon("docs", "directory"), { closed: "default_folder", open: "default_folder_opened" });
  assert.equal(workingDirectoryIcon("README.md", "file").closed, "file_type_markdown");
  assert.equal(workingDirectoryIcon("app.JS", "file").closed, "file_type_js");
  assert.equal(workingDirectoryIcon("module.mjs", "file").closed, "file_type_js");
  assert.equal(workingDirectoryIcon("app.ts", "file").closed, "file_type_typescript");
  assert.equal(workingDirectoryIcon("package.json", "file").closed, "file_type_json");
  assert.equal(workingDirectoryIcon("styles.css", "file").closed, "file_type_css");
  assert.equal(workingDirectoryIcon("run.sh", "file").closed, "file_type_shell");
  assert.equal(workingDirectoryIcon("config.yaml", "file").closed, "file_type_yaml");
  assert.equal(workingDirectoryIcon(".gitignore", "file").closed, "file_type_git");
  assert.equal(workingDirectoryIcon("photo.png", "file").closed, "file_type_image");
  assert.equal(workingDirectoryIcon("unknown.xyzq", "file").closed, "default_file", "unknown extensions use the default glyph");
  assert.equal(workingDirectoryIcon("LICENSE", "file").closed, "file_type_text");
  assert.equal(workingDirectoryIcon("", "file").closed, "default_file");
});

test("StructuredOutput remains directly readable rather than grouped", () => {
  const events = [1, 2].map(id => ({ id, type: "runtime.event", data: { presentation: "tool", toolName: "StructuredOutput", toolUseId: String(id) } }));
  assert.deepEqual(buildConsoleEntries(events).map(e => e.type), ["tool", "tool"]);
});
import { TASK_FILTERS, buildConsoleEntries, clarificationConversationRecords, collaborationRecords, displayText, isRoutineConsoleEvent, isTransportFrame, mentionables, roleExecutionStatus, taskActionLabel, taskCreationRecord, taskMatchesFilter, taskNeedsAttention, workspaceAgents, workflowProgressRows } from "../client/console-projections.mjs";

test("console hides empty lifecycle/provider notifications, not content or abnormal events", () => {
  const runtime = (type, message, extra = {}) => ({ type: "runtime.event", message, data: { auditVersion: 2, providerEventType: type, presentation: "output", ...extra } });
  const noise = [
    ...["session.created", "session.resumed", "communication.started", "communication.completed", "trace.started", "trace.completed", "trace.accepted"].map(type => ({ type })),
    runtime("system", "Provider 会话已初始化", { presentation: "system", subtype: "init" }),
    runtime("thread.started", "成员会话已连接", { presentation: "system" }),
    ...["provider.event", "item.completed", "turn.started"].flatMap(type =>
      ["output", "system"].map(presentation => runtime(type, "Provider 执行状态", { presentation, batonTrace: { version: 1, kind: "runtime_status" } }))),
    runtime("stderr", "Provider 诊断输出已隐藏", { presentation: "system" }),
    runtime("item.completed", "Provider 已返回结构化结果"),
    runtime("result", "Provider 已返回结构化结果"),
    runtime("turn.started", "模型已更新执行进展"),
    runtime("turn.completed", "模型已更新执行进展"),
    runtime("assistant", "模型正在整理执行方案", { presentation: "thinking" }),
    runtime("tool_progress", "模型已更新执行进展"),
  ];
  const visible = [
    runtime("item.completed", "Provider 已返回结构化结果", { contentRef: { storagePath: "private" } }),
    runtime("assistant", "模型正在整理执行方案", { presentation: "thinking", contentRef: {} }),
    runtime("item.completed", "Provider 已返回结构化结果", { presentation: "tool_result", status: "failed" }),
    runtime("item.started", "已请求本机工具", { presentation: "tool" }),
    runtime("system", "Provider 正在重试请求", { presentation: "system", subtype: "api_retry" }),
    runtime("stdout", "Provider 输出无法作为审计事件解析", { presentation: "system" }),
    runtime("error", "Provider 返回了失败事件", { presentation: "error" }),
    runtime("item.completed", "尚未识别的新消息"),
    { type: "runtime.event", message: "Provider 已返回结构化结果", data: { providerEventType: "result" } },
    ...["session.reset", "communication.failed", "communication.session_reset", "communication.recovered", "communication.handoff_queued", "trace.failed", "trace.cancelled", "dispatch.retry_scheduled", "run.awaiting_acceptance", "node.completed"].map(type => ({ type })),
  ];
  for (const event of noise) assert.equal(isRoutineConsoleEvent(event), true, JSON.stringify(event));
  for (const event of noise.filter(e => e.type === "runtime.event")) {
    const prefixed = { ...event, message: `${event.data.providerEventType}: ${event.message}` };
    assert.equal(isRoutineConsoleEvent(prefixed), true, "task Provider prefix: " + prefixed.message);
    if (event.data.providerEventType !== "stderr") assert.equal(isRoutineConsoleEvent({ ...prefixed, data: { ...prefixed.data, contentRef: {} } }), false, "a stored body is never hidden");
  }
  for (const event of visible) assert.equal(isRoutineConsoleEvent(event), false, JSON.stringify(event));
  const events = structuredClone([...noise, ...visible]);
  const before = structuredClone(events);
  const entries = buildConsoleEntries(events);
  assert.equal(entries.length, visible.length);
  assert.deepEqual(events, before, "display filtering never mutates persisted audit facts");
});

test("empty notifications do not break tool pairing/grouping across a raw page", () => {
  const use = id => ({ type: "runtime.event", data: { presentation: "tool", toolName: "Bash", traceId: "t", toolUseId: id } });
  const result = id => ({ type: "runtime.event", data: { presentation: "tool_result", toolName: "Bash", traceId: "t", toolResultId: id } });
  const noise = { type: "runtime.event", message: "模型已更新执行进展", data: { auditVersion: 2, providerEventType: "turn.started" } };
  const entries = buildConsoleEntries([use("1"), noise, result("1"), noise, use("2"), result("2")]);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].type, "tool-group");
  assert.ok(entries[0].tools.every(tool => tool.result));
});

test('Pi empty lifecycle frames stay out of task and chat consoles without hiding content or failures', () => {
  const types = ['thread.started', 'agent_start', 'agent_end', 'agent_settled', 'turn_start', 'turn_end', 'message_start', 'message_update', 'message_end', 'tool_execution_update', 'result'];
  const frame = (type, extra = {}, task = false) => ({ type: 'runtime.event', message: `${task ? `Pi · ${type}: ` : ''}Provider 执行状态`, data: { auditVersion: 2, presentation: 'system', providerEventType: type, ...extra } });
  for (const task of [false, true]) {
    const noise = types.map(type => frame(type, {}, task));
    for (const event of noise) assert.equal(isRoutineConsoleEvent(event), true, event.message);
    const visible = [
      frame('message_update', { presentation: 'thinking', contentRef: {} }, task),
      frame('message_end', { presentation: 'output', contentRef: {} }, task),
      frame('tool_execution_update', { presentation: 'tool', toolUseId: 'read-1' }, task),
      frame('message_end', { presentation: 'error' }, task),
      frame('agent_end', { status: 'failed' }, task),
      frame('agent_end', { status: 'cancelled' }, task),
      frame('auto_retry_start', {}, task),
      frame('future_provider_event', {}, task),
      { ...frame('turn_end', {}, task), message: 'An unfamiliar provider warning' },
    ];
    for (const event of visible) assert.equal(isRoutineConsoleEvent(event), false, JSON.stringify(event));
    const use = id => frame('tool.started', { presentation: 'tool', traceId: 'pi', toolUseId: id, toolName: 'read' }, task);
    const result = id => frame('tool.completed', { presentation: 'tool_result', traceId: 'pi', toolResultId: id, toolName: 'read' }, task);
    const raw = [use('1'), ...noise, result('1'), use('2'), ...noise, result('2')];
    const before = structuredClone(raw), entries = buildConsoleEntries(raw);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].type, 'tool-group');
    assert.equal(entries[0].tools.length, 2);
    assert.ok(entries[0].tools.every(tool => tool.result));
    assert.deepEqual(raw, before, 'source events and session references remain intact');
  }
});

test('Pi status filtering uses stored source text regardless of interface language', async () => {
  try {
    for (const locale of ['en', 'zh-TW']) {
      setLocale(locale, JSON.parse(await readFile(new URL(`../client/locales/${locale}.json`, import.meta.url), 'utf8')));
      const event = { type: 'runtime.event', message: 'message_update: Provider 执行状态', data: { auditVersion: 2, providerEventType: 'message_update', presentation: 'system' } };
      assert.equal(isRoutineConsoleEvent(event), true, locale);
      assert.equal(isRoutineConsoleEvent({ ...event, message: 'Provider 会话已初始化', data: { ...event.data, providerEventType: 'system' } }), true, locale);
    }
  } finally { setLocale('zh-CN'); }
});

test('tool phases with one native ID appear once while distinct calls remain distinct', () => {
  const start = id => ({ id: 'start-' + id, type: 'runtime.event', data: { auditVersion: 2, traceId: 'trace', presentation: 'tool', toolUseId: id, toolName: 'web_search' } });
  const end = id => ({ id: 'end-' + id, type: 'runtime.event', data: { auditVersion: 2, traceId: 'trace', presentation: 'tool_result', toolResultId: id, toolName: 'web_search' } });
  const one = buildConsoleEntries([start('one'), start('one'), end('one'), end('one')]);
  assert.equal(one.length, 1); assert.equal(one[0].type, 'tool'); assert.equal(one[0].result.id, 'end-one');
  const two = buildConsoleEntries([start('one'), end('one'), start('two'), end('two')]);
  assert.equal(two[0].type, 'tool-group'); assert.equal(two[0].tools.length, 2);
  const reversed = buildConsoleEntries([end('one'), start('one')]); assert.equal(reversed.length, 1); assert.equal(reversed[0].result.id, 'end-one');
  const completedOnly = buildConsoleEntries([end('one'), end('one')]); assert.equal(completedOnly.length, 1); assert.equal(completedOnly[0].result, null, 'an orphan completion repeated by Provider never renders two bodies');
});

test("tool result IDs are scoped to Trace rather than reused across invocations", () => {
  const use = { id: 'a', type: 'runtime.event', data: { traceId: 'old', presentation: 'tool', toolUseId: 'item_0', toolName: 'Bash' } };
  const result = { id: 'b', type: 'runtime.event', data: { traceId: 'new', presentation: 'tool_result', toolResultId: 'item_0', toolName: 'Bash' } };
  const entries = buildConsoleEntries([use, result]);
  assert.equal(entries.length, 2, "different Traces never merge into one visual group");
  assert.equal(entries[0].result, null, "a tool result from another Trace is never paired");
});

test('identical arguments never collapse independently identified or unidentified tool calls', () => {
  const call = id => ({ id: 'use-' + id, type: 'runtime.event', data: { traceId: 't', presentation: 'tool', toolName: 'maps_weather', toolUseId: id, input: '{"city":"北京"}' } });
  const result = id => ({ id: 'result-' + id, type: 'runtime.event', data: { traceId: 't', presentation: 'tool_result', toolName: 'maps_weather', toolResultId: id, output: 'sunny' } });
  const events = [call('a'), call('a'), result('a'), result('a'), call('b'), result('b')];
  const before = structuredClone(events);
  const entries = buildConsoleEntries(events);
  assert.equal(entries[0].tools.length, 2, 'duplicate phases collapse only within one native ID');
  assert.deepEqual(entries[0].tools.map(tool => [tool.event.id, tool.result.id]), [['use-a', 'result-a'], ['use-b', 'result-b']]);
  const unidentified = buildConsoleEntries([call(undefined), call(undefined)]);
  assert.equal(unidentified[0].tools.length, 2, 'without a native ID there is no evidence that calls are duplicates');
  assert.deepEqual(events, before, 'immutable audit facts remain unchanged');
});

test("tool groups never span invocation boundaries", () => {
  const first = { id: "a1", type: "runtime.event", timestamp: "2026-01-01T00:00:00Z", data: { traceId: "trace-1", presentation: "tool", toolName: "Bash", toolUseId: "u1" } };
  const second = { id: "b1", type: "runtime.event", timestamp: "2026-01-01T00:01:00Z", data: { traceId: "trace-2", presentation: "tool", toolName: "Bash", toolUseId: "u2" } };
  const split = buildConsoleEntries([first, second]);
  assert.deepEqual(split.map((entry) => entry.type), ["tool", "tool"], "same-name tools from different invocations stay separate");
  // Consecutive same-name tools within one invocation still group.
  const third = { id: "c1", type: "runtime.event", timestamp: "2026-01-01T00:02:00Z", data: { traceId: "trace-1", presentation: "tool", toolName: "Bash", toolUseId: "u3" } };
  const merged = buildConsoleEntries([first, third]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].type, "tool-group");
  assert.equal(merged[0].tools.length, 2);
});

test("shared client task projections keep human action and failure separate from completion", () => {
  assert.deepEqual(TASK_FILTERS.map((filter) => filter.id), ["all", "attention", "active", "backlog", "done", "cancelled"]);
  for (const status of ["awaiting_human", "awaiting_acceptance", "paused", "blocked", "failed"]) assert.equal(taskNeedsAttention(status), true);
  assert.equal(taskNeedsAttention("done"), false);
  assert.equal(taskMatchesFilter("awaiting_acceptance", "attention"), true);
  assert.equal(taskMatchesFilter("running", "active"), true);
  assert.equal(taskMatchesFilter("failed", "done"), false);
  assert.equal(taskMatchesFilter("done", "done"), true);
  assert.equal(taskMatchesFilter("cancelled", "cancelled"), true);
  assert.equal(taskActionLabel("awaiting_acceptance"), "去验收");
  assert.equal(taskActionLabel("failed"), "查看恢复选项");
});

test("shared client projections pair tool records without changing authoritative events", () => {
  const toolUse = { id: "event-use", type: "runtime.event", timestamp: "2026-09-19T00:00:00.000Z", data: { presentation: "tool", toolUseId: "use-1", toolName: "Read" } };
  const toolResult = { id: "event-result", type: "runtime.event", timestamp: "2026-09-19T00:00:01.000Z", data: { presentation: "tool_result", toolResultId: "use-1", toolName: "Read" } };
  const secondTool = { id: "event-use-2", type: "runtime.event", timestamp: "2026-09-19T00:00:02.000Z", data: { presentation: "tool", toolUseId: "use-2", toolName: "Read" } };
  const entries = buildConsoleEntries([toolUse, toolResult, secondTool]);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].type, "tool-group");
  assert.equal(entries[0].tools[0].event, toolUse);
  assert.equal(entries[0].tools[0].result, toolResult);
  assert.equal(entries[0].tools[1].event, secondTool);
  assert.equal(toolUse.data.toolUseId, "use-1");
  assert.equal(isTransportFrame({ type: "runtime.event", data: { providerEventType: "stream_event" } }), true);
  assert.equal(displayText({ actor: { name: "分析师" }, message: "分析师 · assistant: 保留正文" }), "保留正文");
});

test("shared client projections tolerate incomplete workspace read models", () => {
  const manager = { id: "manager", name: "经理", type: "agent" };
  const analyst = { id: "analyst", name: "分析师", role: "分析" };
  const workspace = {
    run: {
      manager,
      task: { nodeAssignments: { requirements: "analyst" }, workflowSnapshot: { nodes: [{ id: "requirements", title: "需求" }] } },
      workflowNodeStatuses: { requirements: "skipped" }
    },
    traces: [{ workflowNodeId: "requirements", agentId: "analyst", status: "running", agent: analyst }],
    messages: [], dispatches: [], events: []
  };
  assert.deepEqual(workspaceAgents(workspace, [analyst]).map((agent) => agent.id), ["manager", "analyst"]);
  assert.deepEqual(workflowProgressRows(workspace).map(row => row.status), ["skipped"]);
  assert.deepEqual(mentionables([analyst, analyst]), [{ id: "analyst", name: "分析师", color: undefined }]);
  assert.deepEqual(collaborationRecords({}), []);
});

test('deleted employees leave current roster but their exact historical console identity remains resolvable',()=>{
 const manager={id:'run-manager',sourceAgentId:'source-manager',type:'agent'},worker={id:'worker',type:'agent'};
 const workspace={run:{manager,participants:[manager,worker]},deletedAgentIds:['source-manager','worker'],traces:[{agent:worker}]};
 assert.deepEqual(workspaceAgents(workspace),[]);
 assert.deepEqual(workspaceAgents(workspace,[],{includeDeleted:true}),[manager,worker]);
});

test("shared client role status lets a terminal Run override a stale active Trace", () => {
  const trace = { id: "trace-1", agentId: "analyst", workflowNodeId: "requirements", status: "running" };
  const active = roleExecutionStatus({ status: "running" }, [trace], "analyst");
  assert.equal(active.active, true);
  assert.equal(active.activeTrace, trace);
  assert.equal(active.label, "● 执行中 · requirements");

  const cancelled = roleExecutionStatus({ status: "cancelled" }, [trace], "analyst");
  assert.deepEqual(cancelled, { active: false, activeTrace: null, failed: false, state: "idle", traceCount: 1, label: "○ 已终止 · 1 条 Trace" });
  assert.equal(roleExecutionStatus({ status: "failed" }, [trace], "analyst").label, "● 执行中 · requirements");
  assert.equal(roleExecutionStatus({ status: "completed" }, [trace], "analyst").label, "○ 已完成 · 1 条 Trace");
});

test("a finished task shows only a live inquiry for the matching member and attempt", () => {
  const trace = {id:"t2", agentId:"claude", dispatchId:"d", status:"running"};
  const delivery = {id:"d", recipientAgentId:"claude", traceIds:["t1","t2"], status:"claimed", purpose:"inquiry"};
  for (const status of ["completed","cancelled"]) {
    const project = (patch, tracePatch) => roleExecutionStatus({status}, [{...trace,...tracePatch}], "claude", [{...delivery,...patch}]);
    assert.equal(project().activeTrace.id, "t2");
    for (const patch of [{id:"other"}, {traceIds:["t2","t3"]}, {recipientAgentId:"codex"}, {status:"done"}, {purpose:"node"}])
      assert.equal(project(patch).state, "idle");
    assert.equal(project({}, {status:"failed"}).state, "error");
    assert.equal(project({}, {status:"completed"}).state, "idle");
  }
});

test("collaboration excludes transient retry actions", () => {
  const records = collaborationRecords({ events: [{ id: "retry-now", type: "dispatch.retry_requested", timestamp: "2026-09-21T00:00:00.000Z", actor: { name: "本机用户" }, message: "人类请求立即重试 1 个等待退避的调用；失败 Trace 与原投递已保留。", data: { dispatchIds: ["dispatch-1"] } }] });
  assert.deepEqual(records, []);
});

test("collaboration excludes Run termination audit", () => {
  const records = collaborationRecords({ events: [{ id: "run-cancelled", type: "run.cancelled", timestamp: "2026-10-04T00:00:00.000Z", actor: { type: "human", name: "本机用户" }, message: "人类已终止 Run；未完成协作投递已取消，既有 Trace 与交付记录保留。", data: { reason: "用户终止", cancelledDispatchIds: ["dispatch-1"] } }] });
  assert.deepEqual(records, []);
});

test("shared Console projections remain behind authenticated HTTP", async () => {
  const [server, web] = await Promise.all([
    readFile(new URL("../server/index.mjs", import.meta.url), "utf8"),
    readRendererSource()
  ]);
  // Task search/filtering is built into the authenticated /api/tasks query and the
  // client only re-paginates the fetched candidates by chip.
  assert.match(web, /query\.set\('search',state\.taskSearch\.name\)/);
  assert.match(web, /state\.taskCandidates = candidates/);
  assert.match(web, /taskMatchesChip\(task\.status, state\.taskChip/);
  assert.match(web, /taskActionLabel\(current\.status\)/);
  assert.match(web, /roleExecutionStatus\(run, traces, agent\.id, workspace\.dispatches\)/);
  assert.match(server, /const clientRoot = join\(root, "client"\)/);
  assert.match(server, /const clientModule = pathname\.startsWith\("\/client\/"\)/);
  assert.match(server, /if \(clientModule\) \{\n\s+sendJson\(response, 404, \{ error: "not_found" \}\)/);
  assert.ok(server.indexOf("auth.guard") < server.indexOf("await serveStatic"));

});

test("collaboration excludes platform escalation audit and coordination notes", () => {
  const records = collaborationRecords({ events: [{ id: "escalated", type: "dispatch.escalated", timestamp: "2026-10-24T00:00:00.000Z", actor: { type: "system", name: "Baton" }, message: "相同协议/结果校验错误连续 2 次，自动重试停止并升级项目经理处置。", data: { dispatchId: "dispatch-1", failureKind: "protocol", attempts: 2, errorStreak: 2 } }] });
  assert.deepEqual(records, []);
  const note = collaborationRecords({ messages: [{ id: "message-1", kind: "escalation", createdAt: "2026-10-24T00:00:01.000Z", sender: { type: "system", id: "baton", name: "Baton" }, recipient: { type: "agent", id: "manager-1", name: "项目经理" }, content: "自动升级：投递 dispatch-1 连续失败" }] });
  assert.deepEqual(note, []);
});

test("collaboration keeps all team messages with no invented all-team recipient", () => {
  const records = collaborationRecords({ messages: [
    { id: "manager", kind: "manager_decision", createdAt: "2026-10-24T00:00:00Z", sender: { type: "agent", name: "经理" }, recipient: { type: "team", name: "团队" }, content: "请研发修复" },
    { id: "human", kind: "instruction", createdAt: "2026-10-24T00:00:01Z", sender: { type: "human", name: "你" }, recipient: { type: "team", name: "团队" }, content: "旧全员消息" },
  ] });
  assert.deepEqual(records.map((item) => item.id), ["manager", "human"]);
  assert.equal(records[0].to, null);
  assert.equal(records[1].human, true);
  assert.equal(records[0].tone, "violet");
  assert.equal(records[0].statusCode, "recorded");
});

test("collaboration omits the redundant target when the manager decides to work itself", () => {
  const manager = { type: "agent", id: "manager-1", name: "项目经理" };
  const records = collaborationRecords({ run: { participants: [{ id: "manager-1", name: "项目经理" }] }, messages: [
    { id: "self", kind: "manager_decision", createdAt: "2026-10-24T00:00:00Z", sender: manager, recipient: { ...manager }, content: "本节点由我亲自完成" },
    { id: "peer", kind: "manager_decision", createdAt: "2026-10-24T00:00:01Z", sender: manager, recipient: { type: "agent", id: "worker-1", name: "研发工程师" }, content: "请研发修复" },
    { id: "note", kind: "manager_decision", createdAt: "2026-10-24T00:00:02Z", sender: manager, recipient: { type: "team", name: "团队" }, content: "同步当前安排" },
  ] });
  assert.equal(records.find(item => item.id === "self").to, null, "self assignment never renders 经理决策 → 同一员工");
  assert.equal(records.find(item => item.id === "peer").to, "研发工程师", "real delegation keeps its recipient");
  assert.equal(records.find(item => item.id === "note").to, null, "team records stay untargeted");
  assert.equal(records.find(item => item.id === "peer").recipientType, "agent");
  assert.deepEqual(records.map(item => item.title), ["经理决策", "经理决策", "经理决策"]);
});

test("a manager followup dispatch to the manager itself adds no self target to its decision", () => {
  const time = "2026-10-30T00:00:00Z";
  const manager = { type: "agent", id: "manager-1", name: "研发经理" };
  const decision = { id: "decision", kind: "manager_decision", createdAt: time, sender: manager, recipient: { type: "team", name: "全体团队" }, traceId: "manager-trace", content: "返工安排与后续由我继续处理" };
  const followup = { id: "followup", createdAt: time, recipientAgentId: "manager-1", workflowNodeId: "review", purpose: "manager", status: "queued", attempts: 0, traceIds: [], dedupeKey: "followup:work", sourceMessageId: decision.id };
  const records = collaborationRecords({ run: { participants: [{ id: "manager-1", name: "研发经理" }] }, messages: [decision], dispatches: [followup] });
  const record = records.find(item => item.id === "decision");
  assert.equal(record.to, null, "a manager coordination turn for the manager itself renders no target");
  assert.equal(record.deliveries[0].recipientName, "研发经理", "the actual delivery recipient stays in the delivery details");
});

test('collaboration resolves current employee labels by ID after renames without merging same-name identities', () => {
  const manager = {type:'agent',id:'manager-1',sourceAgentId:'agent-manager',name:'共享现名'};
  const worker = {type:'agent',id:'worker-1',name:'Codex'};
  const other = {type:'agent',id:'agent-other',name:'共享现名'};
  const input = {run:{id:'run-1',manager,participants:[manager,worker,other],task:{}},messages:[
    {id:'decision',kind:'manager_decision',createdAt:'2026-12-27T01:00:00Z',sender:{type:'agent',id:'agent-manager',name:'旧经理名'},recipient:{type:'team',name:'全体团队'},content:'继续'},
    {id:'question',kind:'agent_consultation',createdAt:'2026-12-27T01:00:01Z',sender:{type:'agent',id:'agent-manager',name:'旧经理名'},recipient:{type:'agent',id:'worker-1',name:'旧成员名'},content:'请复核'},
    {id:'answer',kind:'consultation_answer',replyToMessageId:'question',createdAt:'2026-12-27T01:00:02Z',sender:{type:'agent',id:'worker-1',name:'Codex'},recipient:{type:'agent',id:'agent-manager',name:'旧经理名'},content:'已复核'},
    {id:'other',kind:'agent_consultation',createdAt:'2026-12-27T01:00:03Z',sender:{type:'agent',id:'agent-other',name:'另一个旧名'},recipient:{type:'agent',id:'worker-1',name:'Codex'},content:'同现名不同 ID'},
    {id:'missing',kind:'agent_consultation',createdAt:'2026-12-27T01:00:04Z',sender:{type:'agent',id:'missing-agent',name:'缺失员工旧名'},recipient:{type:'agent',id:'worker-1',name:'Codex'},content:'保留快照'},
  ]};
  const before = JSON.stringify(input), records = collaborationRecords(input);
  assert.equal(records.find(item=>item.id==='decision').from,'共享现名');
  assert.equal(records.find(item=>item.id==='question').from,'共享现名');
  assert.equal(records.find(item=>item.id==='answer').to,'共享现名');
  assert.equal(records.find(item=>item.id==='answer').reply,'共享现名：请复核');
  assert.equal(records.find(item=>item.id==='other').from,'共享现名');
  assert.equal(records.find(item=>item.id==='other').senderId,'agent-other','same display name never merges distinct IDs');
  assert.equal(records.find(item=>item.id==='other').addressedRecipientId,'worker-1');
  assert.equal(records.find(item=>item.id==='missing').from,'缺失员工旧名','missing employees retain the recorded snapshot');
  assert.equal(JSON.stringify(input),before,'projection never rewrites historical messages');
  const creation = taskCreationRecord({manager,task:{id:'task-1',createdAt:'2026-12-27T01:00:00Z',objective:'改名前创建'}});
  assert.equal(creation.to,'共享现名');
});

test("collaboration colors reflect recorded pending/answered status, not business approval", () => {
  const question = { id: "q", kind: "clarification_question", createdAt: "2026-01-01", sender: { type: "agent", name: "A" }, recipient: { type: "human", name: "你" }, content: "需确认" };
  const dispatches = [{ waitingMessageId: "q", status: "waiting" }];
  const [waiting] = collaborationRecords({ messages: [question], dispatches });
  assert.equal(waiting.tone, "warning"); assert.equal(waiting.statusCode, "waiting"); assert.equal(waiting.canReply, true);
  const answer = { id: "a", kind: "clarification_answer", createdAt: "2026-01-02", replyToMessageId: "q", sender: { type: "human", name: "你" }, recipient: { type: "agent", name: "A" }, content: "已确认范围" };
  const records = collaborationRecords({ messages: [question, answer], dispatches });
  assert.equal(records[0].statusCode, "answered"); assert.equal(records[1].tone, "info");
  // Stored party wording stays in the projection; the type tells the interface it is platform text.
  assert.equal(records[0].to, "你"); assert.equal(records[0].recipientType, "human");
  assert.equal(records[1].from, "你"); assert.equal(records[1].senderType, "human"); assert.equal(records[1].recipientType, "agent");
});

test('one ask_user trace projects one question record and one submitted answer record', () => {
  const agent = {type:'agent',id:'a',name:'经理'}, human = {type:'human',id:'human_operator',name:'你'};
  const trace = {id:'trace-a',clarificationQuestionIds:['q1','q2','q3']};
  const questions = ['户外还是室内？','上午还是下午？','安排多久？'].map((content,index) => ({
    id:`q${index+1}`,sequence:index+1,kind:'clarification_question',traceId:trace.id,createdAt:`2026-12-26T01:00:0${index}Z`,
    sender:agent,recipient:human,content,clarification:{reason:'需要安排',options:[],multiSelect:false},
  }));
  const answers = ['户外','上午','两小时'].map((content,index) => ({
    id:`a${index+1}`,sequence:index+4,kind:'clarification_answer',replyToMessageId:`q${index+1}`,createdAt:`2026-12-26T01:01:0${index}Z`,
    sender:human,recipient:agent,content,clarificationAnswer:{selectedIndices:[],text:content},
    ...(index === 1 && {attachments:[{id:'file-1',name:'plan.txt'}]}),
  }));
  const other = {...questions[0],id:'other',traceId:'trace-b',content:'另一个问题'};
  const raw = collaborationRecords({messages:[...questions,...answers,other],traces:[trace]});
  assert.equal(raw.filter(item => item.clarificationBatchId === trace.id).length,6);
  assert.ok(raw.filter(item => item.clarificationBatchId === trace.id).every(item => item.clarificationBatchSize === 3));
  const visible = clarificationConversationRecords(raw);
  assert.equal(visible.length,3);
  const question = visible.find(item => item.id === 'q1'), answer = visible.find(item => item.id === 'a1');
  assert.deepEqual(question.messageIds,['q1','q2','q3']);
  assert.deepEqual(question.clarificationQuestions.map(item => item.content),['户外还是室内？','上午还是下午？','安排多久？']);
  assert.equal(question.statusCode,'answered');
  assert.deepEqual(answer.messageIds,['a1','a2','a3']);
  assert.deepEqual(answer.clarificationAnswers.map(item => [item.question,item.content]),[['户外还是室内？','户外'],['上午还是下午？','上午'],['安排多久？','两小时']]);
  assert.equal(answer.clarificationAnswers[1].attachments[0].name,'plan.txt');
  assert.equal(answer.timestamp,answers[2].createdAt);
  assert.equal(visible.find(item => item.id === 'other').clarificationQuestions,undefined);
  assert.equal(raw.length,7,'the exact stored messages remain available for replies and navigation');
});

test("collaboration joins only explicit dispatch provenance and preserves each real dispatch", () => {
  const time = "2026-10-30T00:00:00Z";
  const message = { id: "decision", kind: "manager_decision", createdAt: time, sender: { type: "agent", name: "经理" }, recipient: { type: "team", name: "全体团队" }, traceId: "manager-trace", content: "请分析需求" };
  const dispatch = { id: "work", createdAt: time, sourceMessageId: message.id, recipientAgentId: "analyst", workflowNodeId: "requirements", purpose: "node", status: "claimed", attempts: 2, traceIds: ["failed-trace", "worker-trace"] };
  const records = collaborationRecords({ run: { participants: [{ id: "analyst", name: "需求分析" }] }, messages: [message, { ...message, id: "same-body" }], dispatches: [dispatch, { ...dispatch, id: "extra-work", status: "cancelled" }, { ...dispatch, id: "old-work", sourceMessageId: null, messageIds: [message.id] }] });
  const joined = records.find(item => item.id === message.id);
  assert.equal(joined.to, "需求分析"); assert.equal(joined.dispatchId, "work");
  assert.equal(joined.recipientType, "agent", "a team message shown with its real delivery recipient names a member");
  assert.equal(joined.traceId, "manager-trace"); assert.equal(joined.executionTraceId, "worker-trace");
  assert.equal(joined.status, ""); assert.equal(joined.deliveries[0].currentStatus, "执行中"); assert.equal(joined.deliveries[0].attempts, 2);
  assert.equal(records.filter(item => item.content === message.content).length, 2, "identical text is not a duplicate identity");
  assert.equal(records.find(item => item.id === "same-body").to, null);
  assert.equal(records.some(item => item.id === "old-work"), false);
  assert.equal(joined.deliveries[1].currentStatus, "已取消");
  assert.deepEqual(records.flatMap(item => item.deliveries.map(delivery => delivery.dispatchId)), ["work", "extra-work"]);
});

test("collaboration keeps replies and lifecycle facts but excludes raw Provider and prompt data", () => {
  const decision = { id: "decision", createdAt: "2026-10-30", kind: "manager_decision", traceId: "manager-trace", sender: { type: "agent", name: "经理" }, recipient: { type: "team" }, content: "交付物已齐备" };
  const events = [
    { id: "acceptance", type: "run.awaiting_acceptance", timestamp: "2026-10-30", message: decision.content, data: { acceptanceRequest: { traceId: decision.traceId }, systemPrompt: "SECRET" } },
    { id: "confirmed", type: "run.completed", timestamp: "2026-10-31", actor: { type: "human", name: "你" }, message: "已确认" },
    { id: "raw", type: "runtime.event", timestamp: "2026-10-31", message: "SECRET" },
    { id: "unknown", type: "constructor", timestamp: "2026-10-31", message: "SECRET" },
  ];
  const records = collaborationRecords({ messages: [decision], events });
  assert.equal(records.length, 1);
  assert.equal(records[0].relatedEvents[0].id, "acceptance");
  assert.equal(records.filter(item => item.content === decision.content).length, 1);
  assert.equal(records.at(-1).id, "decision");
  assert.doesNotMatch(JSON.stringify(records), /SECRET/);
});

test("collaboration separates historical timestamps from current state and preserves recovered failure evidence", () => {
  const dispatch = { id: "manager", recipientAgentId: "pm", workflowNodeId: "preparation", purpose: "manager", status: "done", createdAt: "2026-10-29T22:12:49Z", updatedAt: "2026-10-29T22:13:25Z", attempts: 2, lastError: "会话丢失", traceIds: ["failed", "recovered"] };
  const records = collaborationRecords({ messages:[{id:"source",createdAt:dispatch.createdAt,sender:{type:"human",name:"你"},recipient:{type:"agent",id:"pm"},content:"继续检查"}], dispatches: [{...dispatch,sourceMessageId:"source"}], traces: [
    { id: "failed", dispatchId: "manager", status: "failed", startedAt: "2026-10-29T22:12:49Z", endedAt: "2026-10-29T22:12:53Z", error: "会话丢失" },
    { id: "recovered", dispatchId: "manager", status: "completed", startedAt: "2026-10-29T22:12:54Z", endedAt: "2026-10-29T22:13:25Z" },
  ], events: [
    { id: "reset", type: "session.reset", timestamp: "2026-10-29T22:12:53Z", message: "原会话不可用", data: { traceId: "failed" } },
    { id: "retry", type: "dispatch.retry_scheduled", timestamp: "2026-10-29T22:12:53Z", message: "安排重试", data: { dispatchId: "manager", error: "会话丢失" } },
  ] });
  assert.equal(records.length, 1);
  assert.equal(records[0].timestamp, dispatch.createdAt); assert.equal(records[0].status, "");
  const delivery = records[0].deliveries[0];
  assert.equal(delivery.currentStatus, "执行已结束"); assert.equal(delivery.updatedAt, dispatch.updatedAt);
  assert.equal(delivery.scope, "全流程协调"); assert.equal(delivery.workflowNodeId, "preparation");
  assert.equal(delivery.error, null); assert.equal(delivery.previousError, null);
  assert.deepEqual(delivery.history.map(item => item.id), ["attempt:failed", "reset", "retry", "attempt:recovered"]);
  assert.equal(delivery.history[0].endedAt, "2026-10-29T22:12:53Z");
  assert.equal(delivery.history.at(-1).statusLabel, "执行结束");
});

test("saved dispatch and Trace references connect historical handoffs without text or timing heuristics", () => {
  const messages = [
    { id: "decision", kind: "manager_decision", traceId: "pm-turn", createdAt: "2026-01-01", sender: { type:"agent", name: "经理" }, recipient: { type: "team" }, content: "安排下一步" },
    { id: "handoff", kind: "handoff", traceId: "worker-turn", createdAt: "2026-01-02", sender: { type:"agent", name: "成员" }, recipient: { type: "team" }, content: "工作已交付" },
  ];
  const dispatches = [
    { id: "initial", purpose: "manager", recipientAgentId: "pm", traceIds: ["pm-turn"] },
    { id: "worker", purpose: "node", recipientAgentId: "a", traceIds: ["worker-turn"], dedupeKey: "handoff:initial" },
    { id: "followup", purpose: "manager", recipientAgentId: "pm", traceIds: [], dedupeKey: "delivery:worker" },
    { id: "unknown", purpose: "node", recipientAgentId: "a", traceIds: [], createdAt: "2026-01-01", messageIds: ["decision"] },
  ];
  const traces = [{ id: "pm-turn", agentId: "pm", status: "completed" }, { id: "worker-turn", agentId: "a", status: "completed" }];
  const input = { run: { participants: [{ id: "pm", name: "经理" }, { id: "a", name: "成员" }] }, messages, dispatches, traces };
  const before = JSON.stringify(input), records = collaborationRecords(input);
  assert.equal(records.find(item => item.id === "decision").to, "成员");
  assert.equal(records.find(item => item.id === "handoff").to, "经理");
  assert.equal(records.find(item => item.id === "decision").deliveries[0].sourceLink, "dispatchTrace");
  assert.equal(records.some(item => item.id === "unknown"), false);
  assert.equal(JSON.stringify(input), before, "frozen facts are never backfilled or rewritten");
  const ambiguous = collaborationRecords({ ...input, messages: [...messages, { ...messages[0], id: "other-decision" }] });
  assert.equal(ambiguous.some(item => item.id === "worker"), false);
});

test("each human completion links its own acceptance and preserves original caveats without judging them", () => {
  const events = [
    { id: "accept-first", type: "run.awaiting_acceptance", timestamp: "2026-01-02", message: "听感未验证", data: {} },
    { id: "confirm-first", type: "run.completed", timestamp: "2026-01-03", message: "人类确认" },
    { id: "accept-second", type: "run.awaiting_acceptance", timestamp: "2026-01-05", message: "补充交付，风险由人类核对", data: {} },
    { id: "confirm-second", type: "run.completed", timestamp: "2026-01-06", message: "人类再次确认" },
  ];
  const records = collaborationRecords({ events: [...events].reverse(), artifacts: [
    { id: "a1", name: "report.md", storagePath: "internal", createdAt: "2026-01-01" },
    { id: "future", name: "future.md", storagePath: "internal", createdAt: "2026-01-04" },
    { id: "deleted", name: "report.md", deleted: true, createdAt: "2026-01-04" },
  ] });
  assert.deepEqual(records, []);
  assert.equal(events.length,4,"audit input remains intact");
});

test("run start and explicitly rerouted instructions keep their real processing target", () => {
  const run = { id: "run", startedAt: "2026-01-01", manager: { id: "pm", name: "经理" }, task: { objective: "完成本轮目标" }, participants: [{ id: "pm", name: "经理" }] };
  const message = { id: "instruction", createdAt: "2026-01-02", kind: "instruction", sender: { type: "human", name: "你" }, recipient: { type: "agent", id: "worker", name: "员工" }, content: "@员工 补充要求" };
  const records = collaborationRecords({ run, messages: [message], dispatches: [
    { id: "start", createdAt: "2026-01-01", purpose: "manager", recipientAgentId: "pm", status: "done", dedupeKey: "initial-manager" },
    { id: "route", createdAt: "2026-01-02", purpose: "manager", recipientAgentId: "pm", status: "queued", dedupeKey: "message:instruction", messageIds: ["instruction"] },
  ] });
  assert.equal(records.length, 1);
  assert.equal(records[0].id, "instruction");
  assert.equal(records[0].to, "经理"); assert.deepEqual(records[0].addressedRecipient, { id: "worker", name: "员工" });
  assert.equal(records[0].deliveries[0].sourceLink, "messageReference");
  assert.match(records[0].routingNote, /实际交由 经理/);
});


test("employee state follows its latest invocation through failure, retry and recovery", () => {
  const failed = {id:"old", agentId:"a", status:"failed", startedAt:"2026-10-31T01:00:00Z"};
  const retry = {id:"retry", agentId:"a", status:"running", startedAt:"2026-10-31T01:01:00Z"};
  const other = {id:"other", agentId:"b", status:"completed", startedAt:"2026-10-31T01:02:00Z"};
  assert.equal(roleExecutionStatus({status:"running"}, [failed,other], "a").state, "error");
  assert.match(roleExecutionStatus({status:"running"}, [failed], "a").label, /错误/);
  assert.equal(roleExecutionStatus({status:"running"}, [retry,other,failed], "a").state, "running");
  assert.equal(roleExecutionStatus({status:"running"}, [failed,other], "b").state, "idle");
  assert.equal(roleExecutionStatus({status:"running"}, [{...retry,status:"completed"},failed], "a").state, "idle");
  assert.equal(roleExecutionStatus({status:"completed"}, [retry,failed], "a").state, "idle");
});

test("worker result projection shows the recorded Markdown report without duplicating the result envelope", () => {
  const result = {status:"completed",node:"preparation",handoff:"docs/handoff.json"};
  const report = "# 已完成\n\n**真实交付**：154 条字幕。\n\n```json\n" + JSON.stringify(result) + "\n```";
  const message = {id:"handoff",kind:"handoff",sender:{type:"agent",name:"员工"},content:JSON.stringify({...result,rawResponse:report})};
  const original = structuredClone(message);
  const project = value => collaborationRecords({messages:[value]})[0].content;
  assert.equal(project(message), "# 已完成\n\n**真实交付**：154 条字幕。");
  assert.deepEqual(message,original,"stored facts remain unchanged");
  const example = "说明\n```json\n{\"example\":true}\n```";
  assert.equal(project({...message,content:JSON.stringify({...result,rawResponse:example})}),example,"unrelated JSON examples remain intact");
  for(const value of ['{bad json',JSON.stringify({hello:"world"}),JSON.stringify([result])]) assert.equal(project({...message,content:value}),value);
  assert.equal(project({...message,sender:{type:"human"}}),message.content);
  assert.equal(project({...message,kind:"instruction"}),message.content);
  assert.equal(project({...message,content:JSON.stringify({...result,rawResponse:JSON.stringify(result)})}),"状态：completed\n\n交接文件：docs/handoff.json");
});

test('worker handoff summaries display Markdown even when prose quotes broke the recorded JSON', () => {
  const summary='【已暂停】**未完成**。\n\n按"0.3s 到 60°"写；路径 `C:\\take`。\n\n```json\n{"example":true}\n```';
  const envelope=JSON.stringify({summary,handoff:{recipientAgentId:'manager'}});
  const broken=envelope.replace('\\"0.3s 到 60°\\"','"0.3s 到 60°"');
  const message={id:'report',kind:'handoff',sender:{type:'agent'},content:envelope};
  const project=content=>collaborationRecords({messages:[{...message,content}]})[0].content;
  for(const content of [envelope,broken,'```json\n'+envelope+'\n```','```json\n'+broken+'\n```'])assert.equal(project(content),summary);
  for(const content of [broken+'\n不属于信封的正文',broken.replace('"manager"','null'),broken.replace('"handoff"','"example"'),JSON.stringify({summary,example:true}),'{bad json'])assert.equal(project(content),content,'unrecognized or ambiguous data remains intact');
  assert.equal(collaborationRecords({messages:[{...message,sender:{type:'human'},content:broken}]})[0].content,broken);
  assert.equal(message.content,envelope,'original report is never rewritten');
});


test("collaboration preserves exact sender identity independently of same names and missing Traces", () => {
  const records=collaborationRecords({messages:[
    {id:'one',kind:'handoff',createdAt:'2026-11-14T00:00:00Z',sender:{type:'agent',id:'agent-one',name:'相同姓名'},content:'报告一'},
    {id:'two',kind:'handoff',createdAt:'2026-11-14T00:01:00Z',sender:{type:'agent',id:'agent-two',name:'相同姓名'},content:'报告二'},
    {id:'old',kind:'handoff',createdAt:'2026-11-14T00:02:00Z',sender:{type:'agent',name:'相同姓名'},content:'没有身份引用'},
  ]});
  assert.deepEqual(records.map(record=>record.senderId),['agent-one','agent-two',null]);
  assert.deepEqual(records.map(record=>record.from),['相同姓名','相同姓名','相同姓名']);
});

test("next trigger uses the schedule timezone to decide when to show the year", async () => {
  const {formatNextTriggerTime} = await import('../client/console-projections.mjs');
  const now = Date.parse('2026-12-31T15:30:00Z'), next = '2026-12-31T16:15:00Z';
  assert.match(formatNextTriggerTime(next, 'Asia/Shanghai', now), /2027/);
  assert.doesNotMatch(formatNextTriggerTime(next, 'UTC', now), /2026|2027/);
  assert.equal(formatNextTriggerTime(null), '—');
});

test('Codex reasoning rows require a saved public summary', () => {
  const event = {type:'runtime.event',message:'公开思考',data:{auditVersion:2,presentation:'thinking',providerEventType:'item.completed'}};
  assert.equal(buildConsoleEntries([event]).length, 0);
  assert.equal(buildConsoleEntries([{...event,data:{...event.data,contentRef:{id:'summary'}}}]).length, 1);
});

test("collaboration shows the local user as 你 in both directions and quoted replies", () => {
  const human = { id: "human_operator", type: "human", name: "本机用户" };
  const member = { id: "member", type: "agent", name: "本机用户" };
  const records = collaborationRecords({ messages: [
    { id: "question", kind: "inquiry", sender: human, recipient: member, content: "本机用户在哪里？" },
    { id: "answer", kind: "inquiry_answer", sender: member, recipient: human, replyToMessageId: "question", content: "这里" },
  ] });
  assert.deepEqual(records.map(({ from, to }) => [from, to]), [["你", "本机用户"], ["本机用户", "你"]]);
  assert.equal(records[1].reply, "你：本机用户在哪里？");
});

test("collaboration badges name the action and preserve the sender's text", () => {
  const human = { id: "human_operator", type: "human", name: "你" };
  const agent = { id: "manager", type: "agent", name: "经理" };
  const content = "请核对文档里的「提交人类验收」。";
  const messages = [
    { kind: "inquiry", sender: human, recipient: agent },
    { kind: "clarification_question", sender: agent, recipient: human },
    { kind: "clarification_answer", sender: human, recipient: agent },
  ].map((message, i) => ({ ...message, id: String(i), content }));
  const rows = collaborationRecords({ messages });
  assert.deepEqual(rows.map(row => row.title), ["咨询", "请求澄清", "答复"]);
  assert.ok(rows.every(row => row.content === content));
});

test('project hues remain distinct across both themes, renames, archival and appended projects', () => {
  const rows = ['red','red','blue','blue','green','gray','orange','violet','red'].map((color,id)=>({id,color}));
  const initial = withProjectColors(rows);
  const updated = withProjectColors([...rows.map(row=>({...row,name:'renamed',archivedAt:'2026-01-01'})), {id:10,color:'red'}]);
  assert.deepEqual(updated.slice(0,rows.length).map(p=>p.tint), initial.map(p=>p.tint));
  for (const scheme of ['light','dark']) assert.equal(new Set(updated.map(p=>p.tint[scheme])).size, updated.length);
  assert.equal(initial[0].tint.light,'#c53b36');
  assert.ok(rows.every(row=>!('tint' in row)));
});

test('Git badges publish independently, bound parallel reads and discard collapsed paths', async () => {
  const {createGitLabelScanner} = await import('../client/console-projections.mjs');
  const pending = new Map(), results = [];
  const sync = createGitLabelScanner(path => new Promise(resolve => pending.set(path, resolve)),
    (path, label) => results.push([path, label]));
  sync(['slow', 'fast', 'a', 'b', 'queued']);
  assert.equal(pending.size, 4);
  pending.get('fast')({isGitRepository:true, gitBranch:'one'});
  await new Promise(setImmediate);
  assert.deepEqual(results, [['fast', 'one']]);
  assert.ok(pending.has('queued'));
  sync(['fast'], true);
  pending.get('slow')({isGitRepository:true, gitBranch:'gone'});
  await new Promise(setImmediate);
  pending.get('fast')({isGitRepository:true, gitShortCommit:'abcdef01'});
  await new Promise(setImmediate);
  assert.deepEqual(results, [['fast','one'], ['fast','abcdef01']]);
  sync([]);
});
