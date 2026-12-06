import { clone, now } from "./shared.mjs";
import { createHash } from "node:crypto";

// Scope workspace requests and manage resource access and automation attention.
export function workspaceAccessCommands({ journal, save, state, taskReadModel }) {
  return {
    workspaceRequest(user, key, scope, input, command) {
      if (key === undefined) return { value: command(), replayed: false };
      if (typeof key !== "string" || !/^[a-zA-Z0-9_-]{8,100}$/.test(key)) throw Error("无效的请求标识");
      const id = "evt_workspace_" + createHash("sha256").update(user.id + "\n" + key).digest("hex");
      const fingerprint = createHash("sha256").update(JSON.stringify([scope, input])).digest("hex");
      const previous = journal.get("events", id);
      if (previous) {
        if (previous.data.fingerprint !== fingerprint) throw Error("请求标识已用于另一项操作");
        return { value: clone(previous.data.receipt), replayed: true };
      }
      return this.transaction(() => {
        const value = command();
        state.events.push({
          id,
          type: "workspace.command",
          runId: null,
          actor: { type: "human", id: user.id, name: user.name },
          timestamp: now(),
          message: scope,
          data: { fingerprint, receipt: clone(value) },
        });
        return { value, replayed: false };
      });
    },

    updateWorkspaceAccess(kind, id, access) {
      const collection = { task: "tasks", automation: "automations", chat: "communicationConversations" }[kind];
      const item = collection && journal.get(collection, id);
      if (!item) throw Error("资源不存在");
      item.access = clone(access);
      save();
    },

    workspaceAutomationAttention() {
      return state.tasks.filter((t) =>
        t.automationId && !t.archivedAt && ["failed", "paused", "blocked", "awaiting_human"].includes(t.status)
      ).map(taskReadModel);
    },

    workspaceAutomations() {
      return state.automations.map((item) => this.getAutomation(item.id));
    },
  };
}
