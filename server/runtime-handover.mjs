import { loadTemplates } from './prompt-templates/index.mjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { combineUsage } from './runtime/usage.mjs';

export function switchedProvider(session, runtime) {
  const from = session?.handover?.from?.provider;
  return Boolean(from && from !== runtime.provider);
}

// Leave headroom for system instructions, the current delivery and CLI argv.
// This is a byte budget for history, not a guess at an individual tokenizer.
const chunkBytes = 48 * 1024;
function* chunks(text) {
  const bytes = Buffer.from(text);
  for (let start = 0; start < bytes.length;) {
    let end = Math.min(start + chunkBytes, bytes.length);
    if (end < bytes.length) {
      const newline = bytes.subarray(start, end).lastIndexOf(10);
      if (newline >= 0) end = start + newline + 1;
      else while ((bytes[end] & 0xc0) === 0x80) end--;
    }
    yield bytes.toString('utf8', start, end);
    start = end;
  }
}

// A separate, short-lived call per chunk. Its session, progress and baseline
// must never be attached to the employee's actual delivery or receipts.
export async function prepareHandover(records, { runtime, runId, executionKey, canStart, onUsage, invoke }) {
  if (!records) return { onUsage };
  const text = records.map(record => JSON.stringify(record)).join('\n');
  if (Buffer.byteLength(text) <= chunkBytes) return { history: { text, count: records.length }, onUsage };

  const schema = {type:'object', properties:{summary:{type:'string'}}, required:['summary'], additionalProperties:false};
  const systemPrompt = loadTemplates()('historySummary');
  let summary = '', total;
  for (const chunk of chunks(text)) {
    if (!canStart()) throw new Error('交接已中止');
    const root = await mkdtemp(join(tmpdir(), 'baton-summary-'));
    try {
      const schemaPath = join(root, 'schema.json');
      await writeFile(schemaPath, JSON.stringify(schema), {mode:0o600});
      const previous = total;
      const result = await invoke({
        runtime: { ...runtime, skillPaths: [], pluginPaths: [], mcpConfigPaths: [], extensionManifest: [] },
        runId, executionKey, canStart, workspacePath: root, traceDirectory: root,
        schemaPath, outputSchema: schema, finalPath: join(root, 'result.json'),
        systemPrompt,
        prompt: JSON.stringify({ previousSummary: summary, nextRecords: chunk }),
        onEvent: async () => {},
        onUsage: usage => { total = combineUsage(previous, usage); return onUsage(total); },
      });
      let parsed;
      try { parsed = JSON.parse(result.finalText); } catch { /* Do not expose provider text. */ }
      if (typeof parsed?.summary !== 'string' || !parsed.summary.trim() || Buffer.byteLength(parsed.summary) > 16384)
        throw new Error('新运行时未返回有效的交接摘要，请重试');
      summary = parsed.summary;
    } finally { await rm(root, {recursive:true, force:true}); }
  }
  // Retain the exact recent decisions as well as the model's rolling summary.
  const recent = [];
  let remaining = 12 * 1024;
  for (let i = records.length - 1; i >= 0; --i) {
    const line = JSON.stringify(records[i]);
    remaining -= Buffer.byteLength(line) + 1;
    if (remaining < 0) break;
    recent.unshift(line);
  }
  return { history: { text: summary, recent: recent.join('\n'), original: text, count: records.length },
    onUsage: (usage, baseline) => onUsage(combineUsage(total, usage), baseline) };
}
