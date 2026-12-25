// Evaluate the actual browser module graph in an isolated context with a small inbox DOM and HTTP fixture.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import vm from "node:vm";

const web = new URL("../../web/", import.meta.url);
const origin = "http://127.0.0.1";
const nodes = new Map();
const requests = [], streams = [], redirects = [], intervals = [];
const expired = process.argv.includes("--expired");

const window = { setInterval: (_, delay) => intervals.push(delay), clearTimeout() {}, setTimeout() {}, addEventListener() {}, matchMedia: () => ({ addEventListener() {} }) };
const document = {
  documentElement: { dataset: {} }, defaultView: window, addEventListener() {}, querySelectorAll: () => [],
  querySelector(selector) {
    if (!nodes.has(selector)) nodes.set(selector, {
      ownerDocument: document, dataset: {}, addEventListener() {}, setAttribute() {},
      classList: { toggle() {}, contains: () => true }, matches: () => false, showPopover() {}, querySelector: () => null,
    });
    return nodes.get(selector);
  },
};

/** Serve only the requests made while opening the empty inbox. */
async function fetchFixture(path) {
  requests.push(path);
  const response = body => ({ ok: true, status: 200, json: async () => body });
  if (expired) return { status: 401 };
  if (path === "/api/auth/session") return response({ username: "fixture-account" });
  if (path === "/api/bootstrap?view=shell") return response({});
  if (path.startsWith("/api/tasks?")) return response({ tasks: [], page: 1, totalPages: 1, total: 0 });
  throw new Error(`Unexpected request: ${path}`);
}

const context = vm.createContext({
  document, window, location: { pathname: "/inbox", hash: "", search: "", replace: path => redirects.push(path) },
  fetch: fetchFixture, URLSearchParams, MutationObserver: class { observe() {} },
  EventSource: class { constructor(path) { streams.push(path); } addEventListener() {} },
  setInterval: (_, delay) => intervals.push(delay), clearTimeout() {},
});
const modules = new Map();

/** Resolve browser URLs against the same web and client roots as serveStatic. */
async function load(url) {
  if (!modules.has(url.href)) {
    assert.equal(url.origin, origin);
    const root = url.pathname.startsWith("/client/") ? new URL("../../", import.meta.url) : web;
    const file = new URL(url.pathname.slice(1), root);
    modules.set(url.href, readFile(file, "utf8").then(source => new vm.SourceTextModule(source, { context, identifier: url.href })));
  }
  return modules.get(url.href);
}

const html = await readFile(new URL("index.html", web), "utf8");
const entry = html.match(/<script type="module" src="([^"]+)"><\/script>/)[1];
const main = await load(new URL(entry, origin));
await main.link((specifier, parent) => load(new URL(specifier, parent.identifier)));
await main.evaluate();
await new Promise(resolve => setImmediate(resolve));
for (const name of await readdir(new URL("app/", web))) {
  if (name.endsWith(".mjs")) assert.ok(modules.has(origin + "/app/" + name), `Unreachable page module: ${name}`);
}
assert.deepEqual(intervals, [5000, 60000, 5000, 5000]);
assert.deepEqual(requests.slice(0, 2), ["/api/auth/session", "/api/bootstrap?view=shell"]);
if (expired) {
  assert.deepEqual(redirects, ["/login?next=%2Finbox", "/login?next=%2Finbox"]);
  assert.deepEqual(streams, []);
  assert.equal(nodes.get("#toast").textContent, "登录已失效，请重新登录");
} else {
  assert.deepEqual(redirects, []);
  assert.deepEqual(streams, ["/api/workspace/events"]);
  assert.equal(nodes.get("#account-name").textContent, "fixture-account");
  assert.match(nodes.get("#inbox-content").innerHTML, /暂时没有待处理事项/);
  assert.equal(requests.filter(path => path.startsWith("/api/tasks?")).length, 5);
  const groups = ["awaiting_human", "awaiting_acceptance", "failed", "paused", "blocked"];
  assert.deepEqual(requests.slice(2), groups.map(status => `/api/tasks?status=${status}&archived=false&page=1&pageSize=20`));
}
console.log(`${modules.size} linked modules, ${requests.length} requests, ${streams.length} streams, ${redirects.length} login redirects`);
