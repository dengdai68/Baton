import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { $t } from "../client/i18n.mjs";
import { html, htmlSlots, insertHtml, safeUrl, setHtml } from "../web/html.mjs";

test("a completed trace clears its stop button with a safe empty fragment", async () => {
  const { stopExecutionButton } = await import("../web/communication.js");
  const slot = {};
  setHtml(slot, stopExecutionButton("trace_id", "A"));
  assert.match(slot.innerHTML, /data-stop-execution/);
  setHtml(slot, stopExecutionButton(null, "A"));
  assert.equal(slot.innerHTML, "");
});

const web = new URL("../web/", import.meta.url);
const forbidden = new RegExp([
  /(?:\.\s*(?:innerHTML|outerHTML)|\[\s*["'](?:innerHTML|outerHTML)["']\s*\])\s*(?:\+=|\|\|=|&&=|\?\?=|=(?!=))/.source,
  /\b(?:insertAdjacentHTML|createContextualFragment)\s*(?:\?\.)?\s*\(/.source,
  /\[\s*["'](?:insertAdjacentHTML|createContextualFragment)["']\s*\]\s*\(/.source,
  /\bdocument\s*(?:\.\s*write(?:ln)?\b|\[\s*["']write(?:ln)?["']\s*\])|\bDOMParser\b/.source,
  /\b(?:function|const|let|var)\s+(?:esc|escape(?:Html|HTML|Attribute|Text)?|htmlEscape)\b/.source,
].join("|"), "g");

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
  assert.deepEqual(hits, []);
});

test("the source audit distinguishes DOM reads from parser and write operations", t => {
  const examples = [
    "element.innerHTML = value", "element.outerHTML += value", "element['innerHTML'] = value",
    "element.insertAdjacentHTML('beforeend', value)", "document.write(value)", "document.writeln(value)",
    "new DOMParser()", "range.createContextualFragment(value)", "const escapeHtml = value => value",
  ];
  for (const source of examples) assert.equal([...source.matchAll(forbidden)].length, 1, source);
  for (const read of ["node.innerHTML === text", "node.outerHTML !== text"]) assert.equal([...read.matchAll(forbidden)].length, 0);
  t.diagnostic(`Recognized ${examples.length} forbidden source patterns and permitted two DOM comparisons`);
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

test("notification settings request only preferences and show one device switch", async t => {
  const { mountNotificationSettings } = await import("../web/notification-settings.mjs");
  const document = globalThis.document;
  t.after(() => { if (document === undefined) delete globalThis.document; else globalThis.document = document; });
  globalThis.document = { createElement: () => ({querySelector: () => ({})}) };
  const panel = {replaceChildren(node) { this.view = node; }};
  const events = new Proxy({}, {get: () => ({desktop:true,push:true})});
  await mountNotificationSettings(panel,{api:async path => {
    assert.equal(path,"/api/settings/notifications");
    return {events};
  }});
  assert.match(panel.view.innerHTML,/role="switch"/);
  assert.doesNotMatch(panel.view.innerHTML,/设备推送状态|发送测试通知|type="file"/);
});

test("workflow properties escape node titles, edge conditions and textarea contents", async t => {
  const source = await readFile(new URL("workflow-editor.mjs", web), "utf8");
  const start = source.indexOf("function renderPanel()"), end = source.indexOf("function draw()", start);
  assert.ok(start >= 0 && end > start);
  const input = '"><svg onload=alert(1)>', panel = {};
  const selected = { id:"n", title:input, description:"</textarea><img src=x>" };
  const edge = {id:"e",source:"n",target:"t",condition:input,description:selected.description};
  const context = { html, setHtml, $t, selected, q:()=>panel, outgoing:()=>[edge], available:()=>[],
    nodes:[selected,{id:"t",title:input}] };
  vm.runInNewContext(source.slice(start,end)+"\nrenderPanel()",context);
  assert.equal((panel.innerHTML.match(/data-selected-title>&quot;&gt;&lt;svg onload=alert\(1\)&gt;<\/strong>/g)||[]).length,2);
  assert.equal((panel.innerHTML.match(/value="&quot;&gt;&lt;svg onload=alert\(1\)&gt;"/g)||[]).length,2);
  assert.doesNotMatch(panel.innerHTML, /<svg onload|<img src=x/);
  assert.equal((panel.innerHTML.match(/&lt;\/textarea&gt;&lt;img src=x&gt;<\/textarea>/g)||[]).length,2);
  assert.match(panel.innerHTML, /maxlength="2000"/);
  t.diagnostic("Node and edge titles stayed in their input attributes and visible labels");
});

const badName = '"><svg onload=alert(1)>';
const badDescription = '<img src=x onerror=alert(1)>';
const safeName = '&quot;&gt;&lt;svg onload=alert(1)&gt;';
const safeDescription = '&lt;img src=x onerror=alert(1)&gt;';

/** Read a production view helper into a DOM-free fixture with explicit dependencies. */
async function viewFunction(file, name, next, context) {
  const source = await readFile(new URL(file, web), "utf8");
  const start = source.indexOf("function " + name + "("), end = source.indexOf(next, start);
  assert.ok(start >= 0 && end > start);
  return vm.runInNewContext(source.slice(start, end) + "\n" + name, { html, $t, ...context });
}

test("employee profiles and the file explorer keep role names and file paths in their original elements", async t => {
  const { employeeDetailMarkup, imageButton } = await import("../web/communication.js");
  const profile = String(employeeDetailMarkup({ name: badName, roles: [{ name: badDescription }] }));
  assert.match(profile, /<header class="employee-profile-identity">[\s\S]*?<\/header>\s*<div class="employee-profile-body">/);
  assert.ok(profile.includes("<h3>" + safeName + "</h3>"));
  assert.ok(profile.includes("<h5>" + safeDescription + "</h5>"));
  const tree = await viewFunction("app/files.mjs", "workingFileTree", "function directoryPageMarkup(", { directoryNodeIcon: () => html`<i></i>` });
  const file = String(tree([{ name: badDescription, path: "folder/" + badName, type: "file" }], {}, {}));
  assert.ok(file.includes('data-select-working-file="folder/' + safeName + '"'));
  assert.ok(file.includes("<i></i>" + safeDescription + "</strong>"));
  const image = String(imageButton("javascript:alert(1)", badName));
  assert.ok(image.includes('data-image-url=""'));
  assert.doesNotMatch(profile + file + image, /<svg onload|<img src=x|javascript:/);
  t.diagnostic("Profile, working-file button and attachment preview retained their safe child elements");
});

test("lane identities validate colors at the CSS sink", async t => {
  const laneColor = await viewFunction("task-lanes.mjs", "laneColor", "const questionKinds", {});
  const who = await viewFunction("task-lanes.mjs", "who", "function nodeTitle(", { laneColor });
  for (const [input, expected] of [["red;background:url(javascript:alert(1))", "--av-system"], ["var(--av-blue)", "--av-blue"]]) {
    const label = String(who({ name: badName, color: input }));
    assert.ok(label.includes('style="--lane-c:var(' + expected + ')"'));
    assert.ok(label.includes(">" + safeName + "</span>"));
    assert.doesNotMatch(label, /background:|<svg onload/);
  }
  t.diagnostic("Checked CSS declaration injection and the existing blue palette token");
});

test("plugin and MCP catalog cards escape installed names and descriptions", async t => {
  const { createMarketplaceUI, createMcpMarketplaceUI } = await import("../web/marketplace.mjs");
  for (const [createUI, key] of [[createMarketplaceUI, "plugins"], [createMcpMarketplaceUI, "entries"]]) {
    const nodes = new Map();
    /** Return a stable child for each catalog selector. */
    function query(selector) {
      if (!nodes.has(selector)) nodes.set(selector, { dataset: {}, classList: { toggle() {} }, querySelector: query, setAttribute() {} });
      return nodes.get(selector);
    }
    const root = { isConnected: true, querySelector: query };
    const item = { id: "fixture", name: badName, description: badDescription, components: {}, warnings: [{}] };
    const ui = createUI({ api: async () => ({ [key]: [item], page: 1, total: 1, totalPages: 1 }) });
    t.after(() => ui.unmount());
    ui.mount(root);
    await new Promise(done => setImmediate(done));
    const output = query("[data-market-list]").innerHTML;
    assert.ok(output.includes('title="' + safeName + '"'));
    assert.ok(output.includes(">" + safeDescription + "</p>"));
    assert.doesNotMatch(output, /<svg onload|<img src=x|&lt;svg width/);
    t.diagnostic(key + " card rendered its controls and displayed external metadata as text");
  }
});


test("diagram errors show the renderer exception as literal text", async t => {
  const container = {};
  const mount = await viewFunction("workflow-graphs.mjs", "mountGraph", "export function mountWorkflowGraph", {
    setHtml, disposeGraph() {}, requireX6() { throw Error(badDescription); },
  });
  assert.equal(mount("fixture", {}, container), null);
  assert.equal(container.innerHTML, '<div class="diagram-engine-error">' + safeDescription + "</div>");
  t.diagnostic("The diagram failure path retained its error element and displayed the exception text");
});
