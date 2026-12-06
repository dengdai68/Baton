// Resolve repository links offline using the same Markdown parser as the renderer.
import { posix } from "node:path";
import { marked } from "marked";

// Headings use rendered inline text, including code spans and link labels.
function headingText(token) {
  if (token.tokens) return token.tokens.map(headingText).join("");
  if (token.type === "html") return "";
  return token.text || "";
}

// GitHub keeps hyphens, underscores and repeated spaces in its heading IDs.
function headingId(title, used) {
  const base = title.toLowerCase().replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "").replace(/ /g, "-");
  let id = base;
  for (let suffix = 1; used.has(id); suffix++) id = base + "-" + suffix;
  used.add(id);
  return id;
}

// Collect destinations and explicit anchors from HTML embedded in Markdown.
function htmlLinks(html, links, anchors) {
  const markup = html.replace(/<!--[\s\S]*?-->/g, "");
  for (const tag of markup.matchAll(/<([a-z][\w-]*)\b([^>]*)>/gi)) {
    for (const attr of tag[2].matchAll(/\s(href|src|id|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+))/gi)) {
      const key = attr[1].toLowerCase();
      const value = attr[2] ?? attr[3] ?? attr[4];
      if (key === "id" || (key === "name" && tag[1].toLowerCase() === "a")) anchors.add(value);
      if (key === "href" || key === "src") links.add(value);
    }
  }
}

// Parse links, images, reference definitions and headings; code examples stay opaque.
function documentLinks(source) {
  const anchors = new Set(), headings = new Set(), links = new Set();
  marked.walkTokens(marked.lexer(source), (token) => {
    if (token.type === "heading") anchors.add(headingId(headingText(token), headings));
    if (["link", "image", "def"].includes(token.type)) links.add(token.href);
    if (token.type === "html") htmlLinks(token.raw, links, anchors);
  });
  return { links, anchors };
}

// Validate non-Markdown targets with HTML anchors or GitHub source-line references.
function fileFragment(page, fragment, readTarget) {
  if (/\.(?:html?|svg)$/i.test(page)) {
    const anchors = new Set();
    htmlLinks(readTarget(page), new Set(), anchors);
    return anchors.has(fragment);
  }
  const lines = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(fragment);
  if (!lines || !/\.(?:[cm]?[jt]sx?|css|json|swift|kt|java|py|sh|ya?ml|txt)$/i.test(page)) return false;
  const end = Number(lines[2] || lines[1]);
  return end >= Number(lines[1]) && end <= readTarget(page).replace(/\n$/, "").split("\n").length;
}

// Compare only with versionable repository paths, never follow a link to the host or network.
export function checkMarkdownLinks(files, documents, readTarget = () => "") {
  const parsed = new Map(Array.from(documents, ([name, source]) => [name, documentLinks(source)]));
  const directories = new Set(["."]);
  for (const file of files) {
    for (let dir = posix.dirname(file); !directories.has(dir); dir = posix.dirname(dir)) directories.add(dir);
  }
  const errors = [];
  let checked = 0;
  for (const [name, { links }] of parsed) {
    for (const url of links) {
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url)) continue;
      checked++;
      const match = /^([^?#]*)(?:\?[^#]*)?(?:#(.*))?$/.exec(url);
      let path, fragment;
      try {
        path = decodeURIComponent(match[1]);
        fragment = decodeURIComponent(match[2] || "");
      } catch {
        errors.push(`${name}: invalid URL encoding in ${url}`);
        continue;
      }
      const target = path.startsWith("/") ? posix.normalize(path.slice(1)) : path ? posix.join(posix.dirname(name), path) : name;
      const normalized = target.replace(/\/$/, "") || ".";
      const directory = directories.has(normalized);
      if (!directory && (!files.has(normalized) || path.endsWith("/"))) {
        errors.push(`${name}: missing target ${url}`);
      } else if (fragment) {
        const page = directory ? posix.join(normalized, "README.md") : normalized;
        const valid = page.endsWith(".md") ? parsed.get(page)?.anchors.has(fragment) : fileFragment(page, fragment, readTarget);
        if (!valid) errors.push(`${name}: missing anchor ${url}`);
      }
    }
  }
  return { checked, errors };
}
