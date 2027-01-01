import { openMemberConsole, assertSingleConsole } from '../tests/helpers/task-console.mjs';
import { rendererStylePaths } from '../tests/helpers/renderer-styles.mjs';
import {RUNTIME_IDS} from '../client/runtime-providers.mjs';
// Packaged macOS Beta smoke test. It deliberately has no dependency on a globally installed Node runtime.
import assert from "node:assert/strict";
import { access, appendFile, chmod, cp, mkdtemp, mkdir, readFile, readdir, rm, rmdir, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { desktopEdition } from "../client/desktop-edition.mjs";
import { constants, existsSync } from "node:fs";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { _electron as electron } from "playwright-core";
import { desktopStoragePaths } from "../apps/electron/runtime-paths.mjs";
import { createStore } from '../server/store.mjs';
import { withHistoryTools } from '../server/history/bridge.mjs';
import { runCodexCli } from '../server/runtime/local-cli.mjs';

const appBundle = resolve(process.env.BATON_PACKAGED_APP || (existsSync("release/mac-arm64/Baton(Bate).app") ? "release/mac-arm64/Baton(Bate).app" : "release/mac-arm64/Baton.app"));
const edition = desktopEdition(appBundle.endsWith("Baton(Bate).app") ? "bate" : "stable");
const executable = join(appBundle, "Contents", "MacOS", edition.name);
await access(executable);
const updateConfig = await readFile(join(appBundle, 'Contents/Resources/app-update.yml'), 'utf8');
assert.match(updateConfig, /^updaterCacheDirName: .+/m, 'native update download needs a cache directory');
console.log('PASS packaged Mac updater configuration');
// launchd refuses LaunchAgent definitions stored on some data volumes (bootstrap
// error 5), so BATON_PACKAGED_EVIDENCE_PARENT can move the isolated instance.
const evidenceParent = resolve(process.env.BATON_PACKAGED_EVIDENCE_PARENT || ".data");
await mkdir(evidenceParent, { recursive: true });
const evidenceRoot = await mkdtemp(join(evidenceParent, "packaged-"));
const profile = join(evidenceRoot, "profile");
// The packaged instance state lives under an isolated HOME fixture, never the
// operator's real ~/.baton; Chromium-managed files stay in --user-data-dir.
const home = join(evidenceRoot, "home");
await mkdir(home, { mode: 0o700 });
const controlRoot=join(home, edition.configDir);
const storage = desktopStoragePaths(controlRoot, { home, workspaceRoot: edition.bate ? join(home, 'Data', 'baton-bate') : undefined });
const endpointFile = join(controlRoot, "desktop-endpoint.json");
const urlFor = (page, path) => new URL(path, page.url()).href;
const execute = promisify(execFile);
const cliLauncher = join(appBundle, 'Contents/Resources/cli/baton');
const cliSession = join(evidenceRoot, 'cli-private/session.json');
async function packagedCli(args, input = '', installed, json = true) {
  const result = await new Promise((done, reject) => {
    const commandArgs = [...args, '--session-file', cliSession, '--endpoint-file', endpointFile, ...(json ? ['--json'] : [])];
    const child = spawn(installed ? `/bin/${installed.shell}` : cliLauncher, installed ? ['-ilc', `${edition.cli} "$@"`, 'baton-e2e', ...commandArgs] : commandArgs, { env: { ...process.env, ...(installed ? { HOME: installed.home, ZDOTDIR: installed.home } : {}), PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject); child.once('close', code => done({ code, stdout, stderr }));
    child.stdin.on('error', () => {}); child.stdin.end(input);
  });
  assert.equal(result.code, 0, result.stdout || result.stderr);
  return json ? JSON.parse(result.stdout).data : result.stdout;
}
async function terminalLogin(sessionFile, keystrokes, expectedCode = 0) {
  // macOS system expect allocates a real PTY even when CI's own stdin is a pipe.
  // Send fixture keys only after the hidden prompt; never persist the transcript.
  const result = await new Promise((done, reject) => {
    const program = `set timeout 20
spawn -noecho $env(AF_TEST_CLI) auth login --username $env(AF_TEST_USERNAME) --session-file $env(AF_TEST_SESSION) --endpoint-file $env(AF_TEST_ENDPOINT) --json
expect {
  "请输入密码：" { send -- $env(AF_TEST_KEYS) }
  timeout { exit 124 }
  eof { exit 125 }
}
expect {
  eof { catch wait result; exit [lindex $result 3] }
  timeout { exit 124 }
}`;
    const child = spawn('/usr/bin/expect', ['-c', program], { detached: true, env: { ...process.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TERM: 'dumb', AF_TEST_CLI: cliLauncher, AF_TEST_USERNAME: username, AF_TEST_SESSION: sessionFile, AF_TEST_ENDPOINT: endpointFile, AF_TEST_KEYS: keystrokes }, stdio: ['ignore', 'pipe', 'pipe'] });
    let transcript = '', sent = false;
    const timeout = setTimeout(() => { try { process.kill(-child.pid, 'SIGTERM'); } catch {} reject(new Error('Interactive CLI timed out')); }, 30000);
    const collect = chunk => {
      transcript += chunk;
      if (!sent && transcript.includes('请输入密码：')) sent = true;
    };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', collect); child.stderr.on('data', collect);
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('close', code => { clearTimeout(timeout); done({ transcript, sent, code }); });
  });
  assert.equal(result.sent, true, 'real terminal displayed a password prompt');
  assert.equal(result.code, expectedCode, 'interactive CLI exit code');
  assert.ok(!result.transcript.includes(password), 'password must not echo');
  const typedPrefix = keystrokes.match(/^[A-Za-z0-9-]{8,}/)?.[0].slice(0, 12);
  if (typedPrefix) assert.ok(!result.transcript.includes(typedPrefix), 'typed password prefix must not echo');
  const start = result.transcript.indexOf('{'); assert.ok(start >= 0);
  return JSON.parse(result.transcript.slice(start).trim());
}
assert.equal((await packagedCli(['schema', 'agents'])).group, 'agents');
const terminalHelp = await execute(cliLauncher, ['help'], { env: { ...process.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, timeout: 30000 });
assert.match(terminalHelp.stdout, /^Baton 是一个 AI 团队操作系统/); assert.equal(terminalHelp.stderr, '');
assert.ok(!terminalHelp.stdout.startsWith('{')); assert.match(terminalHelp.stdout, /可核验的交付物/);
assert.doesNotMatch(terminalHelp.stdout, /逐层查看|GROUP|OPERATION/);
assert.ok(terminalHelp.stdout.includes(`查看具体操作参数：在命令后加 --help，例如 ${edition.cli} agents get --help。`));
assert.match(await packagedCli(['agents', 'get', '--help'], '', undefined, false), /ID：必填精确资源ID/);
assert.doesNotMatch(terminalHelp.stdout, /典型交付流程|核心概念|JSON 输入模板|runtime\.extensionSelection/);
console.log('PASS bundled AI CLI offline schema without a global Node/PATH installation');
// Signing a malformed archive does not prove its entries match the frozen
// source. Read critical resources with the bundled Node/ASAR adapter first.
const resourcePaths = [
  'LICENSE', 'NOTICE', 'web/icons/application.png', 'web/icons/application-ui.png', 'web/icons/application-dock.png',
  'web/icons/trayTemplate.png', 'web/icons/trayTemplate@2x.png', 'web/index.html', 'web/login.html', 'web/login.js',
  'web/settings.mjs', 'web/floating-list.mjs', 'web/app.js', 'web/automations.mjs', 'server/automations.mjs',
  'web/communication.js', 'web/marketplace.mjs', ...(await rendererStylePaths()).map(file => 'web/' + file),
  'apps/electron/main.mjs', 'apps/electron/compact.css', 'server/index.mjs', 'cli/main.mjs'
];
// electron-builder drops type declarations by extension (excludedExts: d.ts), so
// client/contracts/types.d.ts is source-only and never a packaged resource.
async function bundleSources(directory) {
  for(const entry of await readdir(directory,{withFileTypes:true})) {
    const file=join(directory,entry.name);
    if(entry.isDirectory())await bundleSources(file);
    else if(entry.isFile()&&!entry.name.startsWith('.')&&!entry.name.endsWith('.d.ts')&&(directory!=='cli'||entry.name.endsWith('.mjs'))&&!resourcePaths.includes(file))resourcePaths.push(file);
  }
}
for(const directory of ['apps/electron','server','web','client','cli'])await bundleSources(directory);
const resourceProof = await execute(executable, ['-e', `const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path');console.log(JSON.stringify(${JSON.stringify(resourcePaths)}.map(file=>[file,crypto.createHash('sha256').update(fs.readFileSync(path.join(${JSON.stringify(join(appBundle, 'Contents/Resources/app.asar'))},file))).digest('hex')])));`], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30000 });
for (const [file, hash] of JSON.parse(resourceProof.stdout)) assert.equal(hash, createHash('sha256').update(await readFile(resolve(file))).digest('hex'), `packaged resource differs from frozen source: ${file}`);
console.log('PASS packaged application resources match the frozen source');
const memoryClient = new Client({name:'packaged-memory-proof',version:'1'});
try {
  const resources = join(appBundle,'Contents/Resources');
  assert.ok(!(await stat(join(resources,'employee-memory')).catch(()=>null)));
  await memoryClient.connect(new StdioClientTransport({command:executable,
    args:[join(resources,'app.asar','server/memory/worker.mjs')],
    env:{ELECTRON_RUN_AS_NODE:'1',PATH:'/usr/bin:/bin',MCP_MEMORY_SQLITE_PATH:join(evidenceRoot,'memory.db'),
      BATON_MEMORY_MODEL_HOME:join(resources,'memory'),BATON_MEMORY_CONTEXT:'sample',BATON_MEMORY_SOURCE:'{}'}}));
  const stored = await memoryClient.callTool({name:'remember',arguments:{content:'每周五安排软件版本发布。'}});
  assert.ok(!stored.isError,stored.content[0]?.text);
  const found = await memoryClient.callTool({name:'recall',arguments:{query:'软件发版排在哪个工作日？'}});
  assert.equal(found.structuredContent?.result[0].id,stored.structuredContent.result.id);
  console.log('PASS signed Electron Node worker stores and recalls Chinese memory offline');
} finally { await memoryClient.close(); }

// Native image decoding and Worker loading must work from the real ASAR bundle.
const performanceRuntimeProof=await execute(executable,['-e',`
(async()=>{
  const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),{Readable}=require('node:stream');
  const load=require('node:module').createRequire(${JSON.stringify(join(appBundle,'Contents/Resources/app.asar/package.json'))});
  const sharp=load('sharp'),{attachmentThumbnail}=load('./server/attachment-thumbnails.mjs');
  const original=await sharp({create:{width:800,height:600,channels:3,background:'#2450de'}}).png().toBuffer();
  const preview=await attachmentThumbnail('packaged-proof',async()=>({stream:Readable.from([original])}));
  assert.equal((await sharp(preview).metadata()).width,144);
  const {createAsyncDiagnosticLog}=load('./server/diagnostics.mjs');
  const log=createAsyncDiagnosticLog({directory:path.join(${JSON.stringify(evidenceRoot)},'worker-proof')});
  try{log.write('packaged.worker.proof',{count:1});await log.flush();assert.match(await fs.readFile(log.status().filePath,'utf8'),/packaged.worker.proof/);}
  finally{await log.close();}
  console.log('PASS packaged sharp native thumbnail and asynchronous diagnostic Worker');
})().catch(error=>{console.error(error);process.exitCode=1;});
`],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1',HOME:home,BATON_LOG_DIR:join(evidenceRoot,'logs')},timeout:30000});
console.log(performanceRuntimeProof.stdout.trim());
// Exercise the actual ASAR implementation using bundled Electron Node, not the
// source checkout's parser/FS implementation or a real business plugin Hook.
const yamlProjectionProof=await execute(executable,['-e',`
(async()=>{
  const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
  const load=require('node:module').createRequire(${JSON.stringify(join(appBundle,'Contents/Resources/app.asar/package.json'))});
  const {createMarketplace,readExtensionFile}=load('./server/runtime/marketplace.mjs');
  const {nativePluginRuntime}=load('./server/runtime/extensions.mjs');
  const root=${JSON.stringify(join(evidenceRoot,'native-yaml-probe'))},source=path.join(root,'source');
  await fs.mkdir(path.join(source,'.claude-plugin'),{recursive:true});await fs.mkdir(path.join(source,'skills/proof'),{recursive:true});
  await fs.writeFile(path.join(source,'.claude-plugin/plugin.json'),JSON.stringify({name:'native-yaml-proof'}));
  const text='---\\nname: proof\\ndescription: Build metadata. Triggers on: local validation\\n---\\nOriginal body\\n';
  await fs.writeFile(path.join(source,'skills/proof/SKILL.md'),text);
  const market=createMarketplace(path.join(root,'market')),entry=(await market.import({path:source})).plugins[0];
  for(const provider of ['claude-code','codex','dsh']){
    const runtime={provider,...await market.resolve({pluginIds:[entry.id],mcpIds:[]},provider)},trace=path.join(root,provider);await fs.mkdir(trace);
    const native=await nativePluginRuntime(runtime,trace);assert.notEqual(native.skillPaths[0],runtime.skillPaths[0]);
    const projected=await fs.readFile(native.skillPaths[0],'utf8'),header=projected.match(/^---\\n([\\s\\S]*?)\\n---/)[1];
    assert.equal(load('js-yaml').load(header).description,'Build metadata. Triggers on: local validation');
    assert.equal(await fs.readFile(runtime.skillPaths[0],'utf8'),text);await readExtensionFile(runtime.extensionManifest[0]);
  }
  console.log('PASS packaged native YAML projection for all three Runtimes; source hashes preserved');
})().catch(error=>{console.error(error);process.exitCode=1;});
`],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1',HOME:home,BATON_LOG_DIR:join(evidenceRoot,'logs')},timeout:60000});
console.log(yamlProjectionProof.stdout.trim());
// Validate the actual distribution bundle, not just its inherited Mach-O signature.
await execute("/usr/bin/codesign", ["--verify", "--deep", "--strict", appBundle]);
const tamperedBundle = join(evidenceRoot, "tampered.app");
await cp(appBundle, tamperedBundle, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
await execute("/usr/bin/codesign", ["--verify", "--deep", "--strict", tamperedBundle]);
await appendFile(join(tamperedBundle, "Contents/Resources/app.asar"), "\npackaged-integrity-test\n");
await assert.rejects(execute("/usr/bin/codesign", ["--verify", "--deep", "--strict", tamperedBundle]), (error) => error.code === 1,
  "a changed application resource must fail strict signature verification");
console.log("PASS packaged signature integrity and rejection of a tampered disposable copy (not Developer ID/notarization)");
// The operator-run one-time data migration script ships outside the asar. Run its
// dry-run the way the app's guidance does (Electron Node mode) so the storage
// layout must load from app.asar, against an isolated home with no legacy data.
const migrationScript = join(appBundle, "Contents", "Resources", "scripts", "migrate-data-home.mjs");
await access(migrationScript);
const migrationProbe = join(evidenceRoot, "migration-probe");
await mkdir(join(migrationProbe, "home"), { recursive: true, mode: 0o700 });
await mkdir(join(migrationProbe, "user-data"), { recursive: true, mode: 0o700 });
const migrationPlan = await execute(executable, [migrationScript, "--home", join(migrationProbe, "home"), "--user-data", join(migrationProbe, "user-data"), "--only", "desktop"],
  { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, timeout: 30000 });
assert.match(migrationPlan.stdout, /演练/, "the packaged migration script must load its layout from app.asar and print the dry-run plan");
for (const name of ['LICENSE', 'LICENSES.chromium.html']) {
  assert.deepEqual(await readFile(join(appBundle,'Contents','Resources','licenses','electron',name)), await readFile(resolve('node_modules/electron/dist',name)), 'Electron/Chromium license text must survive packaging');
}
for(const [source,target] of [['node_modules/sharp/LICENSE','sharp/LICENSE'],['node_modules/@img/sharp-libvips-darwin-arm64/README.md','sharp-libvips/README.md']])assert.deepEqual(await readFile(join(appBundle,'Contents/Resources/licenses',target)),await readFile(source),'native image dependency notices must survive packaging');
console.log("PASS packaged bundle ships the one-time data migration script and its dry-run loads the layout from app.asar");
// Actual stdio MCP through the packaged Electron Node-mode private-file launcher.
// This verifies ASAR/module resolution, not a model invocation.
const mcpProof = randomBytes(16).toString('hex');
const mcpConfigPath = join(evidenceRoot,'selected-mcp.json');
const mcpConfig = JSON.stringify({mcpServers:{selected:{command:process.execPath,args:[resolve('scripts/marketplace-probe-mcp.mjs'),join(evidenceRoot,'selected-mcp.log'),mcpProof]}}});
await writeFile(mcpConfigPath,mcpConfig,{mode:0o600});
const mcpClient = new Client({name:'packaged-market-check',version:'1.0.0'});
try {
  await mcpClient.connect(new StdioClientTransport({command:executable,args:[join(appBundle,'Contents/Resources/app.asar/server/runtime/mcp-launcher.mjs'),mcpConfigPath,createHash('sha256').update(mcpConfig).digest('hex'),'selected'],env:{PATH:'/usr/bin:/bin',ELECTRON_RUN_AS_NODE:'1',HOME:home},stderr:'pipe'}));
  const result = await mcpClient.callTool({name:'read_validation_code',arguments:{}});
  assert.ok(JSON.stringify(result).includes(mcpProof));
} finally { await mcpClient.close(); }
console.log('PASS packaged selected MCP launcher: real protocol and private configuration');
// Consume the actual Codex adapter arguments, not a separately invented MCP
// config: a missing Electron Node flag must break this real SDK handshake.
const historyProvider = join(evidenceRoot, 'history-provider.mjs');
await writeFile(historyProvider, `#!${process.execPath}
import assert from 'node:assert/strict';
import {Client} from ${JSON.stringify(pathToFileURL(resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js')).href)};
import {StdioClientTransport} from ${JSON.stringify(pathToFileURL(resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js')).href)};
const args=process.argv.slice(2);
if(args.includes('features')) { console.log('skip_host_skill_discovery stable false'); process.exit(0); }
if(args.includes('mcp')&&args.includes('list')) { console.log('[]'); process.exit(0); }
assert.equal(process.env.ELECTRON_RUN_AS_NODE,undefined);
const config={env:{HOME:${JSON.stringify(home)},PATH:'/usr/bin:/bin'}};
for(const arg of args) if(arg.startsWith('mcp_servers.baton_conversation.')) {
  const [key,...value]=arg.slice('mcp_servers.baton_conversation.'.length).split('=');
  if(key.startsWith('env.')) config.env[key.slice(4)]=JSON.parse(value.join('='));
  else config[key]=JSON.parse(value.join('='));
}
assert.equal(config.required,false); assert.equal(config.env.ELECTRON_RUN_AS_NODE,'1');
const client=new Client({name:'packaged-history-check',version:'1.0.0'});
try {
  await client.connect(new StdioClientTransport({command:config.command,args:config.args,env:config.env,stderr:'pipe'}));
  const tools=await client.listTools(); assert.deepEqual(tools.tools.map(tool=>tool.name).sort(),["list_sessions","read_conversation"]);
  const sessions=await client.callTool({name:'list_sessions',arguments:{}});
  assert.ok(!sessions.isError); assert.equal(JSON.parse(sessions.content[0].text).items.length,1);
  assert.ok(JSON.parse(sessions.content[0].text).items.some(row=>row.title===${JSON.stringify(mcpProof)}));
} finally {await client.close();}
assert.ok(args.includes('app-server'));
const threadId='0199a213-81c0-7800-8aa1-bbab2a035a53',turnId='history';
const send=value=>console.log(JSON.stringify(value));
for await (const line of (await import('node:readline')).createInterface({input:process.stdin})){
  const {id,method,params}=JSON.parse(line);
  if(id===undefined)continue;
  if(method==='initialize')send({id,result:{}});
  else if(method==='thread/start')send({id,result:{thread:{id:threadId}}});
  else {
    assert.equal(method,'turn/start');
    assert.equal(params.threadId,threadId);
    assert.equal(params.input[0].text,'read stored history');
    send({id,result:{turn:{id:turnId}}});
    send({method:'item/completed',params:{threadId,turnId,item:{id:'message',type:'agentMessage',text:'{"historyVerified":true}'}}});
    send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}});
  }
}
`, {mode:0o700});
const historyStore = createStore();
const historyAgent = historyStore.createAgent({name:mcpProof});
const historyChat = historyStore.openCommunication({kind:'agent',targetId:historyAgent.id});
historyStore.sendCommunication(historyChat.id,{content:mcpProof,clientRequestId:randomBytes(16).toString('hex')});
const previousElectronNode = process.env.BATON_ELECTRON_NODE;
process.env.BATON_ELECTRON_NODE = executable;
try {
  const result = await withHistoryTools(historyStore,historyAgent,{runtime:{executable:historyProvider},workspacePath:home,traceDirectory:evidenceRoot,finalPath:join(evidenceRoot,'history-final.json'),prompt:'read stored history',runId:'packaged-history',onEvent:async()=>{}},runCodexCli);
  assert.equal(JSON.parse(result.finalText).historyVerified,true);
} finally {
  if(previousElectronNode===undefined) delete process.env.BATON_ELECTRON_NODE; else process.env.BATON_ELECTRON_NODE=previousElectronNode;
  historyStore.close();
}
console.log('PASS Codex adapter registers packaged history MCP: conversation tools and a stored random record, Node mode only in the MCP child');
// Native Skill transport must also run from ASAR under bundled Electron Node.
// This is an explicit protocol fixture, not a real-model activation claim.
const nativeProvider=join(evidenceRoot,'native-provider.mjs'),nativeSkill=join(evidenceRoot,'SKILL.md');
await writeFile(nativeSkill,'---\nname: packaged-native\ndescription: Protocol fixture\n---\nFixture only.');
await writeFile(nativeProvider,`#!${process.execPath}
import{createInterface}from'node:readline';
const send=v=>console.log(JSON.stringify(v));
createInterface({input:process.stdin}).on('line',line=>{
 const r=JSON.parse(line),reply=result=>send({id:r.id,result});if(r.id===undefined)return;
 if(r.method==='initialize'||r.method==='skills/extraRoots/set')return reply({});
 if(r.method==='skills/list')return reply({data:[{skills:[{path:${JSON.stringify(nativeSkill)},name:'packaged-native'}],errors:[]}]});
 if(r.method==='thread/start')return reply({thread:{id:'0199a213-81c0-7800-8aa1-bbab2a035a53'}});
 if(r.method==='turn/start'){
  reply({turn:{id:'turn'}});send({method:'item/completed',params:{threadId:'0199a213-81c0-7800-8aa1-bbab2a035a53',turnId:'turn',item:{id:'message',type:'agentMessage',text:'{"nativeProtocol":true}'}}});
  send({method:'turn/completed',params:{threadId:'0199a213-81c0-7800-8aa1-bbab2a035a53',turn:{id:'turn',status:'completed'}}});
 }
});`,{mode:0o700});
const nativeAdapter=pathToFileURL(join(appBundle,'Contents/Resources/app.asar/server/runtime/codex-app-server.mjs')).href;
const nativeProbe=await execute(executable,['--input-type=module','-e',`
import{runCodexAppServer}from ${JSON.stringify(nativeAdapter)};
const result=await runCodexAppServer({runtime:{executable:${JSON.stringify(nativeProvider)},skillPaths:[${JSON.stringify(nativeSkill)}]},workspacePath:${JSON.stringify(home)},traceDirectory:${JSON.stringify(evidenceRoot)},runId:'packaged-native',prompt:'fixture',onEvent:async()=>{}},{args:['app-server'],normalizeEvent:e=>e,cancelledError:m=>new Error(m),missingSessionError:m=>new Error(m)});
console.log(result.finalText);
`],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1',BATON_LOG_DIR:join(evidenceRoot,'native-logs')},timeout:30000});
assert.equal(JSON.parse(nativeProbe.stdout.trim()).nativeProtocol,true);
console.log('PASS bundled native Skill protocol adapter: ASAR imports, selected discovery, thread/turn and process cleanup (controlled fixture)');
const inheritedDatabase = join(evidenceRoot, "inherited-baton.sqlite");
const inheritedAuthDatabase = join(evidenceRoot, "inherited-auth.sqlite");
const username = "packaged-beta";
const password = randomBytes(20).toString("hex");
const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("BATON_")));
const shellRoot = join(evidenceRoot, 'shell-profile'), shellBin = join(shellRoot, 'custom-version/bin');
const shellProof = randomBytes(16).toString('hex');
await mkdir(shellBin, { recursive: true });
await writeFile(join(shellRoot, '.zprofile'), 'export AF_PROFILE_LOADED=yes\n');
await writeFile(join(shellRoot, '.zshrc'), `print -r -- "$ZSH_EXECUTION_STRING"\nprint -r -- 'startup-noise-${shellProof}'\nexport AF_SHELL_PROOF=${shellProof}\nexport PATH='${shellBin}':/usr/bin:/bin:/usr/sbin:/sbin\nexport BATON_DB_PATH='${join(evidenceRoot, 'shell-must-not-be-used.sqlite')}'\n`);

// launchd gives the managed service the isolated HOME and its own environment.
await cp(join(shellRoot, '.zprofile'), join(home, '.zprofile'));
await cp(join(shellRoot, '.zshrc'), join(home, '.zshrc'));

async function api(page, path, { method = "GET", body } = {}) {
  const result = await page.evaluate(async ({ path, method, body }) => {
    const response = await fetch(path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }, { path, method, body });
  if (result.status < 200 || result.status >= 300) throw new Error(`${method} ${path} failed: ${result.body?.error || result.status}`);
  return result.body;
}

async function waitFor(label, check, timeout = 90000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) { last = error; }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${label} timed out${last ? `: ${last.message}` : ""}`);
}

async function installFixtureProvider() {
  const script = join(evidenceRoot, "provider.mjs");
  // The packaged child must not need macOS permission to read the source volume.
  await cp(new URL("../tests/helpers/provider-ask-user.mjs", import.meta.url), join(evidenceRoot, "provider-ask-user.mjs"));
  const launcher = join(shellBin, "claude");
  await writeFile(script, `
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const userPrompt = process.argv.at(-1) || "";
const instructionFlag = process.argv.indexOf("--append-system-prompt-file");
const systemPrompt = instructionFlag < 0 ? "" : (await import("node:fs")).readFileSync(process.argv[instructionFlag+1],"utf8");
const schemaFlag = process.argv.indexOf("--json-schema");
const responseSchema = schemaFlag < 0 ? null : JSON.parse(process.argv[schemaFlag+1]);
const prompt = "[应用系统指令]" + String.fromCharCode(10) + systemPrompt + String.fromCharCode(10,10) + "[本轮输入]" + String.fromCharCode(10) + userPrompt;
const roster = JSON.parse((prompt.split("可咨询角色：")[1] || "[]").split(String.fromCharCode(10))[0]);
const evidence = [...prompt.matchAll(/"id":"(artifact_[^"]+)"/g)].map((match) => match[1]).slice(0, 1);
const workspace = (prompt.split("任务工作目录：")[1] || "").split(String.fromCharCode(10))[0].trim();
if (process.env.ELECTRON_RUN_AS_NODE || process.env.BATON_BOOTSTRAP_TOKEN) throw new Error("control-plane bootstrap environment leaked to Provider fixture");
if (process.env.AF_SHELL_PROOF !== ${JSON.stringify(shellProof)} || process.env.AF_PROFILE_LOADED !== 'yes') throw new Error('shell environment did not reach the Provider');
if (prompt.includes("你是此团队 manager（leader）") && workspace && process.env.QA_INHERITED !== "runtime-fixture-value") throw Error("manager environment inheritance missing");
let result = { kind: "node_result", summary: "Packaged execution content fixture", artifacts: [], decisions: [], needsHuman: false, consultation: null, inputAssessment: { sufficient: true, sourceNodeIds: [], rationale: "fixture input is sufficient", missingEvidence: [] }, deliveryReview: null, managerDecision: null };
if (!workspace) result.summary = "Packaged unread fixture reply";
else if (prompt.includes('PACKAGED_GROUP_INQUIRY')) {
  const fs = await import('node:fs');
  const delivery = userPrompt.split('【本轮请求】')[1];
  if (!delivery.includes('PACKAGED_GROUP_INQUIRY') || delivery.includes('本轮职责：') || process.env.BATON_TRACE_OUTPUT_DIR !== workspace) throw Error('Incorrect task delivery directory');
  const responder = roster.find(member => systemPrompt.includes('（' + member.id + '）')).id;
  fs.writeFileSync(join(workspace, responder + '.html'), '<p>Workspace inquiry</p>');
  result.summary = '[查看原型](' + responder + '.html)';
  let second = false;
  try { fs.writeFileSync(${JSON.stringify(join(evidenceRoot, 'first-group-responder'))}, '', {flag:'wx'}); }
  catch (error) { if (error.code !== 'EEXIST') throw error; second = true; }
  if (second) {
    const gate = ${JSON.stringify(join(evidenceRoot, 'group-inquiry-release'))};
    const deadline = Date.now() + 60000;
    while (!(await import("node:fs")).existsSync(gate)) {
      if (Date.now() > deadline) throw Error("Timed out waiting for reply disclosure test");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
}
else if (prompt.includes('"purpose":"delivery_review"')) result.deliveryReview = { verdict: "pass", restartFromNodeId: "packaged_verify", findings: ["packaged fixture evidence reviewed"] };
else if (prompt.includes("你是此团队 manager（leader）")) result.managerDecision = { nextNodeId: (await import('node:fs')).existsSync(join(workspace,'docs/packaged/report.md')) ? null : "packaged_verify", nextAgentId: (await import('node:fs')).existsSync(join(workspace,'docs/packaged/report.md')) ? null : roster.find(member => member.type === "agent" && member.taskRole === "member")?.id, rationale: "fixture selects a business member from the frozen roster" };
else {
  if (!workspace) throw new Error("fixture did not receive the Task workspace");
  if (process.env.QA_INHERITED !== "employee-fixture-value") throw Error("worker environment override missing");
  await new Promise(resolve => setTimeout(resolve, 7000)); // bounded UI observation of an actual running fixture Trace
  mkdirSync(join(workspace, "docs/packaged"), { recursive: true });
  mkdirSync(join(workspace, "docs/empty"), { recursive: true });
  mkdirSync(join(workspace, "docs/other"), { recursive: true });
  writeFileSync(join(workspace, "docs/other/示例 图.png"),Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZQAAAABJRU5ErkJggg==","base64"));
  writeFileSync(join(workspace, "docs/packaged/preview.html"), "<h1>Preview fixture</h1>");
  writeFileSync(join(workspace, "docs/packaged/report.md"), "# Packaged Beta evidence\\n\\n![relative image](../other/示例%20图.png)\\n\\n~~~mermaid\\nflowchart LR\\n A[起点] --> B[终点]\\n~~~\\nBaton captured this local fixture artifact.\\n" + "Report line.\\n".repeat(120));
  writeFileSync(join(workspace, "docs/other/context.md"), "# Another changed folder\\n" + "Reading position fixture.\\n\\n".repeat(120));
}
for (let index = 0; index < 75; index++) console.log(JSON.stringify({type:"system", subtype:"init"}));
console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Packaged execution content fixture" }, { type: "thinking", thinking: "Public fixture reasoning block" }, { type: "tool_use", id: "packaged-call", name: "Bash", input: { command: "fixture-only command" } }, { type: "tool_use", id: "packaged-read", name: "Read", input: { file_path: "docs/packaged/report.md" } }, { type: "tool_use", id: "packaged-read-failed", name: "Read", input: { file_path: "missing.md" } }, { type: "tool_use", id: "packaged-write", name: "Write", input: { file_path: "docs/packaged/report.md", content: "# Packaged Beta evidence" + String.fromCharCode(10) + "<tag> remains literal fixture text" } }] } }));
console.log(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "packaged-call", content: "fixture-only output" }, { type: "tool_result", tool_use_id: "packaged-read", content: "fixture read body must stay hidden" }, { type: "tool_result", tool_use_id: "packaged-read-failed", content: "ENOENT: missing.md", is_error: true }, { type: "tool_result", tool_use_id: "packaged-write", content: "File written" }] } }));
console.log(JSON.stringify({ type: "result", result: await (await import("./provider-ask-user.mjs")).finishTurn(result) }));
`);
  // The packaged control plane has already booted without a global Node PATH.
  // This synthetic Provider is deliberately an external test fixture, matching
  // the product boundary that real Claude/Codex CLIs are installed by the user.
  await symlink(process.execPath, join(shellBin, "node"));
  await writeFile(launcher, `#!/usr/bin/env node\nimport {writeFileSync} from 'node:fs';\nif (!process.env.PATH.split(':').includes(${JSON.stringify(shellBin)})) throw new Error('shell-only CLI PATH missing');\ntry { await import(${JSON.stringify(pathToFileURL(script).href)}); } catch(error) { console.error(error); process.exitCode = 1; }\nwriteFileSync(${JSON.stringify(join(evidenceRoot, "fixture-provider.exit"))}, String(process.exitCode || 0));\n`);
  await chmod(launcher, 0o755);
  return 'claude';
}

// Use the renderer's actual paste event and upload API without changing the Mac pasteboard.
const clipboardPNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZQAAAABJRU5ErkJggg==';
async function pasteDraftImages(page, scope) {
  const input = page.locator(scope === 'task' ? '#instruction-text' : '#communication-input');
  const draft = page.locator(`[data-${scope}-attachments]`);
  await input.focus();
  const text = await input.inputValue();
  const plain = await input.evaluate(el => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain','https://example.com/image.png');
    return el.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
  });
  assert.equal(plain,true,'text paste stays native');
  await input.evaluate((el, encoded) => {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const data = new DataTransfer();
    for (const name of ['screenshot','second.png']) data.items.add(new File([bytes],name,{type:'image/png'}));
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  },clipboardPNG);
  assert.equal(await draft.locator('img').count(),2);
  await draft.locator('[data-chat-image]').first().click();
  await page.locator('.communication-image-viewer[open] img').evaluate(img=>img.decode());
  await page.keyboard.press('Escape');
  await draft.locator(`[data-remove-${scope}-attachment]`).last().click();
  assert.equal(await draft.locator('img').count(),1);
  assert.equal(await input.inputValue(),text);
}
async function verifyPastedAttachment(page,path,message) {
  assert.equal(message.attachments.length,1);
  assert.equal(message.attachments[0].name,'screenshot.png');
  const response=await page.request.get(urlFor(page,path+'/attachments/'+message.attachments[0].id+'?preview=1'));
  assert.equal(response.status(),200);
  assert.deepEqual(await response.body(),Buffer.from(clipboardPNG,'base64'));
}

async function checkMemberRuntimeLayout(page) {
  const layout = await page.locator('.employee-profile:visible .employee-runtime-details').evaluate(list => ({
    rowGap: parseFloat(getComputedStyle(list).rowGap),
    offsets: [...list.querySelectorAll('dt')].map(label =>
      label.getBoundingClientRect().top - label.nextElementSibling.getBoundingClientRect().top)
  }));
  assert.equal(layout.offsets.length, 3);
  assert.ok(layout.rowGap <= 4 && layout.offsets.every(offset => Math.abs(offset) <= 1), JSON.stringify(layout));
}

async function checkRuntimeFieldLayout(page, editor) {
  const model = editor.locator('[role=combobox]').last();
  const effort = editor.locator('.runtime-effort-field select');
  const previousTheme = await page.locator('html').getAttribute('data-theme');
  for (const [width,theme] of [[1320,'light'],[760,'dark']]) {
    await desktop.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,820),width);
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    assert.equal(await page.locator('html').evaluate(el=>getComputedStyle(el).colorScheme),theme);
    await model.scrollIntoViewIfNeeded();
    const boxes = await Promise.all([model,effort,editor.locator('[data-env-name]'),editor.locator('[data-env-value]')].map(el=>el.boundingBox()));
    assert.ok(boxes.every(box=>box && box.width>0 && box.x>=0 && box.x+box.width<=width+1), JSON.stringify(boxes));
    assert.ok(boxes.every(box=>Math.abs(box.height-boxes[0].height)<=1), JSON.stringify(boxes));
    assert.ok(Math.abs(boxes[2].y-boxes[3].y)<1);
    if (width===1320) assert.ok(Math.abs(boxes[0].y-boxes[1].y)<1, JSON.stringify(boxes));
    await editor.screenshot({path:join(evidenceRoot,(await editor.getAttribute('id') || 'runtime-editor')+'-'+width+'.png')});
  }
  await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1320,860));
  await page.evaluate(previous => { if (previous) document.documentElement.dataset.theme=previous; else delete document.documentElement.dataset.theme; },previousTheme);
}
// Controlled HTTP responses isolate the timing of the installed renderer.
// The completed fixture task and its provider history stay untouched.
async function checkRecoveryFeedback(page, runId) {
  const base = '/api/runs/' + runId;
  const snapshot = await api(page, base + '/workspace?view=compact');
  const failed = snapshot.traces.find(t => t.type === 'node') || snapshot.traces[0];
  const path = urlFor(page, '/runs/' + runId);
  const reads = '**' + base + '/workspace?view=compact', writes = '**' + base + '/retry-failed-node';
  const receipt = Promise.withResolvers(), details = Promise.withResolvers();
  let accepted = false, posts = 0;
  const running = {id:runId,status:'running',failure:null};
  const read = async route => {
    if (accepted) await details.promise;
    const run = accepted ? {...snapshot.run,...running} : {...snapshot.run,status:'failed',failure:{message:'test timeout'}};
    await route.fulfill({json:{...snapshot,run,dispatches:[],traces:[{...failed,type:'node',status:'failed'}]}});
  };
  const write = async route => {
    posts++;
    if (posts === 1) return route.fulfill({status:409,json:{error:'RECOVERY_REJECTED'}});
    await receipt.promise;
    accepted = true;
    await route.fulfill({status:202,json:{run:running}});
  };
  const paused = route => route.fulfill({json:{...snapshot,run:{...snapshot.run,status:'paused',failure:null}}});
  await page.route(reads,paused);
  try {
    await page.goto(path);
    await page.locator('.workspace-summary [data-resume-run]').waitFor();
    assert.equal(await page.locator('[data-open-completion-confirm], [data-resume-instruction]').count(),0);
    console.log('PASS paused task shows resume in the status bar only');
  } finally {
    await page.unroute(reads,paused);
  }
  await page.route(reads, read);
  await page.route(writes, write);
  try {
    await page.goto(path);
    const retry = page.locator('.workspace-failure [data-retry-failed-node]');
    await retry.click();
    await page.locator('#toast.error').filter({hasText:'RECOVERY_REJECTED'}).waitFor();
    assert.ok(await retry.isEnabled());
    assert.ok(await page.locator('#instruction-text').isDisabled());
    await page.locator('.workspace-summary [data-retry-failed-node]').click();
    await page.locator('.workspace-failure [data-retry-failed-node][aria-busy="true"]').waitFor();
    assert.ok(await retry.isDisabled());
    await retry.evaluate(button => button.click());
    const refreshed = page.waitForRequest(reads);
    receipt.resolve();
    await refreshed;
    await page.locator('#toast.show:not(.error)').waitFor();
    assert.equal(await page.locator('.workspace-failure').count(),0,'remove the failure before the compact GET returns');
    assert.ok(await page.locator('#instruction-text').isEnabled());
    assert.ok(await page.locator('[data-pause-run]').isVisible());
    assert.equal(posts,2,'the two recovery buttons share one in-flight request');
    console.log('PASS recovery handles rejection and duplicate clicks, restores composer before workspace reread');
  } finally {
    details.resolve();
    receipt.resolve();
    await page.unroute(writes,write);
    await page.unroute(reads,read);
    await page.goto(path);
    await page.locator('#collaboration-mode').waitFor();
  }
}


async function runPackagedTask(page) {
  const workspaceRoot = join(evidenceRoot, "configured-workspaces");
  await mkdir(workspaceRoot, { recursive: true });
  const usageReads = [];
  const observeUsage = req => { if (new URL(req.url()).pathname === '/api/usage') usageReads.push(req.url()); };
  page.on('request',observeUsage);
  await page.goto(new URL('/settings/usage', page.url()).href);
  await page.locator('[data-settings-panel="general"]:visible').waitFor();
  assert.deepEqual(usageReads,[]);
  page.off('request',observeUsage);
  await page.goto(new URL('/settings/workspace', page.url()).href);
  const {databasePath,businessRoot,workspaceRoot:originalRoot} = await api(page,'/api/settings/workspace');
  await desktop.evaluate(({clipboard,shell}) => {
    const write = clipboard.writeText, open = shell.openPath;
    globalThis.settingsPaths = { copied: [], opened: [], restore: () => {
      clipboard.writeText = write; shell.openPath = open;
    } };
    clipboard.writeText = value => globalThis.settingsPaths.copied.push(value);
    shell.openPath = async value => { globalThis.settingsPaths.opened.push(value); return ''; };
  });
  try {
    await page.locator('[data-copy-setting="[data-business-root]"]').click();
    await page.locator('#toast').filter({hasText:/复制/}).waitFor();
    const copyNotice = await page.locator('#toast').innerText();
    await page.locator('[data-open-workspace]').click();
    await waitFor('settings directory open result',async () =>
      (await desktop.evaluate(() => globalThis.settingsPaths.opened.length)) || await page.locator('#toast.error').filter({hasText:'目录'}).isVisible());
    assert.deepEqual(await desktop.evaluate(() => ({copied:globalThis.settingsPaths.copied,opened:globalThis.settingsPaths.opened})),
      {copied:[businessRoot],opened:[businessRoot]}, copyNotice + ' / ' + await page.locator('#toast').textContent());
  } finally { await desktop.evaluate(() => { globalThis.settingsPaths.restore(); delete globalThis.settingsPaths; }); }
  assert.equal(await page.locator('[data-settings-page="usage"],[data-settings-panel="usage"]').count(),0);
  console.log('PASS workspace settings copy and open the displayed business directory, with no Usage page');
  const proof = join(originalRoot,'records','keep-original.txt');
  await writeFile(proof,'original');

  await page.locator("#default-workspace-root").fill(workspaceRoot);
  const previousOrigin=new URL(page.url()).origin;
  await page.getByRole("button", { name: "切换工作目录", exact: true }).click();
  await page.locator('[data-confirm-dialog-cancel]').click();
  assert.equal((await api(page,'/api/settings/workspace')).workspaceRoot,originalRoot);
  await page.getByRole("button", { name: "切换工作目录", exact: true }).click();
  await page.locator('[data-confirm-dialog-accept]').click();
  await waitFor('configured storage restarts the owned service',()=>new URL(page.url()).origin!==previousOrigin&&new URL(page.url()).pathname==='/settings/workspace');
  await page.locator('#default-workspace-root').waitFor();
  ownedOrigin=new URL(page.url()).origin;
  const storage = await api(page, '/api/settings/workspace');
  assert.equal(storage.workspaceRoot, workspaceRoot);
  assert.equal(await readFile(proof,'utf8'),'original');
  await assert.rejects(readFile(join(workspaceRoot,'records','keep-original.txt')),{code:'ENOENT'});
  assert.equal(storage.databasePath, databasePath);
  // Independent CLI sessions bind the exact origin; authentication stays local
  // but an explicit terminal must sign in to the new service origin.
  await packagedCli(['auth','login','--username',username,'--password-stdin'],password);
  console.log('PASS packaged App retains original files, keeps SQLite in place and preserves the logged-in client after restart');
  await page.screenshot({ path: join(evidenceRoot, "packaged-workspace-settings.png"), animations: "disabled" });
  const fixture = await installFixtureProvider();
  const connection = (await api(page,'/api/settings/runtime-profiles')).profiles.find(item=>item.provider==='claude-code');
  const worker = await api(page, "/api/agents", { method: "POST", body: { name: "打包验证员工", capabilities: ["本地文件交付"], kind: "business", runtime: { profileId: connection.id } } });
  await page.goto(urlFor(page,'/agents'));
  const editWorker = page.locator(`[data-edit-agent="${worker.agent.id}"]`);
  await editWorker.locator('xpath=ancestor::details').locator('summary').click();
  await editWorker.click();
  const editForm = page.locator('#modal-content form');
  await editForm.locator('[data-env-add]').click();
  await checkRuntimeFieldLayout(page, editForm.locator('#employee-section-runtime'));
  const modelsRoute = '**/api/settings/runtime-profiles/models?provider=claude-code&refresh=true';
  const longModel='model-'+'editable-'.repeat(15)+'End[1m]';
  await page.route(modelsRoute,route=>route.fulfill({json:{source:'fixture',models:[{id:longModel,levels:[]}]}}));
  try {
    const refreshed = page.waitForResponse(modelsRoute);
    await editForm.locator('[data-refresh-models]').click();
    await refreshed;
    const picker=editForm.locator('.runtime-model-picker');
    await picker.locator('.model-picker-toggle').click();
    const option=picker.getByRole('option',{name:longModel,exact:true});
    await option.waitFor();
    assert.equal(await option.textContent(),longModel);
    assert.ok(await option.evaluate(el=>el.scrollWidth>el.clientWidth));
    await option.click();
    assert.equal(await picker.locator('input').inputValue(),longModel);
    await picker.locator('input').fill('manual-model');
    assert.equal(await picker.locator('input').inputValue(),'manual-model');
    await picker.locator('input').fill('');
    await picker.locator('input').press('Escape');
  } finally { await page.unroute(modelsRoute); }
  await editForm.locator('[data-env-name]').fill('QA_INHERITED');
  await editForm.locator('[data-env-value]').fill('employee-fixture-value');
  await editForm.locator('button[type=submit]').click();
  await editForm.waitFor({state:'detached'});
  const manager = await api(page, "/api/agents", { method: "POST", body: { name: "打包任务经理", kind: "manager", runtime: { profileId: connection.id } } });
  const team = await api(page, "/api/teams", { method: "POST", body: { name: "打包 Beta 验证团队", memberAgentIds: [...new Set([worker.agent.id, manager.agent.id])] } });
  const workflow = await api(page, "/api/workflow-templates", { method: "POST", body: { name: "打包 Beta 单节点验证", nodes: [{ id: "packaged_verify", title: "打包交付验证", staffingGuidance: "选择能够生成并核验本地文件的业务成员", dependsOn: [], artifactPaths: ["docs/packaged/"] }] } });
  const title = "PACKAGE-E2E｜本机 Beta 交付闭环";

  await page.reload();
  await page.waitForFunction((expected) => document.querySelector("#account-name")?.textContent === expected, username);
  await page.locator('[data-view="tasks"]').click();
  await page.locator("#tasks-view.active").waitFor();
  await page.getByRole("button", { name: "新建任务", exact: true }).click();
  const form = page.locator("#task-form");
  assert.equal(await form.locator('[name="acceptanceCriteria"]').count(), 0);
  assert.ok(await form.evaluate(f => getComputedStyle(f.elements.title, '::placeholder').fontSize === getComputedStyle(f.elements.workflowTemplateId).fontSize));
  await form.waitFor();
  // modalIn translates the whole form. Measure after it settles so separate
  // boundingBox calls cannot compare coordinates from different frames.
  await form.evaluate(f => Promise.all(f.closest('.modal').getAnimations().map(a => a.finished)));
  const [members, project, template] = await Promise.all(
    ['#task-members-picker', '#task-project', '#task-workflow'].map(selector => form.locator(selector).boundingBox())
  );
  const memberControl = await form.locator('#task-members-picker .extension-picker-control').boundingBox();
  assert.ok(Math.abs(memberControl.x - project.x) < 1, 'task member and project inputs share a left edge');
  assert.ok(members.y + members.height <= project.y, 'task members are above the project');
  assert.ok(Math.abs(project.y - template.y) < 1 && project.x < template.x, 'project and workflow share a row');
  assert.ok(Math.abs(project.width - template.width) < 1, 'project and workflow selectors have equal widths');
  assert.deepEqual(await form.locator('.task-selectors label').evaluateAll(rows => rows.map(row => row.textContent.trim())),
    ['任务成员', '所属项目', '流程模板']);
  assert.equal(await form.locator('#task-project option[value="new"], #task-project-name').count(), 0);
  const projectLabel = await form.locator('label[for="task-project"]').boundingBox();
  assert.ok(Math.abs(members.x - projectLabel.x) < 1 && Math.abs(members.x + members.width - template.x - template.width) < 1, 'members span both columns');
  for (const id of ['task-members', 'task-project', 'task-workflow']) {
    const label = await form.locator(`label[for="${id}"]`).boundingBox();
    const field = await form.locator(id === 'task-members' ? '#task-members-picker .extension-picker-control' : '#' + id).boundingBox();
    assert.ok(label.x + label.width < field.x && Math.abs(label.y + label.height / 2 - field.y - field.height / 2) < 1, id + ' follows its label on the same line');
  }
  await form.locator('[name="title"]').fill(title);
  await form.locator('[name="objective"]').fill("验证已打包客户端能真实编排一个本地 Agent 交付、保留 Artifact，并由人类确认完成。");
  await form.locator('[name="workflowTemplateId"]').selectOption(workflow.workflowTemplate.id);
  await form.locator('#task-members').click();
  await form.locator('#task-members').fill(team.team.name);
  await form.locator('#task-members').press('ArrowDown');
  assert.equal(await page.locator(':focus').getAttribute('data-add-extension'), team.team.id);
  await page.keyboard.press('Enter');
  await form.locator(`[data-select-manager="${manager.agent.id}"]`).click();
  assert.equal(await form.locator("#node-assignment-panel").count(), 0);
  assert.equal(await form.locator('[name^="nodeAssignment_"]').count(), 0);
  await form.getByRole("button", { name: "保存并开始", exact: true }).click();
  await form.waitFor({ state: "detached" });

  const started = await waitFor("Task 和 Run 创建", async () => {
    const bootstrap = await api(page, "/api/bootstrap");
    const task = bootstrap.tasks.find((item) => item.title === title);
    const run = bootstrap.runs.find((item) => item.taskId === task?.id);
    return task && run ? { task, run } : null;
  });
  await page.locator('#collaboration-mode').waitFor();
  assert.equal(await page.locator('#console-mode').count(),0);
  if (!await page.locator('#workspace-details').isVisible()) await page.locator('[data-toggle-task-details]').click();
  const activeMember = page.locator('.task-member-row').filter({has:page.locator(`[data-task-member-detail="${worker.agent.id}"]`)});
  const runningDot = activeMember.locator('.member-running-dot');
  await runningDot.waitFor({timeout:20000});
  assert.equal(await runningDot.evaluate(el=>{const reference=document.createElement('i');reference.style.backgroundColor='var(--live)';el.append(reference);const matches=getComputedStyle(el).backgroundColor===getComputedStyle(reference).backgroundColor;reference.remove();return matches;}),true,'running is expressed by the live green token, independent of selection');
  const activeTrace = await activeMember.locator('[data-stop-execution]').getAttribute('data-stop-execution');
  await openMemberConsole(page, worker.agent.id);
  await page.locator(`#console-panel [data-stop-execution="${activeTrace}"]`).waitFor();
  await page.screenshot({path:join(evidenceRoot,'packaged-running-role.png')});
  const workspace = await waitFor("打包 Agent 协作、Artifact 与经理复核", async () => {
    const current = await api(page, `/api/runs/${started.run.id}/workspace`);
    return current.run.status === "awaiting_acceptance" ? current : null;
  });
  assert.equal(await page.locator('#console-panel:modal').count(),1);
  await page.keyboard.press('Escape');
  await page.locator('#console-panel').waitFor({state:'hidden'});
  const artifact = workspace.artifacts.find((item) => item.name === "docs/packaged/report.md");
  assert.equal(workspace.run.task.taskWorkspacePath, join(workspaceRoot, "tasks", started.task.id));
  assert.ok(artifact, "the worker must create a trace-bound Artifact");
  const content = await api(page, `/api/runs/${started.run.id}/artifacts/${artifact.id}/content`);
  assert.match(content.content, /Packaged Beta evidence/);
  assert.ok(workspace.run.acceptanceRequest?.traceId);
  assert.equal(workspace.traces.some((trace) => trace.type === "delivery_review"), false);
  const report = workspace.messages.find(message => message.traceId === workspace.run.acceptanceRequest.traceId && message.kind === 'manager_decision').content;
  assert.equal(workspace.run.acceptanceReport, report);
  assert.notEqual(report, workspace.run.acceptanceRequest.summary);
  const rosterBefore = (await packagedCli(['tasks','members',started.task.id])).members;
  const extra = await api(page, '/api/agents', {method:'POST',body:{name:'临时协作成员',kind:'business',runtime:{profileId:connection.id}}});
  const rosterFile = join(evidenceRoot,'roster.json');
  const setRoster = async ids => {
    await writeFile(rosterFile,JSON.stringify({memberAgentIds:ids}));
    await packagedCli(['tasks','members',started.task.id,'--file',rosterFile]);
  };
  const originalIds = rosterBefore.map(member=>member.id);
  await setRoster([...originalIds,extra.agent.id]);
  const cliRow = (await packagedCli(['tasks','list','--search',title])).items.find(task=>task.id===started.task.id);
  const cliDetail = await packagedCli(['tasks','get',started.task.id]);
  assert.deepEqual(cliRow.members,cliDetail.members);
  assert.ok(cliRow.members.some(member=>member.id===extra.agent.id && member.name===extra.agent.name));
  assert.equal(cliRow.memberCount,originalIds.length+1);
  await setRoster(originalIds);
  assert.ok(!(await packagedCli(['tasks','get',started.task.id])).members.some(member=>member.id===extra.agent.id));
  console.log('PASS CLI membership writes are visible in task list and detail');
  const artifactRequests = [];
  const watchArtifacts = request => { if (new URL(request.url()).pathname.endsWith('/artifacts')) artifactRequests.push(request.url()); };
  page.on('request',watchArtifacts);
  try {
    await page.goto(urlFor(page,'/inbox'));
    await page.locator('[data-inbox-select="' + started.task.id + '"]').click();
    const preview = page.locator('#inbox-preview-content');
    await preview.getByText('经理总结',{exact:true}).waitFor();
    assert.equal(await preview.locator('.inbox-summary p').textContent(),report);
    assert.equal(await preview.locator('.inbox-file-chip, .inbox-files, .inbox-criteria').count(),0);
    assert.deepEqual(artifactRequests,[]);
  } finally { page.off('request',watchArtifacts); }
  assert.deepEqual(workspace.run.task.nodeAssignments, {});
  assert.ok(workspace.traces.some(trace => trace.type === "node" && trace.agentId === worker.agent.id && trace.status === "completed"), "manager must select the actual frozen business member");

  await page.goto(urlFor(page, `/runs/${started.run.id}`));
  const openCompletion = page.locator("[data-open-completion-confirm]");
  await openCompletion.waitFor({ timeout: 60000 });
  assert.equal(await page.locator('.workspace-summary [data-open-completion-confirm]').count(), 1);
  assert.equal(await page.locator('.workspace-acceptance').count(), 0);
  assert.equal(await page.locator('#collaboration-panel .collaboration-review').count(), 0, 'manager conclusion is a normal collaboration message, never a pinned duplicate panel');
  assert.equal(await page.locator('[data-stop-inquiries]').count(), 0);
  // Check inquiry submission without consuming the pending acceptance used below.
  const messagesPath = '**/api/runs/' + started.run.id + '/messages';
  const submissions = [];
  const observeSend = async route => {
    submissions.push(route.request().postDataJSON());
    await route.fulfill({status:409,json:{error:'fixture keeps the original acceptance'}});
  };
  await page.route(messagesPath,observeSend);
  try {
    const input = page.locator('#instruction-text');
    const resume = page.locator('[data-resume-run], [data-resume-instruction]');
    assert.equal(await resume.count(), 0);
    await input.fill('请解释交付结果');
    await input.press('Enter');
    await waitFor('普通发送仅答疑', () => submissions.length === 1);
    assert.equal(submissions[0].resumeExecution, undefined);
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(800, 560));
    await page.locator('[data-send-instruction]:enabled').waitFor();
    assert.equal(await resume.count(), 0);
    assert.ok(await openCompletion.isVisible());
  } finally {
    await page.unroute(messagesPath,observeSend);
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1320, 860));
    await page.reload();
    await openCompletion.waitFor();
  }
  await openCompletion.click();
  const completion = page.locator("#confirm-completion");
  await completion.waitFor();
  assert.equal(await page.locator(".completion-review p").textContent(),report);
  assert.equal(await page.locator("#directory-mode .tab-count").count(),0);
  assert.equal(await completion.isDisabled(), true, "a model/manager pass must not complete the Task before human acknowledgement");
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(800, 560));
  const confirmBounds = await completion.boundingBox();
  assert.ok(confirmBounds && confirmBounds.y + confirmBounds.height <= await page.evaluate(() => innerHeight), "short-window human action stays visible");
  await page.screenshot({ path: join(evidenceRoot, "packaged-human-gate-short.png"), animations: "disabled" });
  await page.locator("#ack-completion").check();
  assert.equal(await completion.isDisabled(), false);
  await completion.click();
  const completed = await waitFor("visible human confirmation", async () => {
    const current = await api(page, `/api/runs/${started.run.id}/workspace?view=summary`);
    return current.run.status === "completed" ? current : null;
  });
  assert.equal(completed.run.confirmedBy, "human_operator");
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1320, 860));
  await page.screenshot({ path: join(evidenceRoot, "packaged-task-completed.png"), animations: "disabled" });
  await checkRecoveryFeedback(page, started.run.id);
  let currentFolders, currentRootSpacing;
  for (const tab of ["collaboration", "directory", "diff", "console"]) {
    if (tab === "console") {
      await page.locator('#directory-mode').press('3');
      await page.locator('#console-panel:modal').waitFor();
    } else await page.locator(tab === "directory" ? '#directory-mode' : `[data-ws-tab="${tab}"]`).click();
    if (tab === "directory") {
      for(const path of ['docs','docs/packaged','docs/other','docs/empty']){
        const folder=page.locator(`[data-directory-path="${path}"]`);await folder.waitFor();if(!await folder.evaluate(el=>el.open))await folder.locator(':scope > summary').click();
      }
      await page.locator('[data-select-working-file="docs/packaged/report.md"]').waitFor();
      await page.locator('[data-select-working-file="docs/other/context.md"]').click();
      const reader = page.locator('#working-directory-panel .markdown-preview');
      await reader.waitFor();
      await reader.evaluate(el => { el.scrollTop = 152; });
      currentFolders = (await page.locator('#working-directory-panel .explorer-folder > summary').allTextContents()).map(text=>text.replaceAll('›','').trim()).filter(text=>text!=='empty');
      assert.deepEqual(await page.locator('.file-source-switch [data-ws-tab]').allTextContents(), ['当前文件', '变更']);
      assert.equal(await page.locator('#working-directory-panel .artifact-files .file-source-switch').count(), 1, 'file sources stay in the tree header');
      currentRootSpacing = await page.evaluate(() => {
        const style = getComputedStyle(document.querySelector('#working-directory-panel .artifact-root'));
        return {marginBottom:style.marginBottom, paddingBottom:style.paddingBottom};
      });
      assert.equal(await page.locator('[data-ws-tab="artifacts"], #artifact-snapshots-panel').count(), 0);
      const titleBox = await page.locator('.workspace-title h3').boundingBox(), backBox = await page.getByRole('button', { name: '返回任务列表', exact: true }).boundingBox();
      assert.ok(titleBox.x - backBox.x - backBox.width >= 10, 'back icon and title have deliberate spacing');
    }
    if (tab === "diff") {
      await page.locator('[data-diff-directory="docs"]').waitFor();
      assert.equal(await page.locator('#working-diff-panel details[open]').count(), 0);
      assert.equal(await page.locator('[data-select-diff="docs/packaged/report.md"]').count(), 0);
      for (const path of ['docs','docs/packaged']) await page.locator(`[data-diff-directory="${path}"] > summary`).click();
      await page.locator('[data-select-diff="docs/packaged/report.md"]').waitFor();
      assert.deepEqual((await page.locator('#working-diff-panel .explorer-folder > summary').allTextContents()).map(text=>text.replaceAll('›','').trim()), currentFolders);
      assert.equal(await page.locator('.source-control-group h4').count(), 0);
      assert.equal(await page.locator('#working-diff-panel .artifact-root').filter({ hasText: '没有更改' }).count(), 0, 'directory roots never repeat no-change messages');
      const diffRootSpacing = await page.locator('#working-diff-panel .artifact-root').evaluateAll(roots => roots.map(root => {
        const style = getComputedStyle(root); return {marginBottom:style.marginBottom, paddingBottom:style.paddingBottom};
      }));
      for (const spacing of diffRootSpacing) assert.deepEqual(spacing, currentRootSpacing, 'file changes and current files share compact root spacing');
      await page.locator('[data-select-diff="docs/packaged/report.md"]').click();
      await page.locator('#working-diff-panel .source-diff-add').first().waitFor();
      await page.locator('.source-diff-reader').evaluate(el => { el.scrollTop = 257; });
      await page.locator('#working-diff-panel [data-diff-directory="docs/packaged"] > summary').click();
      const reads = [];
      const observe = request => {
        const path = new URL(request.url()).pathname;
        if (path.includes('/working-directory')) reads.push(path);
      };
      page.on('request', observe);
      await appendFile(join(completed.run.task.workspacePath,'docs/other/context.md'),'\nFILE_REENTRY_FRESH\n');
      // Both file tabs revalidate on entry once the five-second cache window expires.
      await new Promise(resolve => setTimeout(resolve, 5100));
      const fileReload = page.waitForResponse(r=>r.url().includes('/working-directory/content?path=') && r.ok());
      await page.locator('.file-source-switch [data-ws-tab="directory"]').click();
      await page.locator('[data-select-working-file="docs/packaged/report.md"]').waitFor();
      assert.equal(await page.locator('#working-directory-panel .working-file-identity strong').innerText(), 'docs/other/context.md');
      await fileReload;
      await page.locator('#working-directory-panel .markdown-preview').getByText('FILE_REENTRY_FRESH',{exact:true}).waitFor();
      await page.waitForFunction(()=>document.querySelector('#working-directory-panel .markdown-preview')?.scrollTop===152);
      assert.ok(reads.some(path=>path.endsWith('/working-directory')) && reads.some(path=>path.endsWith('/content')));
      reads.length=0;
      assert.equal(await page.locator('[data-select-working-file="docs/packaged/report.md"]').isVisible(), true, 'CHANGE collapse does not collapse current files');
      const revalidated = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/working-directory/diff') && r.ok());
      await page.locator('[data-ws-tab="diff"]').click();
      await revalidated;
      await page.locator('#working-diff-panel .source-diff-add').first().waitFor();
      assert.equal(await page.locator('#working-diff-panel .working-file-identity strong').innerText(), 'docs/packaged/report.md');
      assert.equal(await page.locator('.source-diff-reader').evaluate(el => el.scrollTop), 257);
      assert.deepEqual(reads.filter(path => !path.endsWith('/working-directory/git')).map(path => path.split('/').at(-1)),
        ['changes','diff'], 'apart from Git labels, re-entry reads only changes and the selected patch');
      page.off('request', observe);
      assert.equal(await page.locator('[data-select-diff="docs/packaged/report.md"]').isVisible(), false, 'CHANGE collapse survives switching views');
      const folders=page.locator('#working-diff-panel [data-diff-directory="docs"] > .artifact-tree-list > li > details');
      for(const folder of await folders.all())if(await folder.evaluate(el=>el.open))await folder.locator(':scope > summary').click();
      const rows = await folders.locator(':scope > summary').all();assert.equal(rows.length,2);
      const first = await rows[0].boundingBox(), second = await rows[1].boundingBox();
      assert.ok(second.y-first.y-first.height<=2,'collapsed CHANGE siblings have no reserved group space');
      await page.locator('#working-diff-panel [data-diff-directory="docs/packaged"] > summary').click();
      await page.locator('[data-select-diff="docs/packaged/report.md"]').waitFor();
    }
    if (tab === "console") {
      const latestTrace=[...workspace.traces].sort((a,b)=>Date.parse(b.startedAt)-Date.parse(a.startedAt))[0];
      await assertSingleConsole(page);
      assert.equal(await page.locator('#run-workspace').getAttribute('data-agent-id'), latestTrace.agentId);
      await page.locator(".log-row .log-time").first().waitFor();
      await openMemberConsole(page, worker.agent.id);
      await page.locator(".log-row .log-time").first().waitFor();
      // The fixture emits 75 empty init notifications. Its visible history
      // fits on one page, including the prompt at the start of this call.
      await page.locator('.log-row-trace-prompt').waitFor();
      assert.equal(await page.locator('#trace-stream[data-history-before]').count(), 0, 'hidden init events do not create an extra UI page');
      assert.equal(await page.locator('.log-row-trace-prompt').count(), 1);
      const inputPrompt = page.locator('.prompt-snapshot').first();
      await inputPrompt.locator('summary').click();
      await inputPrompt.locator('.prompt-snapshot-text').waitFor();
      assert.match(await inputPrompt.innerText(), /\[应用系统指令\][\s\S]*\[本轮输入\]/);
      assert.doesNotMatch(await inputPrompt.innerText(), /快照范围以/);
      assert.match(await inputPrompt.innerText(), /Claude Code 会话 ID/);
      assert.notEqual((await inputPrompt.locator('.console-session-id code').innerText()).trim(), '未记录');
      await inputPrompt.locator('summary').click();
      assert.equal(await page.locator('#trace-stream .tool-audit').count(), 0);
      assert.doesNotMatch(await page.locator('#trace-stream').innerText(), /result: Provider 已返回结构化结果|tool_progress: 模型已更新执行进展/);
      assert.equal(await page.locator('#console-panel [data-stop-execution]').count(), 0, 'completed executions cannot be stopped');
      assert.equal(await page.locator('#workspace-details .member-running-dot').count(),0,'completed members no longer expose a running dot');
      await page.locator(".log-row:not(:has(details)) [data-console-content]").first().scrollIntoViewIfNeeded();
      await page.locator('[data-execution-kind="text"]').first().waitFor();
      assert.match(await page.locator('[data-execution-kind="text"]').first().textContent(), /Packaged execution content fixture/);
      assert.equal(((await page.locator('#trace-stream .log-row:not(.log-row-trace-prompt)').allTextContents()).join('\n').match(/Packaged execution content fixture/g) || []).length, 1, 'handoff does not echo TEXT as system output; prompt audit is separate');
      const bash = page.locator('.console-tool-call[data-tool-name="Bash"]').first();
      await bash.scrollIntoViewIfNeeded();
      await bash.getByText('fixture-only command', { exact: true }).waitFor();
      assert.equal(await bash.getAttribute('open'), null, 'Bash command is visible before expanding');
      await bash.locator(':scope > summary').click();
      await bash.locator('[data-execution-kind="output"]').waitFor();
      assert.match(await bash.textContent(), /fixture-only output/);
      await bash.locator(':scope > summary').click();
      const reads = page.locator('.console-tool-call[data-tool-name="Read"]');
      await reads.first().scrollIntoViewIfNeeded();
      await reads.first().getByText('docs/packaged/report.md', { exact: true }).waitFor();
      assert.equal(await reads.first().getAttribute('open'), null, 'grouped Read filename is visible before expanding');
      await reads.first().locator(':scope > summary').click();
      await reads.first().getByText('Done', { exact: true }).waitFor();
      assert.doesNotMatch(await reads.first().textContent(), /fixture read body must stay hidden/);
      await reads.nth(1).locator(':scope > summary').click();
      await reads.nth(1).getByText('ENOENT: missing.md', { exact: true }).waitFor();
      assert.doesNotMatch(await reads.nth(1).textContent(), /Done/);
      const write = page.locator('.console-tool-call[data-tool-name="Write"]').first();
      await write.scrollIntoViewIfNeeded();
      await write.getByText('docs/packaged/report.md', { exact: true }).waitFor();
      assert.equal(await write.getAttribute('open'), null);
      await write.locator(':scope > summary').click();
      await write.getByText('写入内容', { exact: true }).waitFor();
      assert.match(await write.locator('[data-execution-kind="input"] code').textContent(), /# Packaged Beta evidence\n<tag> remains literal fixture text/);
      assert.equal(await write.locator('tag').count(), 0, 'Write content is escaped source text');
      await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(800, 600));
      await write.scrollIntoViewIfNeeded();
      await assertSingleConsole(page);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({ path: join(evidenceRoot, 'packaged-console-tools-narrow.png') });
      await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1320, 860));
      console.log('PASS collapsed Bash/Read/Write summaries, grouped Read Done/error, literal Write content and narrow Console');
      assert.equal(await page.locator('details.console-execution').count(),0);
      await page.locator('[data-close-task-console]').click();
      await page.locator('#working-diff-panel').waitFor();
      assert.equal(await page.locator('.workspace-summary [data-toggle-task-details]').count(), 1);
      const overview = page.locator('#workspace-details');
      const toggle = page.locator('.workspace-summary [data-toggle-task-details]');
      if (!await overview.isVisible()) await toggle.click();
      await overview.locator(`[data-task-member-detail="${worker.agent.id}"]`).click();
      await page.locator('#modal-content [data-member-runtime]').getByText('Claude Code',{exact:true}).waitFor();
      await checkMemberRuntimeLayout(page);
      assert.equal(await page.locator('#modal-content').getByText('近 30 天用量',{exact:true}).count(),0);
      await page.locator('#modal-content [data-close-modal]').click();
      const usageRow = overview.locator('.workspace-properties > div').filter({has:page.getByText('Token 用量',{exact:true})});
      await usageRow.locator('dd').waitFor();
      assert.ok((await usageRow.locator('dd').getAttribute('title')).length);
      assert.equal(await overview.locator('[data-workspace-disclosure="usage"]').count(),0);
      await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(800, 600));
      await usageRow.scrollIntoViewIfNeeded();
      assert.ok(await usageRow.locator('dd').evaluate(node => node.getBoundingClientRect().right <= innerWidth && node.scrollWidth <= node.clientWidth + 1));
      await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1320, 860));
      if (!await overview.isVisible()) await toggle.click();
      await overview.locator(`[data-task-member-console="${worker.agent.id}"]`).click();
      await page.locator('#console-panel:modal .log-row').first().waitFor();
      assert.equal(await page.locator(".log-row:has(.log-time)").first().evaluate((row) => row.querySelector(".log-body").getBoundingClientRect().right <= row.querySelector(".log-time").getBoundingClientRect().left), true, "console timestamp remains right-aligned without overlapping the message");
      await page.locator('[data-console-latest]').click();
      await page.waitForFunction(() => !document.querySelector('.console-history-controls [role="status"]'));
      assert.equal(await page.locator('.log-row-trace-prompt').count(), 1, 'latest includes the prompt when its whole visible history fits');
      await page.locator('.log-row:not(:has(details)) [data-console-content]').first().scrollIntoViewIfNeeded();
      await page.locator('[data-execution-kind="text"]').first().waitFor();
    }
    await page.screenshot({ path: join(evidenceRoot, `packaged-workspace-${tab}.png`), animations: "disabled" });
  }
  await page.locator('[data-close-task-console]').click();
  if (await page.locator('#workspace-details').isVisible()) await page.locator('[data-toggle-task-details]').click();
  await page.locator('#working-diff-panel').waitFor();
  await page.locator('#working-diff-panel [data-select-diff="docs/packaged/report.md"]').waitFor();
  await page.locator('.file-source-switch [data-ws-tab="directory"]').click();
  const work = completed.run.task.workspacePath;
  const checkout = join(work, 'linked-checkout');
  await execute('git',['-C',work,'worktree','add','--detach',checkout,'HEAD']);
  try {
    await writeFile(join(checkout,'proof.txt'),'linked checkout proof\n');
    for (const phase of ['unstaged','staged','committed']) {
      if (phase === 'staged') await execute('git',['-C',checkout,'add','proof.txt']);
      if (phase === 'committed') await execute('git',['-C',checkout,'-c','user.name=Fixture','-c','user.email=fixture@localhost','-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','-m','fixture']);
      await page.locator('.file-source-switch [data-ws-tab="diff"]').click();
      await page.locator("[data-refresh-changes]:enabled").click();
      if (phase === 'unstaged') {
        const summary = page.locator('[data-diff-directory="linked-checkout"] > summary');
        const head = (await execute('git', ['-C', checkout, 'rev-parse', 'HEAD'])).stdout.trim().slice(0, 8);
        await summary.locator('.file-git-label').filter({hasText: head}).waitFor();
        await summary.click();
      }
      await page.locator('[data-select-diff="linked-checkout/proof.txt"]').click();
      await page.locator('#working-diff-panel .source-diff-add').filter({hasText:'linked checkout proof'}).first().waitFor();
      await page.locator('.file-source-switch [data-ws-tab="directory"]').click();
    }
    console.log('PASS linked worktree unstaged, staged and committed changes in task center');
  } finally { await execute('git',['-C',work,'worktree','remove','--force',checkout]); }
  const many = join(work,'many-changes');
  await mkdir(many);
  try {
    await Promise.all(Array.from({length:205},(_,i)=>writeFile(join(many,`file-${100+i}.txt`),`page proof ${i}`)));
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 740));
    await page.locator('.file-source-switch [data-ws-tab="diff"]').click();
    await page.locator("[data-refresh-changes]:enabled").click();
    const folder = page.locator('[data-diff-directory="many-changes"]');
    await folder.waitFor();
    assert.equal(await folder.locator('[data-select-diff]').count(),0);
    await folder.locator('summary').press('Enter');
    const more = folder.locator('[data-more-diff]');
    await more.waitFor();
    assert.equal(await folder.locator('[data-select-diff]').count(),100);
    await more.click();
    assert.equal(await folder.locator('[data-select-diff]').count(),200);
    await more.click();
    assert.equal(await folder.locator('[data-select-diff]').count(),205);
    assert.equal(await more.count(),0);
    await folder.locator('[data-select-diff="many-changes/file-304.txt"]').click();
    await page.locator('#working-diff-panel .source-diff-add').filter({hasText:'page proof 204'}).first().waitFor();
    await folder.locator('summary').click();
    await folder.locator('[data-select-diff]').first().waitFor({state:'detached'});
    await page.locator('.file-source-switch [data-ws-tab="directory"]').click();
    console.log('PASS folded changes, keyboard expansion, 3 pages, last diff and collapse');
  } finally {
    await rm(many,{recursive:true,force:true});
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1320, 860));
  }
  await page.locator('.file-source-switch [data-ws-tab="diff"]').click();
  await page.locator('[data-select-diff="docs/packaged/report.md"]').click();
  await page.locator('#working-diff-panel .source-diff-add').first().waitFor();
  await page.locator('.file-source-switch [data-ws-tab="directory"]').click();
  await page.locator('[data-select-working-file="docs/packaged/report.md"]').click();
  await page.locator("#working-directory-panel .markdown-preview").waitFor();
  await page.waitForFunction(() => document.querySelector('.working-flowchart')?.naturalWidth > 0);
  assert.equal(await page.locator('#working-directory-panel .markdown-preview p br').count(), 120, 'single newlines in the report stay visible');
  const illustration = page.locator('.markdown-preview img[alt="relative image"]');
  assert.equal(await illustration.evaluate(img => new URL(img.src).searchParams.get('path')), 'docs/other/示例 图.png');
  await illustration.evaluate(img => img.decode());
  await page.locator('[data-working-mode="source"]').click();
  assert.match(await page.locator('.code-preview').innerText(), /flowchart LR/);
  const previewButton = page.locator('[data-working-mode="preview"]');
  assert.equal(await previewButton.innerText(), '');
  assert.ok(await previewButton.evaluate(node => node === document.activeElement));
  assert.equal(await previewButton.getAttribute('aria-label'), '预览');
  await previewButton.click();
  await page.locator('.working-flowchart').waitFor();
  await page.locator('[data-select-working-file="docs/packaged/preview.html"]').click();
  await page.frameLocator('.working-html-preview').getByRole('heading', {name:'Preview fixture'}).waitFor();
  await page.locator('[data-working-mode="source"]').click();
  assert.match(await page.locator('.code-preview').innerText(), /<h1>Preview fixture<\/h1>/);
  await page.locator('[data-select-working-file="docs/packaged/report.md"]').click();
  await page.waitForFunction(() => document.querySelector('.working-flowchart')?.naturalWidth > 0);
  const reportPath = join(completed.run.task.workspacePath, 'docs/packaged/report.md');
  const original = await readFile(reportPath);
  // Electron owns DownloadItem events; a browser Page 'download' event is not
  // the acceptance signal. Only redirect the native save destination into the
  // disposable fixture, then verify the real completed file.
  const savedFile = join(evidenceRoot, 'selected-file-download.md');
  await desktop.evaluate(({ BrowserWindow }, destination) => {
    globalThis.__afSelectedFileDownload = null;
    BrowserWindow.getAllWindows()[0].webContents.session.once('will-download', (_event, item) => {
      item.setSavePath(destination);
      item.once('done', (_event, state) => { globalThis.__afSelectedFileDownload = { state, name: item.getFilename(), path: item.getSavePath() }; });
    });
  }, savedFile);
  await page.locator('[data-download-working-file]').click();
  const download = await waitFor('Electron native file download', () => desktop.evaluate(() => globalThis.__afSelectedFileDownload), 20000);
  assert.equal(download.state, 'completed'); assert.equal(download.name, 'report.md'); assert.equal(download.path, savedFile);
  assert.deepEqual(await readFile(savedFile), original);
  const downloadUrl = urlFor(page, `/api/runs/${started.run.id}/working-directory/content?download=1&path=docs%2Fpackaged%2Freport.md`);
  assert.equal((await fetch(downloadUrl)).status, 401, 'download requires the normal administrator session');
  const downloaded = await page.request.get(downloadUrl);
  assert.match(downloaded.headers()['content-disposition'], /^attachment;/);
  assert.equal(downloaded.headers()['content-type'], 'application/octet-stream');
  assert.equal(downloaded.headers()['cache-control'], 'no-store');
  assert.deepEqual(await downloaded.body(), original);
  const binaryName = "下载 '样例'.bin", binary = Buffer.alloc(600 * 1024, 0xab);
  await writeFile(join(completed.run.task.workspacePath, 'docs/packaged', binaryName), binary);
  const binaryResponse = await page.request.get(urlFor(page, `/api/runs/${started.run.id}/working-directory/content?download=1&path=${encodeURIComponent('docs/packaged/' + binaryName)}`));
  assert.equal(binaryResponse.status(), 200);
  assert.ok(binaryResponse.headers()['content-disposition'].includes("filename*=UTF-8''" + encodeURIComponent(binaryName).replaceAll("'", '%27')));
  assert.deepEqual(await binaryResponse.body(), binary, 'binary download is complete beyond the text-preview limit');
  for (const path of ['docs/.env', '../package.json', 'docs/packaged/missing.md']) {
    const denied = await page.request.get(urlFor(page, `/api/runs/${started.run.id}/working-directory/content?download=1&path=${encodeURIComponent(path)}`));
    assert.equal(denied.status(), 400);
  }
  await unlink(reportPath);
  await page.locator('[data-download-working-file]').click();
  await page.locator('#toast.error').filter({ hasText: '下载失败' }).waitFor();
  assert.ok(page.url().endsWith(`/runs/${started.run.id}`), 'failed download stays on the task');
  await writeFile(reportPath, original);
  // Restore the preview explicitly after the missing-file download fixture.
  await page.locator('[data-select-working-file="docs/packaged/report.md"]').click();
  await page.locator("#working-directory-panel .markdown-preview").waitFor();
  console.log('PASS selected-file download preserves bytes/name, streams binary beyond preview limit, enforces authentication/path boundaries and reports missing files in place');
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(800, 560));
  await page.waitForFunction(() => innerWidth === 800 && innerHeight === 560);
  const reader = await page.locator("#working-directory-panel .markdown-preview").boundingBox();
  assert.ok(reader && reader.height >= 100, "short-window file reader retains usable height");
  assert.equal(await page.locator('[data-refresh-directory]').innerText(),'');
  assert.equal(await page.locator('[data-refresh-directory]').getAttribute('aria-label'),'刷新当前文件');
  assert.equal(await page.locator('.workspace-tools [data-refresh-directory]').count(),1);
  assert.equal(await page.locator('#working-directory-panel .artifact-viewer-head [data-download-working-file]').count(),1);
  assert.equal(await page.locator('#working-directory-panel > .directory-toolbar').count(),0);
  await page.waitForFunction(() => {
    const bar=document.querySelector('#run-workspace .workspace-toolbar');
    const button=bar?.querySelector('[data-refresh-directory]');
    if (!button || !bar.clientWidth) return false;
    return Math.abs(bar.getBoundingClientRect().right-button.getBoundingClientRect().right)<=20 && getComputedStyle(bar).borderBottomWidth==='1px';
  });
  await page.screenshot({ path: join(evidenceRoot, "packaged-file-short.png"), animations: "disabled" });
  // Complete the automatic Git refresh after the reader has switched back to current files.
  const changesRoute = '**/working-directory/changes';
  const gate = Promise.withResolvers();
  const reads = [];
  const observe = request => {
    const url = new URL(request.url());
    // Inline Markdown images reload with the reader, independently of directory and diff queries.
    if (request.resourceType() === 'image' && url.searchParams.get('raw') === '1') return;
    const path = url.pathname;
    if (path.includes('/working-directory')) reads.push(path.split('/working-directory')[1]);
  };
  // Exercise switching tabs during stale revalidation, outside the warm window.
  await new Promise(resolve => setTimeout(resolve, 5100));
  page.on('request', observe);
  await page.route(changesRoute, async route => { await gate.promise; await route.continue(); });
  try {
    await Promise.all([page.waitForRequest(changesRoute), page.locator('.file-source-switch [data-ws-tab="diff"]').click()]);
    await page.locator('.file-source-switch [data-ws-tab="directory"]').click();
    const response = page.waitForResponse('**/working-directory/diff?*');
    gate.resolve();
    await (await response).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(reads.filter(path=>path==='/changes'||path==='/diff'), ['/changes', '/diff']);
    assert.ok(reads.includes(''), 'return to current files revalidates the directory');
    assert.equal(await page.locator('#working-diff-panel .file-source-switch').count(), 0);
    assert.equal(await page.locator('[data-refresh-directory]').isEnabled(), true);
    reads.length = 0;
    await Promise.all([page.waitForResponse('**/working-directory/content?*'), page.locator('[data-refresh-directory]').click()]);
    await page.locator('#working-directory-panel .markdown-preview').waitFor();
    assert.ok(reads.includes('') && reads.includes('/content'));
    assert.ok(reads.every(path => path === '' || path === '/content' || path === '/git'));
  } finally {
    gate.resolve();
    await page.unroute(changesRoute);
    page.off('request', observe);
  }
  console.log('PASS independent file selections, reading positions, lazy loads and scoped refresh in wide and narrow windows');
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1320, 860));
  await page.getByRole('button', { name: '返回任务列表', exact: true }).click();
  await page.goto(urlFor(page, '/settings/general'));
  const taskShortcut = page.locator('[data-search-shortcut="tasks"]');
  const chatShortcut = page.locator('[data-search-shortcut="chats"]');
  assert.equal(await taskShortcut.inputValue(), 'P');
  await taskShortcut.fill('7');
  assert.equal(await taskShortcut.inputValue(),'P');
  await taskShortcut.fill('aa');
  assert.equal(await taskShortcut.inputValue(),'P');
  assert.equal(await page.locator('.shortcut-binding select').first().locator('option').allTextContents().then(values=>values.join()),'CMD');
  await taskShortcut.fill('z');
  await page.waitForFunction(() => document.querySelector('[data-search-shortcut="tasks"]').value === 'Z' && !document.querySelector('[data-search-shortcut="tasks"]').disabled);
  await page.keyboard.press('Meta+z');
  await page.getByRole('heading',{name:'搜索任务',exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await taskShortcut.fill('p');
  await taskShortcut.fill('k');
  await page.waitForFunction(() => document.querySelector('[data-search-shortcut="chats"]').value === 'P');
  await page.reload();
  assert.equal(await taskShortcut.inputValue(), 'K');
  const hints = page.locator('.command-hints:popover-open');
  await taskShortcut.focus();
  await page.keyboard.press('Meta');
  await page.waitForTimeout(1050);
  assert.equal(await hints.count(),0);
  for (const [width, theme] of [[1320,'light'],[720,'dark']]) {
    await desktop.evaluate(({ BrowserWindow },width) => BrowserWindow.getAllWindows()[0].setContentSize(width,760),width);
    await page.emulateMedia({colorScheme:theme});
    await page.keyboard.down('Meta');
    await page.waitForTimeout(250);
    assert.equal(await hints.count(),0);
    await hints.waitFor({timeout:3000});
    assert.equal(await hints.locator('dt').first().innerText(),'搜索任务');
    assert.equal(await hints.locator('dd').first().textContent(),'⌘K');
    assert.ok(await taskShortcut.evaluate(el=>document.activeElement===el));
    assert.ok(await hints.evaluate(el=>{
      const box=el.getBoundingClientRect();
      return box.left>=0 && box.right<=innerWidth && box.top>=0 && box.bottom<=innerHeight &&
        getComputedStyle(el).pointerEvents==='none' && getComputedStyle(el).backgroundColor!=='rgba(0, 0, 0, 0)';
    }));
    await page.keyboard.up('Meta');
    assert.equal(await hints.count(),0);
  }
  await page.keyboard.down('Meta');
  await hints.waitFor({timeout:3000});
  await page.keyboard.press('Escape');
  assert.equal(await hints.count(),0);
  await page.keyboard.up('Meta');
  await page.keyboard.down('Meta');
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  await page.waitForTimeout(1100);
  assert.equal(await hints.count(),0);
  await page.keyboard.up('Meta');
  await page.emulateMedia({colorScheme:null});
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1320, 860));
  await page.keyboard.down('Meta');
  await page.keyboard.press('k');
  await page.waitForTimeout(1050);
  assert.equal(await hints.count(),0);
  await page.keyboard.up('Meta');
  await page.keyboard.press('Escape');
  console.log('PASS Command hold, release, chord cancellation, focus retention and configured keys in wide and narrow windows');
  await page.keyboard.press('Meta+k');
  await page.getByRole('heading', {name:'搜索任务',exact:true}).waitFor({state:'attached'});
  await page.keyboard.press('Escape');
  await page.locator('[data-reset-shortcuts]').click();
  await page.waitForFunction(() => document.querySelector('[data-search-shortcut="tasks"]').value === 'P');
  await page.keyboard.press('Meta+Shift+k');
  await page.getByRole('heading',{name:'搜索或执行命令',exact:true}).waitFor({state:'attached'});
  await page.keyboard.press('Escape');
  await page.goto(urlFor(page,'/tasks'));
  const searchPage = '**/api/tasks?archived=false&pageSize=100&page=*';
  const taskRow = (title, status, updatedAt) => ({id:title, title, status, updatedAt});
  await page.route(searchPage, route => {
    const pageNumber = Number(new URL(route.request().url()).searchParams.get('page'));
    const tasks = pageNumber === 1 ? [taskRow('Finished','done','2026-04-03'), taskRow('Running','running','2026-04-01')]
      : [taskRow('Answer','awaiting_human','2026-03-01'), taskRow('Newer running','running','2026-04-02')];
    return route.fulfill({json:{page:pageNumber,totalPages:2,tasks}});
  });
  try {
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 700));
    await page.keyboard.press('Meta+p');
    const labels = page.locator('#command-results [role=option] > span:nth-child(2)');
    await labels.nth(3).waitFor();
    assert.deepEqual(await labels.allTextContents(), ['Answer','Newer running','Running','Finished']);
    const tones = await page.locator('#command-results .command-status').evaluateAll(nodes => nodes.map(node => {
      const icon = document.createElement('span');
      icon.className = 'task-state-icon';
      icon.dataset.statusTone = node.dataset.statusTone;
      document.body.append(icon);
      const matches = getComputedStyle(icon).color === getComputedStyle(node).color;
      icon.remove();
      return matches ? node.dataset.statusTone : 'mismatch';
    }));
    assert.deepEqual(tones, ['attention','running','running','done']);
    await page.locator('#command-query').fill('absent-title');
    await page.locator('#command-results').getByText('没有匹配结果').waitFor();
    await page.keyboard.press('Escape');
    const chatsPage = '**/api/communications?page=1';
    const member = {id:'a', name:'A', color:'blue'};
    const preview = '最新消息 <b>文本</b>'.repeat(30);
    await page.route(chatsPage, route => route.fulfill({json:{totalPages:1,conversations:[
      {id:'g',kind:'group',name:'项目组',members:[member],preview,unreadCount:3},
      {id:'a',kind:'agent',targetId:'a',name:'A',members:[{...member,running:true}]}
    ]}}));
    try {
      await page.keyboard.press('Meta+k');
      const options = page.locator('#command-results [role=option]');
      await options.first().locator('.communication-group-avatar').waitFor();
      await options.nth(1).locator('.communication-avatar').waitFor();
      assert.deepEqual(await options.locator('.command-preview').allTextContents(),[preview,'A正在回复']);
      assert.equal(await options.first().locator('.communication-unread').textContent(),'3');
      assert.ok(await options.evaluateAll(rows=>rows.every(row=>row.scrollWidth<=row.clientWidth)));
      await page.keyboard.press('Escape');
    } finally { await page.unroute(chatsPage); }
  } finally {
    await page.unroute(searchPage);
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1320, 860));
  }
  await page.keyboard.press('Meta+p');
  await page.locator('#command-query').fill(title);
  await page.getByRole('option').filter({hasText:title}).waitFor();
  await page.keyboard.press('Enter');
  await page.waitForURL(url => url.pathname === '/runs/' + started.run.id);
  await page.getByRole('button', { name: '返回任务列表', exact: true }).click();
  const search = page.locator('#task-search-form');
  await Promise.all([page.waitForResponse(response=>{const url=new URL(response.url());return url.pathname==='/api/tasks' && url.searchParams.get('search')===title;}),search.locator('[name="name"]').fill(title)]);
  await page.locator(`.task-title-link[data-open-task="${started.task.id}"]`).click();
  await page.getByRole('button', { name: '返回任务列表', exact: true }).click();
  assert.equal(await search.locator('[name="name"]').inputValue(), title, 'back preserves the task search');
  await Promise.all([page.waitForResponse(response=>{const url=new URL(response.url());return url.pathname==='/api/tasks' && url.searchParams.get('search')==='';}),search.locator('[name="name"]').fill('')]);
  const archiveMenu=page.locator('.action-menu').filter({has:page.locator(`[data-archive-task="${started.task.id}"]`)});
  await archiveMenu.locator(':scope > summary').click();
  await archiveMenu.locator(`[data-archive-task="${started.task.id}"]`).click();
  // Archiving confirms through the in-app confirmDialog (never a native dialog).
  const archiveConfirm = page.locator(".modal.confirm-dialog");
  await archiveConfirm.waitFor();
  assert.match(await archiveConfirm.locator(".confirm-dialog-message").textContent(), /归档已完成任务/);
  await archiveConfirm.locator("[data-confirm-dialog-accept]").click();
  await page.getByText("任务已归档，交付记录已保留。", { exact: true }).waitFor();
  await page.locator('[data-task-chip="archived"]').click();
  const restore=page.locator(`[data-unarchive-task="${started.task.id}"]`);
  await restore.waitFor();
  await restore.click();
  await waitFor("Task restored from archive", async () => {
    const restored = await api(page, "/api/bootstrap");
    return restored.tasks.find((task) => task.id === started.task.id)?.archivedAt === null;
  });
  console.log(`PASS packaged local Task → Agent fixture → Artifact → review → visible human confirmation (${started.run.id})`);
  await packagedCli(['auth', 'login', '--username', username, '--password-stdin'], password + '\n');
  const cliTasks = await packagedCli(['tasks', 'list', '--search', title, '--all']);
  assert.ok(cliTasks.items.some(task => task.id === started.task.id));
  assert.ok(cliTasks.items.every(task => !Object.hasOwn(task, 'objective') && !Object.hasOwn(task, 'workflowSnapshot')));
  const detail = await packagedCli(['tasks', 'get', started.task.id]);
  assert.equal(Object.hasOwn(detail, 'team'), false);
  assert.deepEqual(detail.members.map(member=>member.id).sort(), team.team.memberAgentIds.slice().sort());
  assert.deepEqual(detail.workflow, { id: workflow.workflowTemplate.id, name: workflow.workflowTemplate.name });
  assert.deepEqual(detail.manager, { id: manager.agent.id, name: manager.agent.name });
  for (const key of ['memberSnapshots', 'managerSnapshot', 'managerRuntime', 'workflowSnapshot', 'repositoryBindings']) assert.equal(Object.hasOwn(detail, key), false, key);
  const textDetail = await packagedCli(['tasks', 'get', started.task.id], '', undefined, false);
  assert.match(textDetail, new RegExp(`${edition.cli} agents get ${manager.agent.id}`));
  assert.doesNotMatch(textDetail, /memberSnapshots|systemPrompt|managerRuntime|allowedTools/);
  assert.equal((await packagedCli(['workflows', 'get', detail.workflow.id])).name, workflow.workflowTemplate.name);
  assert.equal((await packagedCli(['agents', 'get', detail.manager.id])).name, manager.agent.name);
  const receipt = await packagedCli(['tasks', 'create', '--file', '-'], JSON.stringify({managerAgentId:manager.agent.id, title: 'CLI 创建回执验收', objective: '只创建元数据用于输出检查，不启动模型。', memberAgentIds: team.team.memberAgentIds, workflowTemplateId: workflow.workflowTemplate.id }));
  assert.deepEqual(Object.keys(receipt.task).sort(), ['id', 'status', 'title']);
  assert.equal(receipt.task.status, 'backlog');
  assert.equal((await packagedCli(['tasks', 'get', receipt.task.id])).objective, '只创建元数据用于输出检查，不启动模型。');
  const cliProgress = await packagedCli(['tasks', 'progress', started.task.id]);
  assert.equal(cliProgress.runId, started.run.id);
  assert.equal(cliProgress.runStatus, 'completed');
  assert.ok(cliProgress.participants.every(item => Object.keys(item).sort().join(',') === 'id,name'));
  assert.ok((await packagedCli(['tasks', 'artifacts', started.task.id, '--all'])).items.length > 0);
  assert.ok((await packagedCli(['tasks', 'collaboration', started.task.id, '--all'])).items.length > 0);
  await desktop.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].close());
  try {
    assert.equal(await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),false);
    const hidden = await execute(cliLauncher,['tasks','collaboration',started.task.id,'--json'],{env:{...process.env,HOME:home}});
    assert.ok(JSON.parse(hidden.stdout).data.items.length > 0);
  } finally { await desktop.evaluate(({app})=>app.emit('activate')); }
  console.log('PASS task collaboration via the default installed CLI connection while the window is in the menu bar');
  assert.equal((await packagedCli(['tasks', 'questions', started.task.id])).total, 0);
  console.log('PASS bundled task CLI progressive text/JSON, write receipt, explicit related lookups, progress, collaboration, questions and Artifacts');
  // Use real records with smaller pages so this task exercises history and SSE together.
  const collaborationRoute = '**/api/runs/' + started.run.id + '/collaboration?*';
  await page.route(collaborationRoute, async route => {
    const url = new URL(route.request().url());
    url.searchParams.set('limit','2');
    const response = await route.fetch({url:url.href});
    await route.fulfill({response});
  });
  await page.goto(urlFor(page, `/runs/${started.run.id}`));
  const shortReader = await page.addStyleTag({ content: '.human-message-list { max-height: 100px !important; }' });
  const historyList = page.locator('.human-message-list[data-history-before]');
  await historyList.waitFor();
  const before = await historyList.getAttribute('data-history-before');
  const historyRead = page.waitForResponse(r => new URL(r.url()).searchParams.get('before') === before);
  await page.evaluate(() => {const el=document.querySelector('.human-message-list[data-history-before]');el.scrollTop = 0;el.dispatchEvent(new WheelEvent('wheel',{deltaY:-100}));});
  await historyRead;
  await page.waitForFunction(() => document.querySelectorAll('[data-collaboration-record]').length > 2);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const retainedRow = await page.locator('[data-collaboration-record]').first().getAttribute('data-collaboration-record');
  assert.ok(await page.evaluate(() => {const el=document.querySelector('.human-message-list');el.scrollTop=0;return el.scrollHeight-el.clientHeight>48;}));
  const savedRecord = await page.locator('[data-collaboration-record]').first().elementHandle();
  await page.locator('#instruction-text').fill('cache-draft');
  await page.locator('#directory-mode').click();
  const reentryRead = page.waitForResponse(collaborationRoute);
  await page.locator('#collaboration-mode').click();
  await reentryRead;
  await page.locator('.human-message-list[aria-busy="false"]').waitFor();
  assert.equal(await savedRecord.evaluate(node => node.isConnected), true, 'same Run keeps rendered Markdown');
  assert.equal(await page.locator('#instruction-text').inputValue(), 'cache-draft');
  assert.equal(await page.locator('.human-message-list').evaluate(el => el.scrollTop), 0);
  await page.locator('#instruction-text').fill('');
  const inquiry = await api(page, `/api/runs/${started.run.id}/messages`, {method:'POST', body:{
    content:'PACKAGED_GROUP_INQUIRY', recipientAgentIds:[workspace.run.manager.id,worker.agent.id]
  }});
  const row = page.locator(`[data-collaboration-record="${inquiry.message.id}"]`);
  await row.waitFor();
  assert.equal(await row.locator('header .message-sequence').textContent(), '#'+inquiry.message.sequence);
  assert.equal(await page.locator(`[data-collaboration-record="${retainedRow}"]`).count(),1);
  assert.equal(await page.locator('.human-message-list').evaluate(el => el.scrollTop),0);
  assert.equal(await savedRecord.evaluate(node => node.isConnected), true, 'new messages preserve previous rows');
  await savedRecord.dispose();
  await page.unroute(collaborationRoute);
  await shortReader.evaluate(el => el.remove());
  console.log('PASS new task records arrive while reading history and preserve the scroll position');
  try {
    const pending = await waitFor('one answer delivered', async () => {
      const records = await packagedCli(['tasks','collaboration',started.task.id]);
      const progress = records.items.find(item => item.id === inquiry.message.id)?.replyProgress;
      return progress?.answered === 1 && progress.members.find(member => !member.answerId);
    });
    assert.equal(await row.locator('details,summary,.collaboration-status').filter({hasText:/已回复|已回答|等待回复/}).count(),0);
    assert.doesNotMatch(await row.innerText(), /\d+\s*\/\s*\d+\s*已回复/);
    await openMemberConsole(page, pending.id);
    await page.locator(`#console-panel [data-stop-execution="${pending.traceId}"]`).waitFor();
    await page.locator('[data-close-task-console]').click();
    if (!(await page.locator('.workspace-details').isVisible())) await page.locator('[data-toggle-task-details]').click();
    await waitFor('only the unanswered employee remains active in task details',
      async () => await page.locator('#workspace-details .member-running-dot').count() === 1);
    const member = page.locator('.task-member-row').filter({has:page.locator(`[data-task-member-detail="${pending.id}"]`)});
    await member.locator('.member-running-dot').waitFor();
    await member.locator(`[data-stop-execution="${pending.traceId}"]`).waitFor();
    await page.locator('#collaboration-mode').click();
  } finally { await writeFile(join(evidenceRoot, 'group-inquiry-release'), 'ready'); }
  await waitFor('both consultation replies visible', async () =>
    (await packagedCli(['tasks','collaboration',started.task.id])).items.filter(item => item.replyToMessageId === inquiry.message.id).length === 2);
  await waitFor('both consultation console links rendered',
    async () => await row.locator('[data-open-collaboration-trace]').count() === 2);
  for (const responder of [workspace.run.manager.id,worker.agent.id]) {
    const file = await packagedCli(['tasks','file',started.task.id,'--path',responder+'.html']);
    assert.equal(file.content,'<p>Workspace inquiry</p>');
  }
  console.log('PASS group consultation keeps separate replies and console links without a reply counter');
  const taskPath='/api/runs/'+started.run.id;
  await page.locator('#instruction-text').fill('');
  await pasteDraftImages(page,'task');
  const imageSent=page.waitForResponse(r=>new URL(r.url()).pathname===taskPath+'/messages' && r.request().method()==='POST');
  await page.locator('[data-send-instruction]').click();
  const imageReceipt=await imageSent;
  assert.equal(imageReceipt.status(),201);
  const imageMessage=(await imageReceipt.json()).message;
  await verifyPastedAttachment(page,taskPath,imageMessage);
  await page.locator(`[data-collaboration-record="${imageMessage.id}"] .communication-image-item img`).waitFor();
  console.log('PASS image-only collaboration paste, preview, removal, persisted bytes and inline record');
  return { worker: worker.agent, team: team.team, workspaceRoot, runWorkspace: workspace.run.task.workspacePath };
}

async function runResetAndUnread(page, proof) {
  const externalFile = join(proof.workspaceRoot, "external-user-file.txt");
  await writeFile(externalFile, "disposable work-root file must be deleted");
  const { conversation } = await api(page, "/api/communications", { method: "POST", body: { kind: "agent", targetId: proof.worker.id } });
  await api(page, `/api/communications/${conversation.id}/messages`, { method: "POST", body: { content: "Disposable unread fixture probe", clientRequestId: randomBytes(12).toString("hex") } });
  await waitFor("unread employee reply", async () => (await api(page, "/api/notifications")).communicationUnreadCount === 1);
  await page.keyboard.press('Meta+k');
  const firstMatch = page.getByRole('option').first();
  await firstMatch.waitFor();
  assert.ok((await firstMatch.textContent()).includes(conversation.name));
  assert.equal(await firstMatch.locator('.communication-unread').getAttribute('aria-label'),'1 条未读');
  assert.equal(await firstMatch.locator('.communication-unread').textContent(),'1');
  assert.match(await firstMatch.locator('.command-preview').textContent(), /Packaged unread fixture reply/);
  await page.locator('#command-query').fill(conversation.name);
  await firstMatch.click();
  await page.waitForURL(url => url.pathname === '/communication/' + conversation.id);
  await page.getByLabel("聊天记录", { exact: true }).getByText("Packaged unread fixture reply", { exact: true }).waitFor();
  const consoleButton = page.getByRole('button',{name:'控制台',exact:true});
  assert.equal(await consoleButton.innerText(),'');
  assert.equal(await consoleButton.locator('svg').count(),1);
  await page.locator('[data-chat-heading-avatar]').click();
  await page.locator('dialog[open] [data-member-runtime]').getByText('Claude Code',{exact:true}).waitFor();
  await checkMemberRuntimeLayout(page);
  await page.locator('[data-close-member-detail]').click();
  for (const target of ['.communication-heading button', '.communication-message-avatar', '.communication-message header strong button']) {
    await page.locator(target).first().click();
    await page.locator('.communication-member-detail[open] [data-member-runtime]').getByText('Claude Code',{exact:true}).waitFor();
    await page.locator('[data-close-member-detail]').click();
  }
  assert.equal(await page.locator('.communication-message.from-human header [data-record-member]').count(), 0);
  const directHeaders = page.locator('.communication-message header');
  assert.deepEqual(await directHeaders.locator('strong + .message-sequence').allTextContents(), ['#1', '#2']);
  assert.equal(await directHeaders.locator('.message-sequence + time').count(), 2);
  const speakerColors = await page.locator('.communication-message header strong').evaluateAll(nodes => nodes.map(node=>getComputedStyle(node).color));
  assert.ok(new Set(speakerColors).size >= 2, 'human and employee names use distinguishable accents');
  const alignment=await page.locator('.communication-message').evaluateAll(rows=>rows.map(node=>{ const row=node.getBoundingClientRect(),body=node.querySelector('.communication-body').getBoundingClientRect();return {human:node.classList.contains('from-human'),left:row.left,right:row.right,width:row.width,bodyLeft:body.left,bodyRight:body.right,bodyWidth:body.width}; }));
  const humanAlignment=alignment.find(row=>row.human),employeeAlignment=alignment.find(row=>!row.human);
  assert.ok(Math.abs(humanAlignment.left-employeeAlignment.left)<1,'message dividers span the same fluid record area');
  assert.ok(Math.abs(humanAlignment.bodyRight-humanAlignment.right)<1 && humanAlignment.bodyWidth<=humanAlignment.width*.72+1,'human bubble aligns right and stays within 72% of the row');
  assert.ok(humanAlignment.bodyLeft>employeeAlignment.bodyLeft+15,'packaged human bubbles align right, employee bodies left');
  await page.screenshot({path:join(evidenceRoot,'packaged-communication-colors.png')});
  await waitFor("visible conversation read acknowledgement", async () => (await api(page, "/api/notifications")).communicationUnreadCount === 0);
  // Start with one row to exercise actual history paging in this small fixture.
  // Hold only the newest GET until the single send is confirmed and history is on screen.
  const chatPath = '/api/communications/' + conversation.id;
  const historyRoute = url => url.pathname === chatPath;
  let firstPage = true, holdLatest = false, resumeLatest;
  const gate = new Promise(resolve => { resumeLatest = resolve; });
  await page.route(historyRoute, async route => {
    const url = new URL(route.request().url());
    // A background refresh can race the reload. Keep the first page small until it is visible.
    if (firstPage && !url.searchParams.has('before')) url.searchParams.set('limit','1');
    else if (holdLatest && !url.searchParams.has('before')) await gate;
    await route.continue({url:url.href});
  });
  try {
    await page.reload();
    const messages = page.locator('.communication-messages');
    await messages.locator('[data-chat-message]').first().waitFor();
    assert.equal(await page.locator('.communication-history-loading span').isVisible(),false);
    firstPage = false;
    holdLatest = true;
    const posted = page.waitForResponse(res => new URL(res.url()).pathname === chatPath+'/messages' && res.request().method() === 'POST');
    await page.locator('#communication-input').fill('Single reply after paging');
    await pasteDraftImages(page,'chat');
    await page.locator('#communication-input').press('Enter');
    const sent = (await (await posted).json()).message;
    await verifyPastedAttachment(page,chatPath,sent);
    console.log('PASS chat paste with text, preview, removal and persisted image bytes');
    await page.locator(`[data-chat-message="${sent.id}"]`).waitFor();
    await messages.focus();
    await messages.press('Home');
    await page.locator('.communication-latest').waitFor();
    holdLatest = false;
    resumeLatest();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.communication-message:not(.from-human)')).length === 2, null, {timeout:35000});
    assert.equal(await page.getByText('Single reply after paging',{exact:true}).count(),1);
    console.log('PASS single sent message receives its reply while reading earlier messages');
  } finally { resumeLatest(); await page.unroute(historyRoute); }
  const group = (await api(page, '/api/communications', {method:'POST', body:{kind:'group', name:'Packaged group colors', memberAgentIds:proof.team.memberAgentIds}})).conversation;
  await api(page, `/api/communications/${group.id}/messages`, {method:'POST',body:{content:'Group color fixture',mentionAgentIds:[proof.worker.id],clientRequestId:randomBytes(12).toString('hex')}});
  await waitFor('group fixture reply', async () => (await api(page, `/api/communications/${group.id}`)).messages.some(message=>message.sender.type==='agent'));
  await page.goto(urlFor(page, `/communication/${group.id}`));
  await page.locator('.communication-message:not(.from-human)').waitFor();
  assert.equal(await page.locator('[data-chat-task], [data-stop-discussion]').count(), 0);
  await page.locator('[data-new-chat]').click();
  await page.locator('#chat-group-members').waitFor();
  assert.equal(await page.locator('[name="replyMode"], [name="defaultAgentId"]').count(), 0);
  await page.locator('[data-close-group]').click();
  const editGroup = page.locator('[data-edit-chat-group]');
  const openMembers = !await editGroup.isVisible();
  if (openMembers) await page.locator('[data-toggle-chat-members]').click();
  await editGroup.click();
  await page.locator('[data-close-group]').waitFor();
  assert.equal(await page.locator('[name="replyMode"], [name="defaultAgentId"]').count(), 0);
  await page.locator('[data-close-group]').click();
  if (openMembers && await editGroup.isVisible()) await page.locator('[data-toggle-chat-members]').click();
  await page.locator(`[data-chat-member-detail="${proof.worker.id}"]`).click();
  await page.locator('dialog[open] [data-member-runtime]').getByText('Claude Code',{exact:true}).waitFor();
  await checkMemberRuntimeLayout(page);
  await page.locator('[data-close-member-detail]').click();
  assert.ok((await page.locator('.communication-message header strong').evaluateAll(nodes=>new Set(nodes.map(node=>getComputedStyle(node).color)).size)) >= 2);
  await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(800,650));
  const checkChatHeaders = async () => {
    const headers = page.locator('.communication-message header');
    const numbers = headers.locator('strong + .message-sequence');
    assert.deepEqual(await numbers.allTextContents(), ['#1', '#2']);
    assert.equal(await headers.locator('.message-sequence + time').count(), 2);
    assert.ok(await numbers.evaluateAll(nodes=>nodes.every(node=>{
      const rect=node.getBoundingClientRect();
      return rect.width>0 && rect.right<=node.parentElement.getBoundingClientRect().right+1;
    })));
    assert.equal(await headers.locator('small').count(), 0);
  };
  await checkChatHeaders();
  await page.screenshot({path:join(evidenceRoot,'packaged-group-colors-narrow.png')});
  assert.equal(await page.locator('.communication-main').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1320,860));
  await checkChatHeaders();
  const before = await api(page, "/api/bootstrap");
  await page.goto(urlFor(page, "/settings/workspace"));
  await page.getByRole("button", { name: "清除所有数据", exact: true }).click();
  const form = page.locator("#reset-data-form"), submit = form.getByRole("button", { name: "清除工作目录", exact: true });
  assert.equal(await submit.isDisabled(), true);
  await form.locator('[name="password"]').fill("wrong-disposable-password");
  await form.locator('[name="confirmation"]').fill("清除所有数据");
  await submit.click();
  await form.getByText("当前密码不正确", { exact: true }).waitFor();
  assert.equal((await api(page, "/api/bootstrap")).installationId, before.installationId);
  await form.locator('[name="password"]').fill(password);
  // Reset replaces the document; do not inspect the still-visible old account.
  await Promise.all([page.waitForEvent("domcontentloaded"), submit.click()]);
  await page.waitForFunction(expected => document.querySelector("#account-name")?.textContent === expected, username);
  await waitFor('business reset completed',async()=>(await api(page,'/api/bootstrap')).installationId!==before.installationId);
  assert.equal(await page.evaluate(async () => (await fetch("/api/bootstrap")).status), 200);
  await assert.rejects(access(proof.runWorkspace), /ENOENT/);
  await assert.rejects(access(externalFile), /ENOENT/);
  await page.screenshot({ path: join(evidenceRoot, "packaged-reset-retains-login.png"), animations: "disabled" });
  const after = await api(page, "/api/bootstrap");
  assert.notEqual(after.installationId, before.installationId);
  assert.equal(after.runs.length, 0);
  assert.deepEqual(after.tasks, [], "reset must not recreate a portal task or bundle cwd");
  assert.deepEqual(after.teams, []);
  assert.equal(after.agents.length, 3);
  assert.ok(after.agents.every(employee => !('role' in employee)));
  assert.equal((await api(page, '/api/workflow-templates')).workflowTemplates.length, 1);
  assert.equal(after.agents.some(item => item.id === proof.worker.id), false);
  assert.deepEqual((await api(page, "/api/communications")).conversations, []);
  assert.deepEqual(await api(page, "/api/notifications"), { taskAttentionCount: 0, communicationUnreadCount: 0 });
  console.log("PASS packaged unread acknowledgement, rejected reset password, work-root reset and retained administrator/session/configuration");
}

const launchOptions = {
  executablePath: executable,
  args: [`--user-data-dir=${profile}`],
  // The control plane must use the Electron-bundled Node runtime, not a developer's global `node`.
  env: { ...environment, HOME: home, SHELL: '/bin/zsh', ZDOTDIR: shellRoot, BATON_DB_PATH: inheritedDatabase, BATON_AUTH_DB_PATH: inheritedAuthDatabase, BATON_RUNTIME_CONFIG_ROOT: join(evidenceRoot, "inherited-runtime"), HOST: "0.0.0.0", PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
  timeout: 60000
};
const desktop = await electron.launch(launchOptions);
let ownedOrigin;

async function verifyTrayFocus(page) {
  const reopenFromTray = async () => {
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false);
    // Invoke the actual native Tray menu callback, not app.activate or a fake DOM event.
    await desktop.evaluate(() => globalThis.batonTestTrayMenu.items.find(item => item.label === "打开 Baton").click());
    await page.waitForFunction(() => document.hasFocus());
  };
  await page.goto(urlFor(page, "/tasks"));
  const navigation = page.locator('.nav-item[data-view="tasks"]');
  await navigation.focus();
  await page.keyboard.press("Tab"); await page.keyboard.press("Shift+Tab");
  assert.equal(await navigation.evaluate(node => document.activeElement === node && getComputedStyle(node).outlineWidth === "2px"), true);
  const selectedBackground = await navigation.evaluate(node => getComputedStyle(node).backgroundColor);
  await page.screenshot({ path: join(evidenceRoot, "tray-before-keyboard-focus.png"), animations: "disabled" });
  await reopenFromTray();
  try {
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.nav-item[data-view="tasks"]')).outlineStyle === "none", undefined, { timeout: 5000 });
  } catch (error) {
    await page.screenshot({ path: join(evidenceRoot, "tray-focus-regression.png"), animations: "disabled" });
    throw error;
  }
  assert.equal(await navigation.evaluate(node => document.activeElement === node && node.classList.contains("active")), true, "restoration must retain navigation focus and selection");
  assert.equal(await navigation.evaluate(node => getComputedStyle(node).backgroundColor), selectedBackground);
  await page.screenshot({ path: join(evidenceRoot, "tray-restored-no-ring.png"), animations: "disabled" });
  await page.keyboard.press("Tab"); await page.keyboard.press("Shift+Tab");
  assert.equal(await navigation.evaluate(node => document.activeElement === node && getComputedStyle(node).outlineWidth === "2px" && !node.hasAttribute("data-desktop-restored-focus")), true, "Tab must restore the accessible focus ring");
  await page.screenshot({ path: join(evidenceRoot, "tray-keyboard-ring-restored.png"), animations: "disabled" });
  await reopenFromTray();
  // The focused window receives its restore IPC after the native focus event.
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-desktop-restored-focus'));
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.nav-item[data-view="tasks"]')).outlineWidth === "2px");
  const input = page.locator('#task-search-form [name="name"]');
  await input.fill("unsaved query");
  await input.evaluate(node => node.setSelectionRange(2, 5));
  await reopenFromTray();
  assert.deepEqual(await input.evaluate(node => ({ focused: document.activeElement === node, value: node.value, start: node.selectionStart, end: node.selectionEnd, marked: node.hasAttribute("data-desktop-restored-focus") })), { focused: true, value: "unsaved query", start: 2, end: 5, marked: false });
  await input.fill("");
  await page.goto(urlFor(page, "/settings/general"));
  console.log("PASS native Tray restoration: no stale navigation ring; Tab/Enter rings and text draft/caret preserved");
}

try {
  const page = await desktop.firstWindow({ timeout: 120000 });
  ownedOrigin = new URL(page.url()).origin;
  assert.notEqual(ownedOrigin, "http://127.0.0.1:4310", "packaged client must not attach to Web");
  await desktop.evaluate(({ Tray }) => {
    const original = Tray.prototype.setContextMenu;
    Tray.prototype.setContextMenu = function(menu) { globalThis.batonTestTrayMenu = menu; return original.call(this, menu); };
  });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.locator("#setup-form").waitFor({ timeout: 60000 });
  await page.goto(`${ownedOrigin}/login`);
  await page.locator("#desktop-setup-guidance").waitFor();
  assert.equal(await page.locator("#source-setup-guidance").isVisible(), false);
  assert.equal(await page.locator("#login-help").isVisible(), false);
  assert.doesNotMatch(await page.locator("body").innerText(), /npm run|复用 4310/);
  await desktop.evaluate(({ Menu }) => {
    const navigation = Menu.getApplicationMenu().items.find(item => item.label === "导航");
    navigation.submenu.items.find(item => item.label === "首页 / 重新连接").click();
  });
  await page.locator("#setup-form").waitFor();
  await page.screenshot({ path: join(evidenceRoot, "packaged-first-run-in-app.png"), animations: "disabled" });
  const originalSize=await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getContentSize());
  for (const [width,theme] of [[1320,'light'],[760,'dark']]) {
    await desktop.evaluate(({BrowserWindow,nativeTheme},{width,theme})=>{BrowserWindow.getAllWindows()[0].setContentSize(width,680);nativeTheme.themeSource=theme;},{width,theme});
    const opened=desktop.waitForEvent('window');
    await desktop.evaluate(({Menu})=>Menu.getApplicationMenu().getMenuItemById('about-baton').click());
    const about=await opened;
    await about.locator('[data-dialog-choice="0"]').waitFor();
    const appVersion=await desktop.evaluate(({app})=>app.getVersion());
    assert.equal(await about.locator('[data-dialog-message]').textContent(),'版本 '+appVersion);
    assert.deepEqual(await about.locator('.about-versions dt').allTextContents(),['Electron','Chromium','Node']);
    assert.equal(await about.locator('.about-versions dd').first().evaluate(n=>getComputedStyle(n).fontSize),'12px');
    assert.equal(await about.locator('h1').evaluate(n=>getComputedStyle(n).fontSize),'20px');
    assert.ok(await about.locator('[data-about-icon]').evaluate(n=>n.naturalWidth>0));
    assert.ok(await about.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await about.screenshot({path:join(evidenceRoot,'about-'+theme+'.png')});
    const closed=about.waitForEvent('close');await about.keyboard.press('Escape').catch(()=>{});await closed;
  }
  await desktop.evaluate(({BrowserWindow,nativeTheme},size)=>{BrowserWindow.getAllWindows()[0].setContentSize(...size);nativeTheme.themeSource='system';},originalSize);

  assert.equal(await page.locator('head #baton-desktop-style').count(), 1, 'packaged setup has desktop style before render');
  await page.locator("#username").fill(username);
  await page.locator("#password").fill(password);
  await page.locator("#confirmation").fill("different-password");
  await page.getByRole("button", { name: "创建管理员并进入工作区", exact: true }).click();
  await page.getByText("两次输入的密码不一致。", { exact: true }).waitFor();
  await page.locator("#confirmation").fill(password);
  await page.getByRole("button", { name: "创建管理员并进入工作区", exact: true }).click();
  await page.locator(".sidebar .user-avatar").waitFor({ timeout: 60000 });
  await page.locator("#tasks-view.active").waitFor();
  assert.equal(await page.locator(".sidebar [data-view=inbox]").count(),0);
  await page.waitForURL(/\/tasks$/);
  await page.locator("#project-browser #project-search").waitFor();
  await page.locator("[data-new-project]").first().waitFor();
  assert.equal(await page.locator("[data-new-project]").count(),1);
  assert.equal(await page.locator(".sidebar").evaluate(el=>el.offsetWidth),60);
  const lights = await desktop.evaluate(({BrowserWindow}, url) =>
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === url).getWindowButtonPosition(),page.url());
  const title = await page.locator(".project-head strong").boundingBox();
  assert.ok(title.x >= lights.x + 60 + 12, "keep the title clear of the three native window buttons");
  assert.equal(await page.locator("#toggle-projects, [data-hide-projects], [data-sidebar-new-task], [data-project-id=''] svg").count(),0);
  assert.equal(await page.locator("#topbar-icon").isVisible(),false);
  const sidebarButton = page.locator(".brand [data-toggle-sidebar]");
  await sidebarButton.press("Enter");
  await page.locator(".sidebar .user-avatar").waitFor();
  const brandText = await page.locator(".brand strong").boundingBox(), button = await sidebarButton.boundingBox();
  assert.ok(button.x >= brandText.x + brandText.width);
  assert.ok(Math.abs(button.y + button.height / 2 - brandText.y - brandText.height / 2) < 1);
  assert.ok(await page.locator("#project-browser").isVisible());
  await sidebarButton.click();
  assert.ok(await page.locator("#project-browser").isVisible());
  await page.waitForFunction((expected) => document.querySelector("#account-name")?.textContent === expected, username);
  assert.equal(await page.locator("#account-name").textContent(), username);
  const cliLogin = await packagedCli(['auth', 'login', '--username', username, '--password-stdin'], password + '\n');
  assert.equal(cliLogin.username, username);
  const cliProfiles = await packagedCli(['runtimes', 'list', '--all']);
  const humanProfiles = await packagedCli(['runtimes', 'list'], '', undefined, false);
  assert.match(humanProfiles, /Runtime列表/); assert.match(humanProfiles, /Runtime/); assert.match(humanProfiles, /模型/); assert.ok(!humanProfiles.startsWith('{'));
  assert.deepEqual(cliProfiles.items.map(item => item.provider).sort(), [...RUNTIME_IDS].sort());
  for (const runtime of [{profileId:null},{profileId:cliProfiles.items[0].id,extensionSelection:null},{skillPaths:[]}]) {
    const rejected=await page.evaluate(async body=>{
      const response=await fetch('/api/agents',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      return response.status;
    },{name:'当前协议拒绝探针',runtime});
    assert.equal(rejected,400,'packaged HTTP rejects explicit nulls and obsolete fields');
  }
  for(const input of [
    {name:'禁止独立JSON',mcpJson:'{"mcpServers":{}}'},
    {name:'禁止单Skill选择',runtime:{profileId:cliProfiles.items[0].id,extensionSelection:{skillIds:[],mcpIds:[],pluginIds:[]}}}
  ]) {
    const status=await page.evaluate(async body=>(await fetch('/api/agents',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})).status,input);
    assert.equal(status,400,'packaged HTTP rejects retired extension input');
  }
  assert.equal((await api(page,'/api/settings/runtime-profiles')).profiles.length,RUNTIME_IDS.length);
  // This HOME/PATH deliberately has no ambient Runtime. Verify that the
  // installation gate rejects toggles, then install a presence-only fixture
  // before testing the enabled setting; never depend on the operator's Codex.
  const absentCodex=cliProfiles.items.find(item=>item.provider==='codex');
  assert.equal(absentCodex.installed,false);
  assert.equal(absentCodex.enabled,false);
  await assert.rejects(packagedCli(['runtimes','update','codex','--file','-'],JSON.stringify({enabled:true})),/Runtime 未安装/);
  await writeFile(join(shellBin,'codex'),'#!/bin/sh\necho "presence-only fixture must not execute" >&2\nexit 71\n',{mode:0o755});
  assert.equal((await api(page,'/api/settings/runtime-profiles')).profiles.find(item=>item.provider==='codex').installed,true);
  await packagedCli(['runtimes','update','codex','--file','-'],JSON.stringify({enabled:false}));
  assert.equal((await api(page,'/api/settings/runtime-profiles')).profiles.find(item=>item.provider==='codex').enabled,false);
  await packagedCli(['runtimes','update','codex','--file','-'],JSON.stringify({enabled:true}));
  await packagedCli(['auth', 'logout']);
  await assert.rejects(execute(cliLauncher, ['agents', 'list', '--session-file', cliSession, '--endpoint-file', endpointFile]), error => error.code === 3 && error.stdout === '' && /AUTH_REQUIRED/.test(error.stderr) && /处理建议/.test(error.stderr));
  console.log('PASS bundled CLI real HTTP authentication, private session and Runtime create/delete without global Node');
  const terminalSession = join(evidenceRoot, 'terminal-private/session.json');
  const interactive = await terminalLogin(terminalSession, password.slice(0, -1) + 'X\x7f' + password.slice(-1) + '\r');
  assert.equal(interactive.ok, true); assert.equal(interactive.data.username, username);
  assert.equal((await stat(terminalSession)).mode & 0o777, 0o600);
  const terminalState = await execute(cliLauncher, ['auth', 'status', '--session-file', terminalSession, '--endpoint-file', endpointFile, '--json']);
  assert.equal(JSON.parse(terminalState.stdout).data.username, username);
  await execute(cliLauncher, ['auth', 'logout', '--session-file', terminalSession, '--endpoint-file', endpointFile, '--json']);
  const cancelledSession = join(evidenceRoot, 'cancelled-session.json');
  const cancelled = await terminalLogin(cancelledSession, '\x03', 130);
  assert.equal(cancelled.ok, false); assert.equal(cancelled.error.code, 'CANCELLED');
  await assert.rejects(stat(cancelledSession), { code: 'ENOENT' });
  const wrong = await terminalLogin(cancelledSession, 'synthetic-wrong-password\r', 3);
  assert.equal(wrong.ok, false); assert.equal(wrong.error.code, 'AUTH_REQUIRED');
  await assert.rejects(stat(cancelledSession), { code: 'ENOENT' });
  console.log('PASS real PTY hidden login with backspace, status/logout, Ctrl+C and rejected password; TERM=dumb, no global Node');
  const reuseShell = join(evidenceRoot, 'reuse-shell'), expectedLoad = join(reuseShell, 'shell-loaded');
  await mkdir(reuseShell);
  await writeFile(join(reuseShell, '.zshrc'), `print loaded > '${expectedLoad}'\n`);
  // A second desktop with its own HOME owns an isolated ~/.baton instance.
  const reusedHome = join(evidenceRoot, 'reused-home');
  await mkdir(reusedHome, { mode: 0o700 });
  await cp(join(reuseShell, '.zshrc'), join(reusedHome, '.zshrc'));
  const reused = await electron.launch({ ...launchOptions, args: [`--user-data-dir=${join(evidenceRoot, 'reused-profile')}`], env: { ...launchOptions.env, HOME: reusedHome, ZDOTDIR: reuseShell } });
  try {
    const reusedPage = await reused.firstWindow();
    await reusedPage.locator('#setup-form').waitFor();
    assert.notEqual(new URL(reusedPage.url()).origin, ownedOrigin, 'parallel desktop owns another service');
    await access(expectedLoad);
  } finally { await reused.close(); }
  assert.equal((await fetch(`${ownedOrigin}/api/health`)).status, 200, 'closing another desktop preserves the first client service');
  console.log('PASS parallel desktop has an isolated service and does not disturb the first client');
  const fresh = await api(page, "/api/bootstrap");
  assert.deepEqual(fresh.tasks, [], "first install must have no sample Task");
  assert.deepEqual(fresh.teams, [], "first install must not prebuild a team");
  assert.equal(fresh.agents.length, 3, 'only three editable employee examples');
  assert.ok(fresh.agents.every(employee => !('role' in employee)));
  assert.equal((await api(page, '/api/workflow-templates')).workflowTemplates.length, 1, 'only one example workflow');
  // Fixed providers have no custom executable/deletion UI. Missing-command
  // diagnostics are covered by Runtime tests; inspect the actual fixed inline editor.
  await page.goto(urlFor(page,'/settings/runtime'));
  await page.locator('.runtime-provider-row').first().waitFor();
  assert.equal(await page.locator('.runtime-provider-row').count(),RUNTIME_IDS.length);
  await page.locator('.runtime-provider-row').first().locator('.runtime-config').click();
  const runtimeDrawer=page.locator('.runtime-dialog');
  await runtimeDrawer.waitFor();
  assert.equal(await runtimeDrawer.locator('input,select').count(),2);
  await runtimeDrawer.locator('[data-env-add]').click();
  await checkRuntimeFieldLayout(page, runtimeDrawer);
  await runtimeDrawer.locator('[data-env-name]').fill('QA_INHERITED');
  await runtimeDrawer.locator('[data-env-value]').fill('runtime-fixture-value');
  await runtimeDrawer.locator('[type=submit]').click();
  await runtimeDrawer.getByText(/^已保存。/).waitFor();
  assert.equal(await runtimeDrawer.locator('[data-env-value]').inputValue(),'');
  assert.deepEqual((await api(page,'/api/settings/runtime-profiles')).profiles[0].environmentKeys,['QA_INHERITED']);
  await runtimeDrawer.locator('[data-close]').click();
  await page.screenshot({path:join(evidenceRoot,'packaged-runtime-fixed.png')});
  console.log('PASS packaged fixed Runtime slots and model/effort disclosure');
  const exampleFlow = (await api(page, '/api/workflow-templates')).workflowTemplates[0];
  await api(page, `/api/workflow-templates/${exampleFlow.id}`, { method: 'DELETE', body: {} });
  for (const employee of fresh.agents) await api(page, `/api/agents/${employee.id}`, { method: 'DELETE', body: {} });
  assert.deepEqual((await api(page, '/api/bootstrap')).agents, [], 'every unreferenced example employee, including the manager, is deletable');
  assert.deepEqual((await api(page, '/api/workflow-templates')).workflowTemplates, []);
  console.log('PASS minimal first-run catalog has no built-in deletion protection');
  if (process.platform === "darwin") {
    await page.goto(urlFor(page, "/settings/general"));
    await page.getByText("尚未设置；首次关闭窗口时会询问，取消不会保存选择。", { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => Object.keys(window.batonDesktop).sort()), ["checkAppUpdate", "copyWorkspacePath", "downloadAppUpdate", "getAppUpdateState", "getCliInstallation", "getPreferences", "getServiceStatus", "installAppUpdate", "installCli", "locale", "onAppUpdate", "onNoticeFallback", "openExternalWorkspace", "openNotice", "openNotificationSettings", "openWorkspaceDirectory", "respondToAppUpdate", "searchShortcuts", "setAppUpdateChannel", "setAppearance", "setAutomaticUpdates", "setCloseMode", "setLanguage", "setResidentService", "setSearchShortcuts", "workspaceChoices", "workspaceHealth"]);
    // The read-only language handoff is plain data for the console main frame, never a function.
    assert.deepEqual(await page.evaluate(() => { const value = window.batonDesktop.locale; return { type: typeof value, locale: value?.locale, language: value?.language }; }), { type: "object", locale: "zh-CN", language: "system" });
    await page.locator('[data-settings-page="cli"]').click();
    await assert.rejects(page.evaluate(() => window.batonDesktop.getPreferences()), /仅允许/);
    const cliHome = join(evidenceRoot, 'installed-cli-home');
    await mkdir(cliHome, { mode: 0o700 });
    const originalHome = await desktop.evaluate(({ app }) => ({ home: process.env.HOME, zdotdir: process.env.ZDOTDIR }));
    try {
      await desktop.evaluate(({ app }, home) => { process.env.HOME = home; delete process.env.ZDOTDIR; }, cliHome);
      await page.locator('[data-cli-refresh]').click();
      await page.locator('[data-cli-install]:not([disabled])').waitFor();
      const cancelledWindow = desktop.waitForEvent('window');
      await page.locator('[data-cli-install]').click();
      const cancellation = await cancelledWindow;
      await cancellation.waitForLoadState('domcontentloaded');
      await cancellation.locator('[data-command-path]').waitFor();
      assert.match(await cancellation.locator('[data-command-path]').textContent(), new RegExp(cliHome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      assert.equal(await cancellation.locator('[data-choice="cancel"]').evaluate(button => button === document.activeElement), true);
      assert.equal(await cancellation.evaluate(() => typeof window.require), 'undefined');
      const dialogState = await cancellation.locator('[data-choice="install"]').evaluate(button => ({ bottom: button.getBoundingClientRect().bottom, height: innerHeight, color: getComputedStyle(document.body).backgroundColor, font: getComputedStyle(document.body).fontFamily }));
      assert.ok(dialogState.bottom <= dialogState.height && dialogState.font.length > 0, 'styled consent has loaded CSS and a visible action');
      await cancellation.screenshot({ path: join(evidenceRoot, 'packaged-cli-install-confirm.png'), animations: 'disabled' });
      await cancellation.locator('[data-choice="cancel"]').click();
      await page.getByText('已取消，未安装。', { exact: true }).waitFor();
      await assert.rejects(access(join(cliHome, '.local/bin', edition.cli)), /ENOENT/);
      const confirmedWindow = desktop.waitForEvent('window');
      await page.locator('[data-cli-install]').click();
      const confirmation = await confirmedWindow;
      await confirmation.waitForLoadState('domcontentloaded');
      await confirmation.locator('[data-choice="install"]').click();
      // The installed state is a status pill plus the follow-up instruction.
      await page.locator('[data-cli-status] .status-pill').getByText('已安装', { exact: true }).waitFor();
      await page.locator('[data-cli-status]').getByText(`请新开终端运行 ${edition.cli} help；已有终端需重新打开。`).waitFor();
      const installation = await page.evaluate(() => window.batonDesktop.getCliInstallation());
      assert.equal(installation.commandPath, join(cliHome, '.local/bin', edition.cli));
      const updates = await page.evaluate(() => window.batonDesktop.getAppUpdateState());
      assert.equal(updates.automaticUpdates, !edition.bate);
      assert.equal(installation.installed, true);
      assert.ok(['zsh', 'bash'].includes(installation.shell));
      const result = await execute(`/bin/${installation.shell}`, ['-ilc', `${edition.cli} schema agents --json`], { env: { HOME: cliHome, ZDOTDIR: cliHome, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TERM: 'dumb' }, timeout: 30000 });
      assert.equal(JSON.parse(result.stdout).data.group, 'agents');
      const terminal = await execute(`/bin/${installation.shell}`, ['-ilc', `${edition.cli} help agents`], { env: { HOME: cliHome, ZDOTDIR: cliHome, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TERM: 'dumb' }, timeout: 30000 });
      assert.ok(!terminal.stdout.startsWith('{')); assert.match(terminal.stdout, /子命令/);
      assert.doesNotMatch(terminal.stdout, /JSON 输入模板/);
      const commandHelp = await execute(`/bin/${installation.shell}`, ['-ilc', `${edition.cli} agents create --help`], { env: { HOME: cliHome, ZDOTDIR: cliHome, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TERM: 'dumb' }, timeout: 30000 });
      assert.match(commandHelp.stdout, /runtime.extensionSelection.pluginIds/); assert.match(commandHelp.stdout, /JSON 输入模板/);
      const shell = { shell: installation.shell, home: cliHome };
      await packagedCli(['auth', 'login', '--username', username, '--password-stdin'], password + '\n', shell);
      assert.match(await packagedCli(['runtimes', 'list'], '', shell, false), /Runtime/);
      const configured = await packagedCli(['runtimes','get','codex'],'',shell);
      await packagedCli(['runtimes','update','codex','--file','-'],JSON.stringify({model:'',effort:''}),shell);
      assert.equal((await api(page,'/api/settings/runtime-profiles')).profiles.length,RUNTIME_IDS.length);
      await packagedCli(['auth', 'logout'], '', shell);
      await page.screenshot({ path: join(evidenceRoot, 'packaged-cli-installed.png'), animations: 'disabled' });
      console.log('PASS General styled host consent cancellation/installation and fresh-shell progressive help/login/configuration/HTTP readback/logout, fixture home only');
    } finally {
      await desktop.evaluate(({ app }, saved) => {
        process.env.HOME = saved.home;
        if (saved.zdotdir === undefined) delete process.env.ZDOTDIR; else process.env.ZDOTDIR = saved.zdotdir;
      }, originalHome);
    }
    await page.goto(urlFor(page, "/settings/general"));
    await assert.rejects(page.evaluate(() => window.batonDesktop.getCliInstallation()), /仅允许/);
    // Unconfigure the gateway in this fixture to exercise the separate desktop close preference.
    await unlink(join(controlRoot, 'workspace-service.json')).catch(error => { if (error.code !== 'ENOENT') throw error; });
    // First close asks through the app-styled dialog window; cancel keeps the
    // main window visible and saves no preference.
    const readPreferences = () => readFile(join(controlRoot,'desktop-preferences.json'),'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    const savedPreferences = await readPreferences();
    assert.equal(JSON.parse(savedPreferences || '{}').closeMode,undefined);
    const closingEvent = desktop.waitForEvent('window');
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    const closing = await closingEvent;
    await closing.waitForLoadState('domcontentloaded');
    await closing.locator('[data-dialog-choice="2"]').waitFor();
    assert.deepEqual(await closing.locator('[data-dialog-choice]').allTextContents(), ['退出程序', '保留在菜单栏', '取消']);
    assert.equal(await closing.evaluate(() => document.documentElement.scrollHeight <= document.documentElement.clientHeight && document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, 'first-close dialog has no scrollbars');
    await closing.screenshot({ path: join(evidenceRoot, 'packaged-first-close-dialog.png'), animations: 'disabled' });
    const closingClosed = closing.waitForEvent('close');
    await closing.locator('[data-dialog-choice="2"]').click();
    await closingClosed;
    assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), true, 'cancel must keep the window visible');
    assert.equal(await readPreferences(),savedPreferences);
    const blockedPreference = join(controlRoot, "desktop-preferences.json.tmp");
    await mkdir(blockedPreference);
    try {
      // Immediate failure intentionally restores the unchecked state before Playwright check() completes.
      await page.locator('input[name="closeMode"][value="tray"]').click();
      await page.getByText("保存失败，已恢复原设置；请重新选择。", { exact: true }).waitFor();
      assert.equal(await page.locator('input[name="closeMode"]:checked').count(), 0, 'failed immediate save restores the original unset preference');
      assert.equal(await readPreferences(),savedPreferences);
      assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), true);
    } finally { await rmdir(blockedPreference); }
    await page.locator('input[name="closeMode"][value="tray"]').check();
    await page.getByText("✓ 已保存；后续关闭窗口按此设置执行。", { exact: true }).waitFor();
    await waitFor("saved tray preference", async () => JSON.parse(await readFile(join(controlRoot, "desktop-preferences.json"), "utf8")).closeMode === "tray");
    await page.screenshot({ path: join(evidenceRoot, "packaged-general-settings.png"), animations: "disabled" });
    assert.equal(await page.evaluate(async () => {
      try { await window.batonDesktop.setCloseMode("invalid"); return false; } catch { return true; }
    }), true, "invalid mode must be rejected without changing the saved preference");
    assert.equal(JSON.parse(await readFile(join(controlRoot, "desktop-preferences.json"), "utf8")).closeMode, "tray");
    await page.goto(urlFor(page, "/settings/appearance"));
    assert.equal(await page.evaluate(async () => {
      try { await window.batonDesktop.getPreferences(); return false; } catch { return true; }
    }), true, "main process must reject preference access outside the exact General route");
    assert.equal(await page.evaluate(async () => {
      try { await window.batonDesktop.installCli(); return false; } catch { return true; }
    }), true, 'CLI install outside General must be rejected');
    await page.goto(urlFor(page, "/settings/general"));
    await page.locator('input[name="closeMode"][value="tray"]:checked').waitFor();
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false);
    assert.equal((await fetch(`${ownedOrigin}/api/health`)).status, 200, "hiding preserves owned service");
    await desktop.evaluate(({ app }) => app.emit("activate"));
    assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), true);
    await verifyTrayFocus(page);
    console.log("PASS packaged Mac close-to-tray hides/restores the window and preserves owned service");
  }
  assert.equal(await page.locator('head #baton-desktop-style').count(), 1);
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--desktop-presentation').trim()), 'workbench');
  assert.equal(await page.evaluate(() => typeof window.require), "undefined");
  assert.deepEqual(await page.evaluate(async () => (await fetch("/api/auth/bootstrap-status")).json()), { available: false, configured: true });

  const auth = await stat(storage.BATON_AUTH_DB_PATH);
  const metadata = await stat(storage.BATON_DB_PATH);
  assert.ok(auth.isFile());
  assert.ok(metadata.isFile());
  assert.ok(storage.dataRoot.startsWith(home + '/'), 'packaged instance state lives under the isolated HOME data home');
  await assert.rejects(access(join(profile, "baton.sqlite")), /ENOENT/, 'Chromium userData must not hold the application database');
  assert.equal((await stat(storage.dataRoot)).mode & 0o777, 0o700);
  await assert.rejects(access(inheritedDatabase), /ENOENT/);
  await assert.rejects(access(inheritedAuthDatabase), /ENOENT/);
  await assert.rejects(access(join(evidenceRoot, 'shell-must-not-be-used.sqlite')), /ENOENT/);

  await page.screenshot({ path: join(evidenceRoot, "packaged-first-run.png"), animations: "disabled" });
  const resetProof = await runPackagedTask(page);
  const logStatus = await api(page, '/api/settings/log-files');
  const logText = (await Promise.all((await readdir(logStatus.directory)).filter(name => name.endsWith('.jsonl')).map(name => readFile(join(logStatus.directory, name), 'utf8')))).join('\n');
  assert.equal(logText.includes(shellProof), false, 'shell environment and startup noise must never be logged');
  const shellRecords = logText.split('\n').filter(Boolean).map(JSON.parse).filter(row => ['daemon.shell_environment', 'desktop.shell_environment'].includes(row.event));
  assert.equal(shellRecords.filter(row => row.status === 'applied').length, 1, 'resolve shell environment once per host');
  assert.equal(shellRecords.find(row => row.status === 'applied').afterPath.split(':')[0], shellBin);
  await writeFile(join(evidenceRoot, 'shell-startup-evidence.json'), JSON.stringify(shellRecords, null, 2));
  console.log('PASS packaged zprofile/zshrc environment reaches a shell-only CLI/Node and remains absent from logs');
  await page.locator('[data-view="settings"]').click();
  await page.locator('[data-settings-page="general"]').click();
  await page.locator("#logout-button").click();
  await page.locator('dialog[open]').getByRole('button', { name: '退出登录', exact: true }).click();
  await page.locator("#username").waitFor();
  await page.locator("#username").fill(username);
  await page.locator("#password").fill("incorrect-password");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("#password")?.value === "");
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.locator(".sidebar .user-avatar").waitFor();
  await page.waitForFunction((expected) => document.querySelector("#account-name")?.textContent === expected, username);
  assert.deepEqual(pageErrors, []);
  await runResetAndUnread(page, resetProof);
  assert.deepEqual(pageErrors, []);
  console.log(`PASS packaged macOS Beta first-run setup, isolated data, bundled control plane, task lifecycle and login at ${evidenceRoot}`);
} finally {
  await desktop.close();
}

if (process.platform === "darwin") {
  const reopened = await electron.launch(launchOptions);
  const reopenedProcess = reopened.process();
  try {
    const reopenedPage = await reopened.firstWindow({ timeout: 60000 });
    await reopenedPage.waitForURL(url => url.hostname === '127.0.0.1' && url.port !== '4310', { timeout: 60000 });
    await reopenedPage.goto(urlFor(reopenedPage, "/settings/general"));
    if (new URL(reopenedPage.url()).pathname === "/login") {
      await reopenedPage.locator('#username').fill(username);
      await reopenedPage.locator('#password').fill(password);
      await reopenedPage.getByRole("button", { name: "登录", exact: true }).click();
      await reopenedPage.locator(".sidebar .user-avatar").waitFor();
      await reopenedPage.goto(urlFor(reopenedPage, "/settings/general"));
    }
    await reopenedPage.locator('input[name="closeMode"][value="tray"]:checked').waitFor();
    await reopenedPage.locator('input[name="closeMode"][value="quit"]').check();
    await reopenedPage.getByText("✓ 已保存；后续关闭窗口按此设置执行。", { exact: true }).waitFor();
    await waitFor("saved quit preference", async () => JSON.parse(await readFile(join(controlRoot, "desktop-preferences.json"), "utf8")).closeMode === "quit");
    // A configured workspace must not override the user's explicit quit preference.
    await writeFile(join(controlRoot, 'workspace-service.json'), '{}');
    const exited = new Promise(resolve => reopenedProcess.once("exit", resolve));
    await reopened.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()).catch(error => { if (!/closed/i.test(error.message)) throw error; });
    await Promise.race([exited, new Promise((_, reject) => setTimeout(() => reject(new Error("close in quit mode did not exit")), 10000).unref())]);
    assert.equal(reopenedProcess.exitCode, 0);
    console.log("PASS packaged Mac close preference survives restart; quit mode really exits");
  } finally { if (reopenedProcess.exitCode === null && reopenedProcess.signalCode === null) await reopened.close(); }

  await waitFor('previous owned service stopped', async () => !await fetch(`${ownedOrigin}/api/health`).then(() => true, () => false));
  const slowShell = join(evidenceRoot, 'slow-shell'), slowProfile = join(evidenceRoot, 'cancel-profile');
  await mkdir(slowShell);
  // This pre-navigation instance gets its own HOME so its data root is fresh.
  const slowHome = join(evidenceRoot, 'cancel-home');
  await mkdir(slowHome, { mode: 0o700 });
  const slowDatabase = join(slowHome, edition.configDir, 'sqlite', 'baton.sqlite');
  const shellPidFile = join(slowShell, 'shell.pid'), lateFile = join(slowShell, 'late-marker');
  await writeFile(join(slowShell, '.zshenv'), `print -r -- $$ > '${shellPidFile}'\n/bin/sleep 30\nprint late > '${lateFile}'\n`);
  await cp(join(slowShell, '.zshenv'), join(slowHome, '.zshenv'));
  // Playwright's app connection waits for the first navigated page. For this
  // pre-navigation case use the same loopback Node inspector directly.
  const cancellingProcess = spawn(executable, ['--inspect=127.0.0.1:0', `--user-data-dir=${slowProfile}`], { env: { ...launchOptions.env, HOME: slowHome, ZDOTDIR: slowShell }, stdio: ['ignore', 'ignore', 'pipe'] });
  let inspectorUrl, inspector, shellPid, inspectorBanner = '';
  cancellingProcess.stderr.on('data', chunk => { inspectorBanner = (inspectorBanner + chunk).slice(-4096); inspectorUrl ||= inspectorBanner.match(/Debugger listening on (ws:\/\/[^\s]+)/)?.[1]; });
  try {
    await waitFor('slow shell really started', () => access(shellPidFile).then(() => true, () => false));
    shellPid = Number((await readFile(shellPidFile, 'utf8')).trim()); assert.ok(Number.isInteger(shellPid) && shellPid > 1);
    process.kill(shellPid, 0);
    await assert.rejects(access(lateFile), /ENOENT/, 'capture must still be pending before quit');
    await assert.rejects(access(join(slowProfile, 'baton.sqlite')), /ENOENT/, 'userData keeps no application database');
    await assert.rejects(access(slowDatabase), /ENOENT/, 'backend must not exist before quit');
    await waitFor('main inspector ready', () => Boolean(inspectorUrl));
    inspector = new WebSocket(inspectorUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('main inspector connection timed out')), 10000);
      inspector.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      inspector.addEventListener('error', () => { clearTimeout(timer); reject(new Error('main inspector connection failed')); }, { once: true });
    });
    const exited = new Promise(resolve => cancellingProcess.once('exit', resolve));
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('main quit command timed out')), 10000);
      inspector.addEventListener('message', event => {
        const response = JSON.parse(event.data);
        if (response.id !== 1) return;
        clearTimeout(timer);
        if (response.error || response.result?.exceptionDetails || response.result?.result?.value !== true) reject(new Error('main quit command was rejected'));
        else resolve();
      });
      inspector.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: "(() => { const app = require('electron').app; setImmediate(() => app.quit()); return true; })()", includeCommandLineAPI: true, returnByValue: true } }));
    });
    inspector.close();
    await Promise.race([exited, new Promise((_, reject) => setTimeout(() => reject(new Error('quit blocked by shell initialization')), 10000).unref())]);
    assert.equal(cancellingProcess.exitCode, 0);
    await waitFor('capture shell stopped', async () => { try { process.kill(shellPid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } });
    await assert.rejects(access(lateFile), /ENOENT/);
    await assert.rejects(access(slowDatabase), /ENOENT/);
    assert.equal(await fetch(`${ownedOrigin}/api/health`).then(() => true, () => false), false);
    console.log('PASS quit during real slow shell capture cancels its process group and never starts a late backend');
  } finally {
    inspector?.close();
    if (cancellingProcess.exitCode === null && cancellingProcess.signalCode === null) {
      if (shellPid) { try { process.kill(-shellPid, 'SIGKILL'); } catch { /* Already reaped by the application. */ } }
      cancellingProcess.kill('SIGKILL');
    }
  }
}
