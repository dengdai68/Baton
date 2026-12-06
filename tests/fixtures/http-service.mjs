// Loopback control-plane fixture for tests that exercise authentication, error mapping or startup recovery.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createAuth } from '../../server/auth.mjs';
import { desktopServiceStoragePaths } from '../../server/data-home.mjs';

/** Start the real entry point with disposable credentials and optional state staged before startup. */
export async function startHttpService(t, prepare, { fixtureBin } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'baton-http-service-'));
  let child;
  t.after(async () => {
    try {
      if (child && child.exitCode === null && !child.signalCode) {
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      }
    } finally { await rm(home, { recursive: true, force: true }); }
  });
  const paths = desktopServiceStoragePaths({ home, env: {} });
  await mkdir(dirname(paths.databasePath), { recursive: true });
  const fixture = await prepare?.(paths);
  const auth = createAuth({ databasePath: paths.authDatabasePath });
  const credentials = { username: 'fixture', password: randomBytes(24).toString('hex') };
  try { await auth.setAdministrator(credentials.username, credentials.password); } finally { auth.close(); }
  child = fork(new URL('../../server/index.mjs', import.meta.url), [], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: {
      HOME: home, PATH: fixtureBin ? join(paths.controlRoot, fixtureBin) + ":" + process.env.PATH : process.env.PATH,
      TMPDIR: tmpdir(), BATON_DESKTOP_PORT: '0', BATON_BOOTSTRAP_TOKEN: randomBytes(32).toString('hex'),
      BATON_DESKTOP_CONTROL_ROOT: paths.controlRoot, BATON_WORKSPACE_ROOT: paths.workspaceRoot, BATON_LOG_DIR: join(home, 'logs'),
    },
  });
  const [ready] = await once(child, 'message', { signal: AbortSignal.timeout(30000) });
  assert.equal(ready.type, 'baton-ready');
  const origin = 'http://127.0.0.1:' + ready.port;
  const headers = { Origin: origin, 'Content-Type': 'application/json' };
  const login = await fetch(origin + '/api/auth/login', { method: 'POST', headers, body: JSON.stringify(credentials) });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  const request = (path, { method = 'GET', body, authenticated = true } = {}) =>
    fetch(origin + path, { method, headers: authenticated ? { ...headers, Cookie: cookie } : headers, body });
  return { request, fixture, credentials };
}

/** Capture the status and JSON body while letting the caller control when the connection closes. */
export function jsonResponse() {
  const response = new EventEmitter();
  response.writeHead = status => { response.status = status; };
  response.end = body => { response.value = JSON.parse(body); };
  return response;
}
