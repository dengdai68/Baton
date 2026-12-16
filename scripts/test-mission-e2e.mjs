import { _electron as electron } from 'playwright-core';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createAuth } from '../server/auth.mjs';
import { storageDatabasePath, writeStorageLocation } from '../server/storage-layout.mjs';
import { createStore } from '../server/store.mjs';
import assert from 'node:assert/strict';

import { daemonLabel } from '../apps/electron/daemon-service.mjs';
import { copyFile, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
if (process.env.BATON_MISSION_REAL !== '1' || process.platform !== 'darwin') {
  throw Error('Opt in on macOS with BATON_MISSION_REAL=1 (uses real Codex credits)');
}
const APP = process.env.BATON_PACKAGED_APP || 'src';
const evidence = process.env.BATON_MISSION_EVIDENCE;
if (evidence) await mkdir(evidence, { mode: 0o700 });
const binary = execFileSync('/usr/bin/which', ['codex'], { encoding: 'utf8' }).trim();
const root = await realpath(await mkdtemp(join(tmpdir(), 'baton-mission-real-'))),
  home = join(root, 'home'),
  data = join(home, '.baton'),
  work = join(root, 'work');
const codex = process.env.CODEX_HOME || join(homedir(), '.codex');
let app;
try {
  await mkdir(data, { recursive: true });
  await mkdir(join(work, 'records'), { recursive: true });
  const password = randomBytes(22).toString('hex');
  {
    const bin = join(home, '.local', 'bin');
    await mkdir(bin, { recursive: true });
    await writeFile(
      join(bin, 'codex'),
      `#!/bin/sh
export CODEX_HOME="${codex}"
exec "${binary}" "$@"
`,
      { mode: 0o755 },
    );
    const auth = createAuth({ databasePath: join(data, 'auth.sqlite') });
    await auth.setAdministrator('mission-qa', password);
    auth.close();
    await writeStorageLocation(data, { version: 1, workspaceRoot: work, previousRuntimeRoots: [] });
    const store = createStore({
      databasePath: storageDatabasePath(data),
      workspaceRoot: work,
      configurationDirectory: data,
    });
    const profileId = store.listRuntimeProfiles().find((p) => p.provider === 'codex').id;
    for (
      const [name, description] of [['林舟', '运营负责人，擅长制定运营策略、指标分析和跟进。'], [
        '沈宁',
        '数据分析师，善于编程、量化分析和独立核验。',
      ], ['许言', '内容策划，擅长创意策划与标题设计。']]
    ) store.createAgent({ name, description, runtime: { profileId, effort: 'low' } });
    store.close();
  }
  app = await electron.launch({
    ...(APP === 'src' ? {} : { executablePath: join(APP, 'Contents/MacOS/Baton') }),
    args: [...(APP === 'src' ? ['apps/electron/main.mjs'] : []), '--user-data-dir=' + join(root, 'browser')],
    env: {
      ...process.env,
      HOME: home,
      CODEX_HOME: codex,
      ZDOTDIR: home,
      BATON_DESKTOP_DATA_ROOT: data,
      BATON_LOG_DIR: join(root, 'logs'),
    },
    timeout: 90000,
  });
  const p = await app.firstWindow({ timeout: 60000 });
  p.setDefaultTimeout(13000);
  const click = (s) => p.locator(s).first().click();
  const snap = async (name) => {
    await p.waitForTimeout(400);
    if (evidence) await p.screenshot({ path: join(evidence, name + '.png'), scale: 'css', animations: 'disabled' });
  };
  const win = await app.browserWindow(p);
  const resize = async (width, height) => {
    await win.evaluate((window, {width,height}) => window.setContentSize(width,height), {width,height});
    await p.waitForFunction(w=>Math.abs(window.innerWidth-w)<12,width);
  };
  await p.waitForURL(/^http:\/\/127\.0\.0\.1:/, { timeout: 60000, waitUntil: 'domcontentloaded' });
  let errors = 0;
  p.on('pageerror', () => errors++);
  await resize(1320, 830);
  await p.goto(new URL('/login', p.url()).href);
  await p.fill('#username', 'mission-qa');
  await p.fill('#password', password);
  await p.locator('button[type=submit]').first().click();
  await p.waitForFunction(() => document.querySelector('#account-name')?.textContent === 'mission-qa');
  await p.waitForSelector('#inbox-view.active .directory-empty strong');
  const api = (path) =>
    p.evaluate(async (path) => {
      const res = await fetch(path);
      if (!res.ok) throw Error(path + ' ' + res.status);
      return res.json();
    }, path);
  assert.equal((await api('/api/settings/workspace')).workspaceRoot, work);
  await click('.nav-item[data-view=missions]');
  await snap('directory');
  {
    await click('#mission-add');
    await p.waitForSelector('[data-new] textarea');
    await snap('new');
    await p.fill(
      '[data-new] textarea',
      '提高 B 站首页推荐位点击率。请按天跟踪点击率、曝光量和点击量，基于我提供的本地测试数据提出可验证的优化建议。没有数据先问我，资料齐后请派发一项普通任务，由另一位员工担任该任务经理独立复核，在共享目录根部写 Markdown 报告并提交验收。仅在本次工作目录处理，不访问外部业务系统或发布，不安排定时执行。',
    );
    for (const name of ['林舟', '沈宁']) {
      await p.locator('[data-new] label').filter({ hasText: name }).locator('input').check();
    }
    await snap('chosen');
    await click('[data-new] .primary-button');
  }
  await p.waitForURL(/missions\/mission_/);
  const id = new URL(p.url()).pathname.split('/').at(-1);
  console.log('mission', id);
  const get = async () => (await api('/api/missions/' + id)).mission;
  async function waitFor(test, limit = 310000) {
    let prev;
    for (let stop = Date.now() + limit; Date.now() < stop;) {
      const m = await get(), state = [m.phase, m.events.length, m.tasks.map((t) => t.status)].join(' ');
      if (prev !== state) {
        console.log(state, m.error || '');
        prev = state;
      }
      if (m.phase === 'failed' || m.tasks.some((t) => t.status === 'failed')) throw Error('runtime failed');
      if (test(m)) return m;
      await p.waitForTimeout(1800);
    }
    throw Error('timed out');
  }
  await snap('initial');
  {
    await waitFor((m) => m.phase === 'waiting' && !!m.summary);
    await p.waitForSelector('.ms-reply');
    await click('.ms-reply');
    await p.waitForSelector('[data-instruction] textarea:focus');
    await snap('question');
    const values = [305, 331, 317, 356, 338, 360, 383, 371, 420, 409, 451, 437, 462, 492];
    const csv = 'date,impressions,clicks\n' +
      values.map((c, i) => `2026-12-${String(i + 1).padStart(2, '0')},${8000 + 100 * i},${c}`).join('\n');
    await p.fill(
      '[data-instruction] textarea',
      '这份 CSV 是同一推荐位两周的测试数据。请按点击率（%）、曝光量、点击量的顺序逐日更新概览，独立复核要有一份可查阅的书面结果，提交验收后先等我反馈。',
    );
    await p.setInputFiles('[data-instruction] input[type=file]', {
      name: '推荐位日报.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csv),
    });
    await snap('attach');
    await click('[data-instruction] .primary-button');
    await waitFor((m) => m.tasks.length > 0);
    await click('[data-tab="任务"]');
    await snap('running');
  }
  const final = await waitFor(
    (m) =>
      m.tasks.some((t) => t.status === 'awaiting_acceptance') && m.phase === 'waiting' &&
      m.events.some((e) => e.kind === 'task' && e.content.includes('awaiting_acceptance')),
    480000,
  );
  console.log('task', final.tasks[0].taskId, final.tasks[0].runId, final.tasks[0].title);
  assert.equal(final.tasks.length, 1);
  assert.notEqual(final.tasks[0].managerAgentId, final.coordinatorId);
  assert.ok(final.tasks[0].report);
  const folder = final.workspacePath;
  assert.equal(await realpath(folder), join(work, 'missions', final.id));
  const entries = await readdir(folder);
  const csvFile = entries.find((f) => f.endsWith('推荐位日报.csv'));
  assert.ok(csvFile);
  const report = entries.find((f) => f.endsWith('.md'));
  assert.ok(report);
  assert.ok(
    final.events.some((e) =>
      e.kind === 'decision' &&
      e.at >= final.events.find((x) => x.kind === 'task' && x.runId === final.tasks[0].runId).at
    ),
  );
  if (evidence) {
    await writeFile(
      join(evidence, 'receipts.json'),
      JSON.stringify(
        {
          mission: id,
          task: final.tasks[0].taskId,
          run: final.tasks[0].runId,
          status: final.tasks[0].status,
          events: final.events.map(({ kind, at, actorId, runId }) => ({ kind, at, actorId, runId })),
        },
        null,
        2,
      ),
    );
    for (const file of entries.filter((f) => f.endsWith('.md') || f === csvFile || f === 'overview.json')) {
      if (await realpath(join(folder, file)) !== join(folder, file)) throw Error('unexpected file');
      await copyFile(join(folder, file), join(evidence, file));
    }
  }
  await click('[data-tab="概览"]');
  const rows = (await readFile(join(folder, csvFile), 'utf8')).trim().split('\n').slice(1).map((r) => r.split(','));
  assert.equal(rows.length, 14);
  await p.waitForSelector('[data-metric]');
  assert.equal(await p.locator('[data-metric]').count(), 3);
  for (const i of [0, 1, 2]) {
    const item = p.locator('[data-metric]').nth(i);
    await item.click();
    await p.waitForSelector(`[data-metric="${i}"][aria-pressed=true]`);
    const label = await item.innerText();
    const kind = /率|CTR/i.test(label) ? 0 : /曝光/.test(label) ? 1 : 2;
    const observations = await p.locator('.ms-point').evaluateAll((nodes) =>
      nodes.map((n) => n.getAttribute('aria-label'))
    );
    assert.equal(observations.length, 14);
    for (const [j, [day, views, clicks]] of rows.entries()) {
      const v = observations[j].split(' · ');
      assert.equal(v[0], day);
      assert.ok(
        Math.abs(parseFloat(v[1].replaceAll(',', '')) - [100 * clicks / views, +views, +clicks][kind]) < .0051,
        'chart differs from CSV',
      );
    }
  }
  await click('.ms-source [data-file]');
  await p.waitForSelector('.ms-files pre');
  assert.match(await p.locator('.ms-files pre').innerText(), /2026-12-14,9300,492/);
  await click('[data-tab="概览"]');
  await click('[data-metric="0"]');
  await p.waitForSelector('[data-metric="0"][aria-pressed=true]');
  console.log('42 chart values match CSV');
  for (const tab of ['概览', '协作', '文件', '分工', '任务']) {
    await click('[data-tab="' + tab + '"]');
    await p.waitForTimeout(450);
    await snap(tab);
  }
  await click('#missions-root [data-open-run]');
  await p.waitForURL('**/runs/' + final.tasks[0].runId);
  await p.waitForTimeout(1300);
  await snap('task');
  await click('.nav-item[data-view=missions]');
  await snap('list');
  await click('[data-id]');
  await p.waitForTimeout(700);
  await resize(810, 720);
  await p.evaluate(() => document.documentElement.dataset.theme = 'dark');
  await p.waitForSelector('.ms-graph');
  assert.equal(await p.locator('.ms-panel').evaluate((el) => el.scrollWidth > el.clientWidth + 1), false);
  await snap('narrow');
  await p.waitForSelector('.ms-reply');
  await click('.ms-reply');
  await p.waitForSelector('[data-instruction] textarea:focus');
  await snap('chat-dark');
  await resize(1320, 830);
  await p.evaluate(() => document.documentElement.dataset.theme = 'light');
  await click('#missions-root [data-open-run]');
  await p.waitForURL('**/runs/' + final.tasks[0].runId);
  await click('[data-open-completion-confirm]');
  await p.check('#ack-completion');
  await click('#confirm-completion');
  const done = await waitFor((m) =>
    m.tasks[0].status === 'completed' && m.phase === 'waiting' &&
    m.events.some((e) => e.kind === 'task' && e.content.includes('completed'))
  );
  assert.equal(done.tasks.length, 1);
  assert.equal(done.status, 'active');
  assert.ok(!done.nextAt);
  await click('.nav-item[data-view=missions]');
  await click('[data-id]');
  await click('[data-tab="任务"]');
  await p.waitForSelector('.ms-row [data-status-tone=done]');
  await snap('completed');
  if(evidence) await writeFile(join(evidence,'completed.json'), JSON.stringify({
    mission:done.id, status:done.status, phase:done.phase, run:done.tasks[0].runId,task:done.tasks[0].taskId,
    taskStatus:done.tasks[0].status,manager:done.members.find(a=>a.id===done.tasks[0].managerAgentId)?.name,
    coordinator:done.members.find(a=>a.id===done.coordinatorId)?.name,valuesVerified:42,
    events:done.events.map(({kind,at,actorId,runId})=>({kind,at,actorId,runId}))
  },null,2));
  assert.equal(errors, 0);
  console.log('UI REAL PASS: task confirmed, mission waiting');
} finally {
  try {
    await app?.close();
  } finally {
    const label = daemonLabel(data, false);
    const job = 'gui/' + process.getuid() + '/' + label;
    const info = spawnSync('launchctl', ['print', job], { encoding: 'utf8' });
    if (info.status === 0 && info.stdout.includes(data)) execFileSync('launchctl', ['bootout', job]);
    await rm(root, { recursive: true, force: true });
  }
}
