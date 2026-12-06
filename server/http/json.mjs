// Bounded JSON request bodies and shared HTTP responses.

/** Send an uncached JSON response. */
export function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(payload));
}

// Export the production limit so the boundary test can construct its oversized body.
export const maxJsonBodyBytes = 1024 * 1024;
export class RequestBodyTooLargeError extends Error {
  constructor(message = "请求体超过 1 MiB 上限") {
    super(message);
    this.status = 413;
  }
}

/** Read one size-limited JSON value from the request stream. */
export async function readJson(request, limit = maxJsonBodyBytes) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) {
      request.resume();
      throw new RequestBodyTooLargeError();
    }
    chunks.push(chunk);
  }
  if (!bytes) return {};
  const body = Buffer.concat(chunks, bytes).toString("utf8");
  try {
    return JSON.parse(body);
  } catch {
    throw new Error("请求体不是有效 JSON");
  }
}
