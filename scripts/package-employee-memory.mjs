// electron-builder afterPack: install the upstream service and its read-only model
// beside the ASAR, before Developer ID signing. Nothing downloads on an employee turn.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {copyFile,mkdir,mkdtemp,readdir,rm} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const run=promisify(execFile);
const source=fileURLToPath(new URL('../server/employee-memory/',import.meta.url));
const model='paraphrase-multilingual-MiniLM-L12-v2';
const revision='2c4055b12046f11709e9df2c122e59ffbdc2f900';
const assets=[
  ['onnx/model_quantized.onnx','model.onnx','66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc'],
  ['tokenizer.json','tokenizer.json','b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441'],
  ['config.json','config.json','05b570bff786faa5c4604152aa16f19f77ed6dfc31e47dd0f3dd987078693ac7']
];

async function sha256(path){
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export default async function packageMemory(context){
  if(context.electronPlatformName!=='darwin')return;
  const target=join(context.appOutDir,context.packager.appInfo.productFilename+'.app','Contents','Resources','employee-memory');
  const temp=await mkdtemp(join(tmpdir(),'baton-employee-memory-package-'));
  const env={...process.env,UV_CACHE_DIR:join(temp,'cache'),UV_LINK_MODE:'copy'};
  try{
    await mkdir(target,{recursive:true});
    const installs=join(temp,'interpreters');
    await run('uv',['python','install','3.12.12','--install-dir',installs,'--no-bin'],{env});
    const pythonDir=(await readdir(installs)).find(name=>name.startsWith('cpython-3.12.12-macos-aarch64'));
    if(!pythonDir)throw Error('构建员工记忆需要 macOS arm64 Python');
    // ditto works across volumes and preserves the standalone interpreter symlinks.
    await run('/usr/bin/ditto',[join(installs,pythonDir),join(target,'python')]);
    const python=join(target,'python','bin','python3.12');
    await run('uv',['pip','install','--no-deps','--python',python,'--break-system-packages','-r',join(source,'requirements-macos.txt')],{env});
    await copyFile(join(source,'worker.py'),join(target,'worker.py'));
    await copyFile(join(source,'README.md'),join(target,'README.md'));
    const weights=join(target,'.cache','mcp_memory','onnx_models',model);
    await mkdir(weights,{recursive:true});
    for(const [remote,name,digest] of assets){
      const path=join(weights,name);
      if(process.env.BATON_MEMORY_MODEL_HOME){
        await copyFile(join(process.env.BATON_MEMORY_MODEL_HOME,'.cache','mcp_memory','onnx_models',model,name),path);
      }else{
        await run('curl',['--fail','--silent','--show-error','--location','--retry','2','--max-time','900','--output',path,
          'https://huggingface.co/Xenova/'+model+'/resolve/'+revision+'/'+remote]);
      }
      if(await sha256(path)!==digest)throw Error('员工记忆模型文件校验失败：'+name);
    }
    await run(python,['-I','-B','-c','import sqlite3, sqlite_vec, onnxruntime, tokenizers; from mcp_memory_service.services.memory_service import MemoryService; c=sqlite3.connect(":memory:"); c.enable_load_extension(True); sqlite_vec.load(c)']);
  }finally{await rm(temp,{recursive:true,force:true});}
}
