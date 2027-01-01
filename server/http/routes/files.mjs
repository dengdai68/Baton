// Stream attachments, working files and integrity-checked Run artifact snapshots.
import { markdownFlowcharts, renderFlowcharts } from "../markdown-flowcharts.mjs";
import { workingHtmlPreview } from "../html-preview.mjs";
import { communications } from "../../../client/contracts/communications.mjs";
import { object, operation, str } from "../../../client/contracts/schema.mjs";
import { tasks } from "../../../client/contracts/tasks.mjs";
import { attachmentThumbnail } from "../../attachment-thumbnails.mjs";
import { pipeline } from "node:stream/promises";
import { diagnostic } from "../../diagnostics.mjs";
import { join } from "node:path";
import { mediaTypeFor } from "../../run-files.mjs";
import { RequestBodyTooLargeError, sendJson } from "../json.mjs";
import { readArtifactSafely, artifactPresentation, attachmentImageType, rasterImageType, sendMedia } from "../media.mjs";

/** Upload attachment. */
async function uploadAttachment({ app, request, response, params, searchParams }) {
  const { workspaceRoot } = app;
  const taskAttachment = params.chatId === undefined;
  if (!/^application\/octet-stream(?:;|$)/i.test(request.headers["content-type"] || "")) throw new Error("附件上传需要 application/octet-stream");
  const key = params.runId ?? params.chatId ?? null;
  if (params.runId) app.store.assertRunAttachmentUpload(key);
  if (params.chatId) app.store.prepareCommunicationWorkspace(key, join(workspaceRoot, "communications"));
  let record;
  try {
    record = await app.runFiles[taskAttachment ? "writeRunAttachment" : "writeCommunicationAttachment"](
      key,
      searchParams.get("name"),
      request.iterator({ destroyOnReturn: false })
    );
  } catch (error) {
    if (error.code === "ATTACHMENT_TOO_LARGE") throw new RequestBodyTooLargeError(error.message);
    throw error;
  } finally {
    if (!request.readableEnded) request.resume();
  }
  try {
    sendJson(response, 201, { attachment: app.store[taskAttachment ? "registerRunAttachment" : "registerCommunicationAttachment"](key, record) });
  } catch (error) {
    await (key === null ? app.runFiles.discardTaskAttachment(record) : app.runFiles[taskAttachment ? "discardRunAttachment" : "discardCommunicationAttachment"](key, record)).catch((cleanup) =>
      diagnostic("communication.attachment_cleanup_failed", { error: cleanup })
    );
    throw error;
  }
  return true;
}

/** Download attachment. */
async function downloadAttachment({ app, request, response, params, query }) {
  const key = params.runId ?? params.taskId ?? params.chatId;
  const taskFile = !params.chatId && app.store.getTaskAttachment(params.taskId, params.attachmentId, params.runId);
  const scope = taskFile ? 'tasks' : params.runId ? 'runs' : 'communications';
  const record = taskFile || (params.runId ? app.store.getRunAttachment(key, params.attachmentId)
    : app.store.getCommunicationAttachment(key, params.attachmentId));
  const preview = query.preview === true,
    thumbnail = preview && query.thumbnail === true;
  const etag = '"' + record.sha256 + (thumbnail ? "-thumbnail-v1" : "") + '"';
  try {
    await app.runFiles.validateAttachment(scope, key, record);
  } catch (error) {
    diagnostic("communication.attachment_read_failed", { error });
    sendJson(response, 409, { error: "附件不可读取或完整性校验失败；请核对原文件。" });
    return true;
  }
  const headers = {
    "Cache-Control": "private, no-cache",
    ETag: etag,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox"
  };
  if (request.headers["if-none-match"] === etag) {
    response.writeHead(304, headers);
    response.end();
    return true;
  }
  if (request.method === "HEAD") {
    response.writeHead(200, { ...headers, "Content-Length": record.bytes });
    response.end();
    return true;
  }
  if (thumbnail) {
    try {
      const content = await attachmentThumbnail(record.sha256, () => app.runFiles.openAttachment(scope, key, record));
      response.writeHead(200, { ...headers, "Content-Type": "image/png", "Content-Length": content.length });
      response.end(content);
    } catch (error) {
      diagnostic("attachment.thumbnail_failed", { error });
      sendJson(response, 415, { error: "此图片无法生成缩略图，请打开或下载原文件。" });
    }
    return true;
  }
  let file;
  try {
    file = await app.runFiles.openAttachment(scope, key, record);
  } catch (error) {
    diagnostic("communication.attachment_read_failed", { error });
    sendJson(response, 409, { error: "附件不可读取或完整性校验失败；请核对原文件。" });
    return true;
  }
  const mediaType = preview ? attachmentImageType(file.head) : "application/octet-stream";
  if (!mediaType) {
    file.stream.destroy();
    sendJson(response, 415, { error: "此附件不是可预览的图片，请下载原文件。" });
    return true;
  }
  const filename = encodeURIComponent(record.name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  response.writeHead(200, {
    ...headers,
    "Content-Type": mediaType,
    "Content-Length": file.bytes,
    "Content-Disposition": preview ? "inline" : `attachment; filename="download"; filename*=UTF-8''${filename}`
  });
  try {
    await pipeline(file.stream, response);
  } catch (error) {
    if (!response.destroyed) response.destroy(error);
  }
  return true;
}

/** Get working changes. */
async function getWorkingChanges({ app, response, params, query }) {
  const task = { ...app.store.getRunTask(params.runId), runId: params.runId };
  sendJson(
    response,
    200,
    params.view === "changes"
      ? await app.runFiles.listWorkingChanges(task)
      : await app.runFiles.readWorkingDiff(task, query.path || "", { full: query.full === true })
  );
  return true;
}

// One visible folder per request so an unrelated slow checkout cannot block the tree.
async function getDirectoryGitInfo({ app, response, params, query }) {
  const task = app.store.getRunTask(params.runId);
  sendJson(response, 200, await app.runFiles.workingDirectoryGitInfo(task, query.path));
  return true;
}

/** List working directory. */
async function listWorkingDirectory({ app, response, params, query }) {
  const task = app.store.getRunTask(params.runId);
  sendJson(
    response,
    200,
    await app.runFiles.listWorkingDirectory(task, { path: query.path || "", offset: query.offset ?? 0 })
  );
}

/** Get working file. */
async function getWorkingFile({ app, request, response, params, query }) {
  let task = params.chatId ? { workspacePath: app.store.getCommunicationWorkspace(params.chatId) } : app.store.getRunTask(params.runId);
  if (!task.workspacePath) throw new Error("工作目录不存在");
  let path = query.path || "";
  if (params.runId && path.startsWith("/")) {
    const ref = await app.runFiles.traceOutputReference(params.runId, path);
    app.store.getRunTrace(params.runId, ref.traceId);
    task = { workspacePath: ref.workspacePath };
    path = ref.path;
  }
  if (query.media === true) {
    if (query.raw === true || query.download === true) throw new Error("媒体播放不能与其他读取模式同时使用");
    const media = await app.runFiles.openWorkingMedia(task, path);
    await sendMedia(request, response, media, query.maxBytes);
    return true;
  }
  const raw = query.raw === true;
  const download = query.download === true;
  const file = await app.runFiles.readWorkingFile(task, path, { raw, download });
  if (download) {
    const filename = encodeURIComponent(file.fileName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    response.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="download"; filename*=UTF-8''${filename}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox"
    });
    try {
      await pipeline(file.content, response);
    } catch (error) {
      diagnostic("http.working_file_download_failed", { runId: params.runId, error });
      response.destroy();
    }
  } else if (raw) {
    response.writeHead(200, {
      "Content-Type": file.mediaType,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox"
    });
    response.end(file.content);
  } else {
    const htmlPreview = file.mediaType === "text/html" && typeof file.content === "string"
      ? await workingHtmlPreview(file, (path, options) => app.runFiles.readWorkingFile(task, path, options)) : undefined;
    const flowcharts = /\.(md|markdown)$/i.test(file.path) && typeof file.content === "string" ? markdownFlowcharts(file.content) : undefined;
    sendJson(response, 200, { ...file, path: query.path, htmlPreview, flowcharts, ...(file.content == null ? {} : artifactPresentation({ name: file.path }, file.content)) });
  }
}

/** Get repository tree. */
async function getRepositoryTree({ app, response, params, searchParams }) {
  const task = app.store.getRunTask(params.runId);
  const repositoryPath = searchParams.get("path") || "";
  const assignedRepository =
    task.repositoryMode === "agent"
      ? task.repositorySources.some((source) => source.path === repositoryPath)
      : task.workflowSnapshot.nodes.some((node) => node.repositoryPath === repositoryPath);
  if (!assignedRepository) throw new Error("该仓库不属于当前 Task 工作流");
  sendJson(response, 200, await app.runFiles.listRepositoryTree(task.workspacePath, repositoryPath));
  return true;
}

/** Get artifact content. */
async function getArtifactContent({ app, response, params }) {
  const artifact = app.store.getRunArtifact(params.runId, params.artifactId);
  if (artifact?.contentPurgedAt) throw Error("内容已在存储清理中移除");
  if (!artifact) throw new Error("Artifact 不存在");
  if (!artifact.storagePath) throw new Error(artifact.unavailableReason || "该 Artifact 没有可读取的真实文件");
  const file = await readArtifactSafely(() => app.runFiles.readArtifact(artifact.storagePath, { expected: artifact }));
  if (file.audio || file.video) {
    sendJson(response, 200, { artifact, ...file, diff: null });
    return true;
  }
  const previous = app.store.getPreviousArtifactVersion(artifact.runId, artifact.id);
  const diff = previous ? await app.runFiles.artifactLineChanges(previous, artifact) : null;
  sendJson(response, 200, { artifact, ...file, ...artifactPresentation(artifact, file.content), diff });
  return true;
}

/** Get raw artifact. */
async function getRawArtifact({ app, request, response, params }) {
  const artifact = app.store.getRunArtifact(params.runId, params.artifactId);
  if (artifact?.contentPurgedAt) throw Error("内容已在存储清理中移除");
  if (!artifact?.storagePath) throw new Error("Artifact 不存在或不可读取");
  if (!artifact.deleted && /^(audio|video)\//.test(mediaTypeFor(artifact.name))) {
    const file = await readArtifactSafely(() => app.runFiles.openArtifactMedia(artifact.storagePath, { expected: artifact }));
    await sendMedia(request, response, file);
    return true;
  }
  if (!rasterImageType(artifact.mediaType)) throw new Error("raw 预览仅支持 PNG、JPEG、GIF 和 WebP 图片");
  const content = await readArtifactSafely(() => app.runFiles.readArtifactBytes(artifact.storagePath, { expected: artifact }));
  response.writeHead(200, {
    "Content-Type": artifact.mediaType || "application/octet-stream",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; sandbox"
  });
  response.end(content);
  return true;
}

const chartBlock = object({ language: str("Fence language"), code: str("Diagram source") }, ["language", "code"]);
const chartRequest = operation(object({ blocks: { type: "array", items: chartBlock } }, ["blocks"]));

function previewFlowcharts({ body, response }) {
  sendJson(response, 200, { flowcharts: renderFlowcharts(body.blocks) });
  return true;
}

export const attachmentRoutes = {
  routes: [
    { method: "POST", path: "/api/markdown/flowcharts", contract: chartRequest, handler: previewFlowcharts },
    { method: "GET", path: "/api/communications/:chatId/working-directory/content", contract: tasks.file, handler: getWorkingFile },
    { method: "POST", path: "/api/communications/:chatId/attachments", handler: uploadAttachment },
    { method: "POST", path: "/api/tasks/attachments", handler: uploadAttachment },
    { method: "GET", path: "/api/tasks/:taskId/attachments/:attachmentId", contract: tasks.attachment, handler: downloadAttachment },
    { method: "HEAD", path: "/api/tasks/:taskId/attachments/:attachmentId", contract: tasks.attachment, handler: downloadAttachment },
    { method: "POST", path: "/api/runs/:runId/attachments", handler: uploadAttachment },
    { method: "GET", path: "/api/communications/:chatId/attachments/:attachmentId", contract: communications.attachment, handler: downloadAttachment },
    { method: "HEAD", path: "/api/communications/:chatId/attachments/:attachmentId", contract: communications.attachment, handler: downloadAttachment },
    { method: "GET", path: "/api/runs/:runId/attachments/:attachmentId", contract: tasks.attachment, handler: downloadAttachment },
    { method: "HEAD", path: "/api/runs/:runId/attachments/:attachmentId", contract: tasks.attachment, handler: downloadAttachment }
  ]
};

// The legacy HEAD directory probe carries the media selector alongside directory pagination.
const directoryHead = { ...tasks.files, query: object({ ...tasks.files.query.properties, media: tasks.file.query.properties.media }) };

export const runFilesRoutes = {
  routes: [
    { method: "GET", path: "/api/runs/:runId/working-directory/git", contract: operation(undefined, object({path: tasks.files.query.properties.path}, ['path'])), handler: getDirectoryGitInfo },
    { method: "GET", path: "/api/runs/:runId/working-directory/changes", defaults: { view: "changes" }, contract: tasks.changes, handler: getWorkingChanges },
    { method: "GET", path: "/api/runs/:runId/working-directory/diff", defaults: { view: "diff" }, contract: tasks.diff, handler: getWorkingChanges },
    { method: "GET", path: "/api/runs/:runId/working-directory", contract: tasks.files, handler: listWorkingDirectory },
    { method: "HEAD", path: "/api/runs/:runId/working-directory", query: "media=1", contract: directoryHead, handler: listWorkingDirectory },
    { method: "GET", path: "/api/runs/:runId/working-directory/content", contract: tasks.file, handler: getWorkingFile },
    { method: "HEAD", path: "/api/runs/:runId/working-directory/content", query: "media=1", contract: tasks.file, handler: getWorkingFile },
    { method: "GET", path: "/api/runs/:runId/repository-tree", handler: getRepositoryTree },
    { method: "GET", path: "/api/runs/:runId/artifacts/:artifactId/content", contract: tasks.artifact, handler: getArtifactContent },
    { method: "GET", path: "/api/runs/:runId/artifacts/:artifactId/raw", contract: tasks.artifact, handler: getRawArtifact },
    { method: "HEAD", path: "/api/runs/:runId/artifacts/:artifactId/raw", contract: tasks.artifact, handler: getRawArtifact }
  ]
};
