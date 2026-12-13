// Runs inside the provider, or as its command hook. Uses Node built-ins only.
import http from 'node:http';
import { fileURLToPath } from 'node:url';

function call(action, id, fields = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { socketPath: fileURLToPath(new URL('s', import.meta.url)), method: 'POST' },
      (res) => {
        let raw = '';
        res.setEncoding('utf8').on('data', (chunk) => (raw += chunk));
        res.on('error', reject);
        res.on('end', () => {
          try {
            if (res.statusCode !== 200) throw Error('Baton 校验服务不可用');
            resolve(JSON.parse(raw));
          } catch (error) {
            reject(error);
          }
        });
      }
    );
    req.on('error', reject);
    req.end(JSON.stringify({ action, id, ...fields }));
  });
}

export function piStopHook(pi) {
  let correcting = false;
  pi.on('session_start', async (_event, ctx) => {
    await call('root', ctx.sessionManager.getSessionId());
  });
  pi.on('tool_call', () => (correcting ? { block: true, reason: '仅纠正最终 JSON' } : undefined));
  pi.on('agent_before_settle', async (event, ctx) => {
    if (event.outcome !== 'completed' || event.context.pendingMessages.length) return;
    const message = event.context.contextMessages.at(-1);
    if (message?.role !== 'assistant') return;
    const text = message.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n');
    const { instruction } = await call('stop', ctx.sessionManager.getSessionId(), { text });
    if (!instruction) return;
    correcting = true;
    return {
      continue: true,
      entries: [
        ...event.entries,
        { type: 'custom_message', customType: 'baton-format', content: instruction, display: false }
      ]
    };
  });
}

export default {
  id: 'baton-output-contract',
  async setup(ctx) {
    let root,
      correcting = false;
    await ctx.session.hook('prompt', async (event) => {
      if (root) return;
      const session = await ctx.session.get({ sessionID: event.sessionID });
      if (session.id === event.sessionID && !session.parentID) {
        root = event.sessionID;
        await call('root', root);
      }
    });
    await ctx.session.hook('context', (event) => {
      if (correcting && event.sessionID === root)
        for (const name of Object.keys(event.tools)) delete event.tools[name];
    });
    await ctx.tool.hook('execute.before', (event) => {
      if (correcting && event.sessionID === root)
        throw Object.assign(new Error('仅纠正最终 JSON'), { _tag: 'Tool.Error' });
    });
    await ctx.session.hook('experimental.idle', async (event) => {
      if (event.sessionID !== root || event.background.length) return;
      const messages = await ctx.session.context({ sessionID: root });
      const last = messages.findLast((message) => message.type === 'assistant');
      if (!last || last.finish !== 'stop' || last.error) return;
      const text = last.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('\n');
      const { instruction } = await call('stop', root, { text });
      if (instruction) {
        correcting = true;
        await ctx.session.synthetic({ sessionID: root, text: instruction });
      }
    });
  }
};

async function command(provider, event) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) raw += chunk;
  const data = JSON.parse(raw);
  const id = provider === 'cursor' ? data.conversation_id || data.session_id : data.session_id;
  if (data.parent_session_id || data.subagent_id) return;
  if (['sessionStart', 'SessionStart'].includes(event)) {
    await call('root', id);
    return;
  }
  if (event === 'sessionEnd') {
    if (data.reason === 'completed') await call('sessionEnd', id);
    return;
  }
  if (event === 'preToolUse' || event === 'PreToolUse') {
    if ((await call('tool', id)).deny) {
      process.stderr.write('仅纠正最终 JSON');
      process.exitCode = 2;
    }
    return;
  }
  const generation = data.generation_id;
  if (event === 'afterAgentResponse') {
    await call('draft', id, { generation, text: data.text });
    return;
  }
  if (
    (provider === 'cursor' && data.status !== 'completed') ||
    (provider === 'kimi' && data.stop_hook_active)
  )
    return;
  const { instruction } = await call('stop', id, {
    generation,
    text: provider === 'kimi' ? data.response_text : undefined
  });
  if (!instruction) return;
  if (provider === 'cursor') process.stdout.write(JSON.stringify({ followup_message: instruction }));
  else {
    process.stderr.write(instruction);
    process.exitCode = 2;
  }
}
if (['cursor', 'kimi'].includes(process.argv[2]) && process.argv[1]?.endsWith('/native.mjs'))
  await command(process.argv[2], process.argv[3]);
