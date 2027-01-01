// Only the pinned checkout selected from the official catalog can supply code.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, realpath, lstat, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';

const exec = promisify(execFile);
export const officialMarket = 'https://github.com/dengdai68/Baton-Marketplace.git';
const filenames = ['install.sh','mcp.json','start.sh'];
const validName = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(value);
const record = value => value && typeof value==='object' && !Array.isArray(value);
const only = (obj, keys) => Object.keys(obj).every(key=>keys.includes(key));

function plan(value, name) {
  if (!record(value)) throw Error('stdio 安装方案无效');
  if (only(value,['path']) && validName(value.path ?? name)) return {path:value.path ?? name};
  const {command,args=[]}=value;
  if (!only(value,['command','args']) || typeof command!=='string' || !command.trim() ||
      command.includes('\0') || !Array.isArray(args) || !args.every(arg=>typeof arg==='string' && !arg.includes('\0')))
    throw Error('stdio 需要命令和字符串参数或安装目录');
  return {command,args};
}

export function localEntries(items, names, os=process.platform, arch=process.arch) {
  const entries=[];
  for (const item of items) {
    const {name,description,version,platform}=item;
    if (item.type!=='stdio' || !validName(name) || ['constructor','prototype'].includes(name) ||
        !only(item,['type','name','description','version','platform','command','args','path']) ||
        names.has(name) || (version!==undefined && (typeof version!=='string' || !/^\d+\.\d+\.\d+$/.test(version))) ||
        typeof description!=='string' || description.length>500) throw Error('stdio 条目无效或名称重复');
    names.add(name);
    const variants=platform==null || platform==='' ? {} : platform;
    if (!record(variants)) throw Error('platform 必须是平台方案表');
    const common=Object.fromEntries(Object.entries(item).filter(([key])=>['path','command','args'].includes(key)));
    const plans=new Map();
    for (const [key,value] of Object.entries(variants)) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)?$/.test(key)) throw Error('平台名称无效');
      plans.set(key,plan(value,name));
    }
    if (plans.size && Object.keys(common).length) throw Error('共享方案请放入 platform.default');
    const key=[os+'-'+arch,os,'default'].find(k=>plans.has(k));
    if (plans.size && !key) continue;
    const selected=key ? plans.get(key) : plan(common,name);
    entries.push({name,description,kind:'mcp',source:{type:'stdio',platform:key||'default',version,...selected}});
  }
  return entries;
}

async function regularFile(path) {
  const info=await lstat(path);
  if (!info.isFile() || await realpath(path)!==path) throw Error('本机 MCP 文件越界或不是普通文件');
  return info;
}

export async function localPackage(directory, item) {
  const files={};
  if (item.source.command) return files;
  for (const name of filenames) {
    const path=join(directory,'local',item.source.path,name);
    const info=await regularFile(path).catch(error=>{
      if (error.code==='ENOENT') throw Error('安装目录缺少 '+name+'，请刷新目录后重试');
      throw error;
    });
    if (!info.size || info.size>128*1024) throw Error('安装文件为空或过大');
    files[name]=await readFile(path);
  }
  return files;
}

async function privateDir(path) {
  await mkdir(path,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error;});
  if (!(await lstat(path)).isDirectory() || await realpath(path)!==path) throw Error('本机 MCP 目录越界');
  return path;
}

async function environment(root, name, install, profile) {
  if (!validName(name) || !/^(?:probe|[a-f0-9]{64})$/.test(profile)) throw Error('本机 MCP 身份无效');
  const data = await privateDir(join(root,'local-mcp-data'));
  const home = await privateDir(join(await privateDir(join(data,name)),profile));
  return {PATH:'/usr/bin:/bin:/usr/sbin:/sbin', HOME:home, TMPDIR:await privateDir(join(home,'tmp')),
    BATON_DATA_DIR:home, BATON_INSTALL_DIR:install, BATON_OS:process.platform, BATON_ARCH:process.arch};
}

// Remember file sizes to diagnose missing or truncated installations.
async function runtimeSizes(dir) {
  const sizes={};
  for (const entry of await readdir(dir,{withFileTypes:true})) {
    if (entry.isFile()) sizes[entry.name]=(await regularFile(join(dir,entry.name))).size;
  }
  return sizes;
}

export const authorizationHint = '本机 MCP 无法启动。若 macOS 已阻止运行，请核对来源后在「系统设置 → 隐私与安全性」查看授权提示，再重试。';

export async function installLocal(root, target, item, assets) {
  if (process.getuid?.()===0) throw Error('请以普通用户运行 Baton');
  const dir = await privateDir(join(target,'runtime'));
  if (item.source.command) {
    const {command,args}=item.source;
    return JSON.stringify({mcpServers:{[item.name]:{type:'stdio',command,args,localFiles:{},direct:true}}});
  }
  const pkg = await privateDir(join(target,'package'));
  for (const name of filenames) {
    await writeFile(join(pkg,name),assets[name],{flag:'wx',mode:0o600});
  }
  const env = await environment(root,item.name,dir,'probe');
  const {stdout} = await exec('/bin/sh',[join(pkg,'install.sh')],{
    cwd:dir, env:{...env,BATON_PACKAGE_DIR:pkg},timeout:450000,maxBuffer:128*1024
  }).catch(error=>{
    throw Error(({11:'下载失败，请检查网络后重试',12:'下载文件校验失败，请重试',13:'解压失败，请检查磁盘空间',14:'运行文件签名校验失败'})[error.code] || '本机安装脚本失败或超时，请重试');
  });
  await writeFile(join(dir,'start.sh'),assets['start.sh'],{flag:'wx',mode:0o600});
  let config;
  try {config=JSON.parse(stdout);} catch {throw Error('安装程序没有返回有效的 MCP 配置');}
  const service=config?.mcpServers?.[item.name];
  if (!service || Object.keys(config).length!==1 || Object.keys(config.mcpServers).length!==1 ||
      Object.keys(service).some(key=>!['type','command','args'].includes(key)) ||
      service.type!=='stdio' || service.command!=='start.sh' || !Array.isArray(service.args) ||
      !service.args.every(arg=>typeof arg==='string' && !arg.includes('\0'))) throw Error('本机安装程序必须返回一个匹配的 stdio 服务');
  await rm(pkg,{recursive:true});
  service.localFiles=await runtimeSizes(dir);
  return JSON.stringify(config);
}

// Called only for a verified frozen configuration. Never inherit provider credentials.
export async function localLaunch(path, name, service, profile) {
  const root=dirname(dirname(dirname(path))), dir=join(dirname(path),'runtime');
  if (process.getuid?.()===0 || !profile || dirname(dirname(path))!==join(root,'marketplace')) throw Error('本机 MCP 缺少执行身份');
  const env=await environment(root,name,dir,profile);
  if (service.direct) {
    env.PATH=process.env.PATH || env.PATH;
    return {command:service.command,args:service.args,cwd:dir,env};
  }
  const sizes=await runtimeSizes(dir);
  if (!sizes['start.sh'] || Object.entries(service.localFiles).some(([file,size])=>
      !Object.hasOwn(sizes,file) || (typeof size==='number' && size!==sizes[file])))
    throw Error('本机 MCP 运行文件完整性异常，请重新安装');
  return {command:'/bin/sh',args:[join(dir,'start.sh'),...service.args],cwd:dir,env};
}
