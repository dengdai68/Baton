// Only update the installation that the service would actually launch.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { cliEnvironment, runtimeExecutable } from './cli-environment.mjs';
import { RUNTIME_PROVIDERS } from '../../client/runtime-providers.mjs';

const packages = {
  'claude-code':['@anthropic-ai/claude-code'], codex:['@openai/codex'], dsh:['@deepseek-ai/dsh'],
  gemini:['@google/gemini-cli'], qwen:['@qwen-code/qwen-code'], kimi:['@moonshot-ai/kimi-code'],
  pi:['@earendil-works/pi-coding-agent','@mariozechner/pi-coding-agent'], opencode:['@opencode/cli','opencode-ai']
};
const native = {
  'claude-code':['.local/share/claude/versions/', ['update']],
  cursor:['.local/share/cursor-agent/versions/', ['update']],
  kimi:['.kimi-code/bin/kimi', ['update','--yes']]
};
const run = promisify(execFile);
const stable = /^\d{1,8}\.\d{1,8}\.\d{1,8}$/;
function version(value, provider) {
  const match = String(value).trim().match(/^(?:[\w@/.-]+ +)?v?(\d{1,8}\.\d{1,8}\.\d{1,8})(-[\w.-]{1,48})?(?:\s|$)/);
  if (!match) throw new Error('version');
  return provider === 'cursor' && /^\d{4}\./.test(match[1]) ? match[1] : match[1]+(match[2] || '');
}
function channel(provider,value) {
  if (stable.test(value)) return 'stable';
  if (provider==='dsh' && /^\d{1,8}\.\d{1,8}\.\d{1,8}-rc\.\d{1,8}$/.test(value)) return 'rc';
  return null;
}
function newer(a,b) {
  a = a.replace('-rc.', '.');
  b = b.replace('-rc.', '.');
  const parts = b.split('.');
  for (const [i,n] of a.split('.').entries()) if (+n !== +parts[i]) return +n > +parts[i];
  return false;
}

async function inspect(provider) {
  const path = runtimeExecutable(provider);
  if (!path) return {source:'missing'};
  const real = await realpath(path);
  const prefix = dirname(dirname(path));
  for (const pkg of packages[provider] || []) {
    const root = join(prefix,'lib/node_modules',pkg);
    if (!real.startsWith(root+'/') || dirname(path) !== join(prefix,'bin')) continue;
    const manifest = JSON.parse(await readFile(join(root,'package.json'),'utf8'));
    const entry = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[RUNTIME_PROVIDERS[provider].command];
    if (manifest.name === pkg && entry && resolve(root,entry) === real)
      return {source:'npm',path,real,prefix,pkg,current:version(manifest.version,provider)};
  }
  if (native[provider]) {
    const [relative,args] = native[provider], target = join(homedir(),relative);
    if (provider === 'kimi' ? real === target : real.startsWith(target)) {
      const current = provider === 'kimi' ? null : version(real.slice(target.length).split('/')[0],provider);
      return {source:'native',path,real,args,current,pkg:packages[provider]?.[0]};
    }
  }
  return {source:'unknown'};
}
function options() {
  return {env:cliEnvironment('npm'),cwd:homedir(),maxBuffer:1024*1024,timeout:15000};
}
async function readVersion(plan,provider) {
  return version((await run(plan.path,['--version'],options())).stdout,provider);
}
async function latest(plan,provider) {
  if (plan.source === 'npm') {
    // The public /latest document avoids downloading years of version metadata.
    // For configured mirrors let npm handle authentication and registry selection.
    const scope = plan.pkg.startsWith('@') ? plan.pkg.split('/')[0]+':registry' : null;
    const config = async key=>(await run('npm',['config','get',key],options())).stdout.trim();
    const registry = scope ? await config(scope) : 'undefined';
    if ((registry==='undefined' ? await config('registry') : registry) !== 'https://registry.npmjs.org/') {
      const {stdout} = await run('npm',['view',plan.pkg+'@latest','version','--json','--fetch-retries=0'],options());
      return version(JSON.parse(stdout),provider);
    }
  }
  const cursor = provider === 'cursor';
  const response = await fetch(cursor ? 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'
    : 'https://registry.npmjs.org/'+encodeURIComponent(plan.pkg)+'/latest',{signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error('registry');
  const data = await response.json();
  return version(cursor ? data.agents.find(agent=>agent.id==='cursor')?.version : data.version,provider);
}
async function install(plan,target) {
  // Never kill a package manager midway through replacing the global installation.
  const npm = plan.source === 'npm';
  const args = npm ? ['install','--global','--prefix',plan.prefix,plan.pkg+'@'+target] : plan.args;
  await new Promise((resolve,reject)=>{
    const child = spawn(npm ? 'npm' : plan.path,args,{env:cliEnvironment('npm'),cwd:homedir(),stdio:'ignore'});
    child.once('error',reject);
    child.once('close',code=>code===0 ? resolve() : reject(new Error('install')));
  });
}

export function createRuntimeUpdates({discover=inspect,read=readVersion,lookup=latest,apply=install}={}) {
  const calls = new Map();
  async function invoke(provider,fn) {
    if (updating(provider)) throw new Error('Runtime 正在更新，请稍后重试');
    calls.set(provider,(calls.get(provider)||0)+1);
    try { return await fn(); }
    finally { calls.set(provider,calls.get(provider)-1); }
  }
  const states = new Map(), plans = new Map();
  const status = provider => states.get(provider) || {phase:'idle',current:null,latest:null,canUpdate:false};
  // GET never launches a CLI or makes a network request. Keep active jobs authoritative.
  async function snapshot(provider) {
    if (states.has(provider)) return status(provider);
    try {
      const plan = await discover(provider);
      if (states.has(provider)) return status(provider);
      return {...status(provider),source:plan.source,current:plan.current || null};
    } catch { return status(provider); }
  }
  const updating = provider => status(provider).phase === 'updating';
  const busy = () => [...states.values()].some(s=>s.phase==='updating');
  async function check(provider) {
    const state = {phase:'checking',current:status(provider).current,latest:null,canUpdate:false};
    states.set(provider,state);
    try {
      const plan = await discover(provider);
      state.source = plan.source;
      if (!plan.path) return Object.assign(state,{phase:'unsupported',current:null,reason:plan.source});
      state.current = await read(plan,provider);
      if (plan.current && plan.current !== state.current) throw new Error('inconsistent');
      if (!channel(provider,state.current)) return Object.assign(state,{phase:'unsupported',reason:'channel'});
      state.latest = await lookup(plan,provider);
      if (channel(provider,state.current)!==channel(provider,state.latest)) return Object.assign(state,{phase:'unsupported',reason:'channel'});
      state.canUpdate = newer(state.latest,state.current);
      state.phase = state.canUpdate ? 'available' : 'current';
      plans.set(provider,plan);
    } catch { Object.assign(state,{phase:'check_failed',reason:'check'}); }
  }
  async function upgrade(provider,state) {
    let reason = 'verify';
    try {
      const old = plans.get(provider), plan = await discover(provider);
      if (old.real !== plan.real || old.path !== plan.path || old.source !== plan.source ||
          (plan.current && plan.current !== state.current) || await read(plan,provider) !== state.current) throw new Error('changed');
      reason = 'install';
      await apply(plan,state.latest);
      reason = 'verify';
      state.current = null;
      const actual = await discover(provider);
      if (!actual.path || actual.path !== plan.path || actual.source !== plan.source || actual.pkg !== plan.pkg)
        throw new Error('installation changed');
      // A successful installer and a new manifest do not prove that PATH runs the new binary.
      state.current = await read(actual,provider);
      if ((actual.current && actual.current !== state.current) ||
          channel(provider,state.current)!==channel(provider,state.latest) || newer(state.latest,state.current))
        throw new Error('unverified');
      state.phase = 'updated';
    } catch { Object.assign(state,{phase:'update_failed',reason}); }
  }
  function start(provider,action) {
    const state = status(provider);
    if (state.phase === 'checking' || updating(provider)) throw new Error('该 Runtime 正在检查或更新');
    if (action === 'check-update') void check(provider);
    else {
      if (action !== 'upgrade') throw new Error('未知操作');
      if (calls.get(provider)) throw new Error('该 Runtime 正在使用，请等待调用结束');
      if (!state.canUpdate || busy()) throw new Error('请等待更新完成并重新检查可用版本');
      Object.assign(state,{phase:'updating',canUpdate:false});
      void upgrade(provider,state);
    }
    return status(provider);
  }
  return {status,snapshot,start,busy,updating,invoke};
}

export const runtimeUpdates = createRuntimeUpdates();
