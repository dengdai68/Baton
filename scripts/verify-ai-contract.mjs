import { execFileSync } from "node:child_process";
import { checkMarkdownLinks } from "./markdown-links.mjs";
import { access, readFile } from "node:fs/promises";
import { constants, lstatSync, readFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const requiredFiles = [
  "AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "docs/00-ai-map.md", "docs/01-product-requirements.md",
  "docs/02-system-architecture.md", "docs/03-domain-model.md",
  "docs/06-design-system.md", "docs/README.md", "CHANGELOG.md",
  "ai/README.md", "ai/module-registry.json", "server/index.mjs", "server/store.mjs",
  "server/orchestrator.mjs", "web/index.html", "web/app.js", "web/app/state.mjs", "web/styles/",
  "server/README.md", "web/README.md", "tests/README.md", "scripts/README.md",
  "docs/08-real-local-agent-runtime.md", "docs/14-console-authentication.md", "docs/15-employee-runtime-configuration.md", "docs/17-communication.md",
  "docs/18-electron-client.md", "docs/19-agent-history.md", "docs/21-configuration-cli.md", "docs/23-desktop-extraction.md",
  "docs/24-desktop-updates.md", "docs/27-automations.md", "docs/30-storage-layout.md", "scripts/check-module-impact.mjs"
];

// Keep the repository rules canonical and the Claude entry point local.
export function validateInstructions(agents, claude) {
  if (claude.trim() !== "[@AGENTS.md](AGENTS.md)") throw new Error("CLAUDE.md must only reference the local AGENTS.md");
  for (const section of ["## 开始前", "## 分层与底线", "## 修改要求", "## 验证与交付"]) {
    if (!agents.includes(section)) throw new Error(`AI contract is missing required section: ${section}`);
  }
  if (!/^- \*\*CLI 同步\*\*：/m.test(agents)) throw new Error("AI contract is missing the CLI synchronization rule");
}

export const registryPath = "ai/module-registry.json";
const sourceRoots = ["apps/", "cli/", "client/", "relay/", "scripts/", "server/", "tests/", "web/"];
const sourceExtension = /\.(?:[cm]?[jt]sx?|css|html|json|swift|kt|java|mm?|c|cc|cpp|h|sh|ya?ml)$/;

// Use NUL-delimited paths for Git output, including names with spaces or Unicode.
export function gitPaths(args) {
  const output = execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  return output.split("\0").filter(Boolean);
}

// Inventory the working tree, index, or a specific commit without traversing ignored data.
export function repositoryFiles(ref = null) {
  if (ref === ":") return new Set(gitPaths(["ls-files", "--cached", "-z"]));
  if (ref) return new Set(gitPaths(["ls-tree", "-rz", "--name-only", ref]));
  const files = new Set(gitPaths(["ls-files", "--cached", "--others", "--exclude-standard", "-z"]));
  for (const removed of gitPaths(["ls-files", "--deleted", "-z"])) files.delete(removed);
  return files;
}

// A file entry matches exactly; only a trailing slash delegates to descendants.
export function findModule(modules, file) {
  let best = null, length = 0;
  for (const module of modules) {
    for (const path of module.paths) {
      if (path.length > length && (path === file || (path.endsWith("/") && file.startsWith(path)))) {
        best = module;
        length = path.length;
      }
    }
  }
  return best;
}

// Source roots are a coverage boundary; explicit entries can also own workflows outside them.
export function isSource(file, registry) {
  return sourceExtension.test(file) && (registry.sourceRoots.some(root => file.startsWith(root)) || !!findModule(registry.modules, file));
}

// New first-level source directories need an explicit owner even under a registered catch-all.
export function checkCoverage(file, registry, registeredPaths) {
  const sourceRoot = registry.sourceRoots.find(path => file.startsWith(path));
  const directory = file.slice(sourceRoot?.length || 0).split("/");
  if (sourceRoot && directory.length > 1 && !registeredPaths.has(sourceRoot + directory[0] + "/")) {
    throw new Error(`New nested module needs its own registry entry: ${file}`);
  }
  if (!findModule(registry.modules, file)) throw new Error(`Unregistered source: ${file}`);
}

// A list of references must be nonempty, unique and resolvable in the same repository snapshot.
function checkList(list, description, exists) {
  if (!Array.isArray(list) || !list.length || new Set(list).size !== list.length || list.some(value => typeof value !== "string" || !exists(value))) {
    throw new Error(`Invalid ${description}: ${JSON.stringify(list)}`);
  }
}

// Validate ownership, exact synchronization obligations and coverage of the actual source tree.
export function validateRegistry(registry, files) {
  if (registry.schemaVersion !== 2 || registry.userVisibleUpdate !== "CHANGELOG.md" || !files.has(registry.userVisibleUpdate)) {
    throw new Error("Invalid registry version or user-visible update target");
  }
  checkList(registry.sourceRoots, "source roots", root => sourceRoots.includes(root));
  if (registry.sourceRoots.length !== sourceRoots.length || !Array.isArray(registry.modules) || !registry.modules.length) throw new Error("Incomplete source coverage");
  const ids = new Set(), paths = new Set(), directories = new Set();
  for (const file of files) {
    for (let p = posix.dirname(file); p !== "."; p = posix.dirname(p)) directories.add(p + "/");
  }
  for (const module of registry.modules) {
    const { id, localReadme, ownerDoc, whenChanged } = module;
    if (typeof id !== "string" || !id.trim() || ids.has(id)) throw new Error(`Missing or duplicate module ID: ${id}`);
    ids.add(id);
    checkList(module.paths, id + " paths", path => (files.has(path) || directories.has(path)) && !paths.has(path));
    for (const path of module.paths) paths.add(path);
    if (!files.has(localReadme) || posix.basename(localReadme) !== "README.md" || !module.paths.every(path => path.startsWith(posix.dirname(localReadme) + "/"))) {
      throw new Error(`${id}: invalid local README ${localReadme}`);
    }
    if (!files.has(ownerDoc) || !/^(?:docs\/(?:[0-9]+-[\w-]+|README)\.md|CONTRIBUTING\.md)$/.test(ownerDoc)) throw new Error(`${id}: invalid ownerDoc ${ownerDoc}`);
    checkList(module.tests, id + " tests", path => files.has(path) && /(?:^tests\/|^scripts\/test-|\/tests?\/)/.test(path));
    const required = new Set([ownerDoc, localReadme]);
    checkList(whenChanged?.mustUpdate, id + " mustUpdate", path => required.has(path));
    if (whenChanged.mustUpdate.length !== required.size) throw new Error(`${id}: mustUpdate must include ownerDoc and localReadme`);
  }
  for (const file of files) if (isSource(file, registry)) checkCoverage(file, registry, paths);
}

// Read only ordinary repository files, including when a link targets source lines.
function readText(path) {
  const full = join(root, path);
  if (!lstatSync(full).isFile()) throw new Error("Expected a regular repository file: " + path);
  return readFileSync(full, "utf8");
}

// Verify entry points, byte budgets and all local Markdown references in one offline pass.
async function verifyContract() {
  for (const path of requiredFiles) await access(join(root, path), constants.F_OK);
  const files = repositoryFiles();
  const docs = new Map();
  for (const file of files) if (file.endsWith(".md")) docs.set(file, readText(file));
  validateInstructions(docs.get("AGENTS.md"), docs.get("CLAUDE.md"));
  const map = docs.get("docs/00-ai-map.md");
  if (Buffer.byteLength(map) > 8000) throw new Error("Module map exceeds 8000 bytes");
  for (const path of [registryPath, "server/store.mjs", "server/orchestrator.mjs", "server/index.mjs", "web/app.js", "web/app/", "web/styles/"]) {
    if (!map.includes(path)) throw new Error(`AI map is missing module path: ${path}`);
  }
  const source = await readFile(join(root, registryPath), "utf8");
  if (Buffer.byteLength(source) > 60000) throw new Error("Module registry exceeds 60000 bytes");
  const registry = JSON.parse(source);
  validateRegistry(registry, files);
  if (!docs.get("CHANGELOG.md").includes("## [Unreleased]")) throw new Error("CHANGELOG.md must contain an Unreleased section");
  const { checked, errors } = checkMarkdownLinks(files, docs, readText);
  if (errors.length) throw new Error(errors.join("\n"));
  console.log(`AI contract OK: ${registry.modules.length} modules, ${docs.size} Markdown files, ${checked} local destinations.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await verifyContract();
