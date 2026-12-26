import { skeleton, safeUrl, trustedHtml, html, setHtml, insertHtml } from "../html.mjs";
// Working directory, Git changes, downloads and native media previews.
import { $t, $tm } from "/client/i18n.mjs";
import { attachmentSize, messageFilePath, fileToken, bindMessageFileReferences } from "../communication.js";
import { createGitLabelScanner, workingDirectoryIcon } from "/client/console-projections.mjs";
import { state, workspaceView, session } from "./state.mjs";
import { loadVendor, $, toast } from "./components.mjs";
import { openModal } from "./dialogs.mjs";
import { api } from "./api.mjs";

/** Show the referenced chat file while retaining the download for unsupported formats. */
export async function openMessageFilePreview(base, path) {
  const url = base + '?path=' + encodeURIComponent(path);
  openModal(html`<h2>${path}</h2><div data-message-file-preview role="status">${$t("正在读取文件")}</div>
    <div class="form-actions"><a class="secondary-button small" href="${safeUrl(url + '&download=1')}" download="${path.split('/').at(-1)}">${$t("下载")}</a></div>`);
  const host = document.querySelector('[data-message-file-preview]');
  try {
    const file = await api(url);
    if (!host.isConnected) return;
    if (file.image) setHtml(host, html`<img class="artifact-image-preview" src="${safeUrl(url + '&raw=1')}" alt="${path}">`);
    else if (file.audio || file.video) {
      setHtml(host, mediaPreviewMarkup(file, path, url + '&media=1', file.modifiedAt));
      const media = host.firstElementChild; bindMediaPreview(media);
      session.modalCancel = () => releaseMediaPreview(media);
    } else if (typeof file.htmlPreview === 'string') setHtml(host, html`<iframe sandbox="" class="working-html-preview" title="${path}" srcdoc="${file.htmlPreview}"></iframe>`);
    else if (file.content != null && /\.(md|markdown)$/i.test(path)) {
      await Promise.all([loadVendor("marked"), loadVendor("dompurify")]);
      setHtml(host, html`<article class="markdown-preview">${trustedHtml.fromSanitized(window.DOMPurify.sanitize(window.marked.parse(file.content, { breaks: true }), {FORBID_TAGS:['img','iframe','video','audio','source','style','form']}))}</article>`);
    } else if (file.content != null) setHtml(host, html`<pre class="artifact-preview">${file.content}</pre>`);
    else host.textContent = $t("二进制文件不支持文本预览");
  } catch (error) { host.textContent = error.message; }
}

/** Render native controls for the working file or a frozen snapshot. */
function mediaPreviewMarkup(file, name, src, version, download = false) {
  const tag = file.audio ? 'audio' : 'video';
  const size = file.audio ? html`<p class="field-hint">${attachmentSize(file.bytes)}<span data-duration></span></p>` : '';
  const link = download ? html`<a class="secondary-button small" href="${safeUrl(src)}" download="${name.split('/').at(-1)}">${$t("下载")}</a>` : '';
  return html`<div class="working-${tag}-preview" data-media-preview data-path="${name}" data-version="${version}">
    <${tag} controls playsinline preload="metadata" aria-label="${name}" src="${safeUrl(src)}"></${tag}>
    ${size}<p class="field-hint" data-media-error role="alert" hidden>${$t("当前格式无法在应用内播放")}</p>${link}</div>`;
}

/** Keep duration and decode errors next to the controls, including already resolved loads. */
function bindMediaPreview(media) {
  const player = media.querySelector('audio, video'), duration = media.querySelector('[data-duration]');
  const showDuration = () => {
    if (!duration || !Number.isFinite(player.duration)) return;
    const seconds = Math.floor(player.duration);
    duration.textContent = ' · ' + $t("时长 {0}", [Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')]);
  };
  const showError = () => { media.querySelector('[data-media-error]').hidden = false; };
  player.addEventListener('durationchange', showDuration);
  player.addEventListener('error', showError);
  showDuration();
  if (player.error) showError();
}

/** Abort the native media fetch and release the decoder when a view is discarded. */
function releaseMediaPreview(media) {
  const player = media?.querySelector('audio, video');
  if (!player?.hasAttribute('src')) return;
  player.pause();
  player.removeAttribute('src');
  player.load();
}

/** Install a snapshot player and release it on dialog dismissal or replacement. */
function showSnapshotMedia(host, file, base) {
  setHtml(host, html`${mediaPreviewMarkup(file, file.artifact.name, base + '/raw', file.artifact.id, true)}`);
  const media = host.querySelector('[data-media-preview]');
  bindMediaPreview(media);
  session.modalCancel = () => releaseMediaPreview(media);
}

/** Remember playback across redraws of the same file and stop it on tab changes. */
function rememberDirectoryReading(view) {
  const host = $("#working-directory-panel");
  if (!host || host.hidden) return;
  const media = host.querySelector('[data-media-preview]'), player = media?.querySelector('audio, video');
  if (player?.hasAttribute('src')) {
    const staying = view.tab === 'directory' && view.selectedPath === media.dataset.path;
    if (player.readyState >= 1) view.videoReading = {
      path: media.dataset.path, version: media.dataset.version, time: player.currentTime,
      volume: player.volume, muted: player.muted, rate: player.playbackRate, playing: !player.paused && staying,
    };
    view.pendingMediaPreview = staying ? media : null;
    if (!staying) releaseMediaPreview(media);
  }
  host.querySelectorAll("details[data-directory-path]").forEach((item) => { view.directoryOpen[item.dataset.directoryPath] = item.open; });
  const tree = host.querySelector(".artifact-files");
  if (tree) view.directoryTreeScroll = tree.scrollTop;
  const reader = host.querySelector(".markdown-preview, .artifact-preview");
  if (reader && view.previewPath) view.directoryScroll[view.previewPath] = { top: reader.scrollTop, left: reader.scrollLeft };
}

/** Select the directory or file icon for the active theme. */
function directoryNodeIcon(entry, theme) {
    if (theme === "classic") return entry.type === "directory" ? html`<span class="file-icon" aria-hidden="true">▱</span>` : html`<span class="file-icon" aria-hidden="true">▫</span>`;
    const icon = workingDirectoryIcon(entry.name, entry.type);
    return entry.type === "directory"
      ? html`<img class="file-icon-svg directory-icon-closed" src="${safeUrl(`/icons/vscode/${icon.closed}.svg`)}" alt="" aria-hidden="true" loading="lazy" /><img
        class="file-icon-svg directory-icon-open" src="${safeUrl(`/icons/vscode/${icon.open}.svg`)}" alt="" aria-hidden="true" loading="lazy" />`
      : html`<img class="file-icon-svg" src="${safeUrl(`/icons/vscode/${icon.closed}.svg`)}" alt="" aria-hidden="true" loading="lazy" />`;
}

function gitBadge(label) {
  return html`<span class="file-git-label" title="${label}" aria-label="Git ${label}">
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
      <path d="M6 3v12M18 9a9 9 0 0 1-9 9"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/>
    </svg><bdi>${label}</bdi></span>`;
}

// Patch only the directory label. Never replace a focused summary or a running preview.
let activeScan;
function refreshGitLabels(force = false) {
  const runId = state.selectedRunId;
  const tab = runId && state.currentView === 'workspace' && !document.hidden && workspaceView(runId).tab;
  const panel = tab === 'diff' ? $('#working-diff-panel') : tab === 'directory' ? $('#working-directory-panel') : null;
  if (activeScan?.panel !== panel || activeScan?.runId !== runId) {
    activeScan?.sync([]);
    activeScan = null;
  }
  if (!panel) return;
  if (!activeScan) {
    const slots = new Map(), labels = new Map();
    const sync = createGitLabelScanner(
      path => api(`/api/runs/${encodeURIComponent(runId)}/working-directory/git?path=${encodeURIComponent(path)}`),
      (path, label) => {
        const slot = slots.get(path);
        if (!slot?.isConnected) return;
        if (label) labels.set(path, label);
        else labels.delete(path);
        setHtml(slot, label ? gitBadge(label) : html``);
      });
    activeScan = {runId, panel, slots, labels, sync};
  }
  const {slots, labels, sync} = activeScan;
  slots.clear();
  for (const slot of panel.querySelectorAll('[data-git-directory]')) {
    if (!slot.parentElement.getClientRects().length) continue;
    const path = slot.dataset.gitDirectory;
    slots.set(path, slot);
    if (labels.has(path) && !slot.firstChild) setHtml(slot, gitBadge(labels.get(path)));
  }
  for (const path of labels.keys()) if (!slots.has(path)) labels.delete(path);
  sync(slots.keys(), force === true);
}

// One explorer for both current files and CHANGE. Only selection, disclosure
// state and the optional change badge differ; hierarchy and icons stay shared.
function workingFileTree(entries = [], view, theme, changes = false, parent = "", offset = 0) {
  const selected = changes ? view.selectedDiffPath : view.selectedPath;
  const open = (changes ? view.diffTreeOpen : view.directoryOpen) || {};
  const folderAttribute = changes ? "data-diff-directory" : "data-directory-path";
  const fileAttribute = changes ? "data-select-diff" : "data-select-working-file";
  const badge = entry => changes && entry.change ? html`<span class="source-status-${entry.change.status}" aria-label="${{ A: $t("新增"), M: $t("修改"), D: $t("删除") }[entry.change.status]
    || $t("更改")}">${entry.change.status}</span>` : "";
  const sorted = [...entries].sort((a, b) => Number(b.type === "directory") - Number(a.type === "directory") || a.name.localeCompare(b.name));
  const limit = changes ? (view.diffLimits.get(parent) || 100) : sorted.length;
  const rows = sorted.slice(offset, limit).map(entry =>
    entry.type === "directory"
    ? html`<li><details class="explorer-folder ${entry.path.split('/').length >= 7 ? 'explorer-indent-limit' : ''}" ${folderAttribute}="${entry.path}" ${open[entry.path] === true ? "open" : ""}><summary><span
      class="folder-chevron" aria-hidden="true">›</span>${directoryNodeIcon(entry, theme)}<span class="explorer-name" title="${entry.name}">${entry.name}</span><span data-git-directory="${entry.path}"></span>${changes && entry.change ? html`<button class="text-action source-change-marker" data-select-diff="${
      entry.path}" aria-label="${$t(
        "查看 {0} 的仓库提交变化", [entry.path])}" title="${$t("查看仓库提交变化")}">${badge(entry)}</button>` : ""}</summary>${changes
          ? (open[entry.path] === true ? workingFileTree(entry.children.values(), view, theme, true, entry.path) : "")
          : entry.children ? workingFileTree(entry.children, view, theme) : directoryPageMarkup(entry.path,view,theme)}</details></li>`
    : html`<li><button class="artifact-tree-file ${selected === entry.path ? "selected" : ""}" ${fileAttribute}="${entry.path}" title="${entry.path}"><strong>${directoryNodeIcon(entry,
      theme)}${entry.name}</strong>${badge(entry)}</button></li>`);
  if (offset) return html`${rows}`;
  return html`<ul class="artifact-tree-list">${rows}</ul>${sorted.length > limit
        ? html`<button class="text-action" data-more-diff="${parent}">${$t("加载更多")}</button>` : ""}`;
}

/** Render a directory page and its next-page action. */
function directoryPageMarkup(path,view,theme) {
  const page=path?view.directoryPages?.[path]:view.directory;
  const entries=page?.entries || [];
  if (!path && !page?.error && (!page || (page.loading && page.generation==null))) return skeleton($t("正在读取目录"));
  return html`${workingFileTree(entries,view,theme)}${page?.loading && (!entries.length || page.nextOffset != null)?html`<span class="directory-loading" role="status" aria-label="${$t("正在读取目录")}"></span>`:page?.error
    ?html`<button class="text-action" data-load-directory="${path}">${$t("重试")}</button>`:''}${page?.nextOffset!=null?html`<button class="text-action" data-load-more-directory="${path}" ${
      page.loading?'disabled':''}>${$t("加载更多")}</button>`:''}`;
}

/** A shared divider; its value is the percentage of available drag travel. */
function fileTreeDivider() {
  const label = $t("调整文件树宽度");
  return html`<div class="file-tree-divider" role="separator" tabindex="0" aria-orientation="vertical"
    aria-label="${label}" title="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"></div>`;
}

const boundFileTreeDividers = new WeakSet();
function bindFileTreeDivider(host, view) {
  const divider = host.querySelector('.file-tree-divider');
  if (!divider) return;
  const layout = divider.parentElement;
  const tree = layout.querySelector('.artifact-files');
  const min = Number.parseFloat(getComputedStyle(layout).getPropertyValue('--file-tree-min'));
  const travel = () => Math.max(0, layout.clientWidth / 2 - min);
  const apply = value => {
    view.fileTreeSplit = Math.max(0, Math.min(1, value));
    layout.style.setProperty('--file-tree-split', view.fileTreeSplit);
    divider.setAttribute('aria-valuenow', Math.round(view.fileTreeSplit * 100));
  };
  apply(view.fileTreeSplit ?? 0);
  if (boundFileTreeDividers.has(divider)) return;
  boundFileTreeDividers.add(divider);
  let grab;
  divider.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || !travel()) return;
    event.preventDefault();
    divider.focus({ preventScroll: true });
    grab = event.clientX - tree.getBoundingClientRect().right;
    divider.setPointerCapture(event.pointerId);
  });
  divider.addEventListener('pointermove', event => {
    const range = travel();
    if (grab === undefined || !divider.hasPointerCapture(event.pointerId) || !range) return;
    apply((event.clientX - grab - layout.getBoundingClientRect().left - 268) / range);
  });
  divider.addEventListener('lostpointercapture', () => { grab = undefined; });
  divider.addEventListener('keydown', event => {
    const range = travel();
    if (!range) return;
    const step = 24 / range;
    const next = { ArrowLeft: view.fileTreeSplit - step, ArrowRight: view.fileTreeSplit + step, Home: 0, End: 1 }[event.key];
    if (typeof next !== 'number') return;
    event.preventDefault();
    apply(next);
  });
}

/** Render the refresh control for the selected file view. */
function workingRefreshMarkup(view) {
  const changes = view.tab === 'diff', busy = changes ? view.changesLoading : view.directoryLoading;
  return html`<button type="button" class="diff-icon-button workspace-refresh" ${changes ? 'data-refresh-changes' : 'data-refresh-directory'} aria-label="${changes
    ? $t("刷新更改") : $t("刷新当前文件")}" title="${changes ? $t("刷新更改") : $t("刷新当前文件")}" ${busy ? html`disabled aria-busy="true"` : ''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7v5h-5M20 12a8 8 0 1 0-2.3 5.7M20 7l-2.3-2.3"/></svg></button>`;
}

// File loads repaint the content directly, without replacing the workspace toolbar.
function syncWorkingRefresh(view) {
  const changes = view.tab === 'diff';
  const button = $(`#run-workspace .workspace-tools [${changes ? 'data-refresh-changes' : 'data-refresh-directory'}]`);
  if (!button) return;
  button.disabled = Boolean(changes ? view.changesLoading : view.directoryLoading);
  if (button.disabled) button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');
}

/** Render the current-directory and change-list tab controls. */
function workingFileSources(view) {
  return html`<nav class="file-source-switch" aria-label="${$t("文件来源")}"><button class="text-action" data-ws-tab="directory" aria-pressed="${String(view.tab === "directory")}">${$t(
    "当前文件")}</button><button class="text-action" data-ws-tab="diff" aria-pressed="${String(view.tab === "diff")}">${$t("变更")}</button></nav>`;
}

// Resolve document-relative images before inserting the sanitized HTML into the
// app. Otherwise Chromium resolves them against the /runs/… navigation URL.
function workingMarkdown(content, runId, file) {
  const workspacePath = state.workspace.run.task.workspacePath;
  const scope = { runId, documentPath: file };
  const parsed = window.marked.parse(content, { breaks: true, walkTokens(token) {
    if (token.type === 'link') fileToken(token, workspacePath, scope);
    if (token.type === 'image' && /^file:\/\/\//i.test(token.href)) token.href = token.href.slice(7);
  } });
  const body = window.DOMPurify.sanitize(parsed, { RETURN_DOM: true, ALLOW_DATA_ATTR:false, FORBID_ATTR: ['srcset'] });
  for (const image of body.querySelectorAll('img[src]')) {
    const src = image.getAttribute('src').trim();
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) continue;
    image.removeAttribute('src');
    const path = messageFilePath(src, workspacePath, scope);
    if (!path) continue;
    image.src = `/api/runs/${encodeURIComponent(runId)}/working-directory/content?raw=1&path=${encodeURIComponent(path)}`;
    if (!image.closest('a')) {
      const link = body.ownerDocument.createElement('a');
      link.setAttribute('href', src);
      image.replaceWith(link);
      link.append(image);
    }
  }
  return trustedHtml.fromSanitized(body.innerHTML);
}

// Keep the hydrated preview (including iframe, diagrams and scroll) when
// refreshing a tab returns identical markup. Media has its own player lifecycle.
const panelMarkup = new WeakMap();
function updateFilePanel(host, markup, media = false) {
  if (host.isConnected) queueMicrotask(refreshGitLabels);
  if (!media && panelMarkup.get(host) === String(markup)) return false;
  setHtml(host, markup);
  if (media) panelMarkup.delete(host);
  else panelMarkup.set(host, String(markup));
  return true;
}

/** Render the directory tree and selected file preview. */
function renderWorkingDirectory(runId, entering = false) {
  if (state.currentView !== "workspace" || state.selectedRunId !== runId) return;
  const host = $("#working-directory-panel"), view = workspaceView(runId);
  if (!host || view.tab !== "directory") return;
  syncWorkingRefresh(view);
  if (!entering) rememberDirectoryReading(view);
  const preview = view.filePreview;
  // The directory theme is a local display preference scoped strictly to this
  // panel: icons plus the selected file's content colors, nothing else.
  const theme = session.presentationPreferences.directoryTheme || "vscode-light";
  host.dataset.directoryTheme = theme;
  let content = html`<div class="artifact-placeholder">${$t("选择文件查看内容")}</div>`;
  const traceOutput = view.selectedPath?.startsWith("/") && view.selectedPath.match(/\/traces\/(trace_[\w-]+)\/(output\/.+)$/);
  const markdown = /\.(md|markdown)$/i.test(view.selectedPath);
  const switchable = typeof preview?.content === 'string' && (markdown || typeof preview.htmlPreview === 'string');
  const source = switchable && view.sourcePath === view.selectedPath;
  if (preview) {
    if (preview.error || preview.loading) content = preview.error ? html`<div class="artifact-placeholder" role="alert">${preview.error}</div>` : html`<div class="artifact-placeholder"><span
      class="directory-loading" role="status" aria-label="${$t("正在读取文件")}"></span></div>`;
    else if (preview.image) content = html`<img class="artifact-image-preview" src="${safeUrl(`/api/runs/${encodeURIComponent(runId)}/working-directory/content?raw=1&path=${encodeURIComponent(
      view.selectedPath)}`)}" alt="${view.selectedPath}" />`;
    else if (preview.video || preview.audio) {
      const src = `/api/runs/${encodeURIComponent(runId)}/working-directory/content?media=1&path=${encodeURIComponent(view.selectedPath)}`;
      content = mediaPreviewMarkup(preview, view.selectedPath, src, preview.modifiedAt);
    }
    else if (preview.content == null) content = html`<div class="artifact-placeholder">${$t("二进制文件不支持文本预览")}</div>`;
    else if (!source && preview.htmlPreview) content = html`<iframe class="working-html-preview" sandbox="" title="${view.selectedPath}" srcdoc="${preview.htmlPreview}"></iframe>`;
    else if (!source && markdown && window.marked && window.DOMPurify) content = html`<article class="markdown-preview">${workingMarkdown(preview.content, runId, view.selectedPath)}</article>`;
    else content = html`<pre class="artifact-preview code-preview hljs"><code>${preview.highlightedHtml && window.DOMPurify
      ? trustedHtml.fromSanitized(window.DOMPurify.sanitize(preview.highlightedHtml, { ALLOWED_TAGS: ["span"], ALLOWED_ATTR: ["class"], ALLOW_DATA_ATTR: false }))
      : preview.content}</code></pre>`;
  }
  const existing = view.pendingMediaPreview || host.querySelector('[data-media-preview]');
  const reuse = existing && (preview?.audio || preview?.video) && existing.dataset.path === view.selectedPath &&
    existing.dataset.version === preview.modifiedAt && existing.querySelector('audio, video').hasAttribute('src');
  if (reuse) content = html`<div data-restore-media></div>`;
  else releaseMediaPreview(existing);
  const changed = updateFilePanel(host, html`${view.directoryError ? html`<p role="alert">${view.directoryError}</p>` : ""}${Object.entries(view.directoryPages || {}).filter(([,page])=>page.error).map(([path,
    page])=>html`<p role="alert">${path}：${page.error}</p>`)}
    <div class="artifact-layout"><div class="artifact-files">${workingFileSources(view)}<section class="artifact-root">${directoryPageMarkup('',view,
      theme)}</section></div>${fileTreeDivider()}<div class="artifact-viewer document"><div class="artifact-viewer-head"><div class="working-file-identity"><strong>${traceOutput?.[2] || view.selectedPath || $t("文件预览")}</strong><small>${
      traceOutput ? $t("执行") + " · " + traceOutput[1] : $t("当前工作文件 {0}", [preview?.modifiedAt ? "· " + preview.modifiedAt : ""])}</small></div><div class="directory-actions">${switchable ? html`<button type="button" class="ghost-button icon-only" data-working-mode="${source ? 'preview' : 'source'}" title="${source ? $t("预览") : $t("原文")}" aria-label="${source ? $t("预览") : $t("原文")}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${source
          ? html`<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>`
          : html`<path d="m8 7-5 5 5 5m8-10 5 5-5 5"/>`}</svg></button>` : ''}<button class="ghost-button icon-only" data-copy="${view.selectedPath ||
      ''}" ${!view.selectedPath ? "disabled" : ""} aria-label="${$t("复制路径")}" title="${$t("复制路径")}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg>\
</button><button class="secondary-button small" data-download-working-file ${!view.selectedPath || view.downloadingPath ? "disabled" : ""} ${view.downloadingPath ? html`aria-busy="true"` : ""}><svg
      width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path
      d="M12 4v11m-5-5 5 5 5-5M5 20h14"/></svg>${view.downloadingPath ? $t("下载中…") : $t("下载")}</button></div></div>${content}</div></div>`, preview?.audio || preview?.video);
  bindFileTreeDivider(host, view);
  host.querySelector(".artifact-files").scrollTop = view.directoryTreeScroll || 0;
  const reader = host.querySelector(".markdown-preview, .artifact-preview");
  if (changed && preview?.flowcharts?.length && !source) {
    for (const block of host.querySelectorAll(".markdown-preview pre > code.language-mermaid, .markdown-preview pre > code.language-flowchart")) {
      const diagram = preview.flowcharts.find(item => item.code === block.textContent.replace(/\n$/, ""));
      if (!diagram) continue;
      const image = document.createElement("img");
      image.src = diagram.uri;
      image.alt = $t("流程图");
      image.className = "working-flowchart";
      block.parentElement.replaceWith(image);
    }
  }
  if (changed && markdown && !source) bindMessageFileReferences(host, {
    runId, workspacePath:state.workspace.run.task.workspacePath, documentPath:view.selectedPath,
  });
  if (reuse) host.querySelector('[data-restore-media]').replaceWith(existing);
  const media = host.querySelector('[data-media-preview]');
  if (media && !reuse) bindMediaPreview(media);
  if (reader) reader.scrollTo(view.directoryScroll[view.selectedPath] || { top: 0, left: 0 });
  delete view.pendingMediaPreview;
  const player = media?.querySelector('audio, video'), saved = view.videoReading;
  if (player && saved?.path === view.selectedPath && saved.version === preview.modifiedAt) {
    const restore = () => {
      player.volume = saved.volume;
      player.muted = saved.muted;
      player.playbackRate = saved.rate;
      if (!reuse && Number.isFinite(player.duration)) player.currentTime = Math.min(saved.time, player.duration);
      if (saved.playing && player.paused) void player.play().catch(() => {});
    };
    if (player.readyState >= 1) restore();
    else player.addEventListener('loadedmetadata', restore, { once: true });
  }
  view.previewPath = view.selectedPath;
}

/** Load one directory page while rejecting stale responses. */
async function loadWorkingDirectory(runId,{path='',more=false}={}) {
  const view=workspaceView(runId);
  if (!path && !more) {
    rememberDirectoryReading(view);
    ++view.directoryRequest;
    // Invalidate in-flight loads without clearing the visible tree.
    for (const [key, page] of Object.entries(view.directoryPages || {})) {
      if (!view.directoryOpen[key]) delete view.directoryPages[key];
      else page.loading = false;
    }
    if (view.directory) view.directory.loading = false;
  }
  if(!path)view.directoryError=null;
  view.directoryPages ||= Object.create(null);
  const page=path?(view.directoryPages[path] ||= {entries:[]}):(view.directory ||= {entries:[]});
  if(page.loading)return;
  const request=view.directoryRequest;
  page.loading=true;page.error=null;if(!path)view.directoryLoading=true;
  if (!more && page.entries.length) syncWorkingRefresh(view);
  else renderWorkingDirectory(runId);
  try{
    const offset = more ? page.nextOffset || 0 : 0;
    const data=await api(`/api/runs/${encodeURIComponent(runId)}/working-directory?path=${encodeURIComponent(path)}&offset=${offset}`);
    if(request!==view.directoryRequest)return;
    page.entries=more?[...new Map([...page.entries,...data.entries].map(entry=>[entry.path,entry])).values()]:data.entries;page.nextOffset=data.nextOffset;
    page.generation = request;
    if(!path)view.directoryAt=Date.now();
    for (const entry of page.entries) {
      if (entry.type === 'directory' && view.directoryOpen[entry.path] && view.directoryPages[entry.path]?.generation !== request)
        void loadWorkingDirectory(runId, {path:entry.path});
    }
  }catch(error){if(request===view.directoryRequest){page.error=error.message;if(!path)view.directoryError=error.message;}}
  finally{if(request===view.directoryRequest){page.loading=false;if(!path)view.directoryLoading=false;renderWorkingDirectory(runId);}}
  if(!path && view.selectedPath && request===view.directoryRequest)await loadWorkingFile(runId,view.selectedPath);
}

/** Download the selected file and expose failures in its preview. */
async function downloadWorkingFile(runId) {
  const view = workspaceView(runId), path = view.selectedPath;
  if (!path || view.downloadingPath) return;
  view.downloadingPath = path; renderWorkingDirectory(runId);
  let url, link;
  try {
    const response = await fetch(`/api/runs/${encodeURIComponent(runId)}/working-directory/content?download=1&path=${encodeURIComponent(path)}`);
    if (!response.ok) { const body = await response.json(); throw new Error($tm(body.error) || $t("文件下载失败")); }
    url = URL.createObjectURL(await response.blob());
    link = document.createElement("a"); link.href = safeUrl(url); link.download = path.split("/").at(-1);
    document.body.append(link); link.click();
  } catch (error) { toast($t("下载失败：{0}", [error.message]), true); }
  finally {
    link?.remove();
    // Give the browser download handler time to take ownership of the Blob.
    if (url) setTimeout(() => URL.revokeObjectURL(url), 60000);
    view.downloadingPath = null; renderWorkingDirectory(runId);
  }
}

/** Load the selected file and ignore a response after selection changes. */
async function loadWorkingFile(runId, path) {
  const view = workspaceView(runId), request = ++view.fileRequest;
  if (view.selectedPath !== path) view.sourcePath = null;
  if (view.selectedPath !== path || !view.filePreview) {
    view.selectedPath = path; view.filePreview = { loading: true }; renderWorkingDirectory(runId);
  }
  try {
    const data = await api(`/api/runs/${encodeURIComponent(runId)}/working-directory/content?path=${encodeURIComponent(path)}`);
    if (/\.(md|markdown)$/i.test(path)) await Promise.all([loadVendor("marked"), loadVendor("dompurify")]);
    else if (data.highlightedHtml) await loadVendor("dompurify").catch(() => {});
    if (request === view.fileRequest) view.filePreview = data;
  }
  catch (error) { if (request === view.fileRequest) view.filePreview = { error: error.message }; }
  if (request === view.fileRequest) renderWorkingDirectory(runId);
}

/** Render the selected diff in unified or split layout. */
function workingDiffMarkup(preview, layout = "unified") {
  if (!preview) return html`<div class="artifact-placeholder">${$t("选择文件查看修改内容")}</div>`;
  if (preview.loading || preview.error) return html`<div class="artifact-placeholder"${preview.error ? html` role="alert"` : ''}>${preview.error || $t("正在读取 CHANGE…")}</div>`;
  if (preview.binary || preview.tooLarge) return html`<div class="artifact-placeholder">${preview.binary ? $t("二进制文件已更改，暂不支持文本 CHANGE。") : $t("文件较大，请在本机 Git 中查看 CHANGE。")}</div>`;
  if (!preview.patch) return html`<div class="artifact-placeholder">${$t("当前内容与比较版本一致，没有文本改动。")}</div>`;
  let oldLine = 0, newLine = 0, inHunk = false;
  const rows = [], deleted = [], added = [];
  const sideCell = (item, kind) => item ? html`<td class="source-line-number source-diff-${kind}">${item.number}</td><td class="source-diff-${kind}"><code>${item.text}</code></td>` : html`<td
    class="source-line-number"></td><td class="source-diff-empty"></td>`;
  const flush = () => {
    for (let i = 0; i < Math.max(deleted.length, added.length); i++) rows.push(html`<tr>${sideCell(deleted[i], 'del')}${sideCell(added[i], 'add')}</tr>`);
    deleted.length = 0; added.length = 0;
  };
  for (const line of preview.patch.split("\n")) {
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      flush(); inHunk = true; oldLine = Number(hunk[1]); newLine = Number(hunk[2]);
      rows.push(html`<tr class="source-diff-hunk"><td colspan="${layout === 'split' ? 4 : 3}">${line}</td></tr>`); continue;
    }
    if ((!inHunk && /^(diff |index |--- |\+\+\+ |new file mode|deleted file mode)/.test(line)) || !line) continue;
    const kind = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith(' ') ? 'context' : 'note';
    const left = ['del','context'].includes(kind) ? oldLine++ : '';
    const right = ['add','context'].includes(kind) ? newLine++ : '';
    if (layout === 'split') {
      if (kind === 'del') { deleted.push({number:left,text:line.slice(1)}); continue; }
      if (kind === 'add') { added.push({number:right,text:line.slice(1)}); continue; }
      if (kind === 'note') { flush(); rows.push(html`<tr class="source-diff-note"><td colspan="4">${line}</td></tr>`); continue; }
      flush(); rows.push(html`<tr>${sideCell({number:left,text:line.slice(1)},'context')}${sideCell({number:right,text:line.slice(1)},'context')}</tr>`);
    } else rows.push(html`<tr class="source-diff-${kind}"><td class="source-line-number">${left}</td><td class="source-line-number">${right}</td><td><code>${line}</code></td></tr>`);
  }
  flush();
  return html`<div class="source-diff-reader" tabindex="0" aria-label="${$t("文件修改差异")}"><table class="source-diff-table ${layout === 'split' ? 'source-diff-split' : ''}">${layout === 'split'
      ? html`<colgroup><col class="diff-number-col"><col><col class="diff-number-col"><col></colgroup><thead><tr><th colspan="2">${$t("修改前")}</th><th colspan="2">${$t("当前文件")}</th></tr></thead>`
        : ''}<tbody>${rows}</tbody></table></div>`;
}

/** Build an explorer hierarchy from repository change paths. */
function workingChangesTree(data, view, theme) {
  if (!data) return "";
  view.diffTreeOpen ||= Object.create(null);
  view.diffLimits ||= new Map();
  if (view.diffTreeSource !== data) {
    const directories = new Map([["", new Map()]]);
    for (const repo of data.repositories || [data]) {
      for (const change of repo.changes) {
        let parent = "";
        for (const name of change.path.split("/")) {
          const path = parent ? parent + "/" + name : name;
          const siblings = directories.get(parent);
          if (!siblings.has(name)) siblings.set(name, { name, path, type: "file" });
          const entry = siblings.get(name);
          if (path === change.path) entry.change = change;
          if (path !== change.path || change.submodule) {
            entry.type = "directory";
            entry.children ||= new Map();
            directories.set(path, entry.children);
          }
          parent = path;
        }
      }
    }
    view.diffDirectories = directories;
    view.diffTreeSource = data;
  }
  const root = view.diffDirectories.get("");
  return root.size ? workingFileTree(root.values(), view, theme, true) : "";
}

/** Mount only expanded branches. Native details keeps keyboard and focus behavior. */
function toggleWorkingChanges(folder) {
  const panel = folder.closest("#working-diff-panel");
  if (!panel) return;
  const view = workspaceView(), path = folder.dataset.diffDirectory;
  const entries = view.diffDirectories?.get(path);
  if (!entries) return;
  view.diffTreeOpen[path] = folder.open;
  if (!folder.open) {
    while (folder.children.length > 1) folder.lastElementChild.remove();
  } else if (folder.children.length === 1) {
    insertHtml(folder, "beforeend", workingFileTree(entries.values(), view, panel.dataset.directoryTheme, true, path));
  }
}

function loadMoreWorkingChanges(button) {
  const view = workspaceView(), parent = button.dataset.moreDiff;
  const entries = view.diffDirectories.get(parent);
  const limit = view.diffLimits.get(parent) || 100;
  view.diffLimits.set(parent, limit + 100);
  const list = button.previousElementSibling;
  const theme = button.closest("#working-diff-panel").dataset.directoryTheme;
  insertHtml(list, "beforeend", workingFileTree(entries.values(), view, theme, true, parent, limit));
  const next = list.children[limit];
  if (entries.size <= limit + 100) button.remove();
  refreshGitLabels();
  next?.querySelector("summary,button")?.focus({ preventScroll: true });
}

/** Capture scroll and disclosure state before repainting changes. */
function rememberDiffReading(view) {
  const host = $("#working-diff-panel");
  if (!host || host.hidden) return;
  view.diffTreeOpen ||= Object.create(null);
  host.querySelectorAll('[data-diff-directory]').forEach(item => { view.diffTreeOpen[item.dataset.diffDirectory] = item.open; });
  const tree = host.querySelector('.artifact-files');
  if (tree) view.diffTreeScroll = tree.scrollTop;
  const reader = host.querySelector('.source-diff-reader');
  if (reader && view.diffPreviewPath) view.diffScroll[view.diffPreviewPath] = { top: reader.scrollTop, left: reader.scrollLeft };
}

/** Show repository changes and the selected diff. */
function renderWorkingChanges(runId, entering = false) {
  if (state.currentView !== "workspace" || state.selectedRunId !== runId) return;
  const host = $("#working-diff-panel"), view = workspaceView(runId);
  if (!host || view.tab !== 'diff') return;
  syncWorkingRefresh(view);
  if (!entering && host.querySelector('.artifact-files')) rememberDiffReading(view);
  const treeScroll = view.diffTreeScroll || 0;
  const theme = session.presentationPreferences.directoryTheme || "vscode-light";
  host.dataset.directoryTheme = theme;
  const repositories = view.changes?.repositories || [];
  updateFilePanel(host, html`${view.changesError ? html`<p role="alert">${view.changesError}</p>` : ""}${repositories.filter(repo=>repo.error || repo.warning).map(repo=>html`<p role="${repo.error ? 'alert' : 'status'}">${repo.path
    || $t("工作目录")}：${$tm(repo.error || repo.warning)}</p>`)}<div class="artifact-layout"><div class="artifact-files source-control-files">${workingFileSources(view)}<section class="artifact-root">${workingChangesTree(
      view.changes,view,theme) || (!view.changes && !view.changesError ? skeleton($t("正在读取文件变更…")) : html`<div class="directory-empty" role="status">${view.changesError || repositories.some(repo=>repo.error)?$t("读取失败，请使用上方刷新重试。"):$t("暂无文件变更")}</div>`)}</section></div>${fileTreeDivider()}<div class="artifact-viewer document"><div class="artifact-viewer-head"><div
        class="working-file-identity"><strong>${view.selectedDiffPath || $t("修改内容")}</strong><small>${view.diffPreview?.submodule ? $t("HEAD → 当前子模块提交") : $t("{0} → 当前文件",
        [$tm(view.diffPreview?.baseLabel || "比较版本")])}</small></div><div class="diff-view-controls"><div role="group" aria-label="${$t("CHANGE 布局")}"><button class="diff-icon-button"
        data-diff-layout="unified" aria-pressed="${String(view.diffLayout !== 'split')}" aria-label="${$t("行内")}" title="${$t("行内")}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
        stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h8"/></svg></button><button
        class="diff-icon-button" data-diff-layout="split" aria-pressed="${String(view.diffLayout === 'split')}" aria-label="${$t("左右对比")}" title="${$t("左右对比")}"><svg viewBox="0 0 24 24" fill="none"
        stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path
        d="M12 4v16M6 9h3M15 9h3M6 14h3M15 14h3"/></svg></button></div><div role="group" aria-label="${$t("CHANGE 范围")}"><button class="diff-icon-button" data-diff-scope="changes" aria-pressed="${
        String(!view.diffFull)}" aria-label="${$t("仅差异")}" title="${$t("仅差异")}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"
        stroke-linejoin="round" aria-hidden="true"><path d="M4 7h6M7 4v6M4 17h6M14 7h6M14 17h6"/><path d="M14 12h6" opacity=".4"/></svg><span>${$t("仅差异")}</span></button><button
        class="diff-icon-button" data-diff-scope="full" aria-pressed="${String(Boolean(view.diffFull))}" aria-label="${$t("完整文件")}" title="${$t("完整文件")}"><svg viewBox="0 0 24 24" fill="none"
        stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path
        d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 12h8M8 16h8"/></svg><span>${$t("完整文件")}</span></button></div></div></div>${workingDiffMarkup(view.diffPreview,
        view.diffLayout)}</div></div>`);
  bindFileTreeDivider(host, view);
  host.querySelector(".artifact-files").scrollTop = treeScroll;
  host.querySelector('.source-diff-reader')?.scrollTo(view.diffScroll[view.selectedDiffPath] || { top: 0, left: 0 });
  view.diffPreviewPath = view.selectedDiffPath;
}

/** Refresh the change list for the current Run. */
async function loadWorkingChanges(runId) {
  const view = workspaceView(runId), request = ++view.changesRequest;
  view.changesLoading = true; view.changesError = null; renderWorkingChanges(runId);
  try {
    const data = await api(`/api/runs/${encodeURIComponent(runId)}/working-directory/changes`);
    if (request !== view.changesRequest) return;
    view.changes = data;view.changesAt=Date.now();
    if (view.selectedDiffPath && !data.repositories.some(repo => repo.changes.some(change => change.path === view.selectedDiffPath))) { ++view.diffRequest; view.selectedDiffPath = null; view.diffPreview = null; }
  } catch (error) { if (request === view.changesRequest) view.changesError = error.message; }
  finally { if (request === view.changesRequest) { view.changesLoading = false; renderWorkingChanges(runId); } }
  if (view.selectedDiffPath && request === view.changesRequest) await loadWorkingDiff(runId, view.selectedDiffPath);
}

/** Read the selected change and preserve newer selections. */
async function loadWorkingDiff(runId, path) {
  const view = workspaceView(runId), request = ++view.diffRequest;
  if (view.selectedDiffPath !== path || !view.diffPreview) {
    view.selectedDiffPath = path; view.diffPreview = { loading: true }; renderWorkingChanges(runId);
  }
  try {
    const data = await api(`/api/runs/${encodeURIComponent(runId)}/working-directory/diff?path=${encodeURIComponent(path)}${view.diffFull ? "&full=1" : ""}`);
    if (request === view.diffRequest) view.diffPreview = data;
  } catch (error) { if (request === view.diffRequest) view.diffPreview = { error: error.message }; }
  if (request === view.diffRequest) renderWorkingChanges(runId);
}

export { releaseMediaPreview, workingRefreshMarkup, showSnapshotMedia, rememberDirectoryReading, renderWorkingDirectory, loadWorkingDirectory, downloadWorkingFile, loadWorkingFile, rememberDiffReading,
  renderWorkingChanges, loadWorkingChanges, loadWorkingDiff };

export { refreshGitLabels, toggleWorkingChanges, loadMoreWorkingChanges };
