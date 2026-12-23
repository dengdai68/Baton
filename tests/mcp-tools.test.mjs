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
   const page=await fetch(callback);
   assert.equal(page.status,200);
   assert.match(page.headers.get('content-type'),/^text\/html/);
   assert.equal(page.headers.get('cache-control'),'no-store');
   assert.equal(page.headers.get('referrer-policy'),'no-referrer');
   assert.match(page.headers.get('content-security-policy'),/default-src 'none'/);
   const html=await page.text();
   assert.match(html,/<h1>已收到授权<\/h1>/);
   assert.ok(!html.includes(url.searchParams.get('state')));
   assert.doesNotMatch(html,/one-time|连接成功|{{|<script/);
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
   const html=await (await fetch(callback)).text();
   assert.match(html,/<h1>授权已取消<\/h1>/);
   assert.doesNotMatch(html,/已收到授权|access_denied/);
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

test('only local MCP tool reads can start browser authorization, including refresh',async()=>{
 const {runtimeRoutes}=await import('../server/http/routes/runtime.mjs');
 const {jsonResponse}=await import('./fixtures/http-service.mjs');
 const {handler}=runtimeRoutes.routes.find(route=>route.path==='/api/runtime/mcp-marketplace/:id/tools');
 const calls=[];
 const app={store:{getExtension:()=>true},marketplace:{tools:async(id,options)=>{calls.push(options);return {tools:[]};}}};
 const read=async(remote,body)=>{
   const response=jsonResponse();response.setHeader=()=>{};
   await handler({app,body,response,params:{id:'fixture'},context:{remote}});
   return response.status;
 };
 assert.equal(await read(false,{}),200);
 assert.equal(await read(false,{refresh:true}),200);
 assert.equal(await read(true,{refresh:true}),200);
 assert.equal(await read(true,{oauth:'authorize'}),403);
 assert.deepEqual(calls.map(call=>call.interactive),[true,true,false]);
});

test('MCP discovery treats a bare 401 as requiring authorization but leaves Basic alone',async t=>{
 const {oauthFetch}=await import('../server/runtime/mcp-oauth.mjs');
 const endpoint=new URL('https://example.com/mcp'),path=join(await fixture(t),'mcp.json');
 const use=headers=>oauthFetch(path,endpoint,async()=>new Response(null,{status:401,headers}))(endpoint);
 await assert.rejects(use({}),/需要授权/);
 assert.equal((await use({'WWW-Authenticate':'Basic realm="private"'})).status,401);
});

test('GitHub device grant respects polling, slow_down, denial and refresh without client secrets',async()=>{
  const {githubGrant,isGitHubMcp}=await import('../server/runtime/mcp-github.mjs');
  for(const url of ['https://api.githubcopilot.com.evil.example/mcp/','https://api.githubcopilot.com/other','http://api.githubcopilot.com/mcp/','https://api.githubcopilot.com/mcp/?x=1'])
    assert.equal(isGitHubMcp(new URL(url)),false);
  const device={verification_uri:'https://github.com/login/device',user_code:'ABCD-1234',device_code:'private-device',interval:5,expires_in:900};
  const replies=[device,{error:'authorization_pending'},{error:'slow_down'},{access_token:'ok'}];
  const delays=[],shown=[];
  const opts={show:code=>shown.push(code),wait:ms=>delays.push(ms),request:async (url,{body,redirect})=>{
    assert.equal(redirect,'error');
    assert.equal(body.has('client_secret'),false);
    assert.ok(body.get('client_id'));
    assert.equal(url,replies.length===4?'https://github.com/login/device/code':'https://github.com/login/oauth/access_token');
    return Response.json(replies.shift());
  }};
  assert.equal((await githubGrant(opts)).access_token,'ok');
  assert.deepEqual(delays,[5000,5000,10000]);
  assert.deepEqual(shown,['ABCD-1234']);
  const request=async (url,{body})=>Response.json(body.has('device_code')?{error:'access_denied'}:device);
  await assert.rejects(githubGrant({...opts,request}),/已取消/);
  await assert.rejects(githubGrant({...opts,request:async()=>Response.json({...device,user_code:'<script>'})}),/设备码请求失败/);
  await assert.rejects(githubGrant({...opts,request:async()=>Response.json({...device,expires_in:1})}),/超时/);
  const result=await githubGrant({refreshToken:'old',request:async (url,{body})=>{
    assert.equal(body.get('grant_type'),'refresh_token');
    return Response.json({access_token:'new'});
  }});
  assert.equal(result.access_token,'new');
});

test('GitHub MCP uses a private local device page only for interactive tool discovery',async t=>{
  const {oauthFetch,forgetOAuth,oauthStatus}=await import('../server/runtime/mcp-oauth.mjs');
  const path=join(await fixture(t),'mcp.json'),endpoint=new URL('https://api.githubcopilot.com/mcp/');
  const original=globalThis.fetch;
  const request=t.mock.method(globalThis,'fetch',async url=>{
    if(url==='https://github.com/login/device/code')return Response.json({
      verification_uri:'https://github.com/login/device',user_code:'ABCD-1234',device_code:'private-device',interval:5,expires_in:900
    });
    assert.equal(url,'https://github.com/login/oauth/access_token');
    return Response.json({access_token:'test-token',expires_in:3600});
  });
  const send=async (url,{headers})=>new Response(null,{status:headers.get('authorization')==='Bearer test-token'?200:401});
  const open=async url=>{
    assert.equal(url.hostname,'127.0.0.1');
    assert.equal((await original(new URL('/device/wrong',url))).status,400);
    const page=await original(url);
    assert.equal(page.headers.get('cache-control'),'no-store');
    const html=await page.text();
    assert.match(html,/<code>ABCD-1234<\/code>/);
    assert.match(html,/href="https:\/\/github.com\/login\/device"/);
    assert.doesNotMatch(html,/private-device|test-token|{{/);
  };
  const silent=oauthFetch(path,endpoint,send);
  await assert.rejects(silent(endpoint),/需要授权/);
  assert.equal(request.mock.callCount(),0);
  assert.equal((await oauthFetch(path,endpoint,send,{interactive:true,open})(endpoint)).status,200);
  assert.equal(await oauthStatus(path),'authorized');
  assert.equal((await silent(endpoint)).status,200);
  assert.equal(request.mock.callCount(),2);
  await forgetOAuth(path);
  assert.equal(await oauthStatus(path),'disconnected');
});
