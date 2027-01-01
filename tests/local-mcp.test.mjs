import test from 'node:test';
import {createCatalogFixtureStore} from './fixture-store.mjs';
import {withHistoryTools} from '../server/history/bridge.mjs';
import {selectedExtensions} from '../server/runtime/extensions.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtemp,mkdir,readFile,writeFile,realpath,readdir,rm,symlink} from 'node:fs/promises';
import {localEntries,localPackage,localLaunch} from '../server/runtime/local-mcp.mjs';
import {readPluginCatalog} from '../server/runtime/configuration.mjs';
import {createMarketplace} from '../server/runtime/marketplace.mjs';

const sha=data=>createHash('sha256').update(data).digest('hex');
const template=JSON.stringify({mcpServers:{demo:{type:'stdio',command:'start.sh',args:[]}}});
const worker=`import {createInterface} from 'node:readline';
for await (const line of createInterface({input:process.stdin})) {
 const {id,method,params}=JSON.parse(line);
 if(id===undefined)continue;
 const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'demo',version:'1'}}:
 {tools:[{name:'ping',inputSchema:{type:'object'}}]};
 console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
}`;
const scripts={
 'start.sh':'exec "'+process.execPath+'" worker.mjs',
 'mcp.json':template,
 'install.sh':`set -eu
[ -z "\${BATON_CREDENTIALS_ROOT:-}" ] || exit 1
cat >worker.mjs <<'WORKER'
${worker}
WORKER
cat "$BATON_PACKAGE_DIR/mcp.json"`
};
const item={name:'demo',type:'stdio',version:'1.0.0',description:'test'};

test('stdio selects exact platform, OS fallback, default or common command',()=>{
 const options={platform:{'darwin-arm64':{path:'native'},darwin:{path:'mac'},default:{command:'node',args:['main.js']}}};
 const choose=(value,os='linux',arch='x64')=>localEntries([{...item,...value}],new Set(),os,arch)[0]?.source;
 assert.equal(choose(options,'darwin','arm64').path,'native');
 assert.equal(choose(options,'darwin').path,'mac');
 assert.deepEqual(choose(options).args,['main.js']);
 assert.equal(choose({platform:{darwin:{path:'mac'}}}),undefined);
 for(const platform of [undefined,null,'',{}]) {
   assert.equal(choose({platform}).path,'demo');
   assert.equal(choose({platform,command:'node'}).command,'node');
 }
 assert.throws(()=>choose({platform:{linux:{path:'../demo'}}}));
 assert.throws(()=>choose({platform:{linux:{command:'node',args:[1]}}}));
});

async function fixture(t) {
 const root=await realpath(await mkdtemp(join(tmpdir(),'market-')));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const dir=join(root,'local','demo');
 await mkdir(dir,{recursive:true});
 for(const [key,value] of Object.entries(scripts))await writeFile(join(dir,key),value);
 return {root,dir};
}

test('mixed entries preserve order and accept explicit and legacy HTTP alongside stdio',async t=>{
 const {root}=await fixture(t);
 const remote={name:'remote',description:'remote',url:'https://example.org/mcp'};
 const entries=[item,{...remote,type:'http'},{...remote,name:'legacy'}];
 const read=()=>readPluginCatalog(root,{mcpOnly:true,includeLocal:true});
 await writeFile(join(root,'mcps.json'),JSON.stringify({schemaVersion:1,entries}));
 assert.deepEqual((await read()).map(e=>e.name),['demo','remote','legacy']);
 entries.push({...remote,name:'demo'});
 await writeFile(join(root,'mcps.json'),JSON.stringify({schemaVersion:1,entries}));
 await assert.rejects(read(),/重复/);
});

test('local catalog rejects collisions, URL injection, paths, empty files and symlinks',async t=>{
 const {root,dir}=await fixture(t);
 for(const override of [{runtime:{'../demo':sha('')}},{url:'https://example.org'},{files:{}},{name:'../demo'},{version:'latest'}])
   assert.throws(()=>localEntries([{...item,...override}],new Set()));
 assert.throws(()=>localEntries([item],new Set(['demo'])));
 const [entry]=localEntries([item],new Set());
 await localPackage(root,entry);
 const path=join(dir,'install.sh');
 await writeFile(path,'');
 await assert.rejects(localPackage(root,entry),/为空/);
 await rm(path);
 await symlink(join(dir,'start.sh'),path);
 await assert.rejects(localPackage(root,entry),/越界/);
});

test('local install pins official revision, cleans failures, retries, repairs and keeps employee data',
 {skip:process.platform==='win32'||process.getuid?.()===0},async t=>{
 const {root,dir}=await fixture(t);
 const catalogRevision='a'.repeat(40), input={catalogRevision,catalogId:'demo'};
 const old=process.env.PATH;
 t.after(()=>{process.env.PATH=old;});
 process.env.PATH=root+':'+old;
 await writeFile(join(root,'git'),`#!/bin/sh
set -eu
while [ "$1" = "-c" ];do shift 2;done
if [ "$1" = clone ];then
 for dir in "$@";do :;done
 mkdir "$dir"
 cp "$(dirname "$0")/mcps.json" "$dir"
 cp -R "$(dirname "$0")/local" "$dir"
elif [ "$3" = rev-parse ];then echo ${catalogRevision}
elif [ "$3" = remote ];then echo https://github.com/dengdai68/Baton-Marketplace.git
else exit 1;fi`,{mode:0o700});
 const manifest=async (override={})=>writeFile(join(root,'mcps.json'),JSON.stringify({schemaVersion:1,entries:[
  {name:'remote',description:'existing',url:'https://example.org/mcp'},{...item,...override}]}));
 await manifest();
 const m=createMarketplace(root);
 const custom=createMarketplace(root,{BATON_MCP_MARKETPLACE_URL:'https://example.org/custom.git'});
 assert.deepEqual((await custom.onlineCatalog({},'mcp')).entries.map(e=>e.name),['remote']);
 assert.equal(JSON.parse((await m.onlineMcp({...input,catalogId:'remote'})).content).mcpServers.remote.url,'https://example.org/mcp');
 await assert.rejects(m.onlineMcp({...input,catalogRevision:'b'.repeat(40)}),{code:'CATALOG_CHANGED'});
 await assert.rejects(m.onlineMcp({catalogId:'demo'}));
 const install=(prev=[])=>m.installOnline(input,()=>prev);
 for(const [script,error] of [['exit 11',/下载失败/],[scripts['install.sh']+';echo x',/有效/],
   [scripts['install.sh'].replace('cat "$BATON_PACKAGE_DIR/mcp.json"',`echo '{"mcpServers":{"demo":{},"second":{}}}'`),/一个匹配/]]){
   await writeFile(join(dir,'install.sh'),script);
   await manifest();
   await assert.rejects(install(),error);
   assert.deepEqual(await readdir(join(root,'marketplace')),[]);
 }
 await writeFile(join(dir,'install.sh'),scripts['install.sh']);
 await manifest();
 await manifest({command:process.execPath,args:['--input-type=module','-e',worker]});
 const commandInstall=await install();
 assert.equal(commandInstall.toolCount,1);
 await m.removeLocalRuntime(commandInstall.id,true);
 await manifest();
 const first=await install();
 assert.equal(first.toolCount,1);
 assert.equal((await install([first])).unchanged,true);
 const store=createCatalogFixtureStore();
 t.after(()=>store.close());
 store.registerExtensions([first]);
 const selection={pluginIds:[],mcpIds:[first.id]};
 const direct=store.createAgent({name:'A',runtime:{provider:'claude-code',...await m.resolve(selection,'claude-code')}});
 const none=store.createAgent({name:'B'});
 const role=store.createRole({name:'QA',prompt:'QA',...await m.resolveRole(selection)});
 const inherited=store.createAgent({name:'C',roleIds:[role.id]});
 const identities=[];
 for(const agent of [direct,none,inherited,direct]){
   const chat=store.openCommunication({kind:'agent',targetId:agent.id});
   store.sendCommunication(chat.id,{content:'test',clientRequestId:'test-local-market-'+identities.length});
   const actor=store.snapshot().communicationDeliveries.at(-1).agentSnapshot;
   await withHistoryTools(store,actor,{runtime:actor.runtime,systemPrompt:'',userPrompt:''},async input=>{
     const servers=await selectedExtensions(input.runtime);
     if(agent===none)assert.deepEqual(Object.keys(servers),[]);
     else assert.match(servers.demo.ref.localProfile,/^[a-f0-9]{64}$/);
     identities.push(servers.demo?.ref.localProfile);
     return {};
   });
 }
 assert.equal(identities[0],identities[3]);
 assert.notEqual(identities[0],identities[2]);
 const path=join(root,'marketplace',first.id,'mcp.json');
 const service=JSON.parse(await readFile(path)).mcpServers.demo;
 const launch=profile=>localLaunch(path,'demo',service,profile);
 await assert.rejects(launch('../test'));
 const a=await launch(sha('A')),b=await launch(sha('B'));
 assert.notEqual(a.env.HOME,b.env.HOME);
 const marker=join(a.env.HOME,'marker');
 await writeFile(marker,'retained');
 await writeFile(join(a.cwd,'worker.mjs'),'tampered');
 await assert.rejects(launch(sha('A')),/完整性/);
 const repaired=await install([first]);
 assert.notEqual(repaired.id,first.id);
 await manifest({version:'1.1.0'});
 const upgrade=await install([repaired]);
 assert.equal(upgrade.version,'1.1.0');
 await m.removeLocalRuntime(first.id);
 await assert.rejects(readdir(a.cwd),{code:'ENOENT'});
 assert.equal(await readFile(marker,'utf8'),'retained');
});
