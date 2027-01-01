import * as templates from "../web/html.mjs";
import { readRendererSource, rendererSection } from "./helpers/renderer-source.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork, execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import vm from 'node:vm';
import { createAuth } from '../server/auth.mjs';
import { desktopServiceStoragePaths } from '../server/data-home.mjs';
import { createRunFiles } from '../server/run-files.mjs';
import { createCatalogFixtureStore } from './fixture-store.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

/** Give each test its own files and release them after the last reader exits. */
async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'baton-media-preview-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('working audio requires matching container bytes and rejects private paths and links', async t => {
  const root = await directory(t), files = createRunFiles({ root }), task = { workspacePath: root };
  const samples = [
    ['mp3', 'audio/mpeg', 'ID3'], ['mp3', 'audio/mpeg', Buffer.from([0xff, 0xe3])], ['wav', 'audio/wav', 'RIFF0000WAVE'],
    ['m4a', 'audio/mp4', '0000ftypM4A '], ['aac', 'audio/aac', Buffer.from([0xff, 0xf1])],
    ['ogg', 'audio/ogg', 'OggS'], ['oga', 'audio/ogg', 'OggS'], ['opus', 'audio/ogg', 'OggS'], ['flac', 'audio/flac', 'fLaC'],
  ];
  for (const [ext, mime, prefix] of samples) {
    const name = 'sound.' + ext, bytes = Buffer.concat([Buffer.from(prefix), Buffer.alloc(15)]);
    await writeFile(join(root, name), bytes);
    const meta = await files.readWorkingFile(task, name);
    assert.equal(meta.mediaType, mime); assert.equal(meta.audio, true); assert.equal(meta.binary, true);
    assert.equal(meta.bytes, bytes.length); assert.equal(meta.content, null);
    await writeFile(join(root, name), ext === 'wav' ? 'RIFF0000WEBP' : 'bogus');
    await assert.rejects(files.readWorkingFile(task, name), /音频容器文件头无法识别/);
    await assert.rejects(files.openWorkingMedia(task, name), /音频容器文件头无法识别/);
    t.diagnostic(`${ext} → ${mime}, prefix ${Buffer.from(prefix).toString('hex')}; invalid header rejected`);
  }
  await writeFile(join(root, '.env.mp3'), 'ID3');
  await symlink(join(root, '.env.mp3'), join(root, 'link.mp3'));
  for (const name of ['.env.mp3', 'link.mp3']) {
    await assert.rejects(files.readWorkingFile(task, name), /敏感|符号链接/);
    await assert.rejects(files.openWorkingMedia(task, name), /敏感|符号链接/);
  }
});

test('snapshot stream refuses in-place edits after whole-file verification', async t => {
  const root = await directory(t), files = createRunFiles({ root });
  const bytes = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(100000)]);
  const name = 'clip.opus', expected = { name, bytes: bytes.length, sha256: hash(bytes) };
  await writeFile(join(root, name), bytes);
  const media = await files.openArtifactMedia(name, { expected });
  try {
    bytes[70000] = 1;
    await writeFile(join(root, name), bytes);
    await assert.rejects(media.stream(70000, 70001).next(), /完整性校验失败/);
    t.diagnostic('changed second 64 KiB block rejected before yielding requested bytes');
  } finally { await media.handle.close(); }
});

/** Seed a stopped Run and two frozen media artifacts without scheduling a provider. */
async function seedMedia(paths) {
  await mkdir(dirname(paths.databasePath), { recursive: true });
  const store = createCatalogFixtureStore({ databasePath: paths.databasePath, workspaceRoot: paths.workspaceRoot, configurationDirectory: paths.controlRoot });
  try {
    const task = store.createTask({ title: 'Media fixture', objective: 'Preview files', managerAgentId: 'agent_analyst', memberAgentIds: ['agent_analyst'] });
    const run = store.createRun(task.id), node = task.workflowSnapshot.nodes[0].id;
    const trace = store.createTrace(run.id, { workflowNodeId: node, agentId: run.manager.id });
    const workspace = store.getRunTask(run.id).workspacePath;
    const records = [], samples = [['track.mp3', 'ID3sample audio'], ['clip.webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80, 1, 2, 3])]];
    for (const [name, content] of samples) {
      const bytes = Buffer.from(content), storagePath = `runs/${run.id}/traces/${trace.id}/workspace/${name}`;
      await mkdir(workspace, { recursive: true });
      await mkdir(dirname(join(paths.runFilesRoot, storagePath)), { recursive: true });
      await writeFile(join(workspace, name), bytes);
      await writeFile(join(paths.runFilesRoot, storagePath), bytes);
      records.push({ name, bytes: bytes.length, sha256: hash(bytes), storagePath });
    }
    const saved = store.acceptNodeResult(run.id, node, trace.id, {}, records);
    store.completeTrace(trace.id); store.updateRun(run.id, { status: 'paused' });
    return { task, run, workspace, records, ids: saved.outputArtifactIds, samples };
  } finally { store.close(); }
}

test('authenticated HTTP and CLI enforce working HTML limits, media ranges and frozen integrity', async t => {
  const home = await directory(t), paths = desktopServiceStoragePaths({ home, env: {} });
  const { task, run, workspace, records, ids, samples } = await seedMedia(paths);
  const password = randomBytes(24).toString('hex'), auth = createAuth({ databasePath: paths.authDatabasePath });
  try { await auth.setAdministrator('fixture', password); } finally { auth.close(); }
  const child = fork(new URL('../server/index.mjs', import.meta.url), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: {
    ...process.env, HOME: home, BATON_DESKTOP_PORT: '0', BATON_BOOTSTRAP_TOKEN: randomBytes(32).toString('hex'),
    BATON_DESKTOP_CONTROL_ROOT: paths.controlRoot, BATON_WORKSPACE_ROOT: paths.workspaceRoot, BATON_DB_PATH: paths.databasePath,
    BATON_AUTH_DB_PATH: paths.authDatabasePath, BATON_RUN_FILES_ROOT: paths.runFilesRoot, BATON_LOG_DIR: join(home, 'logs'),
  } });
  try {
    const [ready] = await once(child, 'message', { signal: AbortSignal.timeout(15000) });
    const origin = 'http://127.0.0.1:' + ready.port, base = origin + '/api/runs/' + run.id;
    assert.equal((await fetch(origin + '/api/health')).status, 200);
    const login = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'fixture', password }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie()[0].split(';')[0];
    const charts = origin + '/api/markdown/flowcharts';
    const code = 'A[开始] --> B[完成]';
    const render = headers => fetch(charts, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({blocks: [{language:'flowchart', code}, {language:'mermaid', code:'sequenceDiagram'}, {language:'js', code}, {language:'mermaid', code:'graph LR\nA -->'}]}) });
    assert.equal((await render({})).status, 401);
    const response = await render({Cookie: cookie});
    assert.equal(response.status, 200);
    const { flowcharts } = await response.json();
    assert.deepEqual(flowcharts.map(item => item.code), [code]);
    assert.match(flowcharts[0].uri, /^data:image\/svg\+xml;base64,/);
    const api = (url, range, method = 'GET') => fetch(url, { method, headers: { Cookie: cookie, ...(range ? { Range: range } : {}) } });
    const branchUrl = base + '/working-directory/git?path=project';
    await mkdir(join(workspace, 'project'));
    await promisify(execFile)('git', ['init', '-b', 'feature/ui', join(workspace, 'project')]);
    assert.equal((await fetch(branchUrl)).status, 401);
    assert.deepEqual(await (await api(branchUrl)).json(), {isGitRepository:true,gitBranch:'feature/ui',gitShortCommit:null});
    await promisify(execFile)('git', ['-C', join(workspace, 'project'), 'symbolic-ref', 'HEAD', 'refs/heads/next']);
    assert.equal((await (await api(branchUrl)).json()).gitBranch, 'next');
    assert.equal((await api(base + '/working-directory/git')).status, 400);
    for (const path of ['..', 'project/.git', '.env']) {
      assert.equal((await api(base + '/working-directory/git?path=' + encodeURIComponent(path))).ok, false);
    }
    const endpoint = join(home, 'endpoint.json'), session = join(home, 'session.json');
    await writeFile(endpoint, JSON.stringify({ origin, instanceId: ready.instanceId }), { mode: 0o600 });
    await writeFile(session, JSON.stringify({ origin, instanceId: ready.instanceId, cookie, expiresAt: Date.now() + 60000 }), { mode: 0o600 });
    const cli = (...args) => promisify(execFile)(process.execPath, ['cli/main.mjs', ...args, '--endpoint-file', endpoint, '--session-file', session], { env: { ...process.env, HOME: home }, maxBuffer: 24 * 1024 * 1024 });
    for (const op of ['file', 'artifact']) {
      const schema = JSON.parse((await cli('schema', 'tasks', op, '--json')).stdout).data;
      assert.match(schema.inputMode, /audio 或 video/);
      assert.match((await cli('tasks', op, '--help')).stdout, /音视频/);
    }
    // Only the current Run's registered Trace output can be opened by absolute path.
    const output = join(paths.runFilesRoot, dirname(records[0].storagePath), '../output');
    await mkdir(output, {recursive:true});
    const clip = join(output, '录音 A.mp3');
    await writeFile(clip, samples[0][1]);
    const linked = path => base + '/working-directory/content?path=' + encodeURIComponent(path);
    assert.equal((await fetch(linked(clip))).status, 401);
    const audio = await api(linked(clip)+'&media=1','bytes=0-2');
    assert.equal(audio.status, 206);
    assert.equal(await audio.text(), 'ID3');
    const meta = JSON.parse((await cli('tasks','file',task.id,'--run',run.id,'--path',clip,'--json')).stdout);
    assert.equal(meta.data.path,clip);
    assert.equal(meta.data.audio,true);
    const downloaded = join(home,'download.mp3');
    await cli('tasks','download',task.id,'--run',run.id,'--path',clip,'--output',downloaded);
    assert.equal(await readFile(downloaded,'utf8'), samples[0][1]);
    const unknown = join(output, '../../trace_unknown/output');
    await mkdir(unknown,{recursive:true});
    await writeFile(join(unknown,'fake.txt'),'not registered');
    await symlink(workspace,join(output,'link'));
    for (const invalid of [join(workspace,'track.mp3'), clip.replace(run.id,'run_other'),join(unknown,'fake.txt'),
      join(output,'link/track.mp3'), output+'/../workspace/track.mp3', join(output,'../workspace/track.mp3'), join(output,'.env')]) {
      assert.equal((await api(linked(invalid)+'&download=1')).ok,false,invalid);
    }
    const limit = 10 * 1024 * 1024;
    const prefix = '<h1>Large HTML</h1><script>notAllowed()</script><!--', suffix = '--><p>Last paragraph</p>';
    const html = prefix + 'x'.repeat(limit - prefix.length - suffix.length) + suffix;
    await writeFile(join(workspace, 'large.HTM'), html);
    const htmlUrl = base + '/working-directory/content?path=large.HTM';
    assert.equal((await fetch(htmlUrl)).status, 401);
    const preview = await api(htmlUrl);
    assert.equal(preview.status, 200);
    const document = await preview.json();
    assert.equal(document.bytes, limit);
    assert.equal(hash(document.content), hash(html));
    assert.equal(document.language, 'xml');
    assert.equal(document.highlightedHtml, null);
    assert.match(document.htmlPreview, /<p>Last paragraph<\/p>/);
    assert.doesNotMatch(document.htmlPreview, /notAllowed/);
    assert.match((await cli('schema', 'tasks', 'file', '--json')).stdout, /10 MiB/);
    const cliHtml = JSON.parse((await cli('tasks', 'file', task.id, '--path', 'large.HTM', '--json')).stdout);
    assert.equal(cliHtml.ok, true);
    assert.equal(hash(cliHtml.data.content), hash(html));
    const cliDownload = join(home, 'large.html');
    await writeFile(join(workspace, 'large.HTM'), html + 'x');
    const tooLarge = await api(htmlUrl);
    assert.equal(tooLarge.status, 400);
    assert.match((await tooLarge.json()).error, /预览上限 10485760 字节/);
    await cli('tasks', 'download', task.id, '--path', 'large.HTM', '--output', cliDownload);
    assert.equal(hash(await readFile(cliDownload)), hash(html + 'x'));
    await writeFile(join(workspace, 'large.txt'), 'x'.repeat(512 * 1024 + 1));
    const textLimit = await api(base + '/working-directory/content?path=large.txt');
    assert.equal(textLimit.status, 400);
    assert.match((await textLimit.json()).error, /预览上限 524288 字节/);
    for (const [index, [name, content]] of samples.entries()) {
      const bytes = Buffer.from(content), kind = index ? 'video' : 'audio', type = index ? 'video/webm' : 'audio/mpeg';
      const artifact = base + '/artifacts/' + ids[index];
      const working = base + '/working-directory/content?path=' + name;
      for (const url of [working, artifact + '/content']) {
        const meta = await (await api(url)).json();
        assert.equal(meta[kind], true); assert.equal(meta.content, null); assert.equal(meta.mediaType, type); assert.equal(meta.bytes, bytes.length);
      }
      for (const url of [working + '&media=1', artifact + '/raw']) {
        assert.equal((await fetch(url)).status, 401);
        const whole = await api(url);
        assert.equal(whole.status, 200); assert.equal(whole.headers.get('Accept-Ranges'), 'bytes'); assert.equal(whole.headers.get('Content-Type'), type);
        assert.match(whole.headers.get('Content-Security-Policy'), /sandbox/); assert.equal(whole.headers.get('X-Content-Type-Options'), 'nosniff');
        assert.deepEqual(Buffer.from(await whole.arrayBuffer()), bytes);
        for (const [range, start, end] of [['bytes=2-5', 2, 5], ['bytes=3-', 3, bytes.length - 1], ['bytes=-2', bytes.length - 2, bytes.length - 1]]) {
          const partial = await api(url, range);
          assert.equal(partial.status, 206); assert.equal(partial.headers.get('Content-Range'), `bytes ${start}-${end}/${bytes.length}`);
          assert.deepEqual(Buffer.from(await partial.arrayBuffer()), bytes.subarray(start, end + 1));
        }
        const head = await api(url, 'bytes=0-2', 'HEAD');
        assert.equal(head.status, 206); assert.equal(head.headers.get('Content-Length'), '3'); assert.equal((await head.arrayBuffer()).byteLength, 0);
        assert.equal((await api(url, 'bytes=900-')).status, 416);
      }
      const limited = working + '&media=1&maxBytes=';
      assert.equal((await api(limited + (bytes.length - 1))).status, 413);
      assert.equal((await api(limited + bytes.length)).status, 200);
      assert.equal((await api(limited + 'invalid')).status, 400);
      const info = JSON.parse((await cli('tasks', 'file', task.id, '--path', name, '--json')).stdout);
      assert.equal(info.data[kind], true);
      const snapshot = JSON.parse((await cli('tasks', 'artifact', task.id, '--artifact', ids[index], '--json')).stdout);
      assert.equal(snapshot.data[kind], true);
      const output = join(home, name);
      await cli('tasks', 'artifact', task.id, '--artifact', ids[index], '--output', output);
      assert.deepEqual(await readFile(output), bytes);
      bytes[bytes.length - 1] ^= 1;
      await writeFile(join(paths.runFilesRoot, records[index].storagePath), bytes);
      for (const suffix of ['/raw', '/content']) {
        const bad = await api(artifact + suffix, 'bytes=0-2');
        assert.equal(bad.status, 400); assert.match((await bad.json()).error, /完整性校验失败/);
      }
      t.diagnostic(`${name}: GET, HEAD, 206, 416, CLI metadata and download; tampering outside requested range rejected`);
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) { const exit = once(child, 'exit'); child.kill(); await exit; }
  }
});

test('working and snapshot audio markup escapes filenames and keeps native controls', async t => {

  const markup = rendererSection("files", "function mediaPreviewMarkup", "function bindMediaPreview");
  const render = vm.runInNewContext(markup + '\nmediaPreviewMarkup', { ...templates, $t: text => text, attachmentSize: n => n + ' B' });
  const name = '"><img onerror=alert(1)>.mp3', file = { audio: true, bytes: 17 };
  for (const download of [false, true]) {
    const html = String(render(file, name, '/media?a=1&b=2', 'v1', download));
    assert.match(html, /<audio controls/); assert.match(html, /&lt;img onerror/); assert.match(html, /17 B/); assert.match(html, /data-duration/);
    assert.doesNotMatch(html, /<img|autoplay/i);
    assert.equal(html.includes(' download="'), download);
    assert.match(html, /当前格式无法在应用内播放/);
  }
  t.diagnostic('markup contains an escaped label, native audio controls, duration and a snapshot download link');
});

test('media controls update duration, expose decode errors and release the resource', async t => {
  const functions = rendererSection("files", "function bindMediaPreview", "function showSnapshotMedia");
  const { bindMediaPreview, releaseMediaPreview } = vm.runInNewContext(functions + '\n;({bindMediaPreview,releaseMediaPreview})', {
    $t: (key, params) => key.replace('{0}', params[0]),
  });
  const events = [], duration = {}, hint = { hidden: true }, player = Object.assign(new EventTarget(), {
    duration: NaN, hasAttribute: () => true, pause: () => events.push('pause'), removeAttribute: key => events.push('remove ' + key), load: () => events.push('load'),
  });
  const host = { querySelector: key => ({ 'audio, video': player, '[data-duration]': duration, '[data-media-error]': hint })[key] };
  bindMediaPreview(host);
  player.duration = 124.4; player.dispatchEvent(new Event('durationchange'));
  assert.match(duration.textContent, /2:04/);
  player.dispatchEvent(new Event('error')); assert.equal(hint.hidden, false);
  releaseMediaPreview(host); assert.deepEqual(events, ['pause', 'remove src', 'load']);
  t.diagnostic('124.4 seconds displayed as 2:04; decoder error visible; pause, remove src and load observed');
});

test('Markdown flowcharts render locally and other fences keep their source', async () => {
  const { markdownFlowcharts } = await import('../server/http/markdown-flowcharts.mjs');
  const source = 'flowchart TD\n A[开始] -->|通过| B[完成]';
  const [diagram, ...rest] = markdownFlowcharts('~~~mermaid\n' + source + '\n~~~\n\n~~~mermaid\nsequenceDiagram\n~~~');
  assert.equal(diagram.code, source);
  assert.ok(diagram.ratio > 0);
  const svg = Buffer.from(diagram.uri.split(',')[1], 'base64').toString();
  assert.match(svg, /开始/);
  assert.match(svg, /完成/);
  assert.doesNotMatch(svg, /@import/);
  assert.equal(rest.length, 0);
});

test('one passive SVG carries both Baton palettes for file and message previews', async () => {
  const { markdownFlowcharts, renderFlowcharts } = await import('../server/http/markdown-flowcharts.mjs');
  const code = 'graph TD\nA[开始] --> B{通过？}\nB -->|是| C[结束]\nstyle C fill:#abc';
  const [message] = renderFlowcharts([{language:'mermaid', code}]);
  const [file] = markdownFlowcharts('~~~mermaid\n' + code + '\n~~~');
  assert.deepEqual(file, message);
  const svg = Buffer.from(message.uri.split(',')[1], 'base64').toString();
  assert.match(svg, /prefers-color-scheme: dark/);
  assert.match(svg, /--surface:#eef3ff/);
  assert.match(svg, /--surface:#1c2945/);
  assert.match(svg, /data-shape="diamond"/);
  assert.match(svg, /data-shape="rectangle"/);
  assert.match(svg, /fill="#abc"/);
  assert.doesNotMatch(svg, /@import|<script|<foreignObject|href=/i);
});

test('semicolon-separated flowcharts preserve all edges, labels and original source', async () => {
  const { markdownFlowcharts, renderFlowcharts } = await import('../server/http/markdown-flowcharts.mjs');
  const code = 'graph LR\nA --> B; C --> D';
  const invalid = 'graph LR\nA -->; B --> C';
  const blocks = [code, invalid].map(code => ({language: 'mermaid', code}));
  const markdown = blocks.map(({code}) => '~~~mermaid\n' + code + '\n~~~').join('\n\n');
  for (const result of [renderFlowcharts(blocks), markdownFlowcharts(markdown)]) {
    assert.deepEqual(result.map(item => item.code), [code]);
    const svg = Buffer.from(result[0].uri.split(',')[1], 'base64').toString();
    assert.match(svg, /data-from="A" data-to="B"/);
    assert.match(svg, /data-from="C" data-to="D"/);
  }
  const [labels] = renderFlowcharts([{language: 'mermaid', code: 'graph TD; A["开始;继续"] -->|是;否| B[收;尾];'}]);
  const svg = Buffer.from(labels.uri.split(',')[1], 'base64').toString();
  for (const label of ['开始;继续', '是;否', '收;尾']) assert.ok(svg.includes(label));
  assert.deepEqual(renderFlowcharts([{language:'flowchart', code:'A --> B; C -->'}]), []);
});

test('incomplete flowchart edges keep the entire source without hiding valid sibling diagrams', async () => {
  const { markdownFlowcharts } = await import('../server/http/markdown-flowcharts.mjs');
  const valid = 'graph LR\nA[单节点]';
  for (const edge of ['A -->', 'A --> B -->|通过|', 'A -.->  ', 'A ==>;','A ---', 'A -->\nB --> C']) {
    const content = '~~~mermaid\ngraph LR\n' + edge + '\n~~~\n\n~~~mermaid\n' + valid + '\n~~~';
    assert.deepEqual(markdownFlowcharts(content).map(item => item.code), [valid], edge);
  }
  assert.deepEqual(markdownFlowcharts('~~~flowchart\nA -->\n~~~'), []);
});

test('HTML preview resolves only local passive resources', async () => {
  const { workingHtmlPreview } = await import('../server/http/html-preview.mjs');
  const paths = [];
  const html = await workingHtmlPreview({path:'docs/page.htm', content:'<link rel="stylesheet" href="page.css"><h1 onclick="missing()">Hello</h1><img src="https://example.org/p.png"><script>hidden()</script>'}, async path => {
    paths.push(path);
    return {content:'h1 { color: red }'};
  });
  assert.deepEqual(paths, ['docs/page.css']);
  assert.match(html, /h1 \{ color: red \}/);
  assert.match(html, /<h1>Hello<\/h1>/);
  assert.doesNotMatch(html, /onclick|hidden\(\)|example.org/);
});
