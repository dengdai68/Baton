// electron-builder afterPack: install the read-only model
// beside the ASAR, before Developer ID signing. Nothing downloads on an employee turn.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {copyFile,mkdir} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';

const run=promisify(execFile);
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
  const weights=join(context.appOutDir, context.packager.appInfo.productFilename+'.app','Contents','Resources','memory');
  await mkdir(weights,{recursive:true});
  for(const [remote,name,digest] of assets){
    const path=join(weights,name);
    if(process.env.BATON_MEMORY_MODEL_HOME){
      await copyFile(join(process.env.BATON_MEMORY_MODEL_HOME,name),path);
    }else{
      await run('curl',['--fail','--silent','--show-error','--location','--retry','2','--max-time','900','--output',path,
        'https://huggingface.co/Xenova/'+model+'/resolve/'+revision+'/'+remote]);
    }
    if(await sha256(path)!==digest)throw Error('员工记忆模型文件校验失败：'+name);
  }
}
