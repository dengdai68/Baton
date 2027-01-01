// Isolated Electron acceptance for remote access inside Settings → 工作空间, with a
// local Relay and a protocol-level phone (tests/relay-client.mjs). Never touches the
// installed instance, ~/.baton or port 9582: the LAN form is rendered, never enabled.
// Usage: node scripts/test-remote-access.mjs
//   BATON_LOCALE=en      run the same flow with the English catalog
//   BATON_REMOTE_KEEP=1  keep the run directory (screenshots, logs) for inspection
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import {tmpdir} from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { writeStorageLocation } from '../server/storage-layout.mjs';
import { desktopStoragePaths } from '../apps/electron/runtime-paths.mjs';
import { createAuth } from '../server/auth.mjs';
import { createRelay } from '../relay/server.mjs';
import { serviceIdentity } from '../server/relay-account.mjs';
import { call } from '../tests/relay-client.mjs';

const english = process.env.BATON_LOCALE === 'en';
const t = (zh, en) => (english ? en : zh);
const stamp = () => new Date().toISOString().slice(11, 19);
const log = (...parts) => console.log(stamp(), ...parts);

const root = await mkdtemp(join(tmpdir(),'baton-remote-access-')), home = join(root, 'home'), data = join(root, 'client');
const shots = join(root, 'screenshots'), password = randomBytes(20).toString('hex');
for (const directory of [home, join(home, '.baton'), data, shots, join(root, 'work')]) await mkdir(directory, { recursive: true, mode: 0o700 });
const auth = createAuth({ databasePath: join(data, 'auth.sqlite') }); await auth.setAdministrator('remote-qa', password); auth.close();
await writeStorageLocation(data, { version: 1, workspaceRoot: join(root, 'work'), previousRuntimeRoots: [] });
// A saved locator must point at an existing instance directory (source runs use the desktop-dev instance).
await mkdir(desktopStoragePaths(data, { controlRoot: data, home, workspaceRoot: join(root, 'work'), instance: 'desktop-dev' }).dataRoot, { recursive: true, mode: 0o700 });

// Local Relay with a self-signed certificate; the isolated server trusts it via NODE_EXTRA_CA_CERTS.
const relayKey = join(root, 'relay-key.pem'), relayCert = join(root, 'relay-cert.pem');
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost',
  '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', relayKey, '-out', relayCert], { stdio: 'ignore' });
const outer = { key: readFileSync(relayKey), cert: readFileSync(relayCert) };
const relay = createRelay(outer);
relay.listen(0, '127.0.0.1'); await once(relay, 'listening');
const relayUrl = 'https://127.0.0.1:' + relay.address().port;
await writeFile(join(data,'setting.json'),JSON.stringify({env:{BATON_RELAY_URL:relayUrl}}),{mode:0o600});
const listener = (await import('node:net')).createServer();
listener.listen(0,'127.0.0.1'); await once(listener,'listening');
const directPort = listener.address().port;
await new Promise(resolve => listener.close(resolve));
const directOrigin = 'http://127.0.0.1:'+directPort;
const {provisionWorkspace} = await import('../server/workspace-config.mjs');
provisionWorkspace(data,{mode:'local',origin:directOrigin,port:directPort,bind:'127.0.0.1'});
const phoneKey = serviceIdentity(join(root, 'phone'));
// The desktop starts its service from the login-shell environment, so trust the test Relay there.
for (const profile of ['.zprofile', '.zshrc']) await writeFile(join(home, profile), `export NODE_EXTRA_CA_CERTS='${relayCert}'\n`, { mode: 0o600 });
log('isolated root', root, '| relay', relayUrl, '| locale', english ? 'en' : 'zh-CN');

const app = await electron.launch({ args: ['apps/electron/main.mjs'], timeout: 90000, env: { ...process.env, HOME: home,
  BATON_DESKTOP_DATA_ROOT: data, BATON_LOG_DIR: join(root, 'logs'), NODE_EXTRA_CA_CERTS: relayCert, ...(english ? { BATON_LOCALE: 'en' } : {}) } });
const errors = [], cases = [];
const poll = async (label, check, timeout = 45000) => {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) { log('ok', label, `(${((Date.now() - started) / 1000).toFixed(1)}s)`); return value; }
    if (Date.now() - started > timeout) throw Error('Timed out: ' + label);
    await new Promise((done) => setTimeout(done, 500));
  }
};
try {
  const page = await app.firstWindow({ timeout: 90000 }); page.setDefaultTimeout(30000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:/, { timeout: 60000 }); const origin = new URL(page.url()).origin;
  const api = (path) => page.evaluate(async (path) => (await fetch(path, { cache: 'no-store' })).json(), path);
  const resize = async (width) => {
    await app.evaluate(({ BrowserWindow }, { origin, width }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith(origin)).setContentSize(width, 900), { origin, width });
    await page.waitForFunction((width) => innerWidth === width, width);
  };
  await page.goto(origin + '/login');
  await page.locator('#username').fill('remote-qa'); await page.locator('#password').fill(password);
  await page.getByRole('button', { name: t('登录', 'Sign in'), exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
  await resize(1320);

  const section = page.locator('[data-remote-access]'), pill = section.locator('[data-relay-pill]');
  const statusText = () => pill.textContent();
  await page.goto(origin + '/settings/workspaces');
  await section.waitFor({ state: 'visible' });
  assert.equal(await section.locator('[data-relay-form]').count(),0);
  await poll('server environment supplies address',async ()=>(await section.locator('[data-relay-origin]').textContent())===relayUrl);
  await poll('Relay connected', async () => (await statusText()).includes(t('已连接', 'Connected')), 60000);
  assert.equal((await api('/api/health')).ok,true);
  const toggle = section.locator('#relay-enabled'), details = section.locator('#relay-details');
  await toggle.focus();
  await page.keyboard.press('Space');
  await details.waitFor({state:'hidden'});
  assert.equal((await api('/api/account/relay')).online,false);
  await section.locator('[data-direct-access]').waitFor();
  await page.reload();
  await poll('off after reload',async()=>!(await toggle.isDisabled()) && !(await toggle.isChecked()));
  assert.equal(await details.isVisible(),false);
  await resize(760);
  await writeFile(join(data,'setting.json'), JSON.stringify({env:{BATON_RELAY_URL:''}}));
  await toggle.press('Space');
  await details.waitFor();
  await poll('cleared address stays offline', async () => {
    const state = await api('/api/account/relay');
    return state.enabled && !state.origin && !state.registered && await section.locator('[data-add-phone]').isDisabled();
  });
  await toggle.press('Space');
  await details.waitFor({state:'hidden'});
  await writeFile(join(data,'setting.json'), JSON.stringify({env:{BATON_RELAY_URL:relayUrl}}));
  await toggle.press('Space');
  await details.waitFor();
  await poll('reconnected',async()=>(await api('/api/account/relay')).registered);
  await resize(1320);
  cases.push('keyboard Relay toggle reloads setting.json and reconnects without restarting the service');
  const pin = (await section.locator('[data-relay-pin]').textContent()).trim();
  assert.equal(pin,(await api('/api/account/relay')).pin);
  await poll('Add Phone enabled', async () => !(await section.locator('[data-add-phone]').isDisabled()));
  cases.push('routed: green "connected", Add Phone enabled');

  await section.locator('[data-add-phone]').first().click();
  const qr = section.locator('.phone-pairing-qr');
  await poll('QR image decoded', () => qr.evaluate((img) => img.complete && img.naturalWidth > 0));
  const link = await section.locator('[data-invitation-link]').inputValue();
  assert.match(link, /^baton:\/\/pair\?/);
  assert.match(await section.locator('[data-invitation-countdown]').textContent(), /\b(10:00|9:5\d)\b/);
  assert.ok(await section.locator('[data-add-phone]').first().isDisabled(), 'one live invitation at a time');
  await section.locator('[data-cancel-invitation]').click();
  // Themes switch through the real Appearance setting; each theme gets a fresh invitation.
  for (const theme of ['light', 'dark']) {
    await page.goto(origin + '/settings/appearance'); await page.locator(`[name="theme"][value="${theme}"]`).check();
    await page.goto(origin + '/settings/workspaces'); await section.waitFor({ state: 'visible' });
    await poll(`connected (${theme})`, async () => (await statusText()).includes(t('已连接', 'Connected')));
    await section.locator('[data-add-phone]').first().click(); await qr.waitFor();
    for (const width of [1320, 760]) {
      await resize(width);
      const overflow = await page.evaluate(() => { const content = document.querySelector('.settings-content'); return content.scrollWidth - content.clientWidth; });
      assert.ok(overflow <= 1, `no horizontal overflow at ${width}px ${theme} (${overflow}px)`);
      await page.screenshot({ path: join(shots, `3-invitation-${theme}-${width}.png`), fullPage: true });
      await section.screenshot({ path: join(shots, `3-invitation-${theme}-${width}-section.png`) });
    }
    await resize(1320);
    if (theme === 'light') await section.locator('[data-cancel-invitation]').click();
  }
  const liveLink = await section.locator('[data-invitation-link]').inputValue();
  cases.push('invitation: QR decoded (data: image allowed), baton://pair link, 10:00 countdown; 1320/760 × light/dark without horizontal overflow');

  const target = Object.fromEntries(new URL(liveLink).searchParams);
  const redeemed = await call(relayUrl, outer.cert, phoneKey, target, '/relay/redeem', { t: target.t, device: 'QA Pixel' });
  log('phone redeem ->', redeemed.status, redeemed.token ? 'token issued' : '(no token)');
  assert.equal(redeemed.status, 200);
  await poll('page reports the paired phone', async () => (await section.locator('[data-phone-pairing]').textContent()).includes('QA Pixel'), 15000);
  const workspacePanel = page.locator('[data-current-workspace]');
  if (process.platform === 'darwin') {
    const {hostname} = await import('node:os');
    await workspacePanel.getByText(hostname() + ' - baton', {exact:true}).waitFor();
  }
  assert.equal(await workspacePanel.getByText(t('当前机器','Current machine'),{exact:true}).count(),0);
  await workspacePanel.getByText('QA Pixel',{exact:true}).waitFor();
  await section.screenshot({ path: join(shots, '4-paired-section.png') });
  cases.push('phone redeemed through the Relay: "Added QA Pixel" with "Not me, remove"; device listed');

  await page.locator('[data-current-workspace] [data-revoke-session]').click();
  await page.locator('[data-confirm-dialog-accept]').waitFor();
  await page.screenshot({ path: join(shots, '5-confirm-remove.png') });
  await page.locator('[data-confirm-dialog-accept]').click();
  await poll('device removed', async () => (await api('/api/account/relay')).devices.length === 0);
  await poll('unified list refreshed',async ()=>(await page.locator('[data-revoke-session]').count())===0);
  await section.locator('[data-add-phone]').first().click();
  await qr.waitFor();
  await page.evaluate(() => { const real = Date.now; Date.now = () => real() + 11 * 60 * 1000; });
  await poll('invitation expires on the page', async () => (await section.locator('[data-phone-pairing]').textContent()).includes(t('配对地址已过期', 'The pairing link expired')), 10000);
  assert.equal(await section.locator('[data-phone-pairing] [data-add-phone]').count(), 1, 'expired panel offers Regenerate');
  await section.locator('[data-phone-pairing]').screenshot({ path: join(shots, '6-expired-panel.png') });
  await page.evaluate(() => location.reload());
  await section.waitFor({ state: 'visible' });
  await poll('connected again after reload', async () => (await statusText()).includes(t('已连接', 'Connected')));
  await section.locator('[data-add-phone]').first().click(); await qr.waitFor();
  await section.locator('[data-cancel-invitation]').click();
  assert.ok(await section.locator('[data-phone-pairing]').isHidden(), 'cancel hides the invitation');
  cases.push('expiry shows Regenerate; cancel hides a live invitation');

  // In-app navigation keeps the settings UI mounted, so this proves hide() stops polling.
  let relayRequests = 0;
  page.on('request', (request) => { if (new URL(request.url()).pathname.startsWith('/api/account/relay')) relayRequests++; });
  await page.locator('[data-settings-page="general"]').click();
  await new Promise((done) => setTimeout(done, 17000));
  log('relay requests during 17s on General:', relayRequests);
  assert.equal(relayRequests, 0, 'no Relay polling outside Workspaces');
  await page.locator('[data-settings-page="workspaces"]').click();
  await poll('polling resumes on Workspaces', async () => relayRequests > 0, 5000);
  cases.push('in-app navigation: no Relay requests for 17s on General, polling resumes on Workspaces');
  const login = await fetch(directOrigin+'/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'remote-qa',password,device:'Direct fixture',bearer:true})});
  assert.equal(login.status,200); const directSession=await login.json();
  const readDevice = () => fetch(directOrigin+'/api/settings/current-workspace',{headers:{Authorization:'Bearer '+directSession.token}});
  assert.equal((await readDevice()).status,200);
  await page.reload();
  const directRow = page.locator('[data-current-workspace] .settings-row').filter({hasText:'Direct fixture'});
  await directRow.waitFor(); assert.match(await directRow.textContent(),/127\.0\.0\.1/);
  await directRow.locator('[data-revoke-session]').click();
  await page.locator('[data-confirm-dialog-accept]').click();
  await directRow.waitFor({state:'detached'});
  assert.equal((await readDevice()).status,401);
  const refreshSession=await fetch(directOrigin+'/refresh',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({refreshToken:directSession.refreshToken})});
  assert.equal(refreshSession.status,401);
  cases.push('direct device shows peer IP, removing it invalidates both credentials');
  const taskId = await page.evaluate(async () => {
    const res = await fetch('/api/tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'Pin fixture',objective:'Check pinning',managerAgentId:'system_project_manager',memberAgentIds:['system_project_manager']})});
    if(!res.ok)throw Error('task fixture '+res.status);
    return (await res.json()).task.id;
  });
  await page.goto(origin+'/tasks');
  const taskRow = page.locator('[data-task-id="'+taskId+'"]');
  await taskRow.locator('summary').click();
  await taskRow.locator('[data-task-pin]').click();
  await page.locator('[data-task-group="pinned"] [data-task-id="'+taskId+'"]').waitFor();
  await taskRow.locator('summary').click();
  await taskRow.locator('[data-task-pin]').click();
  await page.locator('[data-task-group="backlog"] [data-task-id="'+taskId+'"]').waitFor();
  cases.push('task pinned and unpinned through row menu');
  if (errors.length) throw Error('page errors: ' + errors.join(' | '));
  log('PASS', cases.length, 'cases');
  for (const item of cases) log(' -', item);
  log('screenshots', shots);
} catch (error) {
  // Failure evidence: page errors, the workspace panel text and a screenshot.
  const page = app.windows()[0];
  log('FAIL', error.message.split('\n')[0]);
  log('page errors:', errors.length ? errors.join(' | ') : '(none)');
  if (page) {
    log('current workspace panel:', await page.locator('[data-current-workspace]').textContent().catch(() => '(unavailable)'));
    await page.screenshot({ path: join(shots, 'failure.png'), fullPage: true }).catch(() => {});
  }
  process.exitCode = 1;
} finally {
  await app.close().catch(() => {});
  await relay.shutdown();
  if (process.env.BATON_REMOTE_KEEP !== '1') await rm(root, { recursive: true, force: true });
}
