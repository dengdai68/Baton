import { runtimeTraceMetadata } from "../../client/baton-trace.mjs";
import { copyState } from "../state-journal.mjs";

// Timestamp a Store record in ISO format.
export const now = () => new Date().toISOString();
let sequence = 0;

// Allocate a process-wide identifier in insertion order.
export const id = (prefix) => `${prefix}_${Date.now().toString(36)}_${(++sequence).toString(36)}`;

// Copy journal-backed values into detached domain records.
export const clone = copyState;

// Serialize records independently of their key order.
export const canonicalJson = (value) =>
  JSON.stringify(
    value,
    (key, item) =>
      item && typeof item === "object" && !Array.isArray(item)
        ? Object.fromEntries(Object.keys(item).sort().map((name) => [name, item[name]]))
        : item,
  );

// Project the public fields of current and historical console events.
export function consoleAuditProjection(event) {
  const legacyAudit = ["runtime.event", "trace.failed"].includes(event?.type) && event.data?.auditVersion !== 2;
  if (!legacyAudit) {
    const result = clone(event);
    if (result.type === "runtime.event") {
      const metadata = runtimeTraceMetadata(result, "event");
      if (metadata) result.data.batonTrace = metadata;
    }
    return result;
  }
  const traceId = typeof event.data?.traceId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(event.data.traceId)
    ? event.data.traceId
    : null;
  return {
    id: event.id,
    type: event.type,
    runId: event.runId,
    timestamp: event.timestamp,
    actor: clone(event.actor),
    message: event.type === "runtime.event"
      ? "历史运行记录已按当前审计边界隐藏原始内容。"
      : "历史 Trace 失败原因已按当前审计边界隐藏原始内容。",
    data: { auditVersion: 1, ...(traceId ? { traceId } : {}) },
  };
}

// Require a nonempty trimmed text field.
export const text = (value, name) => {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name}不能为空`);
  return value.trim();
};
export const humanMember = {
  id: "human_operator",
  type: "human",
  name: "本机用户",
  role: "需求方/最终业务决策人",
  capabilities: ["业务取舍", "外部事实", "最终决策"],
};
