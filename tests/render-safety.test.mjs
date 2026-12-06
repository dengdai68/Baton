import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { $t } from "../client/i18n.mjs";
import { html, htmlSlots, insertHtml, safeUrl, setHtml } from "../web/html.mjs";

const web = new URL("../web/", import.meta.url);
const forbidden = new RegExp([
  /\.\s*(?:innerHTML|outerHTML)\s*(?:\+=|=(?!=))/.source,
  /\b(?:insertAdjacentHTML|createContextualFragment)\s*\(/.source,
  /\bdocument\s*\.\s*write(?:ln)?\s*\(|\bDOMParser\b/.source,
  /\b(?:function|const|let|var)\s+(?:esc|escapeHtml|escapeHTML|escape)\b/.source,
].join("|"), "g");

// Existing writers at the start of R08. Each migration removes its entries.
const legacy = new Set([
  "app.js",
  "app/catalog.mjs",
  "app/collaboration.mjs",
  "app/components.mjs",
  "app/console-content.mjs",
  "app/console-stream.mjs",
  "app/dialogs.mjs",
  "app/files.mjs",
  "app/inbox.mjs",
  "app/manual.mjs",
  "app/navigation.mjs",
  "app/overview.mjs",
  "app/page-events.mjs",
  "app/task-form.mjs",
  "app/tasks.mjs",
  "app/workspace-details.mjs",
  "app/workspace.mjs",
  "automations.mjs",
  "communication.js",
  "marketplace.mjs",
  "task-lanes.mjs",
]);

/** Enumerate the entire renderer, including standalone login and workspace scripts. */
async function scripts(directory, prefix = "") {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = prefix + entry.name;
    if (entry.isDirectory() && name !== "vendor") files.push(...await scripts(new URL(entry.name + "/", directory), name + "/"));
    if (entry.isFile() && /\.m?js$/.test(name)) files.push(name);
  }
  return files.sort();
}

test("renderer writes are confined to the safe template module", async t => {
  const files = await scripts(web), hits = [];
  for (const file of files) {
    if (file === "html.mjs") continue;
    const source = await readFile(new URL(file, web), "utf8");
    for (const match of source.matchAll(forbidden)) hits.push({ file, line: source.slice(0, match.index).split("\n").length, token: match[0] });
  }
  t.diagnostic(`Scanned ${files.length} renderer scripts. Hits: ${hits.map(hit => hit.file + ":" + hit.line).join(", ") || "none"}`);
  assert.deepEqual(hits.filter(hit => !legacy.has(hit.file)), []);
});

test("template composition escapes untrusted values and rejects counterfeit fragments", t => {
  const value = html`<b>${["&<>\"'", [html`<i>ok</i>`, false, null, undefined]]}</b>`;
  const element = { insertAdjacentHTML(position, text) { this.insert = [position, text]; } };
  setHtml(element, value);
  assert.equal(element.innerHTML, "<b>&amp;&lt;&gt;&quot;&#39;<i>ok</i></b>");
  insertHtml(element, "beforeend", value);
  assert.deepEqual(element.insert, ["beforeend", element.innerHTML]);
  for (const fake of ["<b>", { toString: () => "<b>" }, Object.create(value)]) {
    assert.throws(() => setHtml(element, fake), /Expected SafeHtml/);
    assert.throws(() => insertHtml(element, "beforeend", fake), /Expected SafeHtml/);
  }
  t.diagnostic("Verified nested fragments, five entities and both branded sinks");
});

test("URL policy checks parsed schemes and restricts image data to PNG sources", t => {
  for (const url of ["../file", "/api/file", "#anchor", "https://example.test", "http://example.test", "blob:https://example.test/id"]) assert.equal(safeUrl(url), url);
  for (const url of ["javascript:alert(1)", "JaVa\nScRiPt:alert(1)", "file:///etc", "data:text/html,test", "data:image/svg+xml,test"]) assert.equal(safeUrl(url, { image: true }), "");
  assert.equal(safeUrl("data:image/png;base64,YQ=="), "");
  assert.equal(safeUrl("data:image/png;base64,YQ==", { image: true }), "data:image/png;base64,YQ==");
  t.diagnostic("Navigation and QR image URLs use separate allowlists");
});

test("usage rows retain their structure when a task or model label contains markup", async t => {
  const { usageRanking } = await import("../web/usage.mjs");
  const output = String(usageRanking([{ provider: "fixture", label: '<img src=x onerror=alert(1)>' }]));
  assert.match(output, /<li><strong>fixture \/ &lt;img src=x onerror=alert\(1\)&gt;<\/strong>/);
  assert.doesNotMatch(output, /<img/i);
  t.diagnostic("Usage row retained its list item and escaped the external label");
});

test("notification settings show a device label and keep the test action scoped to its ID", async t => {
  const { mountNotificationSettings } = await import("../web/notification-settings.mjs");
  const document = globalThis.document;
  t.after(() => { if (document === undefined) delete globalThis.document; else globalThis.document = document; });
  const child = () => ({
    querySelector: () => ({}), querySelectorAll: () => [], append() {},
    insertAdjacentHTML(position, value) { assert.equal(position, "beforeend"); this.devices = value; },
  });
  globalThis.document = { createElement: child };
  const view = { replaceChildren(node) { this.node = node; } };
  const events = new Proxy({}, { get: () => ({ desktop: true, push: true }) });
  const device = { id: '"><svg onload=alert(1)>', label: '<img src=x onerror=alert(1)>', scope: "mobile" };
  const api = async path => path.endsWith("current-workspace") ? { devices: [device] } : { events };
  await mountNotificationSettings(view, { api });
  assert.match(view.node.devices, /<strong>&lt;img src=x onerror=alert\(1\)&gt;<\/strong>/);
  assert.match(view.node.devices, /data-test="&quot;&gt;&lt;svg onload=alert\(1\)&gt;"/);
  assert.doesNotMatch(view.node.devices, /<(?:svg|img)\b/);
  t.diagnostic("Device label stayed inside strong and its ID stayed inside data-test");
});

test("workflow properties escape node titles, edge conditions and textarea contents", async t => {
  const source = await readFile(new URL("workflow-editor.mjs", web), "utf8");
  const start = source.indexOf("function renderPanel()"), end = source.indexOf("function select(type,id)", start);
  assert.ok(start >= 0 && end > start);
  const input = '"><svg onload=alert(1)>', panel = {};
  const context = { html, htmlSlots, setHtml, $t, panel, paintSelection() {},
    nodes: [{ id: "n", title: input, description: "</textarea><img src=x>" }], edges: [{ id: "e", condition: input }] };
  for (const [type, id] of [["node", "n"], ["edge", "e"]]) {
    context.selected = { type, id };
    vm.runInNewContext(source.slice(start, end) + "\nrenderPanel()", context);
    assert.match(panel.innerHTML, /data-selected-title>&quot;&gt;&lt;svg onload=alert\(1\)&gt;<\/strong>/);
    assert.match(panel.innerHTML, /value="&quot;&gt;&lt;svg onload=alert\(1\)&gt;"/);
    assert.doesNotMatch(panel.innerHTML, /<svg onload|<img src=x/);
    if (type === "node") assert.match(panel.innerHTML, /&lt;\/textarea&gt;&lt;img src=x&gt;<\/textarea>/);
    else assert.match(panel.innerHTML, /maxlength="2000"/);
  }
  t.diagnostic("Node and edge titles stayed in their input attributes and visible labels");
});
