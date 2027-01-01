import { setHtml, html as viewHtml } from "../html.mjs";
// Lazy console content, Markdown, tool fields and prompt snapshots.
import { $t } from "/client/i18n.mjs";
import { captureConsoleReading, restoreConsoleReading } from "../console-stream.mjs";
import { ByteCache } from "/client/byte-cache.mjs";
import { formatCommunicationContent, bindFlowcharts, bindMessageFileReferences } from "../communication.js";
import { consoleContentTokens, editDiff, isShellTool, shellCommandText, shellTokens, toolCommandSummary, toolEditInput, toolFileInput } from "/client/console-projections.mjs";
import { state, workspaceView } from "./state.mjs";
import { loadVendor, $ } from "./components.mjs";
import { api } from "./api.mjs";

// The workspace owns painting. Register its callback after composing the page.
let renderWorkspace;

/** Connect a successful vendor load to the workspace repaint callback. */
export function onMarkdownReady(repaint) { renderWorkspace = repaint; }

const consoleContentCache = new ByteCache({maxBytes:8*1024*1024,maxEntries:200});
/** Create a placeholder for deferred console content. */
function consoleContentMarkup(event) {
  if (!event?.data?.contentRef) return "";
  const body = viewHtml`<div class="execution-content" data-console-content="${event.id}" data-content-run="${event.runId}"${event.contentBase
    ? viewHtml` data-content-url="${event.contentBase}/console-content/${event.id}"` : ""}><span class="muted">${$t("正在读取执行内容…")}</span></div>`;
  return body;
}

const markdownReady = () => typeof window.marked?.parse === "function" && typeof window.DOMPurify?.sanitize === "function";
let markdownUpgradeScheduled = false;
// Repaint collaboration records once the Markdown vendors are ready.
function ensureMarkdownVendors() {
  if (markdownReady() || markdownUpgradeScheduled) return;
  markdownUpgradeScheduled = true;
  Promise.all([loadVendor("marked"), loadVendor("dompurify")]).then(() => {
    markdownUpgradeScheduled = false;
    if (state.currentView === "workspace" && state.workspace?.run) renderWorkspace();
  }).catch(() => { markdownUpgradeScheduled = false; });
}
function markdownContent(text, workspacePath, runId) {
  return formatCommunicationContent(text, { workspacePath, runId, parse: window.marked?.parse, sanitize: window.DOMPurify?.sanitize });
}

// Upgrade the plain text fallback without repainting dialogs or resetting confirmation.
export async function upgradeTaskMarkdown(host, run) {
  const text = host?.textContent;
  if (!text || (!text.includes('[') && !/(?:`{3,}|~{3,})\s*(?:mermaid|flowchart)\b/i.test(text))) return;
  if (!markdownReady()) {
    try { await Promise.all([loadVendor('marked'), loadVendor('dompurify')]); }
    catch { return; }
  }
  if (!host.isConnected) return;
  const workspacePath = run.task.workspacePath || null;
  setHtml(host, viewHtml`<div class="communication-markdown">${markdownContent(text, workspacePath, run.id)}</div>`);
  void bindFlowcharts(host, api);
  bindMessageFileReferences(host, {runId:run.id, workspacePath});
}

// Shell tool input/output is terminal content, never Markdown: the command
// keeps its real line breaks and light Shell coloring; output stays verbatim.
function shellFieldMarkup(kind, field, toolName) {
  const note = field.redacted || field.truncated ? viewHtml`<small>${field.redacted ? `${$t("已脱敏")} ` : ""}${field.truncated ? $t("内容过长，已截断") : ""}</small>` : "";
  if (kind === "input") {
    const command = shellCommandText(toolName, field.text);
    const text = command ?? String(field.text ?? "");
    const html = shellTokens(text).map((token) => token.kind === "plain" ? token.text : viewHtml`<span class="shell-token-${token.kind}">${token.text}</span>`);
    return viewHtml`<section data-execution-kind="${kind}"><small>${command ? $t("命令") : $t("输入 · 原始内容")} · Shell</small><pre class="shell-code shell-command" tabindex="0"><code>${
      html}</code></pre>${command ? "" : viewHtml`<small>${$t("命令参数不可解析，如实显示原始已脱敏输入。")}</small>`}${note}</section>`;
  }
  return viewHtml`<section data-execution-kind="${kind}"><small>${$t("输出 · Shell")}</small><pre class="shell-code shell-output" tabindex="0"><code>${String(field.text ?? "")}</code></pre>${
    note}</section>`;
}

function fileToolFieldMarkup(kind, field, toolName) {
  if (kind !== "input") return null;
  const input = toolFileInput(toolName, field.text);
  if (!input) return null;
  if (toolName.toLowerCase() === "read") return "";
  if (input.content === null) return null;
  const note = field.redacted || field.truncated ? viewHtml`<small>${field.redacted ? `${$t("已脱敏")} ` : ""}${field.truncated ? $t("内容过长，已截断") : ""}</small>` : "";
  return viewHtml`<section data-execution-kind="input"><small>${$t("写入内容")}</small><pre class="execution-text"><code>${input.content}</code></pre>${note}</section>`;
}

// Git-style diff for a real Edit invocation. Every line comes from the
// already-redacted input; nothing is invented or re-aligned silently.
function editDiffMarkup(edit) {
  const diff = editDiff(edit.oldText, edit.newText);
  if (!diff) return "";
  const signs = { add: "+", del: "-", context: " " };
  const path = edit.filePath || $t("未记录路径");
  const lines = [
    viewHtml`<span class="diff-line diff-meta">--- a/${path}</span>`,
    viewHtml`<span class="diff-line diff-meta">+++ b/${path}</span>`,
    ...diff.lines.map((line) => viewHtml`<span class="diff-line diff-${line.type}">${signs[line.type]}${line.text || " "}</span>`),
  ];
  return viewHtml`<pre class="edit-diff" tabindex="0"><code>${lines}</code></pre>${diff.aligned ? "" : viewHtml`<small>${$t("变更行较多，已按删除后新增顺序如实排列")}</small>`}`;
}

// Read heavy bodies only when visible and all enclosing disclosures are open.
function consoleContentVisible(node) {
  const communication = state.currentView === 'communication' && node.closest?.('[data-communication-console]')?.open === true;
  if (!node.isConnected || (!communication && (state.currentView !== "workspace" || !workspaceView().consoleOpen))) return false;
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    // A summary is visible even when its own tool is closed. Outer groups
    // still gate their descendants; bodies and prompt snapshots remain lazy.
    if (node.dataset?.consoleSummary && parent === node.parentElement?.parentElement && parent.dataset?.toolName) continue;
    if (parent.tagName === "DETAILS" && !parent.open) return false;
  }
  return true;
}
let consoleContentObserver;
/** Observe visible console bodies for incremental hydration. */
function observeConsoleContent(stream = $("#trace-stream")) {
  consoleContentObserver?.disconnect();
  if (!stream || (state.currentView === 'workspace' && !workspaceView().consoleOpen)) return;
  consoleContentObserver = new IntersectionObserver((entries) => {
    const visible = entries.filter(entry => entry.isIntersecting && consoleContentVisible(entry.target)).map(entry => entry.target);
    for (const node of visible) consoleContentObserver.unobserve(node);
    void hydrateConsoleContent(visible.filter(node => node.dataset.consoleContent || node.dataset.consoleSummary));
    void hydratePromptSnapshots(visible.filter(node => node.dataset.promptSnapshot));
  }, { root: stream, rootMargin: "200px" });
  for (const node of stream.querySelectorAll("[data-console-content], [data-console-summary], [data-prompt-snapshot]")) {
    if (!node.dataset.contentLoading && consoleContentVisible(node)) consoleContentObserver.observe(node);
  }
}

/** Read missing content with bounded concurrency and update live nodes. */
async function hydrateConsoleContent(nodes = []) {
  // Four workers bound per-page reads; promises also deduplicate live refreshes.
  async function worker() {
    while (nodes.length) {
      const node = nodes.shift();
      if (!consoleContentVisible(node) || node.dataset.contentLoading) continue;
      node.dataset.contentLoading = "1";
      const eventId = node.dataset.consoleSummary || node.dataset.consoleContent;
      const url = node.dataset.contentUrl || `/api/runs/${encodeURIComponent(node.dataset.contentRun)}/console-content/${encodeURIComponent(eventId)}`;
      const key = url;
      if (!consoleContentCache.has(key)) {
        consoleContentCache.set(key, api(url).then(value => ({ value }), () => ({ error: $t("执行内容不可读取或校验失败；刷新后可重试。") })));
        if (consoleContentCache.size > 1000) consoleContentCache.delete(consoleContentCache.keys().next().value);
      }
      const result = await consoleContentCache.get(key);
      if (!node.isConnected) continue;
      const stream = node.closest('#trace-stream, [data-communication-stream]');
      const reading = stream && captureConsoleReading(stream);
      const toolDetails = node.closest("[data-tool-name]");
      const toolName = toolDetails?.dataset.toolName || "";
      if (node.dataset.consoleSummary) {
        const summary = !result.error && toolCommandSummary(toolName, result.value.fields?.input?.text);
        node.textContent = result.error ? result.error : summary || "";
        node.title = node.textContent;
        continue;
      }
      const labels = { text: $t("正文"), thinking: $t("思考 · Provider 公开内容"), input: $t("输入"), output: $t("输出") };
      const shell = isShellTool(toolName);
      setHtml(node, viewHtml`${result.error ? viewHtml`<p role="alert">${result.error}</p>` : Object.entries(result.value.fields || {}).filter(([kind]) => labels[kind]).map(([kind, field]) => {
        if (kind === "thinking") {
          const text = String(field.text ?? ""), available = Boolean(text.trim());
          const note = available && (field.redacted || field.truncated) ? viewHtml`<small>${field.redacted ? `${$t("敏感片段已隐藏")} ` : ""}${field.truncated ? $t("内容过长，已截断") : ""}</small>` : "";
          return viewHtml`<section data-execution-kind="thinking"><small>${labels.thinking}</small>${available ? viewHtml`<pre class="execution-text"><code>${text}</code></pre>` : viewHtml`<p
            class="tool-audit-note">${$t("此条记录未保存可显示的思考正文。")}</p>`}${note}</section>`;
        }
        const edit = kind === "input" ? toolEditInput(toolName, field.text) : null;
        if (edit) return viewHtml`<section data-execution-kind="${kind}"><small>${$t("{0} · 变更差异",
          [labels[kind]])}</small>${editDiffMarkup(edit)}${field.redacted || field.truncated ? viewHtml`<small>${field.redacted ? `${$t("已脱敏")} ` : ""}${field.truncated ? $t(
          "内容过长，已截断") : ""}</small>` : ""}</section>`;
        if (shell && (kind === "input" || kind === "output")) return shellFieldMarkup(kind, field, toolName);
        const file = fileToolFieldMarkup(kind, field, toolName);
        if (file !== null) return file;
        if (kind === "text") {
          const note = field.redacted || field.truncated ? viewHtml`<small>${field.redacted ? `${$t("已脱敏")} ` : ""}${field.truncated ? $t("内容过长，已截断") : ""}</small>` : "";
          return viewHtml`<section data-execution-kind="text"><small>${labels.text}</small><div class="console-body-text">${field.text}</div>${note}</section>`;
        }
        const formatted = consoleContentTokens(field.text, { json: kind === "input" || kind === "output", truncated: field.truncated });
        const html = formatted.tokens.map(token => token.kind === "plain" ? token.text : viewHtml`<span class="hljs-${token.kind}">${token.text}</span>`);
        const content = viewHtml`<pre class="execution-text${formatted.json ? " execution-json" : ""}"><code>${html}</code></pre>${field.redacted || field.truncated ? viewHtml`<small>${
          field.redacted ? `${$t("已脱敏")} ` : ""}${field.truncated ? $t("内容过长，已截断") : ""}</small>` : ""}`;
        return viewHtml`<section data-execution-kind="${kind}"><small>${labels[kind]}${formatted.json ? " · JSON" : ""}</small>${content}</section>`;
      })}`);
      // Older immutable audits may contain arguments in both native phases.
      // Hide only an identical public input within this exact tool call; keep
      // distinct/changed arguments and every independently identified call.
      if (toolDetails) {
        const seen = new Set();
        for (const section of toolDetails.querySelectorAll('[data-execution-kind="input"]')) {
          const input = section.querySelector('pre')?.textContent;
          if (input === undefined) continue;
          if (seen.has(input)) section.hidden = true;
          else { seen.add(input); section.hidden = false; }
        }
      }
      if (reading) restoreConsoleReading(stream, reading);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
}

const promptSnapshotCache = new ByteCache({maxBytes:4*1024*1024,maxEntries:50});
/** Hydrate saved prompts into their still-connected disclosure nodes. */
async function hydratePromptSnapshots(nodes = []) {
  for (const node of nodes) {
    if (!consoleContentVisible(node) || node.dataset.contentLoading) continue;
    node.dataset.contentLoading = "1";
    const url = node.dataset.contentUrl || `/api/runs/${encodeURIComponent(node.dataset.contentRun)}/traces/${encodeURIComponent(node.dataset.promptSnapshot)}/prompt`;
    const key = url;
    if (!promptSnapshotCache.has(key)) {
      promptSnapshotCache.set(key, api(url).then((value) => ({ value }), (error) => ({ error: $t("{0}；刷新后可重试。", [error?.message || $t("提示词快照不可读取或完整性校验失败")]) })));
      if (promptSnapshotCache.size > 200) promptSnapshotCache.delete(promptSnapshotCache.keys().next().value);
    }
    const result = await promptSnapshotCache.get(key);
    if (!node.isConnected) continue;
    const prompt = result.value?.prompt || {};
    setHtml(node, viewHtml`${result.error
      ? viewHtml`<p role="alert">${result.error}</p>`
      : viewHtml`<pre class="prompt-snapshot-text">${prompt.text || ""}</pre>${prompt.truncated ? viewHtml`<small>${$t("快照已截断。")}</small>` : ""}`}`);
  }
}

export { consoleContentCache, consoleContentMarkup, markdownReady, ensureMarkdownVendors, markdownContent, observeConsoleContent, promptSnapshotCache, hydratePromptSnapshots };
