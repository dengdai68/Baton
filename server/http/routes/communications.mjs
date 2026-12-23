// Conversation membership, messages, deliveries, console and history endpoints.
import { communications } from "../../../client/contracts/communications.mjs";
import { diagnostic } from "../../diagnostics.mjs";
import { terminateExecution } from "../../runtime/registry.mjs";
import { sendJson } from "../json.mjs";

/** Get communication console. */
function getCommunicationConsole({ app, response, params, query }) {
  sendJson(
    response,
    200,
    app.store.getCommunicationConsole(params.chatId, {
      agentId: query.agentId,
      before: query.before,
      limit: query.limit ?? 50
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
function markCommunicationRead({ app, body, response, params }) {
  sendJson(response, 200, { conversation: app.store.markCommunicationRead(params.chatId, body.messageId) });
  return true;
}

/** List communications. */
function listCommunications({ app, response, query }) {
  const { items, ...page } = app.store.listCommunications({ page: query.page ?? 1 });
  sendJson(response, 200, { conversations: items, ...page });
}

/** Open communication. */
function openCommunication({ app, body, response }) {
  sendJson(response, 200, { conversation: app.store.openCommunication(body) });
  return true;
}

/** Get communication. */
function getCommunication({ app, response, params, query }) {
  sendJson(response, 200, app.store.getCommunication(params.chatId, { limit: 100, ...query }));
  return true;
}

/** Update communication. */
function updateCommunication({ app, body, response, params }) {
  sendJson(response, 200, { conversation: app.store.updateCommunication(params.chatId, body) });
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
function getDeliveryEvents({ app, response, params, query }) {
  sendJson(response, 200, app.store.getCommunicationEvents(params.chatId, params.deliveryId, { limit: 100, ...query }));
  return true;
}

/** Send communication. */
function sendCommunication({ app, body, response, params }) {
  const { wakeCommunication } = app;
  const message = app.store.sendCommunication(params.chatId, body);
  sendJson(response, 202, { message });
  wakeCommunication(params.chatId);
  return true;
}

export const communicationConsole = {
  routes: [
    { method: "POST", path: "/api/communications/:chatId/stop-discussion", contract: communications["stop-discussion"], handler: ({app,body,params,response}) => {
      const { rootMessageId, traces } = app.store.stopDiscussion(params.chatId, body.messageId);
      for (const traceId of traces) {
        terminateExecution(`communication:${traceId}:admission`, '讨论已结束');
        terminateExecution(`communication:${traceId}`, '讨论已结束');
      }
      app.wakeCommunication(params.chatId);
      sendJson(response, 200, { rootMessageId, stopped: true });
    } },
    { method: "POST", path: "/api/communications/:chatId/stop-execution", contract: communications["stop-execution"], handler: ({app,body,params,response}) => {
      const result = app.store.stopCommunicationExecution(params.chatId,body.traceId);
      if (result.stopped) {
        const key = `communication:${body.traceId}`;
        terminateExecution(key + ":admission","手动终止");
        terminateExecution(key,"手动终止");
      }
      sendJson(response,200,result);
      return true;
    } },
    { method: "GET", path: "/api/communications/:chatId/console", contract: communications.console, handler: getCommunicationConsole },
    { method: "GET", path: "/api/communications/:chatId/console-content/:contentId", contract: communications["console-content"], handler: getCommunicationContent },
    { method: "GET", path: "/api/communications/:chatId/traces/:traceId/prompt", contract: communications["console-content"], handler: getCommunicationContent },
    { method: "POST", path: "/api/communications/:chatId/read", contract: communications.read, handler: markCommunicationRead }
  ]
};

export const communicationRoutes = {
  routes: [
    { method: "GET", path: "/api/communications", contract: communications.list, handler: listCommunications },
    { method: "POST", path: "/api/communications", contract: communications.create, handler: openCommunication },
    { method: "GET", path: "/api/communications/:chatId", contract: communications.get, handler: getCommunication },
    { method: "PUT", path: "/api/communications/:chatId", contract: communications.update, handler: updateCommunication },
    { method: "DELETE", path: "/api/communications/:chatId", contract: communications.delete, handler: deleteCommunication },
    { method: "POST", path: "/api/communications/:chatId/messages", contract: communications.message, handler: sendCommunication },
    { method: "POST", path: "/api/communications/:chatId/messages/:deliveryId/:operation(retry|cancel|events)", contract: communications.message, handler: sendCommunication },
    { method: "POST", path: "/api/communications/:chatId/deliveries/:deliveryId/retry", contract: communications.retry, handler: retryDelivery },
    { method: "POST", path: "/api/communications/:chatId/deliveries/:deliveryId/cancel", handler: cancelDelivery },
    { method: "GET", path: "/api/communications/:chatId/:channel(messages|deliveries)/:deliveryId/events", contract: communications.get, handler: getDeliveryEvents }
  ]
};
