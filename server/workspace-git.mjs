// Local source-control observations. These never decide whether work is accepted.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, readFile, writeFile, readdir, realpath, open } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute } from 'node:path';
const exec = promisify(execFile);
const MAX_BYTES = 512 * 1024;
const selectors = new Set(['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_PREFIX','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_IMPLICIT_WORK_TREE']);
function gitInvocation(root, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !selectors.has(key)));
  return {env, args: ['--no-optional-locks','-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false','-C',root,...args]};
}
async function git(root, args, options = {}) {
  const invocation = gitInvocation(root, args);
  return exec('git', invocation.args, { env: invocation.env, timeout: 30000, maxBuffer: 4 * MAX_BYTES, ...options });
}
// NUL-separated paths can exceed the buffer used for a single file's diff.
async function* gitRecords(root, args) {
  const invocation = gitInvocation(root, args);
  const child = spawn('git', invocation.args, { env: invocation.env, timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] });
  const done = new Promise(resolve => {
    child.once('error', () => resolve(false));
    child.once('close', code => resolve(code === 0));
  });
  let tail = '';
  try {
    for await (const chunk of child.stdout.setEncoding('utf8')) {
      const fields = (tail + chunk).split('\0');
      tail = fields.pop();
      for (const field of fields) yield field;
    }
    if (!await done || tail) throw new Error('Git 路径列表不完整');
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
  }
}
async function exists(path) { try { await lstat(path); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } }
// A linked checkout owns a private Git directory with a reciprocal gitdir link.
async function markerText(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > 8192) return '';
  return (await readFile(path, 'utf8')).trim();
}
export async function repositoryIdentity(root, { display = false } = {}) {
  const marker = join(root, '.git');
  const info = await lstat(marker, {bigint:true}).catch(e => { if (!['ENOENT','ENOTDIR'].includes(e.code)) throw e; });
  if (!info || (!info.isDirectory() && !info.isFile())) return null;
  let gitDir = marker;
  if (info.isFile()) {
    const match = /^gitdir: (.+)$/.exec(await markerText(marker));
    if (!match) return null;
    gitDir = resolve(root, match[1]);
    try {
      if (display && !await exists(join(gitDir, 'gitdir'))) {
        // An absorbed submodule links back through core.worktree, not gitdir.
        const { stdout } = await git(root, ['config', '--local', '--get', 'core.worktree']);
        if (await realpath(resolve(gitDir, stdout.trimEnd())) !== await realpath(root)) return null;
      } else {
        const backlink = await markerText(join(gitDir, 'gitdir'));
        if (!backlink || await realpath(resolve(gitDir, backlink)) !== await realpath(marker)) return null;
      }
    } catch (error) { if (['ENOENT','ENOTDIR'].includes(error.code)) return null; throw error; }
  }
  const top = await git(root, ['rev-parse','--show-toplevel']).catch(() => null);
  if (!top || await realpath(top.stdout.trimEnd()) !== await realpath(root)) return null;
  const admin = await lstat(gitDir,{bigint:true});
  if (!admin.isDirectory()) return null;
  return { identity:[admin.dev,admin.ino,admin.birthtimeNs].join(':'), gitDir, linked:info.isFile(), born:Number(admin.birthtimeNs)/1e6 };
}
// Display-only checkout metadata. Never persist HEAD in the task's comparison baseline.
async function checkoutLabel(gitDir) {
  const head = await markerText(join(gitDir, 'HEAD')).catch(() => '');
  const branch = /^ref: refs\/heads\/(.+)$/.exec(head)?.[1];
  return {
    isGitRepository: true,
    gitBranch: branch || null,
    gitShortCommit: /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(head) ? head.slice(0, 8) : null,
  };
}

export async function directoryGitInfo(root) {
  try {
    const checkout = await repositoryIdentity(root, { display: true });
    if (checkout) return checkoutLabel(checkout.gitDir);
  } catch { /* Missing, invalid and inaccessible metadata must not break directory browsing. */ }
  return { isGitRepository: false };
}

const repository = async root => Boolean(await repositoryIdentity(root));
const directoryEntries=new Map();
// Discover ordinary nested repositories without following filesystem links.
export async function discoverWorkspaceRepositories(root, visible, target, {stopAtRepository = false} = {}) {
  const found = [], excluded = new Set(['.git','.baton','node_modules','.data','.cache','.venv','__pycache__','coverage']);
  async function walk(directory, prefix = '') {
    const info=await lstat(directory,{bigint:true});if(!info.isDirectory()||info.isSymbolicLink())throw new Error('仓库目录发生变化，请刷新');
    const stamp=[info.dev,info.ino,info.mtimeNs,info.ctimeNs].join(':');
    let cached=directoryEntries.get(directory);
    if(cached?.stamp!==stamp){cached={stamp,entries:(await readdir(directory,{withFileTypes:true})).filter(entry=>entry.isDirectory())};directoryEntries.set(directory,cached);while(directoryEntries.size>10000)directoryEntries.delete(directoryEntries.keys().next().value);}
    for (const entry of cached.entries) {
      if (excluded.has(entry.name) || entry.name.startsWith('.env')) continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.name.includes('\\')) continue;
      await visit(path);
    }
  }
  async function visit(path) {
    try {
      if (visible && !await visible(path,true)) return false;
      const directory = join(root,path);
      if (!visible) await sourceControlPath(root,path);
      const repo = await repositoryIdentity(directory);
      if (!target && !(repo && stopAtRepository)) await walk(directory,path);
      if (repo) found.push({path,repo});
      return true;
    } catch (error) {
      if (['ENOENT','ENOTDIR'].includes(error.code)) return false;
      if (!['EACCES','EPERM','EIO','ENAMETOOLONG'].includes(error.code)) throw error;
      found.push({path,error:'无法读取目录，请检查访问权限或路径。'});
      return false;
    }
  }
  if (target) {
    let path = '';
    for (const part of target.split('/').slice(0,-1)) {
      path = path ? path+'/'+part : part;
      if (excluded.has(part) || part.startsWith('.env') || !await visit(path)) break;
    }
  } else await walk(root);
  return found;
}
// The creation entry must start at zero. An expired/truncated reflog with an
// ordinary checkout or commit as its oldest surviving entry proves no baseline.
export async function observedBase(cwd, repo, { opening, startedAt }) {
  const empty = async () => ({baseRef:(await git(cwd,['hash-object','-t','tree','/dev/null'])).stdout.trim(),baseLabel:'空仓库'});
  const head = await git(cwd,['rev-parse','--verify','HEAD^{commit}']).catch(()=>null);
  if (!head) return await empty();
  if (opening) return {baseRef:head.stdout.trim(),baseLabel:'任务初始版本'};
  const log = await open(join(repo.gitDir,'logs','HEAD'),'r').catch(()=>null);
  if (!log) return null;
  let first;
  try {
    const bytes = Buffer.alloc(8192);
    const {bytesRead} = await log.read(bytes,0,bytes.length,0);
    first = bytes.subarray(0,bytesRead).toString().split('\n')[0];
  } finally { await log.close(); }
  const entry = /^0{40,64} ([a-f0-9]{40,64}) [^\t]+(?:\t(.*))?$/.exec(first);
  if (!entry) return null;
  const message = entry[2] || '';
  if (message.startsWith('clone: from ')) return {baseRef:entry[1],baseLabel:'仓库克隆初始版本'};
  if (repo.linked && !message) return {baseRef:entry[1],baseLabel:'工作树创建版本'};
  if (startedAt && repo.born >= startedAt && message.startsWith('commit (initial):')) return await empty();
  return null;
}
export async function initializeWorkspaceGit(root, sources = []) {
  // Never stage employee files or rewrite an existing repository's index/HEAD.
  if (await exists(join(root,'.git'))) return false;
  await git(root, ['init','--initial-branch=main']);
  const ignore = join(root,'.gitignore');
  if (!await exists(ignore)) await writeFile(ignore, '.baton/\n.DS_Store\nnode_modules/\n.env\n.env.*\n', { flag: 'wx' });
  await git(root, ['add','--','.gitignore']);
  for (const source of sources) {
    if (!/^repos\/[A-Za-z0-9._-]+$/.test(source.path) || ['repos/.','repos/..'].includes(source.path)) throw new Error('子模块路径无效');
    const child = join(root,source.path);
    if (!await repository(child)) continue;
    const head = await git(child,['rev-parse','--verify','HEAD']).catch(() => null);
    if (!head) continue;
    // Register an already-cloned repository as a real gitlink without cloning,
    // moving its .git directory, changing its branch or touching its index.
    await git(root,['config','-f','.gitmodules',`submodule.${source.path}.path`,source.path]);
    await git(root,['config','-f','.gitmodules',`submodule.${source.path}.url`,source.url]);
    await git(root,['config',`submodule.${source.path}.url`,source.url]);
    await git(root,['config',`submodule.${source.path}.active`,'true']);
    await git(root,['update-index','--add','--cacheinfo',`160000,${head.stdout.trim()},${source.path}`]);
  }
  if (await exists(join(root,'.gitmodules'))) await git(root,['add','--','.gitmodules']);
  await git(root,['-c','user.name=Baton','-c','user.email=baton@localhost','-c','commit.gpgsign=false','commit','-m','Initialize workspace source control']);
  return true;
}
// Read the original gitlink, not the child HEAD (which advances when employees commit).
// An absent baseline is explicitly labelled as HEAD-only; never guess from remote main.
async function comparisonBase(root,repositoryPath,registered){
  if (registered?.baseRef) return {ref:registered.baseRef,label:registered.baseLabel || '仓库克隆初始版本'};
  if (repositoryPath && await repository(root)) {
    const history = await git(root, ['rev-list', '--first-parent', 'HEAD']).catch(() => null);
    const initial = history?.stdout.trim().split('\n').at(-1);
    if (initial) {
      const tree = await git(root, ['ls-tree', initial, '--', repositoryPath]);
      const sha = /^160000 commit ([a-f0-9]{40,64})\t/.exec(tree.stdout)?.[1];
      if (sha) {
        await git(join(root, repositoryPath), ['cat-file', '-e', `${sha}^{commit}`]);
        return { ref: sha, label: '任务初始版本' };
      }
    }
  }
  if(!repositoryPath && await repository(root)){
    const history=await git(root,['rev-list','--first-parent','HEAD']).catch(()=>null);
    const initial=history?.stdout.trim().split('\n').at(-1);
    if(initial){
      const message=await git(root,['show','-s','--format=%s',initial]);
      if(message.stdout.trim()==='Initialize workspace source control')return {ref:initial,label:'任务初始版本'};
    }
  }
  return { ref: 'HEAD', label: repositoryPath ? 'HEAD（未记录任务初始版本）' : 'HEAD（工作目录）' };
}
export async function workspaceGitStatus(root, sources = [], visible = () => true, excludes = []) {
  const items = [{...sources.find(s=>s.path===''),path:'',label:'工作目录'},...sources.filter(s=>s.path).map(s=>({...s,label:s.path.split('/').at(-1)}))];
  async function statusFor(item) {
    const cwd = join(root,item.path);
    if (item.error) return {...item,initialized:false,changes:[]};
    try {
      if (!await repository(cwd)) return {...item,initialized:false,changes:[]};
      const base = await comparisonBase(root, item.path, item);
      const changes = new Map();
      const add = async (path, status) => {
        const full = item.path ? `${item.path}/${path}` : path;
        if (path.includes('\\')) return;
        const submodule = !item.path && sources.some(source => source.path === full);
        if (sources.some(source=>source.path!==item.path && (!item.path || source.path.startsWith(item.path+'/')) && (full===source.path && (source.dynamic || source.error) || full.startsWith(source.path+'/'))) || !await visible(full,submodule)) return;
        changes.set(full, {path:full, repositoryPath:item.path, ...(submodule ? {submodule:true} : {}), status});
      };
      const hasBase = await git(cwd, ['rev-parse', '--verify', base.ref+'^{tree}']).then(() => true, () => false);
      if (!hasBase && item.baseRef) throw new Error('无法读取任务初始版本');
      if (hasBase) {
        let status;
        for await (const field of gitRecords(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--name-status', '-z', '--no-renames', '--ignore-submodules=dirty', base.ref, '--'])) {
          if (status === undefined) status = field;
          else {
            await add(field, status === 'A' ? 'A' : status === 'D' ? 'D' : 'M');
            status = undefined;
          }
        }
        if (status !== undefined) throw new Error('Git 变更记录不完整');
      } else {
        for await (const path of gitRecords(cwd, ['ls-files', '-z'])) await add(path, 'A');
      }
      const others = ['ls-files', '--others', '--exclude-standard', ...excludes.map(pattern=>'--exclude='+pattern), '--exclude=.*', '-z'];
      for await (const path of gitRecords(cwd, others)) await add(path, 'A');
      return {...item,initialized:true,baseRef:base.ref,baseLabel:base.label,...(base.ref === 'HEAD' ? {warning:'未记录仓库初始版本，仅显示未提交更改'} : {}),changes:[...changes.values()].sort((a,b)=>a.path.localeCompare(b.path))};
    } catch { return {...item,initialized:true,changes:[],error:'无法读取 Git 差异或任务初始版本，请检查本机仓库后刷新。'}; }
  }
  const groups = [];
  for (let i=0; i<items.length; i+=4) {
    groups.push(...await Promise.all(items.slice(i,i+4).map(statusFor)));
  }
  return {repositories:groups,readAt:new Date().toISOString()};
}
// Validate every existing component even for deleted paths; missing final
// components are legal, redirects outside the workspace are not.
export async function sourceControlPath(root, path) {
  if (typeof path!=='string'||!path||isAbsolute(path)||path.includes('\\')||path.includes('\0')||path.split('/').some(p=>!p||p==='.'||p==='..')) throw new Error('Diff 文件路径无效');
  let current=resolve(root);
  for (const part of path.split('/')) {
    current=join(current,part);
    const info=await lstat(current).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(info?.isSymbolicLink())throw new Error('Diff 不读取符号链接');
  }
  return current;
}
export async function workspaceGitDiff(root, repositoryPath, path, { submodule = false, full = false, registered = null } = {}) {
  const context = full ? '--unified=1000000' : '--unified=3';
  const cwd=join(root,repositoryPath), file=await sourceControlPath(root,path), local=relative(cwd,file).replaceAll('\\','/');
  if(local.startsWith('../')||isAbsolute(local))throw new Error('文件不属于当前仓库');
  if(!await repository(cwd))throw new Error('工作目录尚未初始化 Git');
  if (submodule) {
    const mode = await git(cwd,['ls-tree','HEAD','--',local]);
    if (!mode.stdout.startsWith('160000 ')) throw new Error('该目录不是已登记的 Git 子模块');
    const result = await git(cwd,['diff',context,'--no-ext-diff','--no-textconv','--no-color','--submodule=short','--ignore-submodules=dirty','HEAD','--',local]);
    return {path,submodule:true,binary:false,tooLarge:false,patch:result.stdout};
  }
  const comparison = await comparisonBase(root, repositoryPath, registered);
  let base=null;
  const hasHead=await git(cwd,['rev-parse','--verify',comparison.ref+'^{tree}']).then(()=>true,()=>false);
  if(!hasHead && registered?.baseRef) throw new Error('无法读取任务初始版本');
  if(hasHead){
    const size=await git(cwd,['cat-file','-s',`${comparison.ref}:${local}`]).catch(()=>null);
    if(size){if(Number(size.stdout)>MAX_BYTES)return {path,binary:false,tooLarge:true,patch:''};base=(await git(cwd,['show',`${comparison.ref}:${local}`],{encoding:'buffer'})).stdout;}
  }
  const info=await lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
  if(info&&!info.isFile())throw new Error('Diff 仅支持常规文件');
  if(info?.size>MAX_BYTES)return {path,binary:false,tooLarge:true,patch:''};
  const current=info?await readFile(file):null;
  if(base?.includes(0)||current?.includes(0))return {path,binary:true,tooLarge:false,patch:''};
  let patch='';
  if(base!==null){
    patch=(await git(cwd,['diff',context,'--no-ext-diff','--no-textconv','--no-color','--no-renames',comparison.ref,'--',local])).stdout;
  }else if(current){
    // Untracked/added paths are not in HEAD; diff --no-index has exit status 1
    // for a successful comparison containing changes.
    try { patch=(await git(cwd,['diff',context,'--no-index','--no-ext-diff','--no-textconv','--no-color','--','/dev/null',file])).stdout; }
    catch(e){if(e.code!==1)throw e;patch=e.stdout;}
  }
  if (Buffer.byteLength(patch) > 2 * MAX_BYTES || patch.split('\n').length > 10000) return {path,binary:false,tooLarge:true,patch:''};
  return {path,binary:false,tooLarge:false,patch,baseRef:comparison.ref,baseLabel:comparison.label};
}
