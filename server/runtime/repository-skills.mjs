import {createHash} from 'node:crypto';
import {lstat, mkdir, open, readdir, realpath, writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {dirname, join} from 'node:path';
import yaml from 'js-yaml';
import {sourceControlPath} from '../workspace-git.mjs';
import {diagnostic} from '../diagnostics.mjs';
import {parsePluginMarkdown} from './plugin-compatibility.mjs';

function sources(provider) {
  if (provider === 'claude-code') return ['.claude','.agents','.codex'];
  if (provider === 'codex') return ['.agents','.codex','.claude'];
  return ['.agents','.claude','.codex'];
}

// Never pass a checkout as a plugin root. Project only portable, static Markdown.
async function readSkill(file) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 512 * 1024) return;
    const {attributes,body} = parsePluginMarkdown(await handle.readFile('utf8'));
    const {name, description} = attributes;
    if (typeof name !== 'string' || !name.trim() || typeof description !== 'string' || !description.trim() || !body.trim()) return;
    if (attributes['disable-model-invocation'] || /![ \t]*`/u.test(body + '\n' + description + '\n' + file)) return;
    return {name:name.trim(), description:description.trim(), body};
  } finally { await handle.close(); }
}

function scopedName(repository, name) {
  const suffix = createHash('sha256').update(JSON.stringify([repository,name])).digest('hex').slice(0,10);
  const slug = (name+'-'+(repository || 'root')).toLowerCase()
    .replace(/[^a-z0-9]+/g,'-').slice(0,46).replace(/^-+|-+$/g,'');
  return 'repo-'+(slug || 'skill')+'-'+suffix;
}

export async function projectRepositorySkills(workspace, repositories, temporary, provider) {
  const skills = [];
  const root = join(await realpath(temporary),'repository-skills');
  for (const {path:repository,error} of repositories) {
    if (error) continue;
    const seen = new Set();
    for (const source of sources(provider)) {
      const relative = join(repository,source,'skills');
      let entries;
      try {
        const folder = await sourceControlPath(workspace,relative);
        entries = await readdir(folder,{withFileTypes:true});
      } catch (error) {
        if (!['ENOENT','ENOTDIR'].includes(error.code)) diagnostic('repository_skills.directory_skipped',{code:error.code});
        continue;
      }
      for (const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        let skill, file;
        try {
          file = await sourceControlPath(workspace,join(relative,entry.name,'SKILL.md'));
          if (!(await lstat(file)).isFile()) continue;
          skill = await readSkill(file);
        } catch (error) {
          diagnostic('repository_skills.file_skipped',{code:error.code});
          continue;
        }
        if (!skill || seen.has(skill.name)) continue;
        seen.add(skill.name);
        const name = scopedName(repository,skill.name);
        const path = join(root,'skills',name);
        const scope = JSON.stringify(repository || '.');
        const description = '[仅用于仓库 '+scope+'] '+skill.description;
        const header = yaml.dump({name,description},{schema:yaml.JSON_SCHEMA,lineWidth:-1});
        const origin = '仅用于仓库 '+scope+'。相对资源路径以原 Skill 目录 '+JSON.stringify(dirname(file))+' 为准。';
        await mkdir(path,{recursive:true,mode:0o700});
        await writeFile(join(path,'SKILL.md'),'---\n'+header+'---\n'+origin+'\n\n'+skill.body,{mode:0o600});
        skills.push({name,path});
      }
    }
  }
  if (!skills.length) return;
  if (provider === 'claude-code' || provider === 'cursor') {
    const manifest = join(root,provider === 'cursor' ? '.cursor-plugin' : '.claude-plugin');
    await mkdir(manifest,{mode:0o700});
    await writeFile(join(manifest,'plugin.json'),JSON.stringify({name:'baton-repositories',version:'1.0.0'}),{mode:0o600});
  }
  return {root,skills};
}
