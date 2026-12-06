// Authenticated Run and workspace server-sent event streams.

/** Stream events. */
function streamEvents({ app, request, response, params, searchParams, context }) {
  const { eventStreams } = app;
  const workspaceStream = params.runId === undefined;
  const runId = params.runId || searchParams.get("runId");
  if (runId) app.store.getRun(runId);
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no"
  });
  eventStreams.add(response);
  response.write(`event: ready\ndata: ${JSON.stringify({ runId })}\n\n`);
  // A slow reader reconnects and reads persisted pages; never accumulate an
  // unbounded per-client queue in the control-plane process.
  let congested = false;
  const write = (chunk) => {
    if (response.writableEnded || response.destroyed) return;
    if (congested || response.writableLength + Buffer.byteLength(chunk) > 256 * 1024) {
      response.destroy();
      return;
    }
    congested = !response.write(chunk);
  };
  response.on("drain", () => {
    congested = false;
  });
  const sessionValid = context.sessionValid || (() => Boolean(app.auth.session(request)));
  const authorized = () => {
    if (response.writableEnded) return false;
    if (sessionValid()) return true;
    response.write("event: auth-expired\ndata: {}\n\n");
    response.end();
    return false;
  };
  const pending = new Set();
  let flush;
  const unsubscribeChanges =
    workspaceStream &&
    app.store.subscribeWorkspaceChanges((topics) => {
      for (const topic of topics) pending.add(topic);
      flush ??= setTimeout(() => {
        flush = null;
        if (authorized()) write(`event: workspace-change\ndata: ${JSON.stringify([...pending])}\n\n`);
        pending.clear();
      }, 350);
    });
  const unsubscribeAttention = workspaceStream && context.device?.scope === "mobile" &&
    app.notifications().subscribeMobile(notice => {
      if (authorized()) write(`event: attention\ndata: ${JSON.stringify(notice)}\n\n`);
    });
  const unsubscribe =
    runId &&
    app.store.subscribe((event) => {
      if (event.runId === runId && authorized()) write(`event: run-event\ndata: ${JSON.stringify(event)}\n\n`);
    });
  const heartbeat = setInterval(() => {
    if (authorized()) write(": heartbeat\n\n");
  }, 15000);
  request.on("close", () => {
    eventStreams.delete(response);
    clearInterval(heartbeat);
    clearTimeout(flush);
    if (unsubscribeAttention) unsubscribeAttention();
    if (unsubscribeChanges) unsubscribeChanges();
    if (unsubscribe) unsubscribe();
  });
  return true;
}

export const eventRoutes = {
  routes: [
    { method: "GET", path: "/api/runs/:runId/events", handler: streamEvents },
    { method: "GET", path: "/api/workspace/events", handler: streamEvents }
  ]
};
