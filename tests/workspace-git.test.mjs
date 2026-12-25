import test from 'node:test';
import assert from 'node:assert/strict';
import {chmod,rename,mkdtemp,mkdir,writeFile,readFile,rm,symlink,open} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {initializeWorkspaceGit} from '../server/workspace-git.mjs';
import {createRunFiles} from '../server/run-files.mjs';
const exec=promisify(execFile);
const git=(root,args)=>exec('git',['-c','core.hooksPath=/dev/null','-c','user.name=Fixture','-c','user.email=fixture@localhost','-c','commit.gpgsign=false','-C',root,...args]);
async function repo(root){await mkdir(root,{recursive:true});await git(root,['init']);await writeFile(join(root,'readme.md'),'before\n');await git(root,['add','.']);await git(root,['commit','-m','baseline']);}
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'af-source-control-'));
 const sources=[{path:'repos/one',url:'https://example.com/one.git'},{path:'repos/two',url:'https://example.com/two.git'}];
 await mkdir(join(root,'docs'),{recursive:true});for(const source of sources)await repo(join(root,source.path));
 const task={runId:'run-fixture',workspacePath:root,repositoryMode:'agent',repositorySources:sources};
 const files=createRunFiles({root:join(root,'.audit')});
 return {root,sources,task,files};
}
test('workspace Git initialization registers multiple child repositories without changing their state',async()=>{
 const {root,sources}=await fixture();try{
 const before=await git(join(root,'repos/one'),['rev-parse','HEAD']);
 await writeFile(join(root,'repos/one/readme.md'),'employee changes\n');
 await initializeWorkspaceGit(root,sources);
 const status=await git(root,['submodule','status']);assert.match(status.stdout,/repos\/one/);assert.match(status.stdout,/repos\/two/);
 const tree=await git(root,['ls-tree','HEAD','repos/one']);assert.match(tree.stdout,/160000 commit/);
 assert.equal((await git(join(root,'repos/one'),['rev-parse','HEAD'])).stdout,before.stdout);
 assert.equal(await readFile(join(root,'repos/one/readme.md'),'utf8'),'employee changes\n');
 assert.equal(await initializeWorkspaceGit(root,sources),false);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('source control shows actual root/child changes and diffs additions, staged edits and deletions',async()=>{
 const {root,sources,files,task}=await fixture();try{
 await writeFile(join(root,'docs/report.md'),'original\n');await git(root,['init']);await git(root,['add','docs/report.md']);await git(root,['commit','-m','document baseline']);
 await initializeWorkspaceGit(root,sources);
 await writeFile(join(root,'docs/report.md'),'updated\n');await git(root,['add','docs/report.md']);
 await writeFile(join(root,'repos/one/new.js'),'console.log("new");\n');
 await rm(join(root,'repos/two/readme.md'));
 await writeFile(join(root,'docs/.env'),'secret text');
 const changes=await files.listWorkingChanges(task);
 const all=changes.repositories.flatMap(r=>r.changes);
 assert.deepEqual(all.map(x=>[x.path,x.status]),[['docs/report.md','M'],['repos/one/new.js','A'],['repos/two/readme.md','D']]);
 const modified=await files.readWorkingDiff(task,'docs/report.md');assert.match(modified.patch,/-original\n\+updated/);
 const added=await files.readWorkingDiff(task,'repos/one/new.js');assert.match(added.patch,/\+console.log/);
 const deleted=await files.readWorkingDiff(task,'repos/two/readme.md');assert.match(deleted.patch,/-before/);
 await assert.rejects(files.readWorkingDiff(task,'docs/.env'),/敏感/);
 await assert.rejects(files.readWorkingDiff(task,'docs/../../outside'),/相对路径/);
 await symlink('/etc/passwd',join(root,'docs/link'));await assert.rejects(files.readWorkingDiff(task,'docs/link'),/符号链接/);
 await rm(join(root,'repos/one'),{recursive:true,force:true});
 await symlink(join(root,'repos/two'),join(root,'repos/one'));
 await assert.rejects(files.listWorkingChanges(task),/符号链接/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('whole workspace listing and CHANGE include root files, custom media and committed work without a manifest',async t=>{
 const root=await mkdtemp(join(tmpdir(),'af-all-workspace-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const files=createRunFiles({root:join(root,'.baton/audit')}),task={runId:'run-fixture',workspacePath:root,repositoryMode:'agent',repositorySources:[]};
 await initializeWorkspaceGit(root);
 await mkdir(join(root,'artifacts/preparation/assets'),{recursive:true});
 const media=await open(join(root,'artifacts/preparation/assets/source.mp4'),'w');await media.truncate(298473832);await media.close();
 await writeFile(join(root,'summary.md'),'first\n');await git(root,['add','summary.md']);await git(root,['commit','-m','employee work']);
 await writeFile(join(root,'summary.md'),'updated\n');await writeFile(join(root,'.env'),'private');await writeFile(join(root,'.baton-workspace.json'),'{invalid old display list');
 const changes=(await files.listWorkingChanges(task)).repositories.flatMap(repo=>repo.changes);
 assert.deepEqual(changes.map(c=>c.path),['artifacts/preparation/assets/source.mp4','summary.md']);
 assert.equal(changes.find(c=>c.path==='summary.md').status,'A','comparison includes committed work since task initialization');
 const tree=await files.listWorkingDirectory(task);assert.ok(tree.entries.some(entry=>entry.path==='summary.md'));assert.ok(tree.entries.some(entry=>entry.path==='artifacts'));assert.ok(!tree.entries.some(entry=>entry.path==='docs'));
 const page=await files.listWorkingDirectory(task,{path:'artifacts/preparation/assets'});assert.equal(page.entries[0].bytes,298473832);
 assert.equal((await files.readWorkingDiff(task,page.entries[0].path)).tooLarge,true);
 assert.equal((await files.readWorkingFile(task,'summary.md')).content,'updated\n');
 await assert.rejects(files.readWorkingFile(task,'.env'),/敏感/);
});

test('directory paging reaches every ordinary file beyond 1000 without reading contents or following links',async t=>{
 const root=await mkdtemp(join(tmpdir(),'af-directory-pages-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const files=createRunFiles({root:join(root,'.baton/audit')}),task={runId:'run-fixture',workspacePath:root};await mkdir(join(root,'sources'));
 await Promise.all(Array.from({length:1005},(_,i)=>writeFile(join(root,'sources',String(i).padStart(4,'0')+'.txt'),'x')));
 await writeFile(join(root,'sources/.gitignore'),'ignored-*\n');
 await Promise.all(Array.from({length:240},(_,i)=>writeFile(join(root,'sources','ignored-'+i+'.txt'),'hidden')));
 await writeFile(join(root,'sources/.env'),'private');await symlink('/etc',join(root,'sources/escape'));
 const paths=[];let offset=0;do{const page=await files.listWorkingDirectory(task,{path:'sources',offset});assert.ok(page.entries.length<=200);paths.push(...page.entries.map(entry=>entry.path));offset=page.nextOffset;}while(offset!==null);
 assert.equal(paths.length,1005);assert.equal(new Set(paths).size,1005);
 for(const options of [{path:'../outside'},{path:'.git'},{path:'sources/escape'},{path:'sources',offset:-1},{offset:1.5}])await assert.rejects(files.listWorkingDirectory(task,options));
});
test('binary and oversized files have explicit Diff fallbacks',async()=>{
 const {root,sources,files,task}=await fixture();try{
 await initializeWorkspaceGit(root,sources);
 await writeFile(join(root,'docs/image.bin'),Buffer.from([0,1,2]));
 await writeFile(join(root,'docs/large.txt'),'x'.repeat(524289));
 assert.equal((await files.readWorkingDiff(task,'docs/image.bin')).binary,true);
 assert.equal((await files.readWorkingDiff(task,'docs/large.txt')).tooLarge,true);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('task diff retains committed child code and subsequent edits even after the parent advances',async()=>{
 const {root,sources,files,task}=await fixture();try{
 await initializeWorkspaceGit(root,sources);
 await writeFile(join(root,'repos/one/readme.md'),'committed child work\n');
 await git(join(root,'repos/one'),['add','readme.md']);await git(join(root,'repos/one'),['commit','-m','child work']);
 const status=await files.listWorkingChanges(task);
 assert.ok(status.repositories[0].changes.some(change=>change.path==='repos/one'&&change.submodule));
 assert.deepEqual(status.repositories[1].changes.map(c=>c.path),['repos/one/readme.md']);
 const code=await files.readWorkingDiff(task,'repos/one/readme.md');assert.match(code.patch,/-before\n\+committed child work/);
 assert.equal(code.baseLabel,'任务初始版本');
 const pointer=await files.readWorkingDiff(task,'repos/one');assert.equal(pointer.submodule,true);assert.match(pointer.patch,/-Subproject commit/);
 // Advancing the parent gitlink must not erase the task's original comparison.
 await git(root,['add','repos/one']);await git(root,['commit','-m','update child pointer']);
 await writeFile(join(root,'repos/one/readme.md'),'uncommitted continuation\n');
 const continued=await files.readWorkingDiff(task,'repos/one/readme.md');assert.match(continued.patch,/-before\n\+uncommitted continuation/);
 assert.equal((await files.listWorkingChanges(task)).repositories[1].changes.length,1);

 }finally{await rm(root,{recursive:true,force:true});}
});

test('full-file Diff includes unchanged context outside the default hunks',async()=>{
 const {root,sources,files,task}=await fixture();try{
 const child=join(root,'repos/one');
 const original=Array.from({length:40},(_,i)=>`line ${i}`).join('\n')+'\n';
 await writeFile(join(child,'readme.md'),original);await git(child,['add','.']);await git(child,['commit','-m','long baseline']);
 await initializeWorkspaceGit(root,sources);
 await writeFile(join(child,'readme.md'),original.replace('line 20','updated 20'));
 const limited=await files.readWorkingDiff(task,'repos/one/readme.md');
 const full=await files.readWorkingDiff(task,'repos/one/readme.md',{full:true});
 assert.doesNotMatch(limited.patch,/ line 0\n/);
 assert.match(full.patch,/ line 0\n/);assert.match(full.patch,/ line 39\n/);
 assert.match(full.patch,/-line 20\n\+updated 20/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('dynamic clone registration retains initial commit across commits, concurrent hooks and restart',async t=>{
 const root=await mkdtemp(join(tmpdir(),'af-dynamic-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const source=join(root,'source'),work=join(root,'work'),audit=join(root,'audit');await repo(source);await mkdir(work);await initializeWorkspaceGit(work);
 const task={runId:'run-fixture',workspacePath:work},files=createRunFiles({root:audit});
 await git(work,['clone',source,'project']);const child=join(work,'project');
 const initial=(await git(child,['rev-parse','HEAD'])).stdout.trim();
 // One shell call may already have committed before the first Hook runs.
 await writeFile(join(child,'readme.md'),'committed\n');await git(child,['add','.']);await git(child,['commit','-m','change']);
 await Promise.all([files.registerWorkingRepositories(task),files.registerWorkingRepositories(task)]);
 const status=await files.listWorkingChanges(task);assert.equal(status.repositories[0].changes.length,0);
 assert.equal(status.repositories[1].baseRef,initial);assert.deepEqual(status.repositories[1].changes.map(c=>c.path),['project/readme.md']);
 assert.match((await files.readWorkingDiff(task,'project/readme.md')).patch,/-before\n\+committed/);
 // Forget reflog after registration: the persisted baseline remains authoritative.
 await git(child,['reflog','expire','--expire=now','--all']);
 await writeFile(join(child,'readme.md'),'later\n');await writeFile(join(child,'extra.txt'),'new\n');
 const restarted=createRunFiles({root:audit});assert.equal((await restarted.listWorkingChanges(task)).repositories[1].baseRef,initial);
 assert.match((await restarted.readWorkingDiff(task,'project/readme.md')).patch,/-before\n\+later/);
 await rm(join(child,'readme.md'));assert.match((await restarted.readWorkingDiff(task,'project/readme.md')).patch,/-before/);
 await restarted.removeRun(task.runId);await assert.rejects(readFile(join(audit,'runs',task.runId,'workspace-repositories.json')), {code:'ENOENT'});
 assert.equal(await readFile(join(child,'extra.txt'),'utf8'),'new\n');
});

test('unknown baseline is explicit; nested repositories own their files; symlink repositories are skipped',async t=>{
 const root=await mkdtemp(join(tmpdir(),'af-dynamic-missing-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const work=join(root,'work');await mkdir(work);await initializeWorkspaceGit(work);await repo(join(work,'manual'));
 const files=createRunFiles({root:join(root,'audit')}),task={runId:'run-fixture',workspacePath:work};
 await writeFile(join(work,'manual/readme.md'),'changed\n');
 await symlink(join(work,'manual'),join(work,'linked'));
 const status=await files.listWorkingChanges(task);const manual=status.repositories.find(r=>r.path==='manual');assert.match(manual.warning,/未记录/);assert.equal(manual.baseRef,'HEAD');assert.ok(!status.repositories.some(r=>r.path==='linked'));
 await assert.rejects(files.readWorkingDiff(task,'linked/readme.md'),/符号链接/);
 await git(work,['clone',join(work,'manual'),'manual/nested']);
 await writeFile(join(work,'manual/nested/readme.md'),'nested change\n');
 const nested=await files.listWorkingChanges(task);
 assert.deepEqual(nested.repositories.find(r=>r.path==='manual/nested').changes.map(c=>c.path),['manual/nested/readme.md']);
 assert.deepEqual(nested.repositories.find(r=>r.path==='manual').changes.map(c=>c.path),['manual/readme.md']);
 assert.match((await files.readWorkingDiff(task,'manual/nested/readme.md')).patch,/-before\n\+nested change/);
});

test('task files and changes apply nested ignore rules and generated-file defaults before paging',async t=>{
 const root=await mkdtemp(join(tmpdir(),'baton-visible-files-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const files=createRunFiles({root:join(root,'.baton')}),task={workspacePath:root,runId:'test'};
 await initializeWorkspaceGit(root);
 await Promise.all(['src','build','node_modules','tmp','.config','assets'].map(name=>mkdir(join(root,name))));
 await writeFile(join(root,'.gitignore'),'*.txt\n/ignored/\n!visible.txt\n');
 await writeFile(join(root,'src/.gitignore'),'!keep.txt\nignored-*.js\n');
 for(const name of ['.hidden','build/out.js','tmp/data.csv','src/code.class','src/x.pyc','backup~','foo.tmp','src/drop.txt','src/keep.txt','visible.txt','src/code.js','src/ignored-other.js','assets/build']) await writeFile(join(root,name),'fixture');
 await git(root,['add','-f','src/ignored-other.js','src/code.class','src/drop.txt']);
 assert.deepEqual((await files.listWorkingDirectory(task)).entries.map(x=>x.name),['assets','src','visible.txt']);
 assert.deepEqual((await files.listWorkingDirectory(task,{path:'src'})).entries.map(x=>x.name),['code.js','keep.txt']);
 assert.deepEqual((await files.listWorkingDirectory(task,{path:'assets'})).entries.map(x=>x.name),['build']);
 await assert.rejects(files.listWorkingDirectory(task,{path:'build'}),/隐藏/);
 const paths=(await files.listWorkingChanges(task)).repositories.flatMap(group=>group.changes.map(x=>x.path));
 assert.deepEqual(paths.sort(),['assets/build','src/code.js','src/keep.txt','visible.txt']);
 await writeFile(join(root,'src/.gitignore'),'!drop.txt\n');
 const refreshed=(await files.listWorkingDirectory(task,{path:'src'})).entries.map(x=>x.name);
 assert.ok(refreshed.includes('drop.txt'));assert.ok(!refreshed.includes('keep.txt'));
 await writeFile(join(root,'visible.txt'),'code.js\n');
 await rm(join(root,'src/.gitignore'));await symlink(join(root,'visible.txt'),join(root,'src/.gitignore'));
 assert.ok((await files.listWorkingDirectory(task,{path:'src'})).entries.some(x=>x.name==='code.js'));
});

for (const kind of ['ordinary', 'existing repository', 'existing nested repository', 'clone', 'git init', 'root worktree', 'branch worktree', 'detached worktree']) {
  test('Run diff through unstaged, staged, partially staged, committed and restarted states: ' + kind, async t => {
    const root = await mkdtemp(join(tmpdir(), 'baton-run-diff-'));
    t.after(() => rm(root, {recursive:true, force:true}));
    const work = join(root,'work'), source = join(root,'upstream'), audit = join(root,'audit');
    const task = {workspacePath:work, runId:'first'};
    const files = createRunFiles({root:audit});
    await repo(source);
    const nested = ['existing nested repository','clone','git init','branch worktree','detached worktree'].includes(kind);
    const target = nested ? join(work,'checkout') : work;
    if (kind === 'root worktree') await git(source,['worktree','add','--detach',work,'HEAD']);
    else if (kind === 'existing repository') await repo(work);
    else { await mkdir(work); await initializeWorkspaceGit(work); }
    if (kind === 'existing nested repository') await repo(target);
    await files.captureStartingRepositories(task);
    if (kind === 'clone') await git(work,['clone',source,target]);
    if (kind === 'git init') { await mkdir(target); await git(target,['init']); }
    if (kind.endsWith('worktree') && nested) {
      const branch = kind === 'branch worktree' ? ['-b','trial'] : ['--detach'];
      await git(source,['worktree','add',...branch,target,'HEAD']);
    }
    const name = '新 文件.txt', path = nested ? 'checkout/'+name : name;
    const write = value => writeFile(join(target,name),value+'\n');
    const commit = msg => git(target,['commit','-m',msg]);
    async function verify(client, run, status, expected) {
      const groups = (await client.listWorkingChanges(run)).repositories;
      assert.ok(groups.every(g=>!g.error && !g.warning),JSON.stringify(groups));
      assert.deepEqual(groups.flatMap(g=>g.changes).map(c=>[c.path,c.status]),[[path,status]]);
      const diff = await client.readWorkingDiff(run,path);
      for (const line of expected) assert.ok(diff.patch.split('\n').includes(line),diff.patch);
    }
    // Commit before the first observer: tool callbacks may arrive after an entire shell command.
    await write('first'); await git(target,['add','--',name]); await commit('first write');
    await verify(files,task,'A',['+first']);
    const second = {...task,runId:'second'};
    await files.captureStartingRepositories(second);
    await write('unstaged'); await verify(files,second,'M',['-first','+unstaged']);
    await git(target,['add','--',name]); await verify(files,second,'M',['-first','+unstaged']);
    await write('mixed'); await verify(files,second,'M',['-first','+mixed']);
    await git(target,['add','--',name]); await commit('second write');
    const restarted = createRunFiles({root:audit});
    await verify(restarted,task,'A',['+mixed']);
    await verify(restarted,second,'M',['-first','+mixed']);
    await rm(join(target,name)); await verify(restarted,second,'D',['-first']);
    await git(target,['add','-u']); await verify(restarted,second,'D',['-first']);
    await commit('remove file'); await verify(restarted,second,'D',['-first']);
    assert.deepEqual((await restarted.listWorkingChanges(task)).repositories.flatMap(g=>g.changes),[]);
    await write('fresh'); await verify(restarted,task,'A',['+fresh']);
    await git(target,['add','--',name]); await verify(restarted,task,'A',['+fresh']);
    await write('fresh mixed'); await verify(restarted,task,'A',['+fresh mixed']);
  });
}

test('sibling linked worktrees retain different content for the same filename; a copied gitfile cannot impersonate a checkout', async t => {
  const root = await mkdtemp(join(tmpdir(),'baton-sibling-worktrees-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const source=join(root,'source'), work=join(root,'work');
  await repo(source); await mkdir(work); await initializeWorkspaceGit(work);
  const files=createRunFiles({root:join(root,'audit')}), task={workspacePath:work,runId:'siblings'};
  await files.captureStartingRepositories(task);
  for (const name of ['left','right']) {
    await git(source,['worktree','add','--detach',join(work,name),'HEAD']);
    await writeFile(join(work,name,'readme.md'),name+'\n');
  }
  const copy=join(work,'copy');
  await mkdir(copy); await writeFile(join(copy,'.git'),await readFile(join(work,'left','.git')));
  const groups=(await files.listWorkingChanges(task)).repositories;
  assert.deepEqual(groups.map(g=>g.path),['','left','right']);
  assert.deepEqual(await files.workingDirectoryGitInfo(task, 'copy'), {isGitRepository:false});
  const detached = await files.workingDirectoryGitInfo(task, 'left');
  assert.equal(detached.gitBranch, null);
  assert.equal(detached.gitShortCommit, (await git(source,['rev-parse','HEAD'])).stdout.slice(0,8));
  for (const name of ['left','right']) {
    const path=name+'/readme.md';
    assert.deepEqual(groups.find(g=>g.path===name).changes.map(c=>c.path),[path]);
    assert.ok((await files.readWorkingDiff(task,path)).patch.includes('-before\n+'+name+'\n'));
  }
});

test('replacing a checkout uses the replacement origin; a missing recorded tree reports an error',async t=>{
  const root=await mkdtemp(join(tmpdir(),'baton-checkout-replacement-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const work=join(root,'work'), source=join(root,'source'), target=join(work,'checkout');
  await repo(source); await mkdir(work); await initializeWorkspaceGit(work);
  const files=createRunFiles({root:join(root,'audit')}), task={workspacePath:work,runId:'replacement'};
  await git(work,['clone',source,target]);
  await files.captureStartingRepositories(task);
  await writeFile(join(source,'readme.md'),'replacement origin\n'); await git(source,['commit','-am','replacement origin']);
  await rm(target,{recursive:true}); await git(work,['clone',source,target]);
  await writeFile(join(target,'readme.md'),'employee edit\n');
  const expected=(await git(source,['rev-parse','HEAD'])).stdout.trim();
  const group=(await files.listWorkingChanges(task)).repositories.find(repo=>repo.path==='checkout');
  assert.equal(group.baseRef,expected);
  assert.match((await files.readWorkingDiff(task,'checkout/readme.md')).patch,/-replacement origin\n\+employee edit/);
  // Model object loss without altering any real user's repository.
  const record=join(root,'audit','runs',task.runId,'workspace-repositories.json');
  const saved=JSON.parse(await readFile(record,'utf8'));
  saved.entries.find(repo=>repo.path==='checkout').baseRef='f'.repeat(40); await writeFile(record,JSON.stringify(saved));
  assert.match((await files.listWorkingChanges(task)).repositories.find(repo=>repo.path==='checkout').error,/任务初始版本/);
  await assert.rejects(files.readWorkingDiff(task,'checkout/readme.md'),/无法读取任务初始版本/);
});

test('large workspaces stream Git paths beyond 2 MiB and discover repositories after 10,000 directories', async () => {
  const root = await mkdtemp(join(tmpdir(), 'baton-large-changes-'));
  try {
    await initializeWorkspaceGit(root);
    const task = {runId:'run-many', workspacePath:root};
    const files = createRunFiles({root:join(root,'.audit')});
    const filename = '图'.repeat(70) + '.txt';
    for (let start = 0; start < 10000; start += 50) {
      await Promise.all(Array.from({length:50}, async (_, i) => {
        const dir = join(root, String(start + i));
        await mkdir(dir);
        await writeFile(join(dir,filename),'first\n');
      }));
    }
    await repo(join(root,'nested'));
    await writeFile(join(root,'nested','readme.md'),'after\n');
    for (const staged of [false,true]) {
      if (staged) await git(root,['add','--', '[0-9]*']);
      const {repositories} = await files.listWorkingChanges(task);
      assert.equal(repositories[0].error, undefined);
      assert.equal(repositories[0].changes.length,10000);
      assert.equal(repositories[0].changes.at(-1).path,'9999/'+filename);
      assert.ok(repositories.some(group=>group.changes.some(change=>change.path==='nested/readme.md')));
    }
  } finally { await rm(root, {recursive:true,force:true}); }
});

test('directory Git labels follow branch changes and respect folder boundaries', async t => {
  const root = await mkdtemp(join(tmpdir(), 'baton-branch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const work = join(root, 'work'), source = join(root, 'source');
  await repo(work);
  await repo(source);
  const files = createRunFiles({root: join(root, 'audit')}), task = { workspacePath: work };
  const lookup = path => files.workingDirectoryGitInfo(task, path);
  await git(work, ['-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'lib']);
  await git(join(work, 'lib'), ['switch', '-c', 'feature/live']);
  assert.equal((await lookup('lib')).gitBranch, 'feature/live');
  await mkdir(join(work, 'lib', 'src'));
  assert.deepEqual(await lookup('lib/src'), {isGitRepository:false});
  await symlink(source, join(work, 'link'));
  await assert.rejects(lookup('link'));
  await writeFile(join(work, '.gitignore'), 'lib/\n');
  await assert.rejects(lookup('lib'));
});

test('a moved or removed dynamic checkout cannot silently fall back to the parent diff', async t => {
  const root = await mkdtemp(join(tmpdir(),'af-moved-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const work=join(root,'work'), source=join(root,'source');
  await repo(source); await repo(work);
  const task={runId:'move',workspacePath:work}, files=createRunFiles({root:join(root,'audit')});
  await git(work,['clone',source,'project']);
  await writeFile(join(work,'project/new.txt'),'new\n');
  assert.match((await files.readWorkingDiff(task,'project/new.txt')).patch,/\+new/);
  await rename(join(work,'project'),join(work,'moved'));
  const groups=(await files.listWorkingChanges(task)).repositories;
  assert.ok(groups.find(g=>g.path==='moved').changes.some(c=>c.path==='moved/new.txt'));
  assert.match(groups.find(g=>g.path==='project')?.error || '',/仓库/);
  await assert.rejects(files.readWorkingDiff(task,'project/new.txt'),/仓库/);
  await rm(join(work,'moved'),{recursive:true});
  assert.match((await files.listWorkingChanges(task)).repositories.find(g=>g.path==='moved').error,/仓库/);
  await git(work,['clone',source,'project']);
  assert.equal((await files.listWorkingChanges(task)).repositories.find(g=>g.path==='project').error,undefined);
});

test('an inaccessible sibling does not block a healthy checkout or its diff', async t => {
  const root=await mkdtemp(join(tmpdir(),'af-denied-')), work=join(root,'work'), bad=join(work,'denied');
  t.after(async()=>{await chmod(bad,0o700);await rm(root,{recursive:true,force:true});});
  await repo(work); await mkdir(bad); await chmod(bad,0);
  const files=createRunFiles({root:join(root,'audit')}), task={runId:'denied',workspacePath:work};
  await writeFile(join(work,'ok.txt'),'ok\n');
  assert.ok((await files.listWorkingDirectory(task)).entries.some(e=>e.name==='ok.txt'));
  assert.match((await files.readWorkingDiff(task,'ok.txt')).patch,/\+ok/);
  const groups=(await files.listWorkingChanges(task)).repositories;
  assert.ok(groups[0].changes.some(c=>c.path==='ok.txt'));
  if (process.getuid()!==0) assert.ok(groups.find(g=>g.path==='denied')?.error);
});

test('a filename outside the relative path grammar does not break directory paging', async t=>{
  const root=await mkdtemp(join(tmpdir(),'af-name-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'valid\\name.txt'),'x');await writeFile(join(root,'ok.txt'),'y');
  const files=createRunFiles({root:join(root,'.audit')});
  assert.deepEqual((await files.listWorkingDirectory({workspacePath:root})).entries.map(e=>e.name),['ok.txt']);
});
