import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {tmpdir} from 'node:os';
import {initializeWorkspaceGit} from '../server/workspace-git.mjs';
import {createRunFiles} from '../server/run-files.mjs';
import {withWorkspaceHooks} from '../server/workspace-hooks.mjs';
import {nativePluginRuntime} from '../server/runtime/extensions.mjs';
import {preparePortableExtensions} from '../server/runtime/portable-extensions.mjs';
import {parsePluginMarkdown} from '../server/runtime/plugin-compatibility.mjs';
import {RUNTIME_PROVIDERS, PORTABLE_RUNTIME_IDS} from '../client/runtime-providers.mjs';

async function fixture(t) {
  const root=await realpath(await mkdtemp(join(tmpdir(),'repository-skills-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const workspacePath=join(root,'workspace');
  await mkdir(workspacePath);
  await initializeWorkspaceGit(workspacePath);
  const task={workspacePath,runId:'run_repo_skills'};
  const files=createRunFiles({root:join(root,'records')});
  await files.prepareRun(task.runId);
  await files.captureStartingRepositories(task);
  const turn=(provider,fn)=>withWorkspaceHooks(files,task,{runtime:{provider},workspacePath,traceDirectory:join(root,provider)},fn);
  async function repo(name) {
    const path=join(workspacePath,name);
    await mkdir(path,{recursive:true});
    await initializeWorkspaceGit(path);
    return path;
  }
  async function add(path,source,body='instructions',name='build') {
    const dir=join(path,source,'skills',name);
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: Test build\nhooks: {Stop: []}\n---\n'+body);
    return dir;
  }
  return {workspacePath,turn,repo,add};
}

test('task registration discovers nested repositories next turn, isolates duplicate names and removes stale roots',async t=>{
  const {workspacePath,turn,repo,add}=await fixture(t);
  await add(join(workspacePath,'ordinary'),'.agents');
  await turn('codex',async input=>{
    assert.equal(input.repositorySkills,undefined);
    input.onEvent({data:{presentation:'tool',toolUseId:'a',toolName:'Bash'}});
    await add(await repo('src/web'),'.codex','first');
    await add(await repo('src/web/vendor/embedded'),'.codex','excluded');
    input.onEvent({data:{presentation:'tool_result',toolResultId:'a'}});
  });
  const second=await repo('api');
  await add(second,'.agents','second');
  let projected,originalName;
  await turn('codex',async input=>{
    assert.equal(input.workspacePath,workspacePath);
    const {root,skills}=input.repositorySkills;
    projected=root;
    assert.equal(new Set(skills.map(s=>s.name)).size,2);
    originalName=skills.find(s=>s.name.includes('src-web')).name;
    const native=await nativePluginRuntime({provider:'codex',skillPaths:['/selected/SKILL.md']},input.traceDirectory,input.repositorySkills);
    assert.deepEqual(native.skillPaths,['/selected/SKILL.md',...skills.map(s=>join(s.path,'SKILL.md'))]);
    assert.equal(input.runtime.skillPaths,undefined);
  });
  await assert.rejects(realpath(projected),{code:'ENOENT'});
  await rm(second,{recursive:true});
  await add(join(workspacePath,'src/web'),'.codex','new value');
  await turn('codex',async ({repositorySkills:{skills}})=>{
    assert.deepEqual(skills.map(s=>s.name),[originalName]);
    assert.match(await readFile(join(skills[0].path,'SKILL.md'),'utf8'),/new value/);
  });
});

test('all runtime projections select one dialect per repository, keep scope and strip executable metadata',async t=>{
  const {workspacePath,turn,add}=await fixture(t);
  for(const source of ['.claude','.agents','.codex'])await add(workspacePath,source,source+' content');
  for (const provider of Object.keys(RUNTIME_PROVIDERS)) await turn(provider,async input=>{
    const {root,skills}=input.repositorySkills;
    assert.equal(skills.length,1);
    const file=join(skills[0].path,'SKILL.md');
    const {attributes,body}=parsePluginMarkdown(await readFile(file,'utf8'));
    assert.deepEqual(Object.keys(attributes),['name','description']);
    assert.ok(body.endsWith((provider==='claude-code'?'.claude':'.agents')+' content'));
    assert.ok(body.includes(workspacePath));
    if(PORTABLE_RUNTIME_IDS.includes(provider)){
      const native=await preparePortableExtensions(input);
      assert.deepEqual(native.skills,skills);
      assert.deepEqual(native.plugins,provider==='cursor'?[root]:[]);
      assert.equal(await realpath(join(native.skillsRoot,skills[0].name)),dirname(file));
    }else{
      const native=await nativePluginRuntime(input.runtime,input.traceDirectory,input.repositorySkills);
      assert.deepEqual(native.skillPaths,[file]);
      if(provider==='claude-code')assert.deepEqual(native.pluginPaths,[root]);
    }
    if(['cursor','claude-code'].includes(provider)){
      const manifest=JSON.parse(await readFile(join(root,provider==='cursor'?'.cursor-plugin':'.claude-plugin','plugin.json')));
      assert.deepEqual(Object.keys(manifest),['name','version']);
    }
  });
});

test('malformed files, symlinks and dynamic commands cannot suppress an unrelated static Skill',async t=>{
  const {workspacePath,turn,add,repo}=await fixture(t);
  const good=await add(workspacePath,'.agents');
  const bad=await repo('other');
  await symlink(join(workspacePath,'.agents'),join(bad,'.agents'));
  await symlink(good,join(dirname(good),'link'));
  await add(bad,'.claude','!'+String.fromCharCode(96)+'echo bad'+String.fromCharCode(96),'dynamic');
  await writeFile(join(await add(bad,'.codex'),'SKILL.md'),'---\nname: [broken\n---\nx');
  const file=join(await add(bad,'.codex','x','file-link'),'SKILL.md');
  await rm(file);await symlink(join(good,'SKILL.md'),file);
  let path;
  await assert.rejects(turn('claude-code',async input=>{
    path=input.repositorySkills.root;
    assert.equal(input.repositorySkills.skills.length,1);
    throw new Error('abort invocation');
  }),/abort invocation/);
  await assert.rejects(realpath(path),{code:'ENOENT'});
});
