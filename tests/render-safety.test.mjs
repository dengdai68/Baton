import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { html, insertHtml, safeUrl, setHtml } from "../web/html.mjs";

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
  "manual-graphs.mjs",
  "marketplace.mjs",
  "notification-settings.mjs",
  "settings.mjs",
  "task-lanes.mjs",
  "usage.mjs",
  "workflow-editor.mjs",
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
