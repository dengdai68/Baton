import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkCoverage, findModule, gitPaths, isSource, registryPath, repositoryFiles, validateRegistry } from "./verify-ai-contract.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const internalSubject = /^(?:refactor|docs|test|chore)(?:\([^)]+\))?: /;

// Read the registry and Git history from the same revision as the changed file list.
function git(args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

// Validate mutually exclusive comparison modes; a bad range must never pass as an empty diff.
function options(args) {
  const files = [];
  let range, staged = false, visible;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--range") {
      if (range || !args[i + 1] || !args[i + 2] || args.slice(i + 1, i + 3).some(ref => ref.startsWith("-"))) throw new Error("--range requires BASE END");
      range = [args[++i], args[++i]];
    } else if (arg === "--staged") staged = true;
    else if (arg === "--user-visible" || arg === "--internal") {
      if (visible !== undefined) throw new Error("Specify one visibility mode");
      visible = arg === "--user-visible";
    } else if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
    else files.push(arg);
  }
  if (Number(!!range) + Number(staged) + Number(!!files.length) > 1) throw new Error("Choose a range, staged files or explicit paths");
  return { files, range, staged, visible };
}

// CI uses the subjects of commits that changed product source. Unknown subjects default to visible.
function visibleInRange(base, end, paths) {
  const subjects = git(["log", "--format=%s", base + ".." + end, "--", ...paths]).trim().split("\n");
  return subjects.some(subject => !internalSubject.test(subject));
}

// For a deletion use the owner from the base revision; directory prefixes in the new tree can differ.
function priorModules(base) {
  const before = JSON.parse(git(["show", base + ":" + registryPath]));
  if (before.schemaVersion === 2) return before.modules;
  return before.modules.map(module => {
    const owner = module.sourceOfTruth?.find(path => path.startsWith("docs/") && path !== "docs/00-ai-map.md");
    const local = before.moduleRoots.filter(item => module.path.startsWith(item.path)).sort((a, b) => b.path.length - a.path.length)[0];
    return { paths: [module.path], tests: [], whenChanged: { mustUpdate: [owner, local?.localReadme].filter(Boolean) } };
  });
}

// Enforce each changed module's own documents once, including removed or renamed implementations.
export function checkImpact(registry, changes, files, { before = [], visibility = paths => paths.length > 0 } = {}) {
  const paths = new Set(registry.modules.flatMap(module => module.paths));
  const modules = new Set(), production = [], source = [];
  for (const file of changes) {
    if (!isSource(file, registry) && !before.some(module => module.paths.includes(file))) continue;
    let module;
    if (!files.has(file)) module = findModule(before, file);
    if (!module) {
      checkCoverage(file, registry, paths);
      module = findModule(registry.modules, file);
    }
    source.push([file, module]);
    if (/^(?:apps|cli|client|relay|server|web)\//.test(file) && !/(?:^|\/)(?:tests?|docs)\//.test(file)) production.push(file);
  }
  // Registered test evidence travels with its implementation, with no additional test-directory paperwork.
  const evidence = new Set(source.filter(([file]) => !file.startsWith("tests/") && !file.startsWith("scripts/test-")).flatMap(([, module]) => module.tests));
  for (const [file, module] of source) if (!evidence.has(file)) modules.add(module);
  const required = new Set(Array.from(modules).flatMap(module => module.whenChanged.mustUpdate));
  if (visibility(production)) required.add(registry.userVisibleUpdate);
  const missing = [...required].filter(path => !changes.has(path));
  if (missing.length) throw new Error("Update in the same change: " + missing.join(", "));
}

// Compare the requested Git snapshots, then apply structural and change-specific checks.
function main(args) {
  const { files: explicit, staged, range, visible } = options(args);
  const end = range?.[1];
  const base = range ? git(["merge-base", ...range]).trim() : "HEAD";
  const ref = end || (staged ? ":" : null);
  const files = repositoryFiles(ref);
  const raw = ref ? git(["show", (end || "") + ":" + registryPath]) : readFileSync(new URL("../ai/module-registry.json", import.meta.url), "utf8");
  const registry = JSON.parse(raw);
  validateRegistry(registry, files);
  let changed = explicit;
  if (!explicit.length) {
    const diff = range ? [base, end] : staged ? ["--cached", base] : [base];
    changed = gitPaths(["diff", "--name-only", "--no-renames", "-z", ...diff, "--"]);
    if (!range && !staged) changed.push(...gitPaths(["ls-files", "--others", "--exclude-standard", "-z"]));
  }
  const changes = new Set(changed);
  const before = !explicit.length && changed.some(path => !files.has(path)) ? priorModules(base) : [];
  const visibility = paths => visible ?? (paths.length > 0 && (!end || visibleInRange(base, end, paths)));
  checkImpact(registry, changes, files, { before, visibility });
  console.log(`Module impact OK: reviewed ${changes.size} changed file(s).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error("Module impact check failed: " + error.message); process.exitCode = 1; }
}
