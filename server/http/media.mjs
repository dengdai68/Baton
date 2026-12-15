// Integrity-bound artifact presentation, image detection and single-range media streaming.
import { pipeline } from "node:stream/promises";
import { diagnostic } from "../diagnostics.mjs";
import { extname } from "node:path";
import hljs from "highlight.js";
import { sendJson } from "./json.mjs";

const languageFor = (name = "") =>
  ({
    js: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    ts: "typescript",
    tsx: "typescript",
    jsx: "javascript",
    json: "json",
    yml: "yaml",
    yaml: "yaml",
    toml: "ini",
    sql: "sql",
    py: "python",
    java: "java",
    go: "go",
    rs: "rust",
    sh: "bash",
    css: "css",
    html: "xml",
    htm: "xml",
    xml: "xml",
    md: "markdown",
    mdx: "markdown",
    diff: "diff",
    patch: "diff"
  })[extname(name).slice(1).toLowerCase()] || null;
export const rasterImageType = (mediaType = "") => /^image\/(png|jpeg|gif|webp)$/.test(mediaType);
/** Identify supported image formats by their leading bytes. */
export function attachmentImageType(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (/^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))) return "image/gif";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (bytes.toString("ascii", 0, 2) === "BM") return "image/bmp";
  if (bytes.toString("ascii", 4, 8) === "ftyp" && /^(avif|avis)$/.test(bytes.toString("ascii", 8, 12))) return "image/avif";
  return null;
}
/** Highlight recognized text file formats. */
export function artifactPresentation(artifact, content) {
  const language = languageFor(artifact.name);
  // Large HTML keeps its full source, but avoids a third, expanded highlighted copy.
  const highlight = language && !(/\.html?$/i.test(artifact.name) && Buffer.byteLength(content) > 512 * 1024);
  return { language, highlightedHtml: highlight ? hljs.highlight(content, { language, ignoreIllegals: true }).value : null };
}
// Export this translator for direct regression checks on allowed error text and path redaction.
/** Retain actionable integrity errors and hide internal file paths. */
export function artifactReadError(error) {
  const message = error instanceof Error ? error.message : "";
  if (/^(音频|视频)容器文件头无法识别/.test(message)) return error;
  if (
    message === "产物路径不合法" ||
    message === "Artifact 必须是常规文件" ||
    message === "Artifact 快照完整性无法验证" ||
    message === "Artifact 快照完整性校验失败" ||
    /^产物大于 \d+ 字节，请在本地文件系统中查看$/.test(message)
  )
    return error;
  return new Error("Artifact 文件不可读取或已不存在");
}
/** Translate file read failures at the HTTP boundary. */
export async function readArtifactSafely(read) {
  try {
    return await read();
  } catch (error) {
    throw artifactReadError(error);
  }
}

/** Send a full media file or one byte range, releasing the descriptor on every exit. */
export async function sendMedia(request, response, file, maxBytes = null) {
  const headers = {
    "Content-Type": file.mediaType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox"
  };
  try {
    // A working file can grow between mobile metadata lookup and automatic download.
    if (maxBytes !== null && file.bytes > maxBytes) return sendJson(response, 413, { error: "文件超过媒体下载上限" });
    let start = 0,
      end = file.bytes - 1,
      status = 200;
    if (request.headers.range !== undefined) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
      const a = match?.[1] ? Number(match[1]) : null,
        b = match?.[2] ? Number(match[2]) : null;
      if (match && a === null && Number.isSafeInteger(b) && b > 0) start = Math.max(0, file.bytes - b);
      else if (match && Number.isSafeInteger(a) && (b === null || (Number.isSafeInteger(b) && b >= a))) {
        start = a;
        if (b !== null) end = Math.min(end, b);
      } else start = file.bytes;
      if (start > end) {
        response.writeHead(416, { ...headers, "Content-Range": `bytes */${file.bytes}`, "Content-Length": 0 });
        response.end();
        return;
      }
      status = 206;
      headers["Content-Range"] = `bytes ${start}-${end}/${file.bytes}`;
    }
    response.writeHead(status, { ...headers, "Content-Length": end - start + 1 });
    if (request.method === "HEAD") response.end();
    else await pipeline(file.stream(start, end), response);
  } catch (error) {
    if (!request.destroyed) diagnostic("http.media_stream_failed", { error });
    response.destroy();
  } finally {
    await file.handle.close();
  }
}
