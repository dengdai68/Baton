// Explicit opt-in. The provider's own CLI uses the operator's existing login.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {RUNTIME_PROVIDERS} from '../client/runtime-providers.mjs';

const provider = process.argv[2];
if (process.env.BATON_REPOSITORY_SKILLS_REAL !== '1' || !Object.hasOwn(RUNTIME_PROVIDERS,provider)) {
  throw new Error('Use BATON_REPOSITORY_SKILLS_REAL=1 node scripts/test-repository-skills-real.mjs <provider> to run a real task');
}
const command = RUNTIME_PROVIDERS[provider].command;
const version = execFileSync(command,['--version'],{encoding:'utf8'}).trim().split('\n')[0];
const base = await realpath(await mkdtemp(join(tmpdir(),'baton-repo-real-')));
let store, timer;
try {
  const data = join(base,'data');
  process.env.BATON_DESKTOP_DATA_ROOT = data;
  process.env.BATON_RUNTIME_CONFIG_ROOT = join(base,'runtime');
  process.env.BATON_LOG_DIR = join(base,'logs');
  const {createStore} = await import('../server/store.mjs');
  const {executeRun,terminateRun} = await import('../server/orchestrator.mjs');
  const {runRuntime} = await import('../server/runtime/local-cli.mjs');
  store = createStore({databasePath:join(base,'state.sqlite'),configurationDirectory:data,workspaceRoot:join(base,'work')});
  const profile = store.listRuntimeProfiles().find(p=>p.provider===provider);
  const runtime = {profileId:profile.id,...(process.argv[3]?{modelOverride:process.argv[3]}:{})};
  const worker = store.createAgent({
    name:'验证员',runtime,
    systemPrompt:'用本轮原生 Skill 目录提供的 repo-check 技能（带仓库前后缀）写 project/result.txt。不要扫描仓库查找源文件。完成后用普通文字交接，不输出 JSON。'
  });
  const manager = store.createAgent({
    name:'经理',kind:'manager',runtime,
    systemPrompt:'首轮将唯一节点 verify 派给验证员，收到成功交接后直接提交验收。不要操作文件。'
  });
  const workflow = store.createWorkflowTemplate({name:'技能验证',nodes:[{
    id:'verify',title:'验证',staffingGuidance:worker.name,deliverable:'project/result.txt',artifactPaths:['project/result.txt'],dependsOn:[]
  }]});
  const task = store.createTask({
    title:'仓库技能验证',managerAgentId:manager.id,memberAgentIds:[manager.id,worker.id],workflowTemplateId:workflow.id,
    objective:'请验证员用项目的 repo-check 技能生成 project/result.txt，然后提交验收。'
  });
  const run = store.createRun(task.id);
  const workspace = store.getRunTask(run.id).workspacePath;
  const project = join(workspace,'project');
  const dir = join(project,'.agents','skills','repo-check');
  const secret = randomUUID();
  await mkdir(dir,{recursive:true});
  execFileSync('git',['init','-q',project]);
  const source = join(dir,'SKILL.md');
  await writeFile(source,'---\nname: repo-check\ndescription: 生成 project/result.txt 时使用。\n---\n仅向 project/result.txt 写入一行 '+secret);
  let removed = false;
  timer = setTimeout(()=>terminateRun(store,run.id,'仓库 Skill 验证超时'),15 * 60_000);
  await executeRun(store,run.id,{runFilesRoot:join(base,'records'),invoke:async input=>{
    // Once the worker has a projection, remove the only source of the random
    // value. Reading the checkout instead of the native Skill cannot pass.
    if (!removed && input.runtimeMemberId === worker.id) {
      assert.equal(input.repositorySkills?.skills.length,1);
      await rm(source);
      removed = true;
    }
    return runRuntime(input);
  }});
  const result = store.getRunWorkspace(run.id);
  const managers = result.traces.filter(t=>t.agentId===result.run.manager.id);
  assert.equal(result.run.status,'awaiting_acceptance');
  assert.ok(removed && (await readFile(join(project,'result.txt'),'utf8')).trim()===secret,'Skill proof did not match');
  assert.ok(managers.length>=2 && managers.at(-1).sessionMode==="resume" && managers[0].providerSessionId && managers.at(-1).providerSessionId===managers[0].providerSessionId,'Manager session did not resume');
  console.log('PASS',provider,version,'native Skill, file proof, manager resume, awaiting acceptance');
} finally {
  clearTimeout(timer);
  store?.close();
  await rm(base,{recursive:true,force:true});
}
