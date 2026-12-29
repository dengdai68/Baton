import { directoryGitInfo, initializeWorkspaceGit, workspaceGitStatus, workspaceGitDiff, sourceControlPath, discoverWorkspaceRepositories, observedBase, repositoryIdentity } from "./workspace-git.mjs";
import ignore from "ignore";
import { TOOL_CACHE_DIRECTORIES } from "./tool-cache-directories.mjs";
import { createHash, randomUUID } from "node:crypto";
import { workflowDescription } from "../client/workflow-description.mjs";
import { fileFingerprint } from './file-fingerprints.mjs';
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { isUtf8 } from "node:buffer";
import { diagnostic, diagnosticRedactor } from "./diagnostics.mjs";
import { constants } from "node:fs";
import { promisify } from "node:util";
import { copyFile, lstat, mkdir, open, readFile, readdir, rm, stat, writeFile, appendFile, rename, mkdtemp, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep, dirname, basename } from "node:path";

const DEFAULT_MAX_FILES = 5000;
const DEFAULT_MAX_FILE_BYTES = 20 * 1024 * 1024;
const DEFAULT_PREVIEW_BYTES = 512 * 1024;
const HTML_PREVIEW_BYTES = 10 * 1024 * 1024;
const DIRECTORY_PAGE_SIZE = 200;
const DEFAULT_MAX_TREE_ENTRIES = 1000;
const execFileAsync = promisify(execFile);
const repositoryScans = new Map();
const ignoredDirectories = new Set([".git", "node_modules", ".data", ".baton"]);
const sensitiveWorkspaceEntry = (name) => [".npmrc", ".pypirc", "credentials.json"].includes(name) || /^\.env(?:\.|$)/i.test(name) || /\.(pem|key|p12|pfx)$/i.test(name) || /^id_(rsa|ed25519)(?:\.|$)/.test(name);
const hiddenWorkspaceEntry = (name) => ignoredDirectories.has(name) || [".DS_Store", "__pycache__", ".cache", ".venv", "coverage", ".baton-workspace.json"].includes(name) || sensitiveWorkspaceEntry(name);
const privateWorkspaceEntry = (name) => [".git", ".baton", ".baton-workspace.json", ".DS_Store"].includes(name) || sensitiveWorkspaceEntry(name);

// These are file-browser defaults. Artifact capture and frozen snapshots have their own contract.
const generatedPatterns = [
  'node_modules/', 'venv/', '__pycache__/', '__pypackages__/', 'build/', 'dist/', 'target/', 'coverage/', 'CMakeFiles/',
  'DerivedData/', 'obj/', 'tmp/', 'temp/', 'cmake-build-*/', '*.egg-info/',
  '*.pyc', '*.pyo', '*.class', '*.o', '*.obj', '*.a', '*.lib', '*.dylib', '*.so', '*.so.*',
  '*.dll', '*.pdb', '*.dSYM/', '*.tsbuildinfo', 'CMakeCache.txt', 'cmake_install.cmake',
  '*.tmp', '*.temp', '*.swp', '*.swo', '*.part', '*.crdownload', '*~', '#*#',
];
const generated = ignore({ignorecase:false}).add(generatedPatterns);

async function pythonEnvironment(folder) {
  if (["venv", ".venv"].includes(basename(folder))) return true;
  try { return (await lstat(join(folder,"pyvenv.cfg"))).isFile(); }
  catch (error) { if (error.code === "ENOENT" || error.code === "ENOTDIR") return false; throw error; }
}

// Read a regular .gitignore without following a link or blocking on a FIFO.
async function readIgnoreRules(folder) {
  let file;
  try {
    file = await open(join(folder,'.gitignore'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if ((await file.stat()).isFile()) return ignore({ignorecase:false}).add(await file.readFile('utf8'));
  } catch (error) {
    if (!['ENOENT','ENOTDIR','ELOOP'].includes(error.code)) throw error;
  } finally { await file?.close(); }
  return null;
}

// A request shares ancestor rules across siblings. A later request rereads .gitignore,
// even when its contents changed without a directory mtime change.
function workspaceVisibility(root, { capture = false } = {}) {
  const directories = new Map();
  // Share pending and resolved scope reads within this operation.
  function rules(folder) {
    if (!directories.has(folder)) directories.set(folder, load(folder));
    return directories.get(folder);
  }
  // Resolve parent visibility before opening any file inside this directory.
  async function load(folder) {
    let inherited = [];
    if (folder) {
      const parent = dirname(folder);
      inherited = await rules(parent === '.' ? '' : parent);
      if (!inherited || !matches(inherited,folder,true)) return null;
      // The parent scope already validated its ancestors for this request.
      const info = await lstat(join(root,folder)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (!capture && info?.isSymbolicLink()) throw new Error('Diff 不读取符号链接');
      if (info && !info.isDirectory()) return null;
      if (await pythonEnvironment(join(root,folder))) return null;
      const marker = await lstat(join(root,folder,'.git')).catch(error => {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      });
      if (marker?.isDirectory() || marker?.isFile()) inherited = [];
      else inherited = inherited.map(scope => {
        // A deeper rule may have reopened this directory. Let ancestor matchers
        // evaluate its children without treating this parent as still excluded.
        const local = folder.slice(scope.prefix) + '/';
        if (!scope.matcher.ignores(local)) return scope;
        const depth = local.split('/').length - 1;
        const matcher = ignore({ignorecase:false}).add(scope.matcher).add('!/' + '*/'.repeat(depth));
        return {...scope, matcher};
      });
    }
    const matcher = await readIgnoreRules(join(root,folder));
    return matcher ? [...inherited,{prefix:folder ? folder.length+1 : 0, matcher}] : inherited;
  }
  // Apply fixed directory exclusions before resolving the nearest matching rule.
  function matches(scopes,path,directory) {
    const name = basename(path);
    if (directory && TOOL_CACHE_DIRECTORIES.includes(name)) return false;
    if (!capture && (name.startsWith('.') || privateWorkspaceEntry(name) || generated.ignores(name+(directory ? '/' : '')))) return false;
    const candidate = path+(directory ? '/' : '');
    for (let i=scopes.length-1;i>=0;i--) {
      const {prefix,matcher} = scopes[i];
      const result = matcher.test(candidate.slice(prefix));
      if (result.ignored || result.unignored) return !result.ignored;
    }
    return true;
  }
  return async (path, directory = false, descend = directory) => {
    const parent = dirname(path);
    const scopes = await rules(parent === '.' ? '' : parent);
    return scopes !== null && matches(scopes,path,directory) && (!descend || (await rules(path)) !== null);
  };
}

function workspaceRelative(path) {
  if (typeof path !== "string" || !path || isAbsolute(path) || path.includes("\\") || path.includes("\0") || path.split("/").some((part) => !part || part === "." || part === "..")) throw new Error("工作目录路径必须是规范的相对路径");
  return path;
}

function workspaceRepositories(task) {
  const repositories = task.repositoryMode === "agent" ? task.repositorySources.map((source) => source.path) : [...new Set((task.workflowSnapshot?.nodes || []).map((node) => node.repositoryPath).filter(Boolean))];
  return repositories.map(path=>({path}));
}

// Resolve the root and each component with lstat: neither a declared root nor
// a descendant may redirect the read outside the Task through a symbolic link.
async function workspaceRoot(workspacePath) {
  const root = resolve(workspacePath), info = await lstat(root);
  if (info.isSymbolicLink()) throw new Error("工作目录不允许读取符号链接");
  if (!info.isDirectory()) throw new Error("任务工作目录不存在");
  return root;
}

async function workspaceFile(workspacePath, path) {
  workspaceRelative(path);
  let current = await workspaceRoot(workspacePath);
  for (const component of path.split("/")) {
    current = assertInside(workspacePath, join(current, component));
    if ((await lstat(current)).isSymbolicLink()) throw new Error("工作目录不允许读取符号链接");
  }
  return current;
}

// Artifact metadata is a relative path, not a capability to read arbitrary
// files. Check every stored path component because a previously captured file
// may be replaced after a Trace finishes.
async function artifactFile(runRoot, storagePath) {
  const normalized = safeRelativePath(storagePath);
  if (isAbsolute(normalized) || normalized.split("/").some((part) => !part || part === "." || part === "..")) throw new Error("产物路径不合法");
  let current = runRoot, info;
  for (const component of normalized.split("/")) {
    current = assertInside(runRoot, join(current, component));
    info = await lstat(current);
    if (info.isSymbolicLink()) throw new Error("Artifact 文件不允许符号链接");
  }
  return { path: current, info };
}

async function readArtifactFile(runRoot, storagePath, maxBytes = null) {
  let file = await artifactFile(runRoot, storagePath);
  if (!file.info.isFile()) throw new Error("Artifact 必须是常规文件");
  if (maxBytes !== null && file.info.size > maxBytes) throw new Error(`产物大于 ${maxBytes} 字节，请在本地文件系统中查看`);
  const content = await readFile(file.path);
  file = await artifactFile(runRoot, storagePath);
  if (!file.info.isFile()) throw new Error("Artifact 必须是常规文件");
  if (maxBytes !== null && content.length > maxBytes) throw new Error(`产物大于 ${maxBytes} 字节，请在本地文件系统中查看`);
  return { content, bytes: content.length };
}

function artifactReadOptions(options, defaultMaxBytes) {
  if (typeof options === "number") return { maxBytes: options, expected: null };
  if (options == null) return { maxBytes: defaultMaxBytes, expected: null };
  if (typeof options !== "object" || Array.isArray(options)) throw new Error("Artifact 读取选项无效");
  if (options.expected?.contentPurgedAt) throw Error("内容已在存储清理中移除");
  const maxBytes = options.maxBytes === undefined ? defaultMaxBytes : options.maxBytes;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("Artifact 读取大小上限无效");
  return { maxBytes, expected: options.expected ?? null };
}

function verifyArtifactSnapshot(file, expected) {
  if (expected == null) return;
  if (!expected || typeof expected.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(expected.sha256) || !Number.isSafeInteger(expected.bytes) || expected.bytes < 0) throw new Error("Artifact 快照完整性无法验证");
  const sha256 = createHash("sha256").update(file.content).digest("hex");
  if (file.bytes !== expected.bytes || sha256 !== expected.sha256.toLowerCase()) throw new Error("Artifact 快照完整性校验失败");
}

const markerNoFollow = constants.O_NOFOLLOW || 0;
const markerSymlinkError = () => new Error("工作目录就绪标记不允许符号链接");

async function regularWorkspaceMarker(path, { missing = false } = {}) {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink()) throw markerSymlinkError();
    if (!info.isFile()) throw new Error("工作目录就绪标记必须是常规文件");
    return info;
  } catch (error) {
    if (missing && error.code === "ENOENT") return null;
    throw error;
  }
}

async function readWorkspaceReadyMarker(path) {
  if (!await regularWorkspaceMarker(path, { missing: true })) return undefined;
  let file;
  try {
    file = await open(path, constants.O_RDONLY | markerNoFollow);
  } catch (error) {
    if (error.code === "ELOOP") throw markerSymlinkError();
    throw error;
  }
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("工作目录就绪标记必须是常规文件");
    if (info.size > 65536) throw new Error("工作目录就绪标记必须小于 64 KiB");
    return JSON.parse(await file.readFile({ encoding: "utf8" }));
  } finally {
    await file.close();
  }
}

async function writeWorkspaceReadyMarker(path, value, { exclusive = false } = {}) {
  if (!exclusive) await regularWorkspaceMarker(path);
  const flags = constants.O_WRONLY | markerNoFollow | (exclusive ? constants.O_CREAT | constants.O_EXCL : constants.O_TRUNC);
  let file;
  try {
    file = await open(path, flags, 0o600);
  } catch (error) {
    if (error.code === "ELOOP") throw markerSymlinkError();
    throw error;
  }
  try {
    if (!(await file.stat()).isFile()) throw new Error("工作目录就绪标记必须是常规文件");
    await file.writeFile(JSON.stringify(value), { encoding: "utf8" });
  } finally {
    await file.close();
  }
}

function assertInside(root, candidate) {
  const resolvedRoot = resolve(root);
  const resolvedCandidate = resolve(candidate);
  if (resolvedCandidate !== resolvedRoot && !resolvedCandidate.startsWith(`${resolvedRoot}${sep}`)) throw new Error("文件路径越过了允许的 Run 目录");
  return resolvedCandidate;
}

function safeRelativePath(path) {
  if (!path || path.split(/[\\/]/).includes("..")) throw new Error("产物路径不合法");
  return path.replaceAll("\\", "/");
}

function captureRoots(value) {
  if (value == null) return null;
  if (!Array.isArray(value)) throw new Error("Artifact 接纳路径必须是数组");
  return [...new Set(value.map((item) => {
    if (typeof item !== "string") throw new Error("Artifact 接纳路径必须是字符串");
    const path = item.replace(/\/+$/, "");
    workspaceRelative(path);
    if(path.split('/').some(hiddenWorkspaceEntry))throw new Error('Artifact 路径不能包含内部或敏感位置');
    return path;
  }))];
}

function belongsToCaptureRoots(path, roots) {
  return roots === null || roots.some((root) => path===root || path.startsWith(`${root}/`));
}

export function mediaTypeFor(name) {
  if (/\.(m?js|cjs|ts|tsx|jsx)$/i.test(name)) return "text/javascript";
  if (/\.json$/i.test(name)) return "application/json";
  if (/\.(md|mdx|txt|log|diff|patch|yml|yaml|toml)$/i.test(name)) return "text/plain";
  if (/\.html?$/i.test(name)) return "text/html";
  if (/\.css$/i.test(name)) return "text/css";
  if (/\.png$/i.test(name)) return "image/png";
  if (/\.jpe?g$/i.test(name)) return "image/jpeg";
  if (/\.gif$/i.test(name)) return "image/gif";
  if (/\.webp$/i.test(name)) return "image/webp";
  if (/\.mp3$/i.test(name)) return "audio/mpeg";
  if (/\.wav$/i.test(name)) return "audio/wav";
  if (/\.m4a$/i.test(name)) return "audio/mp4";
  if (/\.aac$/i.test(name)) return "audio/aac";
  if (/\.(ogg|oga|opus)$/i.test(name)) return "audio/ogg";
  if (/\.flac$/i.test(name)) return "audio/flac";
  if (/\.(mp4|m4v)$/i.test(name)) return "video/mp4";
  if (/\.mov$/i.test(name)) return "video/quicktime";
  if (/\.webm$/i.test(name)) return "video/webm";
  if (/\.ogv$/i.test(name)) return "video/ogg";
  if (/\.svg$/i.test(name)) return "image/svg+xml";
  return "application/octet-stream";
}

/** Match the declared container against bytes read from the open descriptor. */
function validMediaHeader(type, head) {
  const first = head.toString('latin1', 0, 4), box = head.toString('latin1', 4, 8);
  const sync = head.length >= 2 ? head.readUInt16BE(0) : 0;
  switch (type) {
    case 'audio/mpeg': return head.toString('latin1', 0, 3) === 'ID3' || (sync & 0xffe0) === 0xffe0;
    case 'audio/wav': return first === 'RIFF' && head.toString('latin1', 8, 12) === 'WAVE';
    case 'audio/aac': return (sync & 0xfff0) === 0xfff0;
    case 'audio/flac': return first === 'fLaC';
    case 'audio/ogg':
    case 'video/ogg': return first === 'OggS';
    case 'video/webm': return head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3;
    case 'audio/mp4': return box === 'ftyp';
    case 'video/mp4': return head.length >= 12 && box === 'ftyp';
    case 'video/quicktime': return head.length >= 12 && ['ftyp', 'moov', 'mdat', 'wide'].includes(box);
    default: return false;
  }
}

/** Inspect a regular media file without consuming the position used for playback. */
async function mediaMetadata(handle, name, verifiedHeader) {
  const info = await handle.stat(), mediaType = mediaTypeFor(name);
  if (!info.isFile() || !/^(audio|video)\//.test(mediaType)) throw new Error('所选文件不是支持的音视频');
  let head = verifiedHeader;
  if (!head) {
    const buffer = Buffer.alloc(12), { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    head = buffer.subarray(0, bytesRead);
  }
  const audio = mediaType.startsWith('audio/');
  if (!validMediaHeader(mediaType, head)) {
    throw new Error(audio ? '音频容器文件头无法识别，请下载后在本地查看' : '视频容器文件头无法识别，请下载后在本地查看');
  }
  return { mediaType, bytes: info.size, modifiedAt: info.mtime.toISOString(), [audio ? 'audio' : 'video']: true, binary: true, content: null };
}

const snapshotBlockBytes = 64 * 1024;

/** Read a whole addressed block, including the short final block. */
async function snapshotBlock(handle, offset, size) {
  const buffer = Buffer.allocUnsafe(Math.min(snapshotBlockBytes, size - offset));
  let read = 0;
  while (read < buffer.length) {
    const { bytesRead } = await handle.read(buffer, read, buffer.length - read, offset + read);
    if (!bytesRead) throw new Error('Artifact 快照完整性校验失败');
    read += bytesRead;
  }
  return buffer;
}

/** Check the frozen digest, retaining block hashes to detect writes between verification and streaming. */
async function verifySnapshotHandle(handle, expected, maxBytes) {
  if (typeof expected?.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(expected.sha256) || !Number.isSafeInteger(expected.bytes) || expected.bytes < 0) {
    throw new Error('Artifact 快照完整性无法验证');
  }
  const info = await handle.stat();
  if (!info.isFile()) throw new Error('Artifact 必须是常规文件');
  if (info.size > maxBytes) throw new Error(`产物大于 ${maxBytes} 字节，请在本地文件系统中查看`);
  if (info.size !== expected.bytes) throw new Error('Artifact 快照完整性校验失败');
  const hash = createHash('sha256'), blocks = [];
  let header = Buffer.alloc(0);
  for (let offset = 0; offset < info.size; offset += snapshotBlockBytes) {
    const buffer = await snapshotBlock(handle, offset, info.size);
    if (offset === 0) header = Buffer.from(buffer.subarray(0, 12));
    hash.update(buffer);
    blocks.push(createHash('sha256').update(buffer).digest());
  }
  if ((await handle.stat()).size !== info.size || hash.digest('hex') !== expected.sha256.toLowerCase()) throw new Error('Artifact 快照完整性校验失败');
  return { blocks, header };
}

/** Only emit bytes from blocks that match the authenticated snapshot. */
async function* snapshotRange(handle, bytes, blocks, start, end) {
  for (let i = Math.floor(start / snapshotBlockBytes); i <= Math.floor(end / snapshotBlockBytes); i++) {
    const offset = i * snapshotBlockBytes, buffer = await snapshotBlock(handle, offset, bytes);
    if (!createHash('sha256').update(buffer).digest().equals(blocks[i])) throw new Error('Artifact 快照完整性校验失败');
    yield buffer.subarray(Math.max(0, start - offset), end - offset + 1);
  }
}

async function digest(filePath) {
  const content = await readFile(filePath);
  return createHash("sha256").update(content).digest("hex");
}

function repositoryRevision(source, commitSha) {
  if (!source || typeof source.path !== "string" || typeof source.url !== "string" || typeof source.ref !== "string" || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(commitSha || "")) throw new Error("仓库基线提交无效");
  return { path: source.path, url: source.url, ref: source.ref, commitSha: commitSha.toLowerCase() };
}

function pinnedRepositoryRevisions(value, sources) {
  if (!Array.isArray(value) || value.length !== sources.length) throw new Error("工作目录仓库基线记录无效");
  const byPath = new Map(value.map((item) => [item?.path, item]));
  if (byPath.size !== value.length) throw new Error("工作目录仓库基线记录无效");
  return sources.map((source) => {
    const item = byPath.get(source.path);
    if (!item || item.url !== source.url || item.ref !== source.ref) throw new Error("工作目录仓库基线与 Task 绑定不一致");
    return repositoryRevision(source, item.commitSha);
  });
}

async function checkedOutRevision(target, source) {
  const { stdout } = await execFileAsync("git", ["-C", target, "rev-parse", "HEAD"], { timeout: 10000, maxBuffer: 1024 * 1024 });
  return repositoryRevision(source, stdout.trim());
}

function isWithin(root, candidate) { const resolvedRoot = resolve(root); const resolvedCandidate = resolve(candidate); return resolvedCandidate === resolvedRoot || resolvedCandidate.startsWith(`${resolvedRoot}${sep}`); }

// Inventory only repositories reachable under the current capture rules.
async function repositoryInventories(workspacePath, visible) {
  const inventories = new Map(), repos = join(workspacePath, "repos");
  let children;
  try {
    if (!(await lstat(repos)).isDirectory() || !await visible('repos',true)) return inventories;
    children = await readdir(repos, { withFileTypes: true });
  } catch (error) { if (error.code === "ENOENT") return inventories; throw error; }
  for (const child of children) {
    if (!child.isDirectory() || hiddenWorkspaceEntry(child.name) || !await visible(`repos/${child.name}`,true)) continue;
    const repo = join(repos, child.name), marker = join(repo, ".git");
    try {
      const info = await lstat(marker);
      if (info.isDirectory()) await lstat(join(marker, "HEAD"));
      else if (!info.isFile()) continue;
    } catch (error) { if (error.code === "ENOENT") continue; throw error; }
    try {
      const excludes = TOOL_CACHE_DIRECTORIES.map(name => `--exclude=${name}/`);
      const args = ["-C", repo, "ls-files", "--cached", "--others", "--exclude-standard", ...excludes, "-z"];
      const { stdout } = await execFileAsync("git", args, { timeout: 10000, maxBuffer: 8 * 1024 * 1024 });
      inventories.set(`repos/${child.name}`, new Set(stdout.split("\0").filter(Boolean)));
    } catch (error) { diagnostic("git.inventory_failed", { error }); throw new Error(`无法读取仓库文件清单：repos/${child.name}`); }
  }
  return inventories;
}

async function recordRestrictedEntry(root, filePath, entries, limits) {
  const info = await lstat(filePath);
  const kind = info.isSymbolicLink() ? "symlink" : info.isDirectory() ? "directory" : info.isFile() ? "file" : "other";
  const path = safeRelativePath(relative(root, filePath));
  if (!entries.has(path) && entries.size >= limits.maxFiles) throw new Error("工作目录包含过多敏感文件或符号链接，拒绝生成不完整产物快照");
  entries.set(path, `${kind}:${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.mode}`);
}

function belongsToIncludedRoots(path, roots) {
  return roots === null || roots.some((root) => path === root || path.startsWith(`${root}/`) || root.startsWith(`${path}/`));
}

// Prune excluded subtrees before reading file contents or charging snapshot limits.
async function walk(root, current, entries, restrictedEntries, options) {
  const { limits, excludedRoots, inventories, includeRoots, visible } = options;
  const directory = await readdir(current, { withFileTypes: true });
  for (const entry of directory) {
    const filePath = join(current, entry.name);
    const fileRelativePath = safeRelativePath(relative(root, filePath));
    if (!belongsToIncludedRoots(fileRelativePath, includeRoots)) continue;
    if (entry.isDirectory() && excludedRoots.some(excluded => isWithin(excluded, filePath))) continue;
    if (entry.isSymbolicLink() || hiddenWorkspaceEntry(entry.name)) {
      if ((entry.isSymbolicLink() || sensitiveWorkspaceEntry(entry.name)) && await visible(fileRelativePath, entry.isDirectory(), false)) {
        await recordRestrictedEntry(root, filePath, restrictedEntries, limits);
      }
      continue;
    }
    if (!await visible(fileRelativePath, entry.isDirectory())) continue;
    if (entry.isDirectory()) {
      await walk(root, filePath, entries, restrictedEntries, options);
      continue;
    }
    if (!entry.isFile()) continue;
    const parts = fileRelativePath.split("/"), repoPath = parts.slice(0, 2).join("/");
    if (inventories.has(repoPath) && !inventories.get(repoPath).has(parts.slice(2).join("/"))) continue;
    if (entries.size >= limits.maxFiles) throw new Error(`工作目录文件超过 ${limits.maxFiles} 个，拒绝生成不完整产物快照`);
    const info = await stat(filePath);
    if (info.size > limits.maxFileBytes) {
      await recordRestrictedEntry(root, filePath, restrictedEntries, limits);
      continue;
    }
    entries.set(fileRelativePath, { hash: await fileFingerprint(filePath), bytes: info.size });
  }
}

async function directoryTree(root, current, entries, limit) {
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const hidden = hiddenWorkspaceEntry(entry.name) || (entry.isDirectory() && TOOL_CACHE_DIRECTORIES.includes(entry.name));
    if (hidden || entry.isSymbolicLink()) continue;
    if (limit.count >= limit.maxEntries) { limit.truncated = true; continue; }
    const filePath = join(current, entry.name);
    const name = safeRelativePath(relative(root, filePath));
    if (entry.isDirectory()) {
      // Match walk(): a Python environment can use any directory name (venv, venv2, …),
      // so prune it here too rather than only by the fixed hiddenWorkspaceEntry name list.
      if (await pythonEnvironment(filePath)) continue;
      const children = [];
      entries.push({ name, path: name, type: "directory", children });
      limit.count += 1;
      await directoryTree(root, filePath, children, limit);
    } else if (entry.isFile()) {
      const info = await stat(filePath);
      entries.push({ name, path: name, type: "file", bytes: info.size, mediaType: mediaTypeFor(entry.name) });
      limit.count += 1;
    }
  }
}

const gitCredentialHelper = `#!/usr/bin/env node
const chunks = [];
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => chunks.push(chunk));
process.stdin.on("end", () => {
  if (process.argv[2] !== "get") return;
  const fields = Object.fromEntries(chunks.join("").split(/\\r?\\n/).filter(Boolean).map((line) => {
    const index = line.indexOf("=");
    return index < 0 ? [line, ""] : [line.slice(0, index), line.slice(index + 1)];
  }));
  const expectedHost = String(process.env.BATON_GIT_CREDENTIAL_HOST || "").toLowerCase();
  if (fields.protocol !== "https" || String(fields.host || "").toLowerCase() !== expectedHost) return;
  const username = process.env.BATON_GIT_CREDENTIAL_USERNAME;
  const token = process.env.BATON_GIT_CREDENTIAL_TOKEN;
  if (!username || !token) return;
  process.stdout.write(\`username=\${username}\\npassword=\${token}\\n\`);
});
`;

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function gitCredential(value) {
  if (value == null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value) || !/^[a-z0-9.-]+$/i.test(value.host || "") || typeof value.username !== "string" || !/^[A-Za-z0-9._-]{1,120}$/.test(value.username) || typeof value.token !== "string" || !value.token || value.token.length > 4096 || /[\0\r\n]/.test(value.token)) throw new Error("Git 授权配置不可用");
  return { host: value.host.toLowerCase(), username: value.username, token: value.token };
}

async function runGit(args, { credential = null, helperDirectory = null } = {}) {
  const environment = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1" };
  delete environment.BATON_GIT_CREDENTIAL_HOST;
  delete environment.BATON_GIT_CREDENTIAL_USERNAME;
  delete environment.BATON_GIT_CREDENTIAL_TOKEN;
  let helperPath = null;
  try {
    if (credential) {
      helperPath = join(helperDirectory, `git-credential-${randomUUID()}.mjs`);
      await writeFile(helperPath, gitCredentialHelper, { encoding: "utf8", mode: 0o700, flag: "wx" });
      environment.BATON_GIT_CREDENTIAL_HOST = credential.host;
      environment.BATON_GIT_CREDENTIAL_USERNAME = credential.username;
      environment.BATON_GIT_CREDENTIAL_TOKEN = credential.token;
      const helper = `!${shellQuote(process.execPath)} ${shellQuote(helperPath)}`;
      return await execFileAsync("git", ["-c", "credential.helper=", "-c", `credential.helper=${helper}`, ...args], { timeout: 180000, maxBuffer: 1024 * 1024, env: environment });
    }
    return await execFileAsync("git", args, { timeout: 180000, maxBuffer: 1024 * 1024, env: environment });
  } catch (error) {
    diagnostic("git.command_failed", diagnosticRedactor({ secrets: credential ? [credential.token] : [] })({ error }));
    throw error;
  } finally {
    if (helperPath) await rm(helperPath, { force: true }).catch(() => {});
  }
}

export function createRunFiles({ root, maxFiles = DEFAULT_MAX_FILES, maxFileBytes = DEFAULT_MAX_FILE_BYTES, removeDirectory = rm, resolveGitCredential = null, communicationsRoot = null, resolveCommunicationWorkspace = null } = {}) {
  if (!root || !isAbsolute(root)) throw new Error("RUN_FILES_ROOT 必须是绝对路径");
  if (typeof removeDirectory !== "function") throw new Error("Run 文件删除器必须是函数");
  if (resolveGitCredential !== null && typeof resolveGitCredential !== "function") throw new Error("Git 授权解析器必须是函数");
  const runRoot = resolve(root);
  const chatRoot=communicationsRoot===null?join(runRoot,'communications'):communicationsRoot;
  if(!isAbsolute(chatRoot) || (resolveCommunicationWorkspace!==null && typeof resolveCommunicationWorkspace!=='function'))throw new Error('沟通文件存储配置无效');
  const limits = { maxFiles, maxFileBytes };
  const directoryCache=new Map();let directoryCacheBytes=0;
  async function directoryEntries(folder) {
    const stamp=info=>[info.dev,info.ino,info.mtimeNs,info.ctimeNs].join(':');
    const before=stamp(await lstat(folder,{bigint:true})),old=directoryCache.get(folder);
    if(old?.stamp===before && old.expires>Date.now()){directoryCache.delete(folder);directoryCache.set(folder,old);return old.entries;}
    if(old){directoryCache.delete(folder);directoryCacheBytes-=old.bytes;}
    const entries=(await readdir(folder,{withFileTypes:true})).filter(child=>!child.name.includes('\\')&&!privateWorkspaceEntry(child.name)&&!child.isSymbolicLink()&&(child.isDirectory()||child.isFile())).sort((a,b)=>Number(b.isDirectory())-Number(a.isDirectory())||a.name.localeCompare(b.name));
    const bytes=entries.reduce((total,entry)=>total+Buffer.byteLength(entry.name)+96,0);
    if(bytes<=4*1024*1024 && stamp(await lstat(folder,{bigint:true}))===before){
      directoryCache.set(folder,{stamp:before,entries,bytes,expires:Date.now()+1000});directoryCacheBytes+=bytes;
      while(directoryCacheBytes>4*1024*1024||directoryCache.size>128){const key=directoryCache.keys().next().value;directoryCacheBytes-=directoryCache.get(key).bytes;directoryCache.delete(key);}
    }
    return entries;
  }


  const runIdSegment = (runId) => {
    if (typeof runId !== "string" || !runId || runId === "." || runId === ".." || runId.includes("/") || runId.includes("\\") || runId.includes("\0")) throw new Error("Run ID 不合法");
    return runId;
  };
  // The orchestrator owns one RunFiles instance per drain. Never cache live CHANGE or Diff.
  let lastRegistration;
  async function register(task, visible, start) {
    const repositories = await registeredRepositories(task, visible, start);
    lastRegistration = {runId:task.runId, repositories};
    return repositories;
  }
  async function registeredRepositories(task, visible, start = false, target) {
    const key = resolve(task.workspacePath), storage = pathForRun(task.runId);
    const scanKey = storage;
    const running = repositoryScans.get(scanKey);
    if (running) {
      if (running.target === target && running.start === start && running.browsing === Boolean(visible)) return running.pending;
      await running.pending;
      return registeredRepositories(task,visible,start,target);
    }
    const pending = (async () => {
      await workspaceRoot(key);
      const name = 'workspace-repositories.json';
      await mkdir(runRoot,{recursive:true,mode:0o700});
      if ((await lstat(runRoot)).isSymbolicLink()) throw new Error('执行文件根不允许符号链接');
      for (const part of ['runs',`runs/${task.runId}`]) {
        await mkdir(join(runRoot,part),{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error;});
        await artifactFile(runRoot,part);
      }
      let record = {entries:[], startedAt:null};
      try {
        const stored = JSON.parse((await readArtifactFile(runRoot,`runs/${task.runId}/${name}`,1024*1024)).content.toString('utf8'));
        record = Array.isArray(stored) ? {entries:stored, startedAt:null} : stored;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (!Array.isArray(record?.entries) || record.entries.some(item=>!item || typeof item.path!=='string' || !/^[a-f0-9]{40,64}$/.test(item.baseRef || ''))) throw new Error('仓库初始版本记录无效');
      for (const item of record.entries) if (item.path) workspaceRelative(item.path);
      const opening = start && !record.startedAt;
      if (opening) record.startedAt = Date.now();
      const frozen = workspaceRepositories(task);
      const discovered = [{path:''}, ...await discoverWorkspaceRepositories(key,visible,target,{stopAtRepository:start || !visible})];
      const result = new Map(frozen.map(entry=>[entry.path,entry]));
      let changed = opening;
      const previousByPath = new Map(record.entries.map(entry=>[entry.path,entry]));
      for (const {path,repo:checkout,error} of discovered) {
        if (error) {
          result.set(path,{path,error});
          continue;
        }
        if (result.has(path)) continue;
        const cwd = join(key,path);
        const repo = checkout ?? await repositoryIdentity(cwd);
        if (!repo) continue;
        const previous = previousByPath.get(path);
        let entry = previous;
        if (opening || !previous || (previous.identity && previous.identity !== repo.identity)) {
          const base = await observedBase(cwd,repo,{opening,startedAt:record.startedAt});
          entry = base ? {path,identity:repo.identity,...base} : null;
          if (previous || entry) {
            if (entry) previousByPath.set(path,entry);
            else previousByPath.delete(path);
            changed = true;
          }
        }
        result.set(path,{path,dynamic:Boolean(path),...(entry ? {baseRef:entry.baseRef,baseLabel:entry.baseLabel} : {})});
      }
      if (changed) {
        record.entries = [...previousByPath.values()];
        const temporary = join(storage,`${name}.${randomUUID()}.tmp`);
        try { await writeFile(temporary,JSON.stringify(record),{mode:0o600,flag:'wx'}); await rename(temporary,join(storage,name)); }
        finally { await rm(temporary,{force:true}); }
      }
      const failures = discovered.filter(entry=>entry.error);
      for (const {path} of record.entries) {
        if (!path || result.has(path) || (target && !target.startsWith(path+'/'))) continue;
        if (failures.some(entry=>path.startsWith(entry.path+'/'))) continue;
        result.set(path,{path,dynamic:true,error:'子仓库已移除或不可用，无法完整计算差异。'});
      }
      return [...result.values()].sort((a,b)=>a.path.localeCompare(b.path));
    })();
    repositoryScans.set(scanKey,{start,target,browsing:Boolean(visible),pending});
    try { return await pending; } finally { repositoryScans.delete(scanKey); }
  }
  const pathForRun = (runId) => assertInside(runRoot, join(runRoot, "runs", runIdSegment(runId)));
  const pathForTrace = (runId, traceId) => assertInside(runRoot, join(pathForRun(runId), "traces", traceId));
  const communicationPath = (key) => {
    if (typeof key !== 'string' || !/^chat_[A-Za-z0-9_-]+$/.test(key)) throw new Error('沟通 ID 不合法');
    const saved=resolveCommunicationWorkspace?.(key),path=saved || join(chatRoot,key);
    if(typeof path!=='string'||!isAbsolute(path)||path.includes('\0')||resolve(path)!==path||basename(path)!==key)throw new Error('沟通文件目录归属无效');
    return path;
  };
  async function privateDirectory(parts, base = runRoot) {
    await mkdir(dirname(base),{recursive:true,mode:0o700});
    if((await lstat(dirname(base))).isSymbolicLink())throw new Error('沟通上级目录不允许符号链接');
    await mkdir(base, { recursive: true, mode: 0o700 });
    if ((await lstat(base)).isSymbolicLink()) throw new Error('沟通目录不允许符号链接');
    let current = base;
    for (const part of parts) {
      if (typeof part !== 'string' || !part || part === '.' || part === '..' || /[/\\\0]/.test(part)) throw new Error('沟通文件路径无效');
      current = assertInside(base, join(current, part));
      await mkdir(current, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      const info = await lstat(current);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('沟通目录不允许文件或符号链接');
    }
    return current;
  }
  async function employeeMemoryDirectory(agentId) {
    const parent = await privateDirectory(['memory']);
    if (typeof agentId !== 'string' || !agentId || agentId === '.' || agentId === '..' || /[/\\\0]/.test(agentId)) throw new Error('员工记忆路径无效');
    const previous = join(runRoot, 'employee-memory');
    const info = await lstat(previous).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (info) {
      if (!info.isDirectory()) throw new Error('员工记忆目录无效');
      const old = join(previous, agentId);
      const legacy = await lstat(old).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (legacy) {
        if (!legacy.isDirectory()) throw new Error('旧记忆目录无效');
        try { await rename(old, join(parent, agentId)); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    }
    return privateDirectory(['memory', agentId]);
  }
  const communicationRecordPath = key => { communicationPath(key); return join(runRoot,'communications',key); };
  const communicationDirectory = (key, parts = []) => { communicationPath(key); return privateDirectory(['communications',key,...parts]); };
  async function immutableInput(path, content) {
    try { await writeFile(path, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' }); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | markerNoFollow);
      try {
        if (!(await file.stat()).isFile() || await file.readFile('utf8') !== content) throw new Error('输入资料文件完整性校验失败');
      } finally { await file.close(); }
    }
  }
  async function writeInputMaterials(directory, materials) {
    for (const material of materials) {
      const hash = createHash('sha256').update(material.content).digest('hex');
      if (material.sha256 !== hash || material.name !== `input-${hash}.txt` || material.path !== join(directory, material.name)) throw new Error('输入资料文件引用无效');
      await immutableInput(material.path, material.content);
    }
  }
  function storageLocation(storagePath){
    workspaceRelative(storagePath);
    const parts=storagePath.split('/');
    if(parts[0]==='communications'){
      communicationPath(parts[1]);
      if(parts[2]==='attachments')return {root:communicationPath(parts[1]),path:parts.slice(2).join('/')};
    }
    return {root:runRoot,path:storagePath};
  }
  const storedFile=storagePath=>{const location=storageLocation(storagePath);return artifactFile(location.root,location.path);};
  const readStored=(storagePath,maxBytes)=>{const location=storageLocation(storagePath);return readArtifactFile(location.root,location.path,maxBytes);};
  /** Bind a verified snapshot to the same stored inode throughout the full SHA-256 scan. */
  async function openVerifiedSnapshot(storagePath, options) {
    const { expected, maxBytes } = artifactReadOptions(options, DEFAULT_MAX_FILE_BYTES);
    const file = await storedFile(storagePath);
    if (!file.info.isFile()) throw new Error('Artifact 必须是常规文件');
    const handle = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      const { blocks, header } = await verifySnapshotHandle(handle, expected, maxBytes);
      const current = await storedFile(storagePath);
      if ([current.info, file.info].some(entry => entry.ino !== info.ino || entry.dev !== info.dev)) throw new Error('Artifact 快照完整性校验失败');
      return { handle, header, blocks, bytes: expected.bytes };
    } catch (error) { await handle.close(); throw error; }
  }
  async function writeAttachment(directory,id,name,input) {
    const file=await open(join(directory,name),'wx',0o600),hash=createHash('sha256');let bytes=0;
    try {
      for await(const chunk of Buffer.isBuffer(input)?[input]:input){
        bytes+=chunk.length;if(bytes>DEFAULT_MAX_FILE_BYTES)throw Object.assign(new Error('附件最大 20 MiB'),{code:'ATTACHMENT_TOO_LARGE'});
        hash.update(chunk);await file.writeFile(chunk);
      }
      return {id,name,path:`attachments/${id}/${name}`,bytes,sha256:hash.digest('hex')};
    } catch(error){await rm(directory,{recursive:true,force:true});throw error;}finally{await file.close();}
  }
  function attachmentStoragePath(scope,key,record) {
    if(scope==='runs')pathForRun(key);else if(scope==='communications')communicationPath(key);else if(scope!=='tasks')throw new Error('附件范围无效');
    attachmentName(record.name);if(!/^attachment_[a-f0-9-]{36}$/.test(record.id)||record.path!==`attachments/${record.id}/${record.name}`)throw new Error('附件路径无效');
    return scope === 'tasks' ? `task-inputs/${record.path}` : `${scope}/${key}/${record.path}`;
  }
  const attachmentName = name => {
    if (typeof name !== 'string' || !name.trim() || ['.', '..'].includes(name) || /[/\\\0]/.test(name) || Buffer.byteLength(name) > 240) throw new Error('附件文件名无效：不能包含路径，最多 240 字节');
    return name;
  };
  const deletionStagingRoot = () => assertInside(runRoot, join(runRoot, ".deleting"));
  const operationId = (value) => {
    if (typeof value !== "string" || !/^task-delete-[0-9a-f-]{36}$/i.test(value)) throw new Error("任务删除暂存记录无效");
    return value;
  };
  const operationDirectory = (id) => assertInside(deletionStagingRoot(), join(deletionStagingRoot(), operationId(id)));
  const operationRunPath = (operation, runId) => assertInside(operationDirectory(operation.id), join(operationDirectory(operation.id), "runs", runIdSegment(runId)));
  const normalizedOperation = (operation) => {
    if (!operation || !Array.isArray(operation.runIds)) throw new Error("任务删除暂存记录无效");
    const runIds = [...new Set(operation.runIds.map(runIdSegment))];
    if (!runIds.length) throw new Error("任务删除暂存记录无效");
    return { id: operationId(operation.id), runIds };
  };
  async function ensureDeletionStagingRoot() {
    const directory = deletionStagingRoot();
    await mkdir(directory, { recursive: true });
    const info = await lstat(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("任务删除暂存目录不可用");
    return directory;
  }
  async function readDeletionOperation(id) {
    const directory = operationDirectory(id), manifestPath = join(directory, "manifest.json");
    const info = await lstat(manifestPath);
    if (info.isSymbolicLink() || !info.isFile()) throw new Error("任务删除暂存记录无效");
    let manifest;
    try { manifest = JSON.parse(await readFile(manifestPath, "utf8")); }
    catch { throw new Error("任务删除暂存记录无效"); }
    if (manifest?.version !== 1 || manifest.id !== id) throw new Error("任务删除暂存记录无效");
    return normalizedOperation(manifest);
  }
  async function restoreStagedRuns(operation) {
    const staged = normalizedOperation(operation);
    await mkdir(join(runRoot, "runs"), { recursive: true });
    for (const runId of staged.runIds) {
      try { await rename(operationRunPath(staged, runId), pathForRun(runId)); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    await removeDirectory(operationDirectory(staged.id), { recursive: true, force: true });
  }
  async function finalizeStagedRuns(operation) {
    const staged = normalizedOperation(operation);
    await removeDirectory(operationDirectory(staged.id), { recursive: true, force: true });
  }

  // Hash eligible files with a single visibility cache per snapshot.
  async function captureSnapshot(workspacePath, visible, { excludeRunFiles = false, includeRoots = null } = {}) {
    const rootPath = await workspaceRoot(workspacePath);
    const entries = new Map();
    const restrictedEntries = new Map();
    const excludedRoots = excludeRunFiles && isWithin(rootPath, runRoot) ? [runRoot] : [];
    const inventories = await repositoryInventories(rootPath, visible);
    await walk(rootPath, rootPath, entries, restrictedEntries, { limits, excludedRoots, inventories, includeRoots, visible });
    if (includeRoots) {
      for (const name of [...entries.keys()]) if (!includeRoots.some((rootName) => name === rootName || name.startsWith(`${rootName}/`))) entries.delete(name);
      for (const name of [...restrictedEntries.keys()]) if (!includeRoots.some((rootName) => name === rootName || name.startsWith(`${rootName}/`))) restrictedEntries.delete(name);
    }
    Object.defineProperty(entries, "restrictedEntries", { value: restrictedEntries });
    return entries;
  }

  return {
    root: runRoot,
    employeeMemoryDirectory,
    communicationPath,
    taskInputDirectory: runId => join(pathForRun(runId), 'input-materials'),
    communicationInputDirectory: key => join(communicationRecordPath(key), 'input-materials'),
    async writeTaskInputMaterials(runId, materials) {
      if (materials.length) await writeInputMaterials(await privateDirectory(['runs', runIdSegment(runId), 'input-materials']), materials);
    },
    async writeCommunicationInputMaterials(key, materials) {
      if (materials.length) await writeInputMaterials(await communicationDirectory(key, ['input-materials']), materials);
    },
    async prepareCommunicationAttempt(key,agentId,deliveryId,attempt){
      if(!/^chat_delivery_[A-Za-z0-9_-]+$/.test(deliveryId)||!Number.isSafeInteger(attempt)||attempt<1)throw new Error('沟通调用归属无效');
      await privateDirectory([],communicationPath(key));
      return communicationDirectory(key,[agentId,deliveryId,String(attempt)]);
    },
    taskAttachmentPath(record) {
      return join(runRoot, attachmentStoragePath('tasks', null, record));
    },
    async discardTaskAttachment(record) {
      await storedFile(attachmentStoragePath("tasks", null, record));
      await rm(dirname(this.taskAttachmentPath(record)), {recursive:true, force:true});
    },
    runAttachmentPath(runId, record) {
      attachmentName(record.name);
      if (!/^attachment_[a-f0-9-]{36}$/.test(record.id) || record.path !== `attachments/${record.id}/${record.name}`) throw new Error('附件路径无效');
      return join(pathForRun(runId), record.path);
    },
    async writeRunAttachment(runId, name, content) {
      if (runId !== null) pathForRun(runId);
      attachmentName(name);
      if (!Buffer.isBuffer(content) && !content?.[Symbol.asyncIterator]) throw new Error('附件内容无效');
      const id = `attachment_${randomUUID()}`, directory = await privateDirectory(runId === null ? ['task-inputs','attachments',id] : ['runs', runId, 'attachments', id]);
      return writeAttachment(directory,id,name,content);
    },
    async readRunAttachment(runId, record) {
      this.runAttachmentPath(runId, record);
      const result = await readArtifactFile(runRoot, `runs/${runId}/${record.path}`, DEFAULT_MAX_FILE_BYTES);
      if (result.bytes !== record.bytes || createHash('sha256').update(result.content).digest('hex') !== record.sha256) throw new Error('附件完整性校验失败');
      return result.content;
    },
    async discardRunAttachment(runId, record) {
      await this.readRunAttachment(runId, record);
      await rm(join(pathForRun(runId), 'attachments', record.id), {recursive:true});
    },
    async writeCommunicationAttachment(key, name, content) {
      attachmentName(name);
      if (!Buffer.isBuffer(content) && !content?.[Symbol.asyncIterator]) throw new Error('附件内容无效');
      const id = `attachment_${randomUUID()}`, directory = await privateDirectory(['attachments',id],communicationPath(key));
      return writeAttachment(directory,id,name,content);
    },
    async validateAttachment(scope,key,record) {
      const file=await storedFile(attachmentStoragePath(scope,key,record));
      if(!file.info.isFile()||file.info.size!==record.bytes||file.info.size>DEFAULT_MAX_FILE_BYTES||await fileFingerprint(file.path)!==record.sha256)throw new Error('附件完整性校验失败');
    },
    async openAttachment(scope,key,record) {
      const file=await storedFile(attachmentStoragePath(scope,key,record));
      if(!file.info.isFile()||file.info.size!==record.bytes||file.info.size>DEFAULT_MAX_FILE_BYTES)throw new Error('附件完整性校验失败');
      const source=await open(file.path,constants.O_RDONLY|constants.O_NOFOLLOW);let temporary;
      try {
        const info=await source.stat();if(info.dev!==file.info.dev||info.ino!==file.info.ino)throw new Error('附件完整性校验失败');
        const directory=scope==='communications'?await communicationDirectory(key,['.baton','.transfers']):await privateDirectory(['.transfers']),path=join(directory,randomUUID());
        temporary=await open(path,'wx+',0o600);await unlink(path);
        const hash=createHash('sha256'),buffer=Buffer.allocUnsafe(64*1024);let bytes=0,head=Buffer.alloc(0);
        while(true){const {bytesRead}=await source.read(buffer,0,buffer.length,null);if(!bytesRead)break;bytes+=bytesRead;if(bytes>DEFAULT_MAX_FILE_BYTES)throw new Error('附件最大 20 MiB');const chunk=buffer.subarray(0,bytesRead);if(!head.length)head=Buffer.from(chunk.subarray(0,64));hash.update(chunk);await temporary.writeFile(chunk);}
        if(bytes!==record.bytes||hash.digest('hex')!==record.sha256)throw new Error('附件完整性校验失败');
        const stream=temporary.createReadStream({start:0,autoClose:true});temporary=null;return {stream,bytes,head};
      }finally{await source.close();await temporary?.close();}
    },
    async discardCommunicationAttachment(key, record) {
      await this.readCommunicationAttachment(key, record);
      await rm(join(communicationPath(key), 'attachments', record.id), { recursive: true });
    },
    async readCommunicationAttachment(key, record) {
      communicationPath(key); attachmentName(record.name);
      if (!/^attachment_[a-f0-9-]{36}$/.test(record.id) || record.path !== `attachments/${record.id}/${record.name}`) throw new Error('附件路径无效');
      const result = await readStored(`communications/${key}/${record.path}`, DEFAULT_MAX_FILE_BYTES);
      if (result.bytes !== record.bytes || createHash('sha256').update(result.content).digest('hex') !== record.sha256) throw new Error('附件完整性校验失败');
      return result.content;
    },
    async writeCommunicationContent(key, deliveryId, attempt, content) {
      if (!/^chat_delivery_[A-Za-z0-9_-]+$/.test(deliveryId) || !Number.isSafeInteger(attempt) || attempt < 1) throw new Error('沟通调用归属无效');
      const text = JSON.stringify(content);
      if (Buffer.byteLength(text) > 300000) throw new Error('执行内容超过大小限制');
      const directory = await communicationDirectory(key, ['.baton', deliveryId, String(attempt)]);
      const destination = join(directory, `content-${randomUUID()}.json`);
      await writeFile(destination, text, { mode: 0o600, flag: 'wx' });
      return { storagePath: `communications/${key}/`+relative(communicationRecordPath(key),destination).replaceAll('\\','/'), bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') };
    },
    async prepareTaskWorkspace(task) {
      if (task.workspaceManaged) {
        const parent=dirname(task.workspacePath);await mkdir(parent,{recursive:true});
        const parentInfo=await lstat(parent);if(parentInfo.isSymbolicLink()||!parentInfo.isDirectory())throw new Error('任务上级目录不能是符号链接或文件');
        await mkdir(task.workspacePath, { recursive: true }); const info = await lstat(task.workspacePath); if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("任务目录不能是符号链接或文件");
      }
    },
    async prepareRunWorkspace(task) {
      if (!task.workspaceManaged) return null;
      await this.prepareTaskWorkspace({workspaceManaged:true,workspacePath:task.taskWorkspacePath || task.workspacePath});
      await mkdir(task.workspacePath, { recursive: true });
      for (const path of [task.taskWorkspacePath, task.workspacePath].filter(Boolean)) { const info = await lstat(path); if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("执行目录不能是符号链接或文件"); }
      const internal = join(task.workspacePath, ".baton");
      await mkdir(internal, { recursive: true });
      for (const path of [internal, ...(workspaceRepositories(task).length?[join(task.workspacePath, "repos")]:[])]) {
        await mkdir(path, { recursive: true });
        const info = await lstat(path);
        if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("工作目录不能是符号链接或文件");
      }
      const marker = join(internal, "workspace-ready.json");
      const sources = task.repositorySources || [];
      let prepared = false, saved = null, savedRevisions = null;
      saved = await readWorkspaceReadyMarker(marker);
      if (saved !== undefined) {
        if (saved.taskId !== task.id) throw new Error("工作目录归属不匹配");
        if (task.repositoryMode !== "agent") return [];
        if (saved.repositoryRevisions !== undefined) savedRevisions = pinnedRepositoryRevisions(saved.repositoryRevisions, sources);
        prepared = true;
      }
      const revisions = [];
      for (const {path} of workspaceRepositories(task)) {
        if (!/^repos\/[A-Za-z0-9._-]+$/.test(path) || ["repos/.", "repos/.."].includes(path)) throw new Error("仓库必须是 repos 的直接子目录");
        const target = join(task.workspacePath, path), source = sources.find((item) => item.path === path), pinned = savedRevisions?.find((item) => item.path === path);
        try {
          const info = await lstat(target);
          if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("仓库目录不能是符号链接或文件");
          const gitInfo = await lstat(join(target, ".git"));
          if (task.repositoryMode === "agent" && (gitInfo.isSymbolicLink() || !gitInfo.isDirectory())) throw new Error("绑定仓库必须是独立 Git 检出");
          if (source) {
            const origin = await execFileAsync("git", ["-C", target, "config", "--get", "remote.origin.url"]);
            if (origin.stdout.trim() !== source.url) throw new Error("仓库来源不匹配");
            revisions.push(pinned || await checkedOutRevision(target, source));
          }
          continue;
        } catch (error) { if (error.code !== "ENOENT") throw error; }
        const staging = await mkdtemp(join(internal, "checkout-"));
        const checkout = join(staging, "repo");
        const git = async (args, credentialSource = null) => runGit(args, {
          credential: credentialSource && resolveGitCredential ? gitCredential(await resolveGitCredential(credentialSource.url)) : null,
          helperDirectory: staging
        });
        try {
          if (source) {
            try {
              await git(["-c", "core.hooksPath=/dev/null", "clone", "--no-checkout", "--no-recurse-submodules", "--", source.url, checkout], source);
              await git(["-C", checkout, "checkout", pinned?.commitSha || source.ref]);
            } catch { throw new Error("仓库检出失败；请检查仓库地址、基线与 GitHub/GitLab Token 权限。"); }
          }
          else { await mkdir(checkout); await git(["-C", checkout, "init"]); }
          await rename(checkout, target);
        } finally { await rm(staging, { recursive: true, force: true }); }
        if (source) revisions.push(pinned || await checkedOutRevision(target, source));
      }
      const pinned = savedRevisions || pinnedRepositoryRevisions(revisions, sources);
      if (!prepared) await writeWorkspaceReadyMarker(marker, { taskId: task.id, preparedAt: new Date().toISOString(), repositoryRevisions: pinned }, { exclusive: true });
      else if (!savedRevisions) await writeWorkspaceReadyMarker(marker, { ...saved, repositoryRevisions: pinned });
      try { await initializeWorkspaceGit(task.workspacePath, sources); }
      catch (error) { diagnostic("workspace.git_init_failed", { error }); }
      return pinned;
    },
    // Check only paths in this timeline page. Share directory rules across
    // versions and siblings, just like a single Current Files listing.
    async visibleWorkingFiles(task, paths) {
      const visible = workspaceVisibility(task.workspacePath);
      const result = new Set();
      await Promise.all([...new Set(paths)].map(async path => {
        try {
          if (workspaceRelative(path).split('/').some(part => part.startsWith('.') || privateWorkspaceEntry(part))) return;
          const file = await workspaceFile(task.workspacePath, path);
          if ((await lstat(file)).isFile() && await visible(path)) result.add(path);
        } catch {
          // A missing, inaccessible or unsafe path cannot be shown. The
          // historical snapshot remains readable through its original ID.
        }
      }));
      return result;
    },
    async workingDirectoryGitInfo(task, path) {
      workspaceRelative(path);
      if (path.split('/').some(privateWorkspaceEntry)) throw new Error('不能读取内部或敏感文件');
      const target = await workspaceFile(task.workspacePath, path);
      if (!(await lstat(target)).isDirectory()) return { isGitRepository: false };
      const visible = workspaceVisibility(task.workspacePath);
      if (!await visible(path, true)) throw new Error('该目录已从任务文件列表隐藏');
      return directoryGitInfo(target);
    },
    async listWorkingDirectory(task, {path='',offset=0}={}) {
      try { await workspaceRoot(task.workspacePath); }
      catch (error) {
        if (error.message === "工作目录不允许读取符号链接") throw error;
        throw new Error(`任务工作目录不存在或不可访问：${task.workspacePath}。历史交付快照仍保留；请恢复原工作目录后刷新。`);
      }
      if(!Number.isSafeInteger(offset) || offset<0)throw new Error('目录 offset 必须为非负整数');
      if(path){workspaceRelative(path);if(path.split('/').some(privateWorkspaceEntry))throw new Error('不能读取内部或敏感文件');}
      const folder=path?await workspaceFile(task.workspacePath,path):await workspaceRoot(task.workspacePath);
      if(!(await lstat(folder)).isDirectory())throw new Error('所选路径不是目录');
      const visible = workspaceVisibility(task.workspacePath);
      if (path && !await visible(path,true)) throw new Error('该目录已从任务文件列表隐藏');
      const children = [];
      for (const child of await directoryEntries(folder)) {
        try {
          if (await visible(path ? path+'/'+child.name : child.name,child.isDirectory())) children.push(child);
        } catch (error) {
          if (!['EACCES','EPERM','ENOENT','ENAMETOOLONG','EIO'].includes(error.code)) throw error;
        }
      }
      const entries=[];
      for(const child of children.slice(offset,offset+DIRECTORY_PAGE_SIZE)){
        const childPath=path?`${path}/${child.name}`:child.name;
        try{
          const info=await lstat(await workspaceFile(task.workspacePath,childPath));
          entries.push(info.isDirectory()?{name:child.name,path:childPath,type:'directory'}:{name:child.name,path:childPath,type:'file',bytes:info.size,modifiedAt:info.mtime.toISOString(),mediaType:mediaTypeFor(child.name)});
        }catch(error){if(error.code!=='ENOENT')throw error;}
      }
      return {workspacePath:task.workspacePath,path,entries,nextOffset:offset+DIRECTORY_PAGE_SIZE<children.length?offset+DIRECTORY_PAGE_SIZE:null,readAt:new Date().toISOString()};
    },
    registerWorkingRepositories: register,
    knownWorkingRepositories(task) {
      return lastRegistration?.runId === task.runId ? lastRegistration.repositories : register(task);
    },
    captureStartingRepositories(task) { return register(task,workspaceVisibility(task.workspacePath),true); },
    async listWorkingChanges(task) {
      await workspaceRoot(task.workspacePath);
      const visible = workspaceVisibility(task.workspacePath);
      const repositories = [];
      for (const entry of await registeredRepositories(task,visible)) {
        if (!entry.path) { repositories.push(entry); continue; }
        if (entry.error) {
          if (!entry.dynamic || await visible(entry.path,true)) repositories.push(entry);
          continue;
        }
        if (!await visible(entry.path,true)) continue;
        repositories.push(entry);
        try { await workspaceFile(task.workspacePath, entry.path); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
      }
      return workspaceGitStatus(task.workspacePath, repositories, visible, generatedPatterns);
    },
    async readWorkingDiff(task, path, { full = false } = {}) {
      workspaceRelative(path);
      if (path.split("/").some(privateWorkspaceEntry)) throw new Error("不能读取内部或敏感文件");
      await workspaceRoot(task.workspacePath);
      const visible = workspaceVisibility(task.workspacePath);
      await sourceControlPath(task.workspacePath, path);
      const repository = (await registeredRepositories(task,await visible(path) ? visible : undefined,false,path)).sort((a,b)=>b.path.length-a.path.length).find(entry => !entry.path || path.startsWith(`${entry.path}/`) || path === entry.path);
      if (repository?.error) throw new Error(repository.error);
      const submodule = Boolean(repository && !repository.dynamic && path === repository.path);
      return workspaceGitDiff(task.workspacePath, repository && !submodule ? repository.path : "", path, { submodule, full, registered: repository });
    },
    /** Open the selected working file for an authenticated media response. */
    async openWorkingMedia(task, path) {
      workspaceRelative(path);
      if (path.split('/').some(privateWorkspaceEntry)) throw new Error('不能读取内部或敏感文件');
      const file = await workspaceFile(task.workspacePath, path);
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        return { handle, ...await mediaMetadata(handle, path), stream: (start, end) => handle.createReadStream({ start, end, autoClose: false }) };
      } catch (error) { await handle.close(); throw error; }
    },
    async readWorkingFile(task, path, { raw = false, download = false } = {}) {
      if (raw && download) throw new Error("下载与图片预览不能同时请求");
      workspaceRelative(path);
      if (path.split("/").some(privateWorkspaceEntry)) throw new Error("不能读取内部或敏感文件");
      const file = await workspaceFile(task.workspacePath, path);
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let streaming = false;
      try {
        const info = await handle.stat();
        if (!info.isFile()) throw new Error("所选路径不是常规文件");
        if (download) {
          const content = handle.createReadStream();
          streaming = true;
          return { content, fileName: path.split("/").at(-1) };
        }
        const mediaType = mediaTypeFor(path), image = /^image\/(png|jpeg|gif|webp)$/.test(mediaType);
        if (raw && !image) throw new Error("raw 预览仅支持 PNG、JPEG、GIF 和 WebP 图片");
        if (/^(audio|video)\//.test(mediaType)) return { path, ...await mediaMetadata(handle, path) };
        const maxBytes = image ? DEFAULT_MAX_FILE_BYTES : mediaType === "text/html" ? HTML_PREVIEW_BYTES : DEFAULT_PREVIEW_BYTES;
        if (info.size > maxBytes) throw new Error(`文件超过预览上限 ${maxBytes} 字节，请在本地查看`);
        // Read at most one byte beyond the limit, even if a writer grows the file after stat.
        const chunks = [];
        let length = 0;
        for await (const chunk of handle.createReadStream({ start: 0, end: maxBytes, autoClose: false })) {
          length += chunk.length;
          if (length > maxBytes) throw new Error("文件读取期间超过预览大小上限");
          chunks.push(chunk);
        }
        const bytes = Buffer.concat(chunks, length);
        if (raw) return { content: bytes, mediaType };
        const binary = !image && bytes.includes(0);
        return { path, bytes: length, modifiedAt: info.mtime.toISOString(), mediaType, image, binary, content: image || binary ? null : bytes.toString("utf8") };
      } finally { if (!streaming) await handle.close(); }
    },
    async prepareRun(runId) {
      const directory = pathForRun(runId);
      await mkdir(join(directory, "traces"), { recursive: true });
      return directory;
    },
    async removeRun(runId) {
      const directory = pathForRun(runId);
      await rm(directory, { recursive: true, force: true });
      return directory;
    },
    async stageRunsForDeletion(runIds) {
      if (!Array.isArray(runIds)) throw new Error("Run 删除列表必须是数组");
      const uniqueRunIds = [...new Set(runIds.map(runIdSegment))];
      if (!uniqueRunIds.length) return null;
      const id = `task-delete-${randomUUID()}`;
      await ensureDeletionStagingRoot();
      const directory = operationDirectory(id);
      await mkdir(join(directory, "runs"), { recursive: true });
      const operation = { id, runIds: uniqueRunIds };
      await writeFile(join(directory, "manifest.json"), `${JSON.stringify({ version: 1, ...operation })}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
      try {
        for (const runId of uniqueRunIds) {
          try { await rename(pathForRun(runId), operationRunPath(operation, runId)); }
          catch (error) { if (error.code !== "ENOENT") throw error; }
        }
        return operation;
      } catch (error) {
        try { await restoreStagedRuns(operation); }
        catch { /* The private staging record lets startup recovery restore retained files. */ }
        throw error;
      }
    },
    restoreStagedRuns,
    finalizeStagedRuns,
    async recoverStagedTaskDeletions(runExists) {
      if (typeof runExists !== "function") throw new Error("任务删除恢复必须提供 Run 查询");
      let entries;
      try {
        const info = await lstat(deletionStagingRoot());
        if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("任务删除暂存目录不可用");
        entries = await readdir(deletionStagingRoot(), { withFileTypes: true });
      } catch (error) {
        if (error.code === "ENOENT") return { restored: 0, finalized: 0, failed: 0 };
        throw error;
      }
      const result = { restored: 0, finalized: 0, failed: 0 };
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink() || !/^task-delete-[0-9a-f-]{36}$/i.test(entry.name)) { result.failed += 1; continue; }
        try {
          const operation = await readDeletionOperation(entry.name);
          if (operation.runIds.some((runId) => runExists(runId))) {
            await restoreStagedRuns(operation);
            result.restored += 1;
          } else {
            await finalizeStagedRuns(operation);
            result.finalized += 1;
          }
        } catch { result.failed += 1; }
      }
      return result;
    },
    async prepareTrace(runId, traceId) {
      const directory = pathForTrace(runId, traceId);
      await mkdir(join(directory, "output"), { recursive: true });
      return directory;
    },
    traceDirectory: pathForTrace,
    // Historical reports can link to files left in the producing Trace's output.
    // Validate the entire chain from the configured records root, including output itself.
    async traceOutputReference(runId, absolutePath) {
      const prefix = pathForRun(runId) + '/traces/';
      if (!absolutePath.startsWith(prefix)) throw new Error('工作目录路径必须是规范的相对路径');
      const [traceId, folder, ...parts] = workspaceRelative(absolutePath.slice(prefix.length)).split('/');
      if (!/^trace_[a-zA-Z0-9_-]+$/.test(traceId) || folder !== 'output' || !parts.length || parts.some(hiddenWorkspaceEntry)) {
        throw new Error('不能读取内部或敏感文件');
      }
      const workspacePath = await workspaceFile(runRoot, `runs/${runId}/traces/${traceId}/output`);
      return { traceId, workspacePath, path: parts.join('/') };
    },
    async writeConsoleContent(runId, traceId, content) {
      const directory = await this.prepareTrace(runId, traceId);
      await artifactFile(runRoot, relative(runRoot, directory));
      const destination = join(directory, `content-${randomUUID()}.json`);
      const text = JSON.stringify(content);
      if (Buffer.byteLength(text) > 300000) throw new Error("执行内容超过大小限制");
      await writeFile(destination, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
      return { storagePath: relative(runRoot, destination).replaceAll("\\", "/"), bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex") };
    },
    async readConsoleContent(reference) {
      const { content, bytes } = await readStored(reference.storagePath, 300000);
      if (bytes !== reference.bytes || createHash("sha256").update(content).digest("hex") !== reference.sha256) throw new Error("执行内容完整性校验失败");
      return JSON.parse(content.toString("utf8"));
    },
    // Derived only from the Task's frozen definition, never the mutable catalog.
    // Each invocation keeps its own immutable, private evidence file.
    async writeWorkflowContext(runId, traceId, workflow) {
      pathForTrace(runId, traceId);
      const directory = await privateDirectory(['runs', runId, 'traces', traceId]);
      const path = join(directory, 'workflow.md'), content = workflowDescription(workflow);
      if (Buffer.byteLength(content) > 1024 * 1024) throw new Error('工作流说明超过 1 MiB');
      await writeFile(path, content, {encoding:'utf8', mode:0o600, flag:'wx'});
      const sha256 = createHash('sha256').update(content).digest('hex');
      const stableDirectory = await privateDirectory(['runs', runIdSegment(runId), 'workflow', sha256]);
      const stablePath = join(stableDirectory, 'workflow.md');
      await immutableInput(stablePath, content);
      return { path: stablePath, bytes:Buffer.byteLength(content), sha256 };
    },
    // One redacted dispatch-prompt snapshot per Trace, same on-disk boundary
    // as console content: 0600, fail-if-exists, SHA-256 integrity binding.
    async writePromptSnapshot(runId, traceId, content) {
      const directory = await this.prepareTrace(runId, traceId);
      await artifactFile(runRoot, relative(runRoot, directory));
      const destination = join(directory, "prompt-snapshot.json");
      const text = JSON.stringify(content);
      if (Buffer.byteLength(text) > 300000) throw new Error("提示词快照超过大小限制");
      await writeFile(destination, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
      return { storagePath: relative(runRoot, destination).replaceAll("\\", "/"), bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex") };
    },
    async appendTrace(runId, traceId, record) {
      const traceDirectory = await this.prepareTrace(runId, traceId);
      const tracePath = join(traceDirectory, "events.ndjson");
      await appendFile(tracePath, `${JSON.stringify(record)}\n`, "utf8");
      return relative(runRoot, tracePath).replaceAll("\\", "/");
    },
    // Start an independent snapshot with fresh ignore rules.
    snapshotWorkspace(workspacePath, options) {
      return captureSnapshot(workspacePath, workspaceVisibility(workspacePath, { capture: true }), options);
    },
    // Reopen the original baseline or create one before the Run starts.
    async loadOrCreateWorkspaceBaseline(runId, workspacePath, { allowCreate = false } = {}) {
      const path = join(pathForRun(runId), "workspace-baseline.json");
      // Validate the frozen record before filtering it against current workspace rules.
      const decode = async (raw) => {
        let record;
        try { record = JSON.parse(raw); } catch { throw new Error("Run 工作目录基线记录无效"); }
        if (record?.version !== 1 || record.workspacePath !== resolve(workspacePath) || !Array.isArray(record.entries) || !Array.isArray(record.restrictedEntries) || record.entries.length > limits.maxFiles || record.restrictedEntries.length > limits.maxFiles) throw new Error("Run 工作目录基线记录无效");
        const entries = new Map(), restrictedEntries = new Map();
        for (const [name, value] of record.entries) {
          workspaceRelative(name);
          if (name.split('/').some(hiddenWorkspaceEntry)) throw new Error("Run 工作目录基线记录无效");
          if (entries.has(name) || !value || !/^[a-f0-9]{64}$/.test(value.hash) || !Number.isSafeInteger(value.bytes) || value.bytes < 0) throw new Error("Run 工作目录基线记录无效");
          entries.set(name, value);
        }
        for (const [name, value] of record.restrictedEntries) {
          workspaceRelative(name);
          if (restrictedEntries.has(name) || typeof value !== "string") throw new Error("Run 工作目录基线记录无效");
          restrictedEntries.set(name, value);
        }
        const visible = workspaceVisibility(await workspaceRoot(workspacePath), { capture: true });
        for (const name of entries.keys()) if (!await visible(name)) entries.delete(name);
        for (const [name, value] of restrictedEntries) {
          if (!await visible(name, value.startsWith("directory:"), false)) restrictedEntries.delete(name);
        }
        Object.defineProperty(entries, "restrictedEntries", { value: restrictedEntries });
        return entries;
      };
      let raw;
      try {
        const info = await lstat(path);
        if (!info.isFile() || info.isSymbolicLink() || info.size > 20 * 1024 * 1024) throw new Error("Run 工作目录基线记录无效");
        const handle = await open(path, constants.O_RDONLY | markerNoFollow);
        try {
          const opened = await handle.stat();
          if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino || opened.size > 20 * 1024 * 1024) throw new Error("Run 工作目录基线记录无效");
          raw = await handle.readFile({ encoding: "utf8" });
        } finally { await handle.close(); }
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (raw !== undefined) return decode(raw);
      if (!allowCreate) {
        const error = new Error("Run 工作目录基线缺失，不能验证未接纳的文件变更");
        error.code = "RUN_WORKSPACE_BASELINE_MISSING";
        throw error;
      }
      const snapshot = await this.snapshotWorkspace(workspacePath, { excludeRunFiles: true });
      const record = { version: 1, workspacePath: resolve(workspacePath), entries: [...snapshot], restrictedEntries: [...snapshot.restrictedEntries] };
      await writeFile(path, JSON.stringify(record), { encoding: "utf8", mode: 0o600, flag: "wx" });
      return snapshot;
    },
    async writeTraceFile(runId, traceId, name, content) {
      const directory = await this.prepareTrace(runId, traceId);
      const destination = assertInside(directory, join(directory, "output", safeRelativePath(name)));
      await mkdir(resolve(destination, ".."), { recursive: true });
      await writeFile(destination, content, "utf8");
      const info = await stat(destination);
      return {
        name: `output/${safeRelativePath(name)}`,
        storagePath: relative(runRoot, destination).replaceAll("\\", "/"),
        sourcePath: null,
        mediaType: mediaTypeFor(name),
        bytes: info.size,
        sha256: await digest(destination)
      };
    },
    async writeInternalTraceFile(runId, traceId, name, content) {
      const directory = await this.prepareTrace(runId, traceId);
      const destination = assertInside(directory, join(directory, "internal", safeRelativePath(name)));
      await mkdir(resolve(destination, ".."), { recursive: true });
      await writeFile(destination, content, "utf8");
      return destination;
    },
    async collectTraceOutputFiles(runId, traceId) {
      const directory = join(pathForTrace(runId, traceId), "output");
      const snapshot = await this.snapshotWorkspace(directory);
      return [...snapshot.entries()].map(([name, entry]) => ({
        name: `output/${name}`,
        storagePath: relative(runRoot, join(directory, name)).replaceAll("\\", "/"),
        sourcePath: null,
        mediaType: mediaTypeFor(name),
        bytes: entry.bytes,
        sha256: entry.hash,
        deleted: false
      }));
    },
    // Freeze eligible changes and use the same rules to verify deletions.
    async captureWorkspaceChanges({ runId, traceId, workspacePath, before, includeRoots = null, allowedRoots = null }) {
      const visible = workspaceVisibility(workspacePath, { capture: true });
      const after = await captureSnapshot(workspacePath, visible, { excludeRunFiles: true, includeRoots });
      const artifacts = [];
      const changes = [];
      // Restricted entries are excluded from Artifact capture. Their presence or
      // modification does not impose an execution permission on the employee.
      const previousEnvironments = [...before.keys()].filter(name => name.endsWith('/pyvenv.cfg')).map(name => name.slice(0,-'pyvenv.cfg'.length));
      for (const workspaceRelativePath of [...new Set([...before.keys(), ...after.keys()])].sort()) {
        if (/(?:^|\/)\.?venv\//.test(workspaceRelativePath) || (!after.has(workspaceRelativePath) && previousEnvironments.some(prefix => workspaceRelativePath.startsWith(prefix)))) continue;
        const oldEntry = before.get(workspaceRelativePath);
        const newEntry = after.get(workspaceRelativePath);
        if (oldEntry?.hash === newEntry?.hash) continue;
        if (!newEntry) {
          // An ignore/size rule can remove a still-existing file from the
          // inventory. Only an absent path is a deletion fact.
          if (!await visible(workspaceRelativePath)) continue;
          try { await lstat(join(resolve(workspacePath), workspaceRelativePath)); continue; }
          catch (error) { if (error.code !== "ENOENT") throw error; }
        }
        changes.push({ workspaceRelativePath, oldEntry, newEntry });
      }
      const roots = captureRoots(allowedRoots);
      const rejected = changes.filter(({ workspaceRelativePath }) => !belongsToCaptureRoots(workspaceRelativePath, roots));
      if (rejected.length) {
        const paths = rejected.slice(0, 8).map(({ workspaceRelativePath }) => workspaceRelativePath).join("、");
        const accepted = roots?.length ? roots.join("、") : "无（本次调用不允许修改业务文件）";
        throw new Error(`本次职责只能验收声明的 Artifact 路径：${accepted}；检测到 ${rejected.length} 个越界变更：${paths}${rejected.length > 8 ? " 等" : ""}`);
      }
      const traceDirectory = await this.prepareTrace(runId, traceId);
      for (const { workspaceRelativePath, oldEntry, newEntry } of changes) {
        if (!newEntry) {
          const deleted = await this.writeTraceFile(runId, traceId, `deleted/${workspaceRelativePath}.json`, JSON.stringify({ path: workspaceRelativePath, deleted: true }, null, 2));
          artifacts.push({ ...deleted, name: workspaceRelativePath, sourcePath: join(resolve(workspacePath), workspaceRelativePath), deleted: true });
          continue;
        }
        const sourcePath = await workspaceFile(workspacePath, workspaceRelativePath);
        if (!(await lstat(sourcePath)).isFile()) throw new Error("Artifact 只能从常规文件创建");
        const destination = assertInside(traceDirectory, join(traceDirectory, "workspace", safeRelativePath(workspaceRelativePath)));
        await mkdir(resolve(destination, ".."), { recursive: true });
        await copyFile(sourcePath, destination);
        const copied = await stat(destination);
        artifacts.push({
          name: workspaceRelativePath,
          storagePath: relative(runRoot, destination).replaceAll("\\", "/"),
          sourcePath,
          mediaType: mediaTypeFor(workspaceRelativePath),
          bytes: copied.size,
          sha256: await digest(destination),
          deleted: false
        });
      }
      return { after, artifacts };
    },
    // Compare only integrity-checked snapshots. Current workspace files can
    // change independently and cannot serve as a historical baseline.
    async artifactLineChanges(previous, current) {
      if (!previous || previous.runId !== current.runId || previous.name !== current.name ||
          previous.version + 1 !== current.version || previous.deleted || current.deleted ||
          [previous,current].some(file => !file.storagePath || !file.sha256 || file.bytes > DEFAULT_PREVIEW_BYTES)) return null;
      let directory;
      try {
        const buffers = await Promise.all([previous,current].map(file =>
          this.readArtifactBytes(file.storagePath,{maxBytes:DEFAULT_PREVIEW_BYTES,expected:file})));
        if (buffers.some(bytes => bytes.includes(0) || !isUtf8(bytes))) return null;
        const result = {fromVersion:previous.version,toVersion:current.version,added:0,removed:0};
        if (buffers[0].equals(buffers[1])) return result;
        directory = await mkdtemp(join(tmpdir(),'baton-snapshot-diff-'));
        await writeFile(join(directory,'before'),buffers[0],{mode:0o600});
        await writeFile(join(directory,'after'),buffers[1],{mode:0o600});
        try {
          await execFileAsync('git',['diff','--no-index','--no-ext-diff','--no-textconv','--numstat','--','before','after'],
            {cwd:directory,env:{PATH:process.env.PATH,LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CEILING_DIRECTORIES:directory},timeout:5000,maxBuffer:8192});
        } catch (error) {
          const counts = error.code === 1 && /^(\d+)\t(\d+)\t/.exec(error.stdout);
          if (!counts) return null;
          result.added = Number(counts[1]);
          result.removed = Number(counts[2]);
        }
        return result;
      } catch { return null; }
      finally { if (directory) await rm(directory,{recursive:true,force:true}); }
    },
    async readArtifact(storagePath, options = null) {
      const { maxBytes, expected } = artifactReadOptions(options, DEFAULT_PREVIEW_BYTES);
      if (expected && !expected.deleted && /^(audio|video)\//.test(mediaTypeFor(expected.name || storagePath))) {
        const { handle, stream, ...metadata } = await this.openArtifactMedia(storagePath, { expected, maxBytes: options?.maxBytes ?? DEFAULT_MAX_FILE_BYTES });
        await handle.close();
        return metadata;
      }
      const file = await readStored(storagePath, maxBytes);
      verifyArtifactSnapshot(file, expected);
      return { content: file.content.toString("utf8"), bytes: file.bytes };
    },
    async readArtifactBytes(storagePath, options = null) {
      const { maxBytes, expected } = artifactReadOptions(options, DEFAULT_MAX_FILE_BYTES);
      const file = await readStored(storagePath, maxBytes);
      verifyArtifactSnapshot(file, expected);
      return file.content;
    },
    /** Verify the registered snapshot before making its media descriptor available to HTTP. */
    async openArtifactMedia(storagePath, options) {
      const name = options?.expected?.name || storagePath;
      if ([name, storagePath].some(path => path.split('/').some(privateWorkspaceEntry))) throw new Error('不能读取内部或敏感文件');
      const { handle, header, blocks, bytes } = await openVerifiedSnapshot(storagePath, options);
      try {
        const metadata = await mediaMetadata(handle, name, header);
        if (metadata.bytes !== bytes) throw new Error('Artifact 快照完整性校验失败');
        return { handle, ...metadata, stream: (start, end) => snapshotRange(handle, bytes, blocks, start, end) };
      } catch (error) { await handle.close(); throw error; }
    },
    /** Verify a snapshot without exposing its contents. */
    async verifyArtifact(storagePath, options) {
      const { handle, bytes } = await openVerifiedSnapshot(storagePath, options);
      await handle.close();
      return { bytes };
    },
    async listRepositoryTree(workspacePath, repositoryPath, maxEntries = DEFAULT_MAX_TREE_ENTRIES) {
      let safePath;
      try { safePath = safeRelativePath(repositoryPath); } catch { throw new Error("代码仓库路径必须是 repos/<子目录>"); }
      if (!/^repos\/[^/]+\/?$/.test(safePath)) throw new Error("代码仓库路径必须是 repos/<子目录>");
      const repositoryRoot = await workspaceFile(workspacePath, safePath);
      const info = await lstat(repositoryRoot);
      if (!info.isDirectory()) throw new Error("代码仓库目录不存在");
      const entries = [];
      const limit = { count: 0, maxEntries: Math.min(maxEntries, DEFAULT_MAX_TREE_ENTRIES), truncated: false };
      await directoryTree(repositoryRoot, repositoryRoot, entries, limit);
      return { repositoryPath: safePath.replace(/\/$/, ""), entries, truncated: limit.truncated };
    }
  };
}
