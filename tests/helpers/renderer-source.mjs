// Source contracts inspect the entry first, followed by page modules in filename order.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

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
  return files.map(file => readFileSync(new URL(file, directory), "utf8")).join("\n");
}

/** Fail at a missing boundary instead of silently evaluating an empty or unrelated slice. */
export function rendererSection(name, first, after) {
  const source = readRendererModule(name);
  const start = source.indexOf(first);
  const end = source.indexOf(after, start + first.length);
  assert.ok(start >= 0 && end > start, `Missing renderer section in ${name}: ${first} … ${after}`);
  return source.slice(start, end);
}
