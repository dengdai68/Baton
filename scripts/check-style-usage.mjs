// Read-only inventory. A missing name is a review lead, never a deletion instruction.
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { rendererStylePaths } from "../tests/helpers/renderer-styles.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Include literal names wherever a renderer may pass them to a component or DOM API. */
export function collectReferences(sources) {
  const classes = new Set(), ids = new Set(), names = new Set(), patterns = new Set();
  for (const source of sources) {
    // Distinguish literal DOM assignments. Keep unclassified names as possible helper arguments or lookup values.
    const rest = source
      .replace(/\b(class(?:Name)?|id)\s*=\s*(["'])([\w -]+)\2/g, (_, kind, quote, value) => {
        const target = kind === "id" ? ids : classes;
        for (const name of value.trim().split(/\s+/)) target.add(name);
        return " ";
      })
      .replace(/\bgetElementById\(\s*(["'])([\w-]+)\1\s*\)/g, (_, quote, name) => {
        ids.add(name);
        return " ";
      });
    for (const [name] of rest.matchAll(/[\w-]+/g)) names.add(name);
    for (const match of source.matchAll(/\bdataset(?:\??\.([\w$]+)|(?:\?\.)?\[\s*["']([\w$]+)["']\s*\])/g)) {
      names.add("data-" + (match[1] || match[2]).replace(/[A-Z]/g, c => "-" + c.toLowerCase()));
    }
    for (const [template] of source.matchAll(/(?:[\w-]*\$\{[^{}]*\})+[\w-]*/g)) {
      const pattern = template.replace(/\$\{[^{}]*\}/g, "[\\w-]*");
      if (/\w/.test(template.replace(/\$\{[^{}]*\}/g, ""))) patterns.add(pattern);
    }
    for (const [, prefix] of source.matchAll(/["'`][.#\w -]*?([\w-]+)["'`]\s*\+/g)) patterns.add(prefix + "[\\w-]*");
  }
  const dynamic = Array.from(patterns, pattern => new RegExp("^" + pattern + "$"));
  return (name, kind) => names.has(name) || (kind === "." && classes.has(name)) || (kind === "#" && ids.has(name))
    || dynamic.some(pattern => pattern.test(name));
}

// Quoted strings, comments and escapes are opaque even when they contain selector punctuation.
const lexemes = /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\[\s\S]|[\w-]+|\s+|[^]/g;

/** Split only at commas between selector branches, preserving function and attribute arguments. */
function branches(tokens) {
  const result = [];
  let start = 0, depth = 0;
  for (const [i, token] of tokens.entries()) {
    if (token === "(" || token === "[") depth++;
    if (token === ")" || token === "]") depth--;
    if (token === "," && !depth) {
      result.push(tokens.slice(start, i));
      start = i + 1;
    }
  }
  result.push(tokens.slice(start));
  return result;
}

/** Only require positive hooks. A selector function can match if any of its alternatives can match. */
function missingHook(tokens, referenced) {
  if (tokens.some(token => token.startsWith("\\"))) return;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "." || token === "#") {
      const name = tokens[i + 1];
      if (name && !referenced(name, token)) return token + name;
    }
    if (token !== "(" && token !== "[") continue;
    const close = token === "(" ? ")" : "]";
    let end = i + 1, depth = 1;
    for (; depth && end < tokens.length; end++) {
      if (tokens[end] === token) depth++;
      if (tokens[end] === close) depth--;
    }
    const inner = tokens.slice(i + 1, end - 1);
    if (token === "[") {
      const name = inner.find(part => part.trim());
      if (name?.startsWith("data-") && !referenced(name, "[")) return "[" + name + "]";
    } else if (["is", "where", "has"].includes(tokens[i - 1])) {
      const missing = branches(inner).map(branch => missingHook(branch, referenced));
      if (missing.every(Boolean)) return missing.join(" | ");
    }
    i = end - 1;
  }
}

/** Inspect rule preludes at every nesting level. Declarations, strings and keyframes are never selectors. */
export function inspectStyles(css, referenced) {
  const candidates = [], frames = [];
  let pending = [], depth = 0, line = 1, start = 1, selectors = 0;
  for (const [token] of css.matchAll(lexemes)) {
    if (token === "(" || token === "[") depth++;
    if (token === ")" || token === "]") depth--;
    if (!depth && token === "{") {
      const prelude = pending.join("").trim();
      const inKeyframes = frames.at(-1) || /^@(?:-\w+-)?keyframes\b/i.test(prelude);
      frames.push(inKeyframes);
      if (!inKeyframes && !prelude.startsWith("@")) {
        for (const branch of branches(pending)) {
          selectors++;
          const missing = missingHook(branch, referenced);
          const selector = branch.map(token => token.trim() ? token : " ").join("").trim();
          if (missing) candidates.push({ line: start, selector, missing });
        }
      }
      pending = [];
    } else if (!depth && (token === "}" || token === ";")) {
      if (token === "}") frames.pop();
      pending = [];
    } else if (!token.startsWith("/*") && (pending.length || token.trim())) {
      if (!pending.length) start = line;
      pending.push(token);
    }
    line += token.split("\n").length - 1;
  }
  return { selectors, candidates };
}

/** Read the renderer and host entry points, including Electron's CommonJS preload. */
async function scan() {
  const sources = [];
  for (const [directory, extensions] of [["web", /\.(?:m?js|html)$/], ["client", /\.mjs$/], ["apps/electron", /\.(?:[cm]?js|html)$/]]) {
    const base = join(root, directory);
    for (const entry of await readdir(base, { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && extensions.test(entry.name)) sources.push(await readFile(join(entry.parentPath, entry.name), "utf8"));
    }
  }
  const referenced = collectReferences(sources);
  let selectors = 0, candidates = 0;
  for (const file of await rendererStylePaths()) {
    const result = inspectStyles(await readFile(join(root, "web", file), "utf8"), referenced);
    selectors += result.selectors;
    for (const item of result.candidates) console.log(`web/${file}:${item.line}\t${item.selector}\t${item.missing}`);
    candidates += result.candidates.length;
  }
  console.log(`${sources.length} source files, ${selectors} selector branches, ${candidates} candidates for review`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await scan();
