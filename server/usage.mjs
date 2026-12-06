import { usage } from '../client/contracts/usage.mjs';
import {missingUsageBaseline,usageTokens} from '../client/usage.mjs';
import {tokenFields} from './runtime/usage.mjs';

const { by: {enum: dimensions}, period: {enum: periods}, from } = usage.query.properties;
const isoPattern = new RegExp(from.pattern);

// Normalize ISO bounds before comparing the canonical UTC timestamps stored by Baton.
function iso(value) {
  if (value === undefined) return null;
  const ms = Date.parse(value), date = String(value).slice(0, 10);
  if (!isoPattern.test(value) || !Number.isFinite(ms) || new Date(date+'T00:00:00Z').toISOString().slice(0,10) !== date) {
    throw Error('时间范围需要有效的 ISO 日期或带时区的时间');
  }
  return new Date(ms).toISOString();
}

// Resolve calendar presets using the service's local midnight, including DST changes.
export function usageRange({from,to,period},now = new Date()) {
  if (period !== undefined) {
    if (!periods.includes(period) || from !== undefined || to !== undefined) throw Error('时间预设与自定义范围不能混用');
    const start = new Date(now), end = new Date(now);
    end.setHours(24,0,0,0);
    start.setHours(0,0,0,0);
    start.setDate(start.getDate()-({today:0,'7d':6,'30d':29}[period]));
    return {from:start.toISOString(),to:end.toISOString()};
  }
  from = iso(from); to = iso(to);
  if (from && to && from >= to) throw Error('开始时间必须早于结束时间');
  return {from,to};
}

// Start with missing quantities; a reported zero is distinguishable from an empty result.
function bucket() {
  return {calls:0, recordedCalls:0, ...Object.fromEntries(tokenFields.map(k => [k,null])), totalTokens:null,costUsd:null,costCoverage:{reported:0,total:0}};
}

// Add one invocation to one group, preserving partial cost coverage.
function add(bucket,u) {
  bucket.calls++;
  bucket.costCoverage.total++;
  if (!u) return;
  bucket.recordedCalls++;
  for (const key of tokenFields) if (Number.isFinite(u[key])) bucket[key] = (bucket[key] ?? 0) + u[key];
  const tokens = usageTokens(u);
  if (tokens !== null) bucket.totalTokens = (bucket.totalTokens ?? 0) + tokens;
  if (u.costSource === 'provider' && Number.isFinite(u.costUsd)) {
    bucket.costUsd = (bucket.costUsd ?? 0) + u.costUsd;
    bucket.costCoverage.reported++;
  }
}

// Read one fact per Trace or delivery attempt. Only model groups use model-specific counters.
export function usageReport(persistence,scope,query) {
  const range = usageRange(query);
  const by = query.by === undefined ? (scope.automationId ? ['round'] : ['agent','model']) : [query.by];
  if (by.some(k => !dimensions.includes(k))) throw Error('不支持的用量分组');
  const totals = bucket(), groups = Object.fromEntries(by.map(k => [k,new Map()]));
  const group = (dimension,key,label,u,provider) => {
    const map = groups[dimension];
    const identity = JSON.stringify([provider,key]);
    if (!map.has(identity)) map.set(identity,{key,label,...(dimension === 'model' ? {provider} : {}),...bucket()});
    add(map.get(identity),u);
  };
  for (const row of persistence.usageCalls(scope,range)) {
    const receipt = row.usage && JSON.parse(row.usage), provider = receipt?.provider ?? row.provider;
    const u = missingUsageBaseline(receipt,row.sessionMode) ? null : receipt;
    add(totals,u);
    if (groups.agent) group('agent',row.agentId,row.agentName || row.agentId,u);
    if (groups.task && row.taskId) group('task',row.taskId,row.title,u);
    if (groups.round && row.roundId) group('round',row.roundId,row.title,u);
    if (groups.provider) group('provider',provider,provider,u);
    if (groups.model) {
      if (u?.modelUsage && Object.keys(u.modelUsage).length) {
        for (const detail of Object.values(u.modelUsage)) group('model',detail.model,detail.model,detail,provider);
      } else {
        const model = receipt?.model ?? row.model;
        group('model',model,model,u,provider);
      }
    }
  }
  const ranking = rows => [...rows.values()].sort((a,b) => (b.totalTokens ?? -1)-(a.totalTokens ?? -1) || String(a.key).localeCompare(String(b.key)));
  return {range,totals,groups:Object.fromEntries(by.map(k => [k,ranking(groups[k])]))};
}
