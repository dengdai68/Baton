import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {createMcpToolDiscovery} from '../server/runtime/mcp-tools.mjs';
import {createMarketplace} from '../server/runtime/marketplace.mjs';

async function fixture(t){const root=await realpath(await mkdtemp(join(tmpdir(),'af-mcp-tools-')));t.after(()=>rm(root,{recursive:true,force:true}));return root;}
async function reference(root,service){const content=JSON.stringify({mcpServers:{test:service}}),path=join(root,'mcp.json');await writeFile(path,content,{mode:0o600});return {id:root,kind:'mcp',path,sha256:createHash('sha256').update(content).digest('hex')};}
const tool=name=>({name,description:'工具说明',inputSchema:{type:'object',properties:{text:{type:'string'},password:{type:'string',description:'Required password'}},required:['text']}});

test('MCP discovery launches through the desktop-provided Node executable',async t=>{
 const root=await fixture(t),marker=join(root,'launcher-used'),wrapper=join(root,'desktop-node'),script=join(root,'server.mjs');
 const quote=value=>"'"+value.replaceAll("'","'\\''")+"'";
 await writeFile(wrapper,`#!/bin/sh\nprintf x >> ${quote(marker)}\nexec ${quote(process.execPath)} "$@"\n`,{mode:0o700});
 await writeFile(script,`import {Server} from ${JSON.stringify(pathToFileURL(resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/server/index.js')).href)};import {StdioServerTransport} from ${JSON.stringify(pathToFileURL(resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/server/stdio.js')).href)};import {ListToolsRequestSchema} from ${JSON.stringify(pathToFileURL(resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/types.js')).href)};const server=new Server({name:'desktop-fixture',version:'1.0.0'},{capabilities:{tools:{}}});server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[${JSON.stringify(tool('desktop_tool'))}]}));await server.connect(new StdioServerTransport());`);
 const ref=await reference(root,{command:process.execPath,args:[script]}),previous=process.env.BATON_ELECTRON_NODE;
 try {
  process.env.BATON_ELECTRON_NODE=wrapper;
  const found=await createMcpToolDiscovery()(ref,'test');assert.equal(found.total,1);assert.equal(found.tools[0].name,'desktop_tool');assert.equal(await readFile(marker,'utf8'),'x');
 }finally{if(previous===undefined)delete process.env.BATON_ELECTRON_NODE;else process.env.BATON_ELECTRON_NODE=previous;}
});

test('MCP tools discovers all pages over real stdio, shares in-flight work, caches successes and refreshes',async t=>{
 const root=await fixture(t),counter=join(root,'starts'),script=join(root,'server.mjs');
 await writeFile(script,`import {Server} from ${JSON.stringify(pathToFileURL(resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/server/index.js')).href)};import {StdioServerTransport} from ${JSON.stringify(pathToFileURL(resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/server/stdio.js')).href)};import {ListToolsRequestSchema} from ${JSON.stringify(pathToFileURL(resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/types.js')).href)};import {appendFileSync} from 'node:fs';appendFileSync(${JSON.stringify(counter)},'x');const server=new Server({name:'fixture',version:'1.0.0'},{capabilities:{tools:{}}});server.setRequestHandler(ListToolsRequestSchema,async request=>request.params?.cursor?{tools:[${JSON.stringify(tool('second'))}]}:{tools:[${JSON.stringify(tool('first'))}],nextCursor:'page2'});await server.connect(new StdioServerTransport());`);
 const ref=await reference(root,{command:process.execPath,args:[script]}),discover=createMcpToolDiscovery();
 const [a,b]=await Promise.all([discover(ref,'test'),discover(ref,'test')]);assert.deepEqual(a,b);assert.deepEqual(a.tools.map(t=>t.name),['first','second']);assert.equal(a.total,2);assert.equal(a.tools[0].inputSchema.properties.password.type,'string');assert.equal(await readFile(counter,'utf8'),'x');
 a.tools.length=0;assert.equal((await discover(ref,'test')).tools.length,2);assert.equal(await readFile(counter,'utf8'),'x');await discover(ref,'test',{refresh:true});assert.equal(await readFile(counter,'utf8'),'xx');
});

for(const type of ['http','sse'])test(`MCP tools uses authenticated ${type} transport and returns real schemas without tool calls`,async t=>{
 const root=await fixture(t);let stream,called=0;
 const server=createServer(async(req,res)=>{
  assert.equal(req.headers.authorization,'Bearer fixture-secret');
  if(req.method==='GET'&&type==='sse'){res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});stream=res;res.write('event: endpoint\ndata: /messages\n\n');return;}
  if(req.method!=='POST'){res.writeHead(405).end();return;}
  let body='';for await(const part of req)body+=part;const message=JSON.parse(body);let result;
  if(message.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'remote',version:'1.0.0'}};
  else if(message.method==='tools/list'){const value=tool('remote_tool');value.description=req.headers.authorization;value.inputSchema.properties.password.default='fixture-secret';result={tools:[value]};}
  else if(message.method==='tools/call'){called++;throw Error('Discovery must not call a tool');}
  if(result){const value={jsonrpc:'2.0',id:message.id,result};if(type==='sse'){res.writeHead(202).end();stream.write('event: message\ndata: '+JSON.stringify(value)+'\n\n');}else res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(value));}else res.writeHead(202).end();
 });server.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));t.after(()=>{stream?.end();server.closeAllConnections();server.close();});
 const market=createMarketplace(join(root,'market')),entry=await market.add({kind:'mcp',name:'Remote',description:'真实协议',content:JSON.stringify({mcpServers:{test:{type,url:`http://127.0.0.1:${server.address().port}/mcp`,headers:{Authorization:'Bearer fixture-secret'}}}})});
 const found=await market.tools(entry.id);assert.equal(found.tools[0].name,'remote_tool');assert.equal(found.tools[0].inputSchema.required[0],'text');assert.equal(called,0);assert.ok(!JSON.stringify(found).includes('fixture-secret'));
});

test('MCP discovery times out and closes hanging transports; invalid content rejects and failures are not cached',async t=>{
 const root=await fixture(t),script=join(root,'hang.mjs');await writeFile(script,'setInterval(()=>{},1000);');const ref=await reference(root,{command:process.execPath,args:[script]});
 const discover=createMcpToolDiscovery({timeoutMs:100});await assert.rejects(discover(ref,'test'),/超时/);await assert.rejects(discover(ref,'test'),/超时/);
 await writeFile(ref.path,'changed');await assert.rejects(createMcpToolDiscovery({timeoutMs:3000})(ref,'test'),/无法读取/);
});

test('default MCP discovery allows a slow service to initialize beyond fifteen seconds',async t=>{
 const root=await fixture(t);let called=0;
 const server=createServer(async(req,res)=>{
  if(req.method!=='POST'){res.writeHead(405).end();return;}
  let body='';for await(const part of req)body+=part;const message=JSON.parse(body);let result;
  if(message.method==='initialize'){
   await new Promise(resolve=>setTimeout(resolve,16000));
   result={protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'slow-start',version:'1.0.0'}};
  }else if(message.method==='tools/list')result={tools:[tool('slow_tool')]};
  else if(message.method==='tools/call')called++;
  if(result)res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:message.id,result}));else res.writeHead(202).end();
 });server.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));t.after(()=>{server.closeAllConnections();server.close();});
 const ref=await reference(root,{type:'http',url:`http://127.0.0.1:${server.address().port}/mcp`});
 const found=await createMcpToolDiscovery()(ref,'test');assert.equal(found.tools[0].name,'slow_tool');assert.equal(called,0);
});

test('OAuth: browser callback verifies state and PKCE, shares credentials, refreshes silently and logs out',async t=>{
 const {oauthFetch,forgetOAuth,oauthStatus}=await import('../server/runtime/mcp-oauth.mjs');
 const root=await fixture(t),path=join(root,'mcp.json');
 let origin,challenge,opens=0,access='first-token',refreshes=0;
 const server=createServer(async(req,res)=>{
   const send=(data,status=200,headers={})=>{
     res.writeHead(status,{'Content-Type':'application/json',...headers});res.end(JSON.stringify(data));
   };
   if(req.url==='/mcp'){
     if(req.headers.authorization==='Bearer '+access)return send({ok:true});
     return send({},401,{'WWW-Authenticate':'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource"'});
   }
   if(req.url==='/.well-known/oauth-protected-resource')return send({resource:origin+'/mcp',authorization_servers:[origin]});
   if(req.url==='/.well-known/oauth-authorization-server')return send({issuer:origin,authorization_endpoint:origin+'/authorize',token_endpoint:origin+'/token',registration_endpoint:origin+'/register',response_types_supported:['code'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none']});
   let body='';for await(const chunk of req)body+=chunk;
   if(req.url==='/register')return send({...JSON.parse(body),client_id:'public'},201);
   if(req.url==='/token'){
     const params=new URLSearchParams(body);
     if(params.get('grant_type')==='refresh_token'){
       assert.equal(params.get('refresh_token'),'refresh-secret');refreshes++;
     }else{
       assert.equal(params.get('code'),'one-time');
       assert.equal(createHash('sha256').update(params.get('code_verifier')).digest('base64url'),challenge);
     }
     return send({access_token:access,refresh_token:'refresh-secret',token_type:'Bearer',expires_in:3600});
   }
   send({},404);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 origin='http://127.0.0.1:'+server.address().port;
 const endpoint=new URL(origin+'/mcp');
 const open=async url=>{
   opens++;
   challenge=url.searchParams.get('code_challenge');
   const callback=new URL(url.searchParams.get('redirect_uri'));
   callback.searchParams.set('state','wrong');
   callback.searchParams.set('code','one-time');
   assert.equal((await fetch(callback)).status,400);
   callback.searchParams.set('state',url.searchParams.get('state'));
   assert.equal((await fetch(callback)).status,200);
 };
 const use=(interactive=false)=>oauthFetch(path,endpoint,fetch,{interactive,open})(endpoint);
 await assert.rejects(use(),/需要授权/);
 assert.equal((await use(true)).status,200);
 assert.equal(await oauthStatus(path),'authorized');
 assert.equal((await use()).status,200);
 access='second-token';
 assert.equal((await use()).status,200);
 assert.equal(opens,1);assert.equal(refreshes,1);
 await forgetOAuth(path);
 await assert.rejects(use(),/需要授权/);
 assert.equal(await oauthStatus(path),'disconnected');
 const cancel=oauthFetch(path,endpoint,fetch,{interactive:true,open:async url=>{
   const callback=new URL(url.searchParams.get('redirect_uri'));
   callback.searchParams.set('state',url.searchParams.get('state'));
   callback.searchParams.set('error','access_denied');
   await fetch(callback);
 }});
 await assert.rejects(cancel(endpoint),/取消/);
 await assert.rejects(cancel(new URL('https://example.com/')),/跨来源/);
 assert.equal(await oauthStatus(path),'disconnected');
 const interrupted=oauthFetch(path,endpoint,fetch,{interactive:true,open:async url=>{
   await forgetOAuth(path);
   await open(url);
 }});
 await assert.rejects(interrupted(endpoint),/授权失败/);
 assert.equal(await oauthStatus(path),'disconnected');
});
