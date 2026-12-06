import test from "node:test";
import assert from "node:assert/strict";
import { checkMarkdownLinks } from "../scripts/markdown-links.mjs";

// Exercise Markdown syntax through the real parser, with an in-memory repository.
function fixture(source) {
  const docs = new Map([
    ["docs/test.md", source],
    ["Folder A/README.md", "## API 契约（ADR）\n\n## Foo\n\n## Foo\n\n<a name='named'></a>"],
  ]);
  const sources = new Map([["page.html", '<span id="view">'], ["main.js", "one\ntwo\n"]]);
  return checkMarkdownLinks(new Set([...docs.keys(), ...sources.keys(), "Folder A/icon(1).png"]), docs, path => sources.get(path));
}

test("repository links support encoded paths, nested images, reference labels, HTML and GitHub anchors", t => {
  const source = [
    "[![Image](../Folder%20A/icon(1).png)][Guide]", "[Guide]: <../Folder A/#api-契约adr>",
    '<a href="../Folder%20A/#foo-1">second</a>', '<img src="../Folder%20A/icon(1).png">',
    "[source](../main.js#L1-L2)", "[view](../page.html#view)", "[custom](../Folder%20A/README.md#named)", "[external](https://example.invalid/missing)",
    "`[example](missing.md)`", "```md\n[example](missing.md)\n```",
  ].join("\n\n");
  const result = fixture(source);
  t.diagnostic(`Verified ${result.checked} local destinations including a repeated heading`);
  assert.equal(result.checked, 6);
  assert.deepEqual(result.errors, []);
});

test("broken local files, reference definitions and anchors identify the referring Markdown file", t => {
  const result = fixture("[source](../main.js#L3)\n\n[view](../page.html#absent)\n\n[lost](missing.md)\n\n[unused]: moved.md\n\n[heading](../Folder%20A/#foo-2)\n\n<img src='%xx'>");
  t.diagnostic(result.errors.join("\n"));
  assert.equal(result.errors.length, 6);
  for (const target of ["missing.md", "moved.md", "#foo-2", "%xx", "#L3", "#absent"]) assert.ok(result.errors.some(error => error.includes("docs/test.md") && error.includes(target)));
});
