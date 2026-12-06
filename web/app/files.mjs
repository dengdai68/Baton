// Working directory, Git changes, downloads and native media previews.
import { $t, $tm } from "/client/i18n.mjs";
import { attachmentSize } from "../communication.js";
import { workingDirectoryIcon } from "/client/console-projections.mjs";
import { state, workspaceView, session } from "./state.mjs";
import { loadVendor, $, toast, esc } from "./components.mjs";
import { api } from "./api.mjs";

/** Render native controls for the working file or a frozen snapshot. */
function mediaPreviewMarkup(file, name, src, version, download = false) {
  const tag = file.audio ? 'audio' : 'video';
  const size = file.audio ? `<p class="field-hint">${esc(attachmentSize(file.bytes))}<span data-duration></span></p>` : '';
  const link = download ? `<a class="secondary-button small" href="${esc(src)}" download="${esc(name.split('/').at(-1))}">${$t("下载")}</a>` : '';
  return `<div class="working-${tag}-preview" data-media-preview data-path="${esc(name)}" data-version="${esc(version)}">
    <${tag} controls playsinline preload="metadata" aria-label="${esc(name)}" src="${esc(src)}"></${tag}>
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
  host.innerHTML = mediaPreviewMarkup(file, file.artifact.name, base + '/raw', file.artifact.id, true);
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
  view.directoryScroll.tree = host.querySelector(".artifact-files")?.scrollTop || 0;
  const reader = host.querySelector(".markdown-preview, .artifact-preview");
  if (reader && view.previewPath) view.directoryScroll[view.previewPath] = reader.scrollTop;
}

/** Select the directory or file icon for the active theme. */
function directoryNodeIcon(entry, theme) {
    if (theme === "classic") return entry.type === "directory" ? `<span class="file-icon" aria-hidden="true">▱</span>` : `<span class="file-icon" aria-hidden="true">▫</span>`;
    const icon = workingDirectoryIcon(entry.name, entry.type);
    return entry.type === "directory"
      ? `<img class="file-icon-svg directory-icon-closed" src="/icons/vscode/${icon.closed}.svg" alt="" aria-hidden="true" loading="lazy" />` +
        `<img class="file-icon-svg directory-icon-open" src="/icons/vscode/${icon.open}.svg" alt="" aria-hidden="true" loading="lazy" />`
      : `<img class="file-icon-svg" src="/icons/vscode/${icon.closed}.svg" alt="" aria-hidden="true" loading="lazy" />`;
}

// One explorer for both current files and CHANGE. Only selection, disclosure
// state and the optional change badge differ; hierarchy and icons stay shared.
function workingFileTree(entries = [], view, theme, changes = false) {
  const selected = changes ? view.selectedDiffPath : view.selectedPath;
  const open = (changes ? view.diffTreeOpen : view.directoryOpen) || {};
  const folderAttribute = changes ? "data-diff-directory" : "data-directory-path";
  const fileAttribute = changes ? "data-select-diff" : "data-select-working-file";
  const badge = entry => changes && entry.change ? `<span class="source-status-${esc(entry.change.status)}" aria-label="${esc({ A: $t("新增"), M: $t("修改"), D: $t("删除") }[entry.change.status]
    || $t("更改"))}">${esc(entry.change.status)}</span>` : "";
  return `<ul class="artifact-tree-list">${[...entries].sort((a, b) => Number(b.type === "directory") - Number(a.type === "directory") || a.name.localeCompare(b.name)).map(entry =>
    entry.type === "directory"
    ? `<li><details class="explorer-folder" ${folderAttribute}="${esc(entry.path)}" ${(changes ? open[entry.path] !== false : open[entry.path] === true) ? "open" : ""}>` +
      `<summary><span class="folder-chevron" aria-hidden="true">›` +
      `</span>${directoryNodeIcon(entry, theme)}${esc(entry.name)}${entry.change ? `<button class="text-action source-change-marker" data-select-diff="${esc(entry.path)}" aria-label="${$t(
        "查看 {0} 的仓库提交变化", [esc(entry.path)])}" title="${$t("查看仓库提交变化")}">${badge(entry)}</button>` : ""}` +
      `</summary>${changes || entry.children ? workingFileTree(entry.children, view, theme, changes) : directoryPageMarkup(entry.path,view,theme)}` +
      `</details></li>`
    : `<li><button class="artifact-tree-file ${selected === entry.path ? "selected" : ""}" ${fileAttribute}="${esc(entry.path)}" title="${esc(entry.path)}">` +
      `<strong>${directoryNodeIcon(entry, theme)}${esc(entry.name)}</strong>${badge(entry)}</button></li>`).join("")}</ul>`;
}

/** Render a directory page and its next-page action. */
function directoryPageMarkup(path,view,theme) {
  const page=path?view.directoryPages?.[path]:view.directory;
  const entries=page?.entries || [];
  return `${workingFileTree(entries,view,theme)}${page?.loading?`<span class="directory-loading" role="status" aria-label="${$t("正在读取目录")}"></span>`:page?.error
    ?`<button class="text-action" data-load-directory="${esc(path)}">${$t("重试")}</button>`:''}${page?.nextOffset!=null?`<button class="text-action" data-load-more-directory="${esc(
    path)}" ${page.loading?'disabled':''}>${$t("加载更多")}</button>`:''}`;
}

/** Render the refresh control for the selected file view. */
function workingRefreshMarkup(view) {
  const changes = view.tab === 'diff', busy = changes ? view.changesLoading : view.directoryLoading;
  return `<button type="button" class="diff-icon-button workspace-refresh" ${changes ? 'data-refresh-changes' : 'data-refresh-directory'} aria-label="${changes
    ? $t("刷新更改") : $t("刷新当前文件")}" title="${changes ? $t("刷新更改") : $t("刷新当前文件")}" ${busy ? 'disabled aria-busy="true"' : ''}>` +
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    `<path d="M20 7v5h-5M20 12a8 8 0 1 0-2.3 5.7M20 7l-2.3-2.3"/></svg></button>`;
}

/** Synchronize the refresh control with in-flight reads. */
function syncWorkingRefresh(runId) {
  if (state.selectedRunId !== runId) return;
  const view = workspaceView(runId), button = $('.file-source-switch .workspace-refresh');
  if (!button) return;
  const busy = view.tab === 'diff' ? view.changesLoading : view.directoryLoading;
  button.disabled = Boolean(busy);
  button.setAttribute('aria-busy', String(Boolean(busy)));
}

/** Render the current-directory and change-list tab controls. */
function workingFileSources(view) {
  return `<nav class="file-source-switch" aria-label="${$t("文件来源")}">` +
    `<button class="text-action" data-ws-tab="directory" aria-pressed="${view.tab === "directory"}">${$t("当前文件")}</button>` +
    `<button class="text-action" data-ws-tab="diff" aria-pressed="${view.tab === "diff"}">${$t("变更")}</button>${workingRefreshMarkup(view)}</nav>`;
}

/** Render the directory tree and selected file preview. */
function renderWorkingDirectory(runId) {
  if (state.currentView !== "workspace" || state.selectedRunId !== runId) return;
  const host = $("#working-directory-panel"), view = workspaceView(runId);
  if (!host || view.tab !== "directory") return;
  rememberDirectoryReading(view);
  syncWorkingRefresh(runId);
  const preview = view.filePreview;
  // The directory theme is a local display preference scoped strictly to this
  // panel: icons plus the selected file's content colors, nothing else.
  const theme = session.presentationPreferences.directoryTheme || "vscode-light";
  host.dataset.directoryTheme = theme;
  let content = `<div class="artifact-placeholder">${$t("选择文件查看内容")}</div>`;
  if (preview) {
    if (preview.error || preview.loading) content = preview.error ? `<div class="artifact-placeholder" role="alert">${esc(
      preview.error)}</div>` : `<div class="artifact-placeholder"><span class="directory-loading" role="status" aria-label="${$t("正在读取文件")}"></span></div>`;
    else if (preview.image) content = `<img class="artifact-image-preview" src="/api/runs/${encodeURIComponent(runId)}/working-directory/content?raw=1&path=${encodeURIComponent(
      view.selectedPath)}" alt="${esc(view.selectedPath)}" />`;
    else if (preview.video || preview.audio) {
      const src = `/api/runs/${encodeURIComponent(runId)}/working-directory/content?media=1&path=${encodeURIComponent(view.selectedPath)}`;
      content = mediaPreviewMarkup(preview, view.selectedPath, src, preview.modifiedAt);
    }
    else if (preview.content == null) content = `<div class="artifact-placeholder">${$t("二进制文件不支持文本预览")}</div>`;
    else if (/\.md$/i.test(view.selectedPath) && window.marked && window.DOMPurify) content = `<article class="markdown-preview">${window.DOMPurify.sanitize(window.marked.parse(
      preview.content))}</article>`;
    else content = `<pre class="artifact-preview code-preview hljs"><code>${preview.highlightedHtml || esc(preview.content)}</code></pre>`;
  }
  const existing = view.pendingMediaPreview || host.querySelector('[data-media-preview]');
  const reuse = existing && (preview?.audio || preview?.video) && existing.dataset.path === view.selectedPath &&
    existing.dataset.version === preview.modifiedAt && existing.querySelector('audio, video').hasAttribute('src');
  if (reuse) content = '<div data-restore-media></div>';
  else releaseMediaPreview(existing);
  host.innerHTML = `${view.directoryError ? `<p role="alert">${esc(view.directoryError)}</p>` : ""}${Object.entries(view.directoryPages || {}).filter(([,page])=>page.error).map(([path,
    page])=>`<p role="alert">${esc(path)}：${esc(page.error)}</p>`).join("")}
    <div class="artifact-layout"><div class="artifact-files">${workingFileSources(view)}` +
    `<section class="artifact-root">${directoryPageMarkup('',view,theme)}</section></div><div class="artifact-viewer document">` +
    `<div class="artifact-viewer-head"><div class="working-file-identity"><strong>${esc(view.selectedPath || $t("文件预览"))}</strong>` +
    `<small>${$t("当前工作文件 {0}", [preview?.modifiedAt ? "· " + esc(preview.modifiedAt) : ""])}</small></div><div class="directory-actions">` +
    `<button class="ghost-button icon-only" data-copy="${esc(view.selectedPath || '')}" ${!view.selectedPath ? "disabled" : ""} aria-label="${$t("复制路径")}" title="${$t("复制路径")}">` +
    `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"` +
    ` aria-hidden="true">` +
    `<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg>` +
    `</button><button class="secondary-button small" data-download-working-file ${!view.selectedPath || view.downloadingPath ? "disabled" : ""} ${view.downloadingPath ? 'aria-busy="true"' : ""}>` +
    `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"` +
    ` stroke-linejoin="round" aria-hidden="true">` +
    `<path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/></svg>${view.downloadingPath ? $t("下载中…") : $t("下载")}</button></div></div>${content}</div></div>`;
  host.querySelector(".artifact-files").scrollTop = view.directoryScroll.tree || 0;
  const reader = host.querySelector(".markdown-preview, .artifact-preview");
  if (reuse) host.querySelector('[data-restore-media]').replaceWith(existing);
  const media = host.querySelector('[data-media-preview]');
  if (media && !reuse) bindMediaPreview(media);
  if (reader) reader.scrollTop = view.directoryScroll[view.selectedPath] || 0;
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
  if(!path && !more){rememberDirectoryReading(view);++view.directoryRequest;view.directoryPages=Object.create(null);view.directory=null;}
  if(!path)view.directoryError=null;
  view.directoryPages ||= Object.create(null);
  const page=path?(view.directoryPages[path] ||= {entries:[]}):(view.directory ||= {entries:[]});
  if(page.loading)return;
  const request=view.directoryRequest;
  page.loading=true;page.error=null;if(!path)view.directoryLoading=true;renderWorkingDirectory(runId);
  try{
    const data=await api(`/api/runs/${encodeURIComponent(runId)}/working-directory?path=${encodeURIComponent(path)}&offset=${more?page.nextOffset || 0:0}`);
    if(request!==view.directoryRequest)return;
    page.entries=more?[...new Map([...page.entries,...data.entries].map(entry=>[entry.path,entry])).values()]:data.entries;page.nextOffset=data.nextOffset;
    for(const entry of page.entries)if(entry.type==='directory' && view.directoryOpen[entry.path] && !view.directoryPages[entry.path])void loadWorkingDirectory(runId,{path:entry.path});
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
    link = document.createElement("a"); link.href = url; link.download = path.split("/").at(-1);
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
  view.selectedPath = path; view.filePreview = { loading: true }; renderWorkingDirectory(runId);
  try { const [data] = await Promise.all([api(`/api/runs/${encodeURIComponent(runId)}/working-directory/content?path=${encodeURIComponent(path)}`), /\.md$/i.test(path)
    ? Promise.all([loadVendor("marked"), loadVendor("dompurify")]) : Promise.resolve()]); if (request === view.fileRequest) view.filePreview = data; }
  catch (error) { if (request === view.fileRequest) view.filePreview = { error: error.message }; }
  if (request === view.fileRequest) renderWorkingDirectory(runId);
}

/** Render the selected diff in unified or split layout. */
function workingDiffMarkup(preview, layout = "unified") {
  if (!preview) return `<div class="artifact-placeholder">${$t("选择文件查看修改内容")}</div>`;
  if (preview.loading || preview.error) return `<div class="artifact-placeholder"${preview.error ? ' role="alert"' : ''}>${esc(preview.error || $t("正在读取 CHANGE…"))}</div>`;
  if (preview.binary || preview.tooLarge) return `<div class="artifact-placeholder">${preview.binary ? $t("二进制文件已更改，暂不支持文本 CHANGE。") : $t("文件较大，请在本机 Git 中查看 CHANGE。")}</div>`;
  if (!preview.patch) return `<div class="artifact-placeholder">${$t("当前内容与比较版本一致，没有文本改动。")}</div>`;
  let oldLine = 0, newLine = 0, inHunk = false;
  const rows = [], deleted = [], added = [];
  const sideCell = (item, kind) => item ? `<td class="source-line-number source-diff-${kind}">${item.number}</td><td class="source-diff-${kind}"><code>${esc(
    item.text)}</code></td>` : '<td class="source-line-number"></td><td class="source-diff-empty"></td>';
  const flush = () => {
    for (let i = 0; i < Math.max(deleted.length, added.length); i++) rows.push(`<tr>${sideCell(deleted[i], 'del')}${sideCell(added[i], 'add')}</tr>`);
    deleted.length = 0; added.length = 0;
  };
  for (const line of preview.patch.split("\n")) {
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      flush(); inHunk = true; oldLine = Number(hunk[1]); newLine = Number(hunk[2]);
      rows.push(`<tr class="source-diff-hunk"><td colspan="${layout === 'split' ? 4 : 3}">${esc(line)}</td></tr>`); continue;
    }
    if ((!inHunk && /^(diff |index |--- |\+\+\+ |new file mode|deleted file mode)/.test(line)) || !line) continue;
    const kind = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith(' ') ? 'context' : 'note';
    const left = ['del','context'].includes(kind) ? oldLine++ : '';
    const right = ['add','context'].includes(kind) ? newLine++ : '';
    if (layout === 'split') {
      if (kind === 'del') { deleted.push({number:left,text:line.slice(1)}); continue; }
      if (kind === 'add') { added.push({number:right,text:line.slice(1)}); continue; }
      if (kind === 'note') { flush(); rows.push(`<tr class="source-diff-note"><td colspan="4">${esc(line)}</td></tr>`); continue; }
      flush(); rows.push(`<tr>${sideCell({number:left,text:line.slice(1)},'context')}${sideCell({number:right,text:line.slice(1)},'context')}</tr>`);
    } else rows.push(`<tr class="source-diff-${kind}"><td class="source-line-number">${left}</td><td class="source-line-number">${right}</td><td><code>${esc(line)}</code></td></tr>`);
  }
  flush();
  return `<div class="source-diff-reader" tabindex="0" aria-label="${$t("文件修改差异")}">` +
    `<table class="source-diff-table ${layout === 'split' ? 'source-diff-split' : ''}">${layout === 'split'
      ? `<colgroup><col class="diff-number-col"><col><col class="diff-number-col"><col></colgroup><thead><tr><th colspan="2">${$t("修改前")}</th>` +
    `<th colspan="2">${$t("当前文件")}</th></tr></thead>` : ''}` +
    `<tbody>${rows.join('')}</tbody></table></div>`;
}

/** Build an explorer hierarchy from repository change paths. */
function workingChangesTree(repo, view, theme) {
    const root = { path: '', children: new Map() };
    for (const change of repo.changes) {
      const parts = change.path.split("/");
      let node = root;
      for (const [index, name] of parts.entries()) {
        const path = node.path ? node.path + "/" + name : name;
        if (!node.children.has(name)) node.children.set(name, { name, path, type: index === parts.length - 1 && !change.submodule ? "file" : "directory", children: new Map() });
        node = node.children.get(name);
      }
      node.change = change;
    }
    const entries = node => ({ ...node, children: [...node.children.values()].map(entries) });
    return workingFileTree([...root.children.values()].map(entries), view, theme, true);
}

/** Capture scroll and disclosure state before repainting changes. */
function rememberDiffReading(view) {
  const host = $("#working-diff-panel");
  if (!host || host.hidden) return;
  view.diffTreeOpen ||= Object.create(null);
  host.querySelectorAll('[data-diff-directory]').forEach(item => { view.diffTreeOpen[item.dataset.diffDirectory] = item.open; });
  view.diffTreeScroll = host.querySelector('.artifact-files')?.scrollTop || 0;
}

/** Show repository changes and the selected diff. */
function renderWorkingChanges(runId) {
  if (state.selectedRunId !== runId) return;
  const host = $("#working-diff-panel"), view = workspaceView(runId);
  if (!host) return;
  if (host.querySelector('.artifact-files')) rememberDiffReading(view);
  const treeScroll = view.diffTreeScroll || 0;
  const theme = session.presentationPreferences.directoryTheme || "vscode-light";
  host.dataset.directoryTheme = theme;
  const rawRepositories = view.changes?.repositories || [];
  const repositories = rawRepositories;
  syncWorkingRefresh(runId);
  host.innerHTML = `${view.changesError ? `<p role="alert">${esc(view.changesError)}</p>` : ""}${repositories.filter(repo=>repo.error).map(repo=>`<p role="alert">${esc(repo.path
    || $t("工作目录"))}：${esc(repo.error)}</p>`).join("")}` +
    `<div class="artifact-layout"><div class="artifact-files source-control-files">${workingFileSources(view)}` +
    `<section class="artifact-root">${workingChangesTree({changes:repositories.flatMap(repo=>repo.changes)},view,theme) || `<div class="directory-empty" role="status">${view.changesLoading
      ?$t("正在读取文件变更…"):view.changesError?$t("读取失败，请使用上方刷新重试。"):$t("暂无文件变更")}</div>`}` +
    `</section></div><div class="artifact-viewer document"><div class="artifact-viewer-head"><div class="working-file-identity">` +
    `<strong>${esc(view.selectedDiffPath || $t("修改内容"))}</strong>` +
    `<small>${view.diffPreview?.submodule ? $t("HEAD → 当前子模块提交") : $t("{0} → 当前文件", [esc(view.diffPreview?.baseLabel || $t("比较版本"))])}</small>` +
    `</div><div class="diff-view-controls"><div role="group" aria-label="${$t("CHANGE 布局")}">` +
    `<button class="diff-icon-button" data-diff-layout="unified" aria-pressed="${view.diffLayout !== 'split'}" aria-label="${$t("行内")}" title="${$t("行内")}">` +
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"` +
    ` aria-hidden="true">` +
    `<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h8"/></svg></button>` +
    `<button class="diff-icon-button" data-diff-layout="split" aria-pressed="${view.diffLayout === 'split'}" aria-label="${$t("左右对比")}" title="${$t("左右对比")}">` +
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"` +
    ` aria-hidden="true">` +
    `<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16M6 9h3M15 9h3M6 14h3M15 14h3"/></svg></button></div>` +
    `<div role="group" aria-label="${$t("CHANGE 范围")}">` +
    `<button class="diff-icon-button" data-diff-scope="changes" aria-pressed="${!view.diffFull}" aria-label="${$t("仅差异")}" title="${$t("仅差异")}">` +
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"` +
    ` aria-hidden="true">` +
    `<path d="M4 7h6M7 4v6M4 17h6M14 7h6M14 17h6"/><path d="M14 12h6" opacity=".4"/></svg><span>${$t("仅差异")}</span></button>` +
    `<button class="diff-icon-button" data-diff-scope="full" aria-pressed="${Boolean(view.diffFull)}" aria-label="${$t("完整文件")}" title="${$t("完整文件")}">` +
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"` +
    ` aria-hidden="true">` +
    `<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 12h8M8 16h8"/></svg><span>${$t("完整文件")}</span></button></div>` +
    `</div></div>${workingDiffMarkup(view.diffPreview, view.diffLayout)}</div></div>`;
  host.querySelector(".artifact-files").scrollTop = treeScroll;
}

/** Refresh the change list for the current Run. */
async function loadWorkingChanges(runId) {
  const view = workspaceView(runId), request = ++view.changesRequest;
  view.changesLoading = true; view.changesError = null; renderWorkingChanges(runId);
  try {
    const data = await api(`/api/runs/${encodeURIComponent(runId)}/working-directory/changes`);
    if (request !== view.changesRequest) return;
    view.changes = data;
    const paths = data.repositories.flatMap(repo => repo.changes.map(change => change.path));
    if (view.selectedDiffPath && !paths.includes(view.selectedDiffPath)) { ++view.diffRequest; view.selectedDiffPath = null; view.diffPreview = null; }
  } catch (error) { if (request === view.changesRequest) view.changesError = error.message; }
  finally { if (request === view.changesRequest) { view.changesLoading = false; renderWorkingChanges(runId); } }
  if (view.selectedDiffPath && request === view.changesRequest) await loadWorkingDiff(runId, view.selectedDiffPath);
}

/** Read the selected change and preserve newer selections. */
async function loadWorkingDiff(runId, path) {
  const view = workspaceView(runId), request = ++view.diffRequest;
  view.selectedDiffPath = path; view.diffPreview = { loading: true }; renderWorkingChanges(runId);
  try {
    const data = await api(`/api/runs/${encodeURIComponent(runId)}/working-directory/diff?path=${encodeURIComponent(path)}${view.diffFull ? "&full=1" : ""}`);
    if (request === view.diffRequest) view.diffPreview = data;
  } catch (error) { if (request === view.diffRequest) view.diffPreview = { error: error.message }; }
  if (request === view.diffRequest) renderWorkingChanges(runId);
}

export { releaseMediaPreview, showSnapshotMedia, rememberDirectoryReading, renderWorkingDirectory, loadWorkingDirectory, downloadWorkingFile, loadWorkingFile, rememberDiffReading,
  renderWorkingChanges, loadWorkingChanges, loadWorkingDiff };
