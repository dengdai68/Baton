// Source contracts inspect the entry first, followed by page modules in filename order.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";

const directory = new URL("../../web/app/", import.meta.url);
const files = ["../app.js", ...readdirSync(directory).filter(file => /\.m?js$/.test(file)).sort()];

/** Read the entry or a named module for an isolated controller fixture. */
export function readRendererModule(name) {
  const file = name === "entry" ? "../app.js" : name + ".mjs";
  assert.ok(files.includes(file), `Unknown renderer module: ${name}`);
  return readFileSync(new URL(file, directory), "utf8");
}

/** Include every renderer module in source-wide assertions. */
export async function readRendererSource() {
  const sources = await Promise.all(files.map(file => readFile(new URL(file, directory), "utf8")));
  return sources.join("\n");
}

/** Fail at a missing boundary instead of silently evaluating an empty or unrelated slice. */
export function rendererSection(name, first, after) {
  const source = readRendererModule(name);
  const start = source.indexOf(first);
  const end = source.indexOf(after, start + first.length);
  assert.ok(start >= 0 && end > start, `Missing renderer section in ${name}: ${first} … ${after}`);
  return source.slice(start, end);
}

// Capture the checked fragments inserted by the list renderer. Browser tests
// separately exercise real node reuse, layout, focus and history scrolling.
export function recordFixtureDocument(dock) {
  dock.prepend = () => {};
  return {
    documentElement: { lang: "zh-CN" },
    createElement(tag) {
      if (tag === "div") return {
        classList: { toggle() {} }, setAttribute() {}, addEventListener() {}, querySelector() { return {}; },
        insertBefore(node) { dock.innerHTML += node.markup; },
      };
      assert.equal(tag, "template");
      return { set innerHTML(markup) {
        const article = { markup };
        this.content = { children: [article], lastElementChild: article };
      } };
    },
  };
}
