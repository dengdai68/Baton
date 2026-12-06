// Read-only projections for retry and human acceptance.
import { $t, $tm } from "/client/i18n.mjs";

/** Select scheduled retries the operator can start immediately. */
function retryableDispatches(workspace = {}) {
  const run = workspace.run;
  if (!run || run.task?.archivedAt) return [];
  return (workspace.dispatches || []).filter((item) => item.status === "queued" && item.nextRetryAt && (["planning", "running", "review"].includes(run.status) || item.interactionOnly));
}
/** Resolve the available recovery action from failed traces and dispatches. */
function failedRunRecovery(workspace = {}) {
  const run = workspace.run;
  if (!run || run.status !== "failed" || run.task?.archivedAt) return null;
  if (run.failure?.phase === "workspace_baseline_missing") return null;
  const failedTraces = (workspace.traces || []).filter(trace => {
    if (trace.status !== "failed" || !["node", "instruction", "consultation"].includes(trace.type)) return false;
    const delivery = (workspace.dispatches || []).find(item => item.traceIds.includes(trace.id));
    if (run.failure?.dispatchId && delivery?.id !== run.failure.dispatchId) return false;
    return !delivery || (!delivery.interactionOnly && !delivery.escalatedAt && ["cancelled", "queued"].includes(delivery.status) && delivery.traceIds.at(-1) === trace.id);
  });
  const nodeIds = [...new Set(failedTraces.map(trace => trace.workflowNodeId))];
  return nodeIds.length ? { type: "node", nodeIds, failedTraces } : { type: "orchestration", nodeIds: [] };
}
/** Match a failed lane row to an executable recovery action. */
function laneRecovery(workspace, row, lastFailedId) {
  if (!['run_failed','trace_ended'].includes(row.kind) || workspace.traces?.some(trace=>trace.status==='running')) return null;
  const recovery=failedRunRecovery(workspace);
  if (row.kind==='trace_ended') return recovery?.failedTraces?.some(trace=>trace.id===row.traceId) ? 'node' : null;
  // Older failures in this Run must never trigger a recovery for its current failure.
  if (recovery?.type==='node' && recovery.nodeIds.length!==1) return null;
  return row.id === lastFailedId && Date.parse(row.timestamp)>=Date.parse(workspace.run.completedAt) ? recovery?.type : null;
}
/** Describe the recorded failure and any work still finishing. */
function failedRunMessage(workspace = {}) {
  const failure = workspace.run?.failure;
  if (failure?.message) { const active = (workspace.traces || []).filter(trace => trace.status === "running").length; return $tm(failure.message) + (active ? $t("\n另有 {0} 名员工正在收尾，结束后可重试。",
    [active]) : ""); }
  return failedRunRecovery(workspace)?.type === "node"
    ? $t("已有失败的业务调用；请选择需要由原员工继续的职责。")
    : $t("本轮没有完成；请查看保留的调用记录 与协作记录。");
}
/** Project the recorded review and frozen criteria for human confirmation. */
function acceptanceReview(workspace = {}, { history = false } = {}) {
  const run = workspace.run;
  if (!run || !(history ? ["awaiting_acceptance", "completed"].includes(run.status) : run.status === "awaiting_acceptance" && !run.task?.archivedAt)) return null;
  const review = run.deliveryReview && typeof run.deliveryReview === "object" && !Array.isArray(run.deliveryReview) ? run.deliveryReview : {};
  const findings = run.acceptanceRequest?.summary ? [run.acceptanceRequest.summary] : Array.isArray(review.findings)
    ? review.findings.filter((finding) => typeof finding === "string" && finding.trim()).map((finding) => finding.trim())
    : [];
  const criteria = Array.isArray(run.task?.acceptanceCriteria)
    ? run.task.acceptanceCriteria.filter((criterion) => typeof criterion === "string" && criterion.trim()).map((criterion) => criterion.trim())
    : [];
  const artifacts = workspace.artifacts || [];
  const reviewTrace = (workspace.traces || []).find((trace) => trace.id === (run.acceptanceRequest?.traceId || review.traceId)) || (workspace.traces || []).find((trace) =>
    trace.type === "delivery_review" && trace.status === "completed");
  return {
    verified: true,
    findings,
    criteria,
    artifactCount: run.artifactCount ?? artifacts.length,
    reviewTraceId: reviewTrace?.id || null,
  };
}

export { retryableDispatches, failedRunRecovery, laneRecovery, failedRunMessage, acceptanceReview };
