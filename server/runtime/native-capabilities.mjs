// Only installation facts belong here. Account, workspace and session checks stay live.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFileSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {cliEnvironment, runtimeExecutable} from './cli-environment.mjs';
import {diagnostic} from '../diagnostics.mjs';

const exec = promisify(execFile);
const detectors = {
  codex: {
    keys: ['skipHostSkillDiscovery'],
    async detect(path) {
      const {stdout} = await exec(path, ['features','list'], {
        env:cliEnvironment(path), cwd:homedir(), timeout:10000, maxBuffer:128*1024
      });
      // A false value means "off", not "unsupported". Never turn arbitrary
      // stdout, a banner or an empty response into a durable negative.
      const rows = stdout.trim().split(/\r?\n/).map(line =>
        /^\s*([\w.-]+)\s+.+?\s+(?:true|false)\s*$/.exec(line)?.[1]);
      if (rows.some(name=>!name)) throw Error(stdout.trim() ? 'invalid_list' : 'empty_list');
      return {skipHostSkillDiscovery:rows.includes('skip_host_skill_discovery')};
    }
  }
};

function installation(path) {
  const file = statSync(path, {bigint:true});
  return [file.dev,file.ino,file.size,file.mtimeNs].join(':');
}

export function createNativeCapabilities({readVersion, registry = detectors, resolve = runtimeExecutable}) {
  let file, saved = {}, enabled;
  const active = new Map();

  function restore(root, isEnabled) {
    file = join(root,'runtime-capabilities.json');
    enabled = isEnabled;
    active.clear();
    try {
      const data = JSON.parse(readFileSync(file,'utf8'));
      saved = data && typeof data==='object' && !Array.isArray(data) ? data : {};
    } catch { saved = {}; }
  }

  function persist() {
    const temp = file+'.tmp';
    try {
      writeFileSync(temp, JSON.stringify(saved), {mode:0o600});
      renameSync(temp,file);
    } catch {
      try { rmSync(temp,{force:true}); } catch {}
      diagnostic('provider.capabilities_save_failed',{level:'warn'});
    }
  }

  // A normal invocation only reads the current promise. An explicit executable
  // supplied outside the profile (e.g. by an isolated runner) owns no saved facts.
  function ensure(provider, executable, version) {
    const detector = registry[provider];
    if (!detector) return;
    const key = executable ? provider + ":" + executable : provider;
    const old = active.get(key);
    const path = resolve(provider,{command:executable});
    if (!path) return;
    let stamp;
    try { stamp = installation(path); } catch { return; }
    const durable = file && !executable;
    if (old?.stamp===stamp) {
      if (!version || old.version===version) return old.promise;
      if (old.pending && !old.version) return old.promise.then(() =>
        old.version && old.version!==version ? ensure(provider,executable,version) : old.promise);
    }
    const entry = {stamp,version,pending:true};
    active.set(key,entry);
    entry.promise = (async()=>{
      try {
        const record = durable && saved[provider];
        const same = record?.installation===stamp && typeof record.version==='string' &&
          record.version && (!version || record.version===version);
        if (record && !same) {
          delete saved[provider];
          persist();
        }
        const known = same ? record.capabilities : {};
        if (detector.keys.every(key=>typeof known?.[key]==='boolean')) {
          entry.version=record.version;
          return known;
        }
        if (durable) entry.version = version || (same ? record.version : await readVersion({path},provider));
        const facts = await detector.detect(path);
        if (active.get(key)!==entry) return;
        if (installation(path)!==stamp) throw Error('CLI changed');
        if (durable) {
          saved[provider] = {installation:stamp,version:entry.version,capabilities:facts};
          persist();
        }
        if (facts.skipHostSkillDiscovery===false)
          diagnostic('provider.host_skill_isolation_unavailable',{provider,level:'warn',reason:'flag_absent'});
        return facts;
      } catch (error) {
        entry.version = undefined; // Retry at the next version check, never on each turn.
        const reason = error.killed ? 'timeout' : ['empty_list','invalid_list'].includes(error.message) ? error.message : 'probe_failed';
        diagnostic('provider.host_skill_isolation_unavailable',{provider,level:'warn',reason,code:error.code});
      } finally { entry.pending=false; }
    })();
    return entry.promise;
  }

  function get(provider,executable) {
    const current = active.get(provider);
    if (!executable && current) return current.promise;
    return ensure(provider,executable);
  }

  function refresh(provider, version) {
    if (registry[provider] && enabled?.(provider)) return ensure(provider,null,version);
  }
  function warm() {
    for (const provider of Object.keys(registry)) void refresh(provider);
  }
  return {restore,warm,get,refresh};
}
