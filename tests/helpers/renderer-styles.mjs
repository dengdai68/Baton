import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const web = new URL("../../web/", import.meta.url);

/** Read the component stylesheet paths in the order requested by the renderer. */
export async function rendererStylePaths(html) {
  html ??= await readFile(new URL("index.html", web), "utf8");
  const links = Array.from(html.matchAll(/<link\b[^>]*>/gi), ([tag]) => tag);
  const paths = links.filter(tag => /\brel=["']stylesheet["']/i.test(tag))
    .map(tag => tag.match(/\bhref=["']\/(styles\/[^"']+\.css)["']/i)?.[1]).filter(Boolean);
  assert.ok(paths.length, "Renderer HTML must link its component styles");
  return paths;
}

/** Reassemble component styles for source assertions without disturbing the cascade. */
export async function readRendererStyles() {
  const files = await rendererStylePaths();
  return (await Promise.all(files.map(file => readFile(new URL(file, web), "utf8")))).join("\n");
}
