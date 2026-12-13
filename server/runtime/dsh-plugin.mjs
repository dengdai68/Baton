// Materialized into a private invocation directory for the external DeepSeek Harness Node
// process; never imported into the HTTP service or renderer.
import http from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readFile, realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import { mountExtensions } from './dsh-extensions.mjs';

export const name = 'baton-dsh';
export const inject = ['systemPrompt', 'loader', 'llm', 'tools', 'subagents'];

function checkResponse(socketPath, text, signal) {
  return new Promise((resolve, reject) => {
    const request = http.request({ socketPath, path: '/validate', method: 'POST', signal }, response => {
      let body = '';
      response.setEncoding('utf8').on('data', part => { body += part; });
      response.on('error', reject);
      response.on('end', () => {
        try {
          if (response.statusCode !== 200) throw new Error('结构化结果校验服务不可用');
          const { error } = JSON.parse(body);
          if (error !== null && typeof error !== 'string') throw new Error('结构化结果校验服务响应无效');
          resolve(error);
        } catch (error) { reject(error); }
      });
    });
    request.on('error', reject);
    request.end(text);
  });
}

export function mountResponseGuard(ctx, { sessionId, outputSchema }, { validate, createUserMessage, notify }) {
  let turn, text = '', attempts = 0, lastStep, lastAllowedStep, releaseTools, interrupted = false;
  const release = () => {
    releaseTools?.();
    releaseTools = undefined;
    attempts = 0;
    text = '';
    turn = lastStep = lastAllowedStep = undefined;
    interrupted = false;
  };
  ctx.on('agent/created', async ({ agent }) => {
    if (agent.session.id !== sessionId) return;
    await agent.ctx.inject(['systemPrompt'], scoped => {
      scoped.systemPrompt.section({ name: 'baton:response', order: 20010, text: `最终回复只输出符合以下 JSON Schema 的一个 JSON 值，不添加 Markdown 围栏或额外说明：\n${JSON.stringify(outputSchema)}`, interpolate: false });
    });
  });
  ctx.on('session/event', (session, event) => {
    if (session.id !== sessionId) return;
    if (event.type === 'turn/start') { release(); turn = event.data.turn; }
    if (turn === undefined || event.data?.turn !== turn) return;
    if (event.type === 'assistant/message') {
      lastStep = event.data.step;
      interrupted = !!event.data.interrupted || !!event.data.stream?.some(record => record.chunk?.type === 'finish' && record.chunk.reason?.kind === 'max-tokens');
      text = (event.data.message.content || []).filter(block => block.type === 'text').map(block => block.text).join('\n');
    }
    if (event.type === 'turn/end') release();
  });
  ctx.on('agent/pre-step', ({ agent, turn: nextTurn, step }, next) => {
    if (agent.session.id === sessionId && nextTurn === turn && step > lastAllowedStep) return { kind: 'reject' };
    return next();
  });
  ctx.tools.guard(exec => {
    if (attempts && exec.agent?.session.id === sessionId) return '只需修正最终 JSON，无需重复执行工具。';
  });
  ctx.on('agent/turn-stopping', async ({ agent, turn: stoppingTurn, signal }) => {
    if (agent.session.id !== sessionId || turn !== stoppingTurn || signal.aborted || interrupted || attempts >= 2) return;
    const error = await validate(text, signal);
    if (!error || signal.aborted) return;
    if (attempts === 0) lastAllowedStep = lastStep + 2;
    attempts++;
    if (!releaseTools) releaseTools = agent.ctx.tools.restrict({ allow: [] });
    const instruction = `仅修正上一条最终回复的格式，保留已完成工作的结果，不调用工具或重复执行任务。请直接返回符合本轮 JSON Schema 的一个 JSON 值。校验提示：${error}`;
    agent.steer(createUserMessage({ content: [{ type: 'text', text: instruction }], source: { kind: 'baton-output-format' } }));
    notify(attempts);
  });
}

export async function apply(ctx, config) {
  // The installed MCP SDK uses console.debug for capability diagnostics.
  // In an SDK deployment stdout belongs to JSON-RPC, including during tool
  // execution. Redirect only this process's diagnostic console, never a tool
  // subprocess's environment or stdout.
  console.debug = console.error.bind(console);
  const instructions = JSON.parse(await readFile(config.instructionsPath, 'utf8'));
  if (instructions.workspaceHook) ctx.on('tools/post-execute', async (_exec, _result, next) => {
    await new Promise(resolve => {
      const request=http.request({socketPath:instructions.workspaceHook.socket,path:'/register',method:'POST'},response=>{response.resume();response.on('end',resolve);});
      request.setTimeout(30000,()=>request.destroy());request.on('error',resolve);request.end();
    });
    return next();
  });
  if (instructions.systemPrompt) ctx.systemPrompt.section({ name: 'baton:application', order: 20000, text: instructions.systemPrompt, interpolate: false });
  if (instructions.outputSchema) {
    const host = createRequire(pathToFileURL(await realpath(process.argv[1])));
    const { createUserMessage } = await import(pathToFileURL(host.resolve('@deepseek-ai/dsh-llm')).href);
    mountResponseGuard(ctx, instructions, {
      createUserMessage,
      validate: (text, signal) => checkResponse(instructions.validationSocket, text, signal),
      notify: attempt => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'baton.response.correction', params: { sessionId: instructions.sessionId, attempt } }) + '\n'),
    });
  }
  // Do not make Loader readiness depend on its own readiness barrier.
  queueMicrotask(async () => {
    try {
      await ctx.loader.await();
      await mountExtensions(ctx, instructions, dirname(config.instructionsPath));
      const models = [];
      for (const provider of ctx.llm.listProviders()) {
        for (const model of await ctx.llm.listModels(provider.id)) {
          const resolved = await ctx.llm.resolveModelInfo(provider.id, model.id);
          models.push({ id: `${provider.id}/${model.id}`, label: model.name || model.id, description: model.description || '', levels: (resolved.reasoning?.efforts || []).map(level => ({ id: level.id, description: level.description || level.name || '', default: level.id === resolved.reasoning?.defaultEffort })) });
        }
      }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'baton.ready', params: { version: 1, models } }) + '\n');
    } catch (error) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'baton.ready', params: { version: 1, error: error.message } }) + '\n');
    }
  });
}
