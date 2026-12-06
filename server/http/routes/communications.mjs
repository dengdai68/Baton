// Conversation membership, messages, deliveries, console and history endpoints.
import { diagnostic } from "../../diagnostics.mjs";
import { readJson, sendJson } from "../json.mjs";

/** Get communication console. */
function getCommunicationConsole({ app, response, params, searchParams }) {
  sendJson(
    response,
    200,
    app.store.getCommunicationConsole(params.chatId, {
      agentId: searchParams.get("agentId"),
      before: searchParams.get("before"),
      limit: Number(searchParams.get("limit") || 50)
    })
  );
  return true;
}

/** Get communication content. */
async function getCommunicationContent({ app, response, params }) {
  const reference = app.store.getCommunicationContentReference(params.chatId, params.contentId || params.traceId, {
    prompt: Boolean(params.traceId)
  });
  try {
    sendJson(response, 200, await app.runFiles.readConsoleContent(reference));
  } catch (error) {
    diagnostic("communication.console_content_failed", { error });
    sendJson(response, 409, { error: "执行内容不可读取或完整性校验失败；未恢复旧内容。" });
  }
  return true;
}

/** Mark communication read. */
async function markCommunicationRead({ app, request, response, params }) {
  sendJson(response, 200, { conversation: app.store.markCommunicationRead(params.chatId, (await readJson(request)).messageId) });
  return true;
}

/** List communications. */
function listCommunications({ app, response, searchParams }) {
  const { items, ...page } = app.store.listCommunications({ page: Number(searchParams.get("page") || 1) });
  sendJson(response, 200, { conversations: items, ...page });
}

/** Open communication. */
async function openCommunication({ app, request, response }) {
  sendJson(response, 200, { conversation: app.store.openCommunication(await readJson(request)) });
  return true;
}

// Both the conversation and delivery event pages share the original cursor defaults.
function pagination(searchParams) {
  return { before: searchParams.get("before"), limit: Number(searchParams.get("limit") || 100), since: searchParams.get("since") };
}

/** Get communication. */
function getCommunication({ app, response, params, searchParams }) {
  sendJson(response, 200, app.store.getCommunication(params.chatId, pagination(searchParams)));
  return true;
}

/** Update communication. */
async function updateCommunication({ app, request, response, params }) {
  sendJson(response, 200, { conversation: app.store.updateCommunication(params.chatId, await readJson(request)) });
  return true;
}

/** Delete communication. */
function deleteCommunication({ app, response, params }) {
  sendJson(response, 200, { conversation: app.store.deleteCommunication(params.chatId) });
  return true;
}

/** Retry delivery. */
function retryDelivery({ app, response, params }) {
  const { wakeCommunication } = app;
  app.store.retryCommunication(params.chatId, params.deliveryId);
  sendJson(response, 202, { ok: true });
  wakeCommunication(params.chatId);
  return true;
}

/** Cancel delivery. */
function cancelDelivery({ app, response, params }) {
  const { wakeCommunication } = app;
  app.store.cancelCommunication(params.chatId, params.deliveryId);
  sendJson(response, 200, { ok: true });
  wakeCommunication(params.chatId);
  return true;
}

/** Get delivery events. */
function getDeliveryEvents({ app, response, params, searchParams }) {
  sendJson(response, 200, app.store.getCommunicationEvents(params.chatId, params.deliveryId, pagination(searchParams)));
  return true;
}

/** Send communication. */
async function sendCommunication({ app, request, response, params }) {
  const { wakeCommunication } = app;
  const message = app.store.sendCommunication(params.chatId, await readJson(request));
  sendJson(response, 202, { message });
  wakeCommunication(params.chatId);
  return true;
}

export const communicationConsole = {
  routes: [
    { method: "GET", path: "/api/communications/:chatId/console", handler: getCommunicationConsole },
    { method: "GET", path: "/api/communications/:chatId/console-content/:contentId", handler: getCommunicationContent },
    { method: "GET", path: "/api/communications/:chatId/traces/:traceId/prompt", handler: getCommunicationContent },
    { method: "POST", path: "/api/communications/:chatId/read", handler: markCommunicationRead }
  ]
};

export const communicationRoutes = {
  routes: [
    { method: "GET", path: "/api/communications", handler: listCommunications },
    { method: "POST", path: "/api/communications", handler: openCommunication },
    { method: "GET", path: "/api/communications/:chatId", handler: getCommunication },
    { method: "PUT", path: "/api/communications/:chatId", handler: updateCommunication },
    { method: "DELETE", path: "/api/communications/:chatId", handler: deleteCommunication },
    { method: "POST", path: "/api/communications/:chatId/messages", handler: sendCommunication },
    { method: "POST", path: "/api/communications/:chatId/messages/:deliveryId/:operation(retry|cancel|events)", handler: sendCommunication },
    { method: "POST", path: "/api/communications/:chatId/deliveries/:deliveryId/retry", handler: retryDelivery },
    { method: "POST", path: "/api/communications/:chatId/deliveries/:deliveryId/cancel", handler: cancelDelivery },
    { method: "GET", path: "/api/communications/:chatId/:channel(messages|deliveries)/:deliveryId/events", handler: getDeliveryEvents }
  ]
};
