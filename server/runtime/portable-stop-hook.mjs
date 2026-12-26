// These projections are private to a single headless CLI process. The provider
// reads the copied module outside app.asar; only Baton owns the schema and budget.
import http from 'node:http';
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { runtimeCapabilities } from '../../client/runtime-providers.mjs';
const shellQuote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

export async function withPortableStopHook(input, invoke) {
  if (!input.requestFormatCorrection || input.formatCorrection || runtimeCapabilities(input.runtime.provider).correction !== 'hook-or-resume')
    return invoke(input);
  const prefix = join(tmpdir(), 'baton-stop-');
  const dir = await mkdtemp(Buffer.byteLength(prefix) < 85 ? prefix : '/tmp/baton-stop-');
  const socket = join(dir, 's');
  let root = input.session?.resume ? input.session.sessionId : undefined;
  let correcting = false;
  const drafts = new Map();
  let terminalText;
  async function handle({ action, id, generation, text }) {
    if (typeof id !== 'string' || !id || (root && id !== root)) return {};
    if (action === 'root') {
      root ||= id;
      return {};
    }
    if (root !== id) return {};
    if (action === 'sessionEnd') {
      if (typeof terminalText === 'string') input.reviewTerminalResult(terminalText);
      return {};
    }
    if (action === 'tool') return { deny: correcting };
    if (action === 'draft') {
      drafts.clear();
      drafts.set(generation, text);
      return {};
    }
    if (action !== 'stop') return {};
    const body = text ?? drafts.get(generation);
    drafts.clear();
    if (typeof body !== 'string') return {};
    const instruction = input.onClarificationSaved?.() ? undefined : await input.requestFormatCorrection(body, 'hook');
    if (instruction) correcting = true;
    return { instruction };
  }
  const server = http.createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/') {
        res.writeHead(404).end();
        return;
      }
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) raw += chunk;
      res.end(JSON.stringify(await handle(JSON.parse(raw))));
    } catch {
      res.writeHead(500).end();
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(socket, resolve);
    });
    await chmod(socket, 0o600);
    const module = join(dir, 'native.mjs');
    await copyFile(new URL('./portable-stop-client.mjs', import.meta.url), module);
    const command =
      (process.versions.electron ? 'ELECTRON_RUN_AS_NODE=1 ' : '') +
      [process.execPath, module].map(shellQuote).join(' ');
    const provider = input.runtime.provider;
    if (provider === 'cursor') {
      await mkdir(join(dir, '.cursor-plugin'));
      await mkdir(join(dir, 'hooks'));
      await writeFile(
        join(dir, '.cursor-plugin', 'plugin.json'),
        JSON.stringify({ name: 'baton-output-contract', version: '1.0.0', hooks: './hooks/hooks.json' })
      );
      const hooks = Object.fromEntries(
        ['sessionStart', 'afterAgentResponse', 'stop', 'sessionEnd', 'preToolUse'].map((name) => [
          name,
          [{ command: command + ' cursor ' + name, ...(name === 'stop' ? { loop_limit: 2 } : {}) }]
        ])
      );
      await writeFile(join(dir, 'hooks', 'hooks.json'), JSON.stringify({ version: 1, hooks }));
    }
    if (provider === 'opencode') {
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({
          name: 'baton-output-contract',
          version: '1.0.0',
          type: 'module',
          exports: { '.': './native.mjs', './server': './native.mjs' }
        })
      );
    }
    if (provider === 'pi')
      await writeFile(join(dir, 'pi.mjs'), "export {piStopHook as default} from './native.mjs';\n");
    return await invoke({
      ...input,
      stopHook: {
        dir,
        module: join(dir, 'pi.mjs'),
        plugin: pathToFileURL(dir).href,
        command,
        observeFinal(text) {
          terminalText = text;
        }
      },
      onEvent: (event) => {
        if (event.providerEventType === 'thread.started') root ||= event.data.sessionId;
        return input.onEvent?.(event);
      }
    });
  } finally {
    server.closeAllConnections();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
}
