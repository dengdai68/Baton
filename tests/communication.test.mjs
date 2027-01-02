import { html as viewHtml } from "../web/html.mjs";
import { rendererSection } from "./helpers/renderer-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile, chmod, lstat, mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createCatalogFixtureStore as createStore } from "./fixture-store.mjs";
import { createRunFiles } from "../server/run-files.mjs";
import { createCommunicationService } from "../server/communication.mjs";
import { RuntimeSessionMissingError, runClaudeCodeCli, promptSnapshot } from "../server/runtime/local-cli.mjs";
import { registerExecution } from "../server/runtime/registry.mjs";
import { bindImagePaste, MENTION_LIST_WIDTH, activeMention, keepCaretOutsideMention, mentionDeletionRange, mentionTokens, selectMentionForDeletion, skipMentionWithArrow, communicationDayLabel, communicationSenderTone, createCommunicationUI, downloadAttachment, formatCommunicationContent, messageFilePath, latestConversationId, messageAttachments } from "../web/communication.js";
import { createMarketplace } from "../server/runtime/marketplace.mjs";
import { retainsConsoleEvent } from '../client/console-projections.mjs';
import { executionBudget, closeExecutionBudget } from '../server/execution-budget.mjs';

test('attachment HEAD failures keep the HTTP status without parsing an empty body',async t=>{
  t.mock.method(globalThis,'fetch',async(_url,options)=>{assert.equal(options.method,'HEAD');return {ok:false,status:404,json(){throw new Error('HEAD has no body');}};});
  await assert.rejects(downloadAttachment({href:'http://fixture/attachment'}),/附件下载失败（HTTP 404）/);
});

test('images render inline previews while documents retain download cards',()=>{
  const image=String(messageAttachments([{id:'image',name:'photo.png',bytes:2048}],'chat'));
  assert.match(image,/<figure class="communication-image-item">/);assert.match(image,/data-chat-image/);
  assert.match(image,/<img src="\/api\/communications\/chat\/attachments\/image\?preview=1"/);
  assert.doesNotMatch(image,/data-attachment-download|data-attachment-image/);
  const bmp=String(messageAttachments([{id:'image',name:'photo.BMP',bytes:2048}],'chat'));
  assert.match(bmp,/data-chat-image/);
  assert.match(String(messageAttachments([{id:'file',name:'model.3mf',bytes:2048}],'run','runs')),/data-attachment-download/);
});

test('shutdown while waiting for execution resources preserves a recoverable communication delivery',async()=>{
  const root=await mkdtemp(join(tmpdir(),'af-chat-admission-')),store=createStore(),releases=[];
  try{
    const pool=executionBudget(store),chat=store.openCommunication({kind:'agent',targetId:'agent_analyst'});
    for(let i=0;i<pool.status().total;i++)releases.push(await pool.acquire({owner:`fixture-${i}`,provider:`held-${i}`}));
    send(store,chat.id,'wait for admission');
    const service=createCommunicationService(store,{root:join(root,'communications'),invoke:async()=>{throw new Error('must not invoke');}}),pending=service.kick(chat.id);
    assert.equal(pool.status().waiting,1);closeExecutionBudget(store);await pending;
    assert.equal(store.getCommunication(chat.id).deliveries[0].status,'running');
    store.recoverCommunications();assert.ok(store.claimCommunication(chat.id));
  }finally{releases.forEach(release=>release());store.close();await rm(root,{recursive:true,force:true});}
});

test('unselected communication chooses the latest updated conversation with stable ties and empty state',()=>{
  assert.equal(latestConversationId(),null);
  assert.equal(latestConversationId([{id:'old',updatedAt:'2026-10-01'},{id:'latest',updatedAt:'2026-10-03'},{id:'middle',updatedAt:'2026-10-02'}]),'latest');
  assert.equal(latestConversationId([{id:'a',updatedAt:'bad'},{id:'b',updatedAt:'bad'}]),'a');
});

test("communication sender accents are stable, bounded and do not claim execution state", async t => {
  assert.equal(communicationSenderTone({ type: "human", id: "x" }), "info");
  assert.equal(communicationSenderTone({ type: "agent", id: "one", name: "renamed" }), communicationSenderTone({ type: "agent", id: "one", name: "old" }));
  for (const id of ["one", "two", '<script>alert(1)</script>', "中文", ""]) assert.ok(["teal", "violet"].includes(communicationSenderTone({ type: "agent", id })));
  const f = communicationReaderFixture(t);
  f.mount(); f.take("").resolve({ conversations: [], contacts: [] });
  const result = f.result(["01"]); result.messages[0].sender = { type: "human", name: '"><svg onload=alert(1)>' };
  result.messages[0].attachments = [{ id: "file", name: "<img src=x onerror=alert(1)>.txt", bytes: 3 }];
  f.take("/a").resolve(result); await f.flush();
  assert.match(f.query(".communication-messages").innerHTML, /data-tone="info"/);
  const output = f.query(".communication-messages").innerHTML;
  assert.match(output, /&quot;&gt;&lt;svg onload=alert\(1\)&gt;/);
  assert.match(output, /&lt;img src=x onerror=alert\(1\)&gt;\.txt/);
  assert.doesNotMatch(output, /<svg onload|<img src=x/);
  t.diagnostic("Sender and attachment names remained text inside the message row");
});

test('communication dates use local calendar days across month and year boundaries', () => {
  const today = new Date(2026, 0, 1, 0, 15);
  assert.equal(communicationDayLabel(new Date(2026, 0, 1, 0, 1), today), '今天');
  assert.equal(communicationDayLabel(new Date(2025, 11, 31, 23, 59), today), '昨天');
  assert.equal(communicationDayLabel(new Date(2025, 11, 30, 23, 59), today), '2025年12月30日');
  assert.equal(communicationDayLabel(new Date(2026, 2, 8, 12), new Date(2026, 2, 9, 0, 5)), '昨天');
});

test('communication groups days once and resolves member avatars without adding human avatars', async t => {
  const avatars = [];
  const f = communicationReaderFixture(t, { renderAvatar(member, className) {
    if (className === 'communication-message-avatar') avatars.push(member);
    return viewHtml`<span class="agent-card-avatar color-${member.color || 'system'} ${className}" aria-hidden="true">K</span>`;
  }});
  f.mount(); f.take('').resolve({ conversations: [] });
  const result = f.result(['01', '02', '03', '04']);
  result.conversation.members = [{ id: 'kai', name: 'Kai', color: 'blue' }];
  for (const [index, message] of result.messages.entries()) {
    message.createdAt = new Date(2026, 0, index < 2 ? 1 : 2, 10, index).toISOString();
    message.sender = index === 1 ? { type: 'human', name: '你' } : { type: 'agent', id: 'kai', name: 'Kai' };
  }
  f.take('/a').resolve(result); await f.flush();
  const html = f.query('.communication-messages').innerHTML;
  assert.equal((html.match(/class="communication-day-divider"/g) || []).length, 2);
  assert.equal((html.match(/communication-message-avatar/g) || []).length, 3);
  assert.equal(avatars.length, 3);
  assert.ok(avatars.every(member => member.color === 'blue'));
  const human = html.match(/<article class="communication-message from-human"[\s\S]*?<\/article>/)[0];
  assert.doesNotMatch(human, /avatar/);
  assert.match(human, /<time title=.*datetime=/);
});

for (const kind of ['group', 'agent']) test(`only persisted messages show their own sequence after the sender (${kind})`,async t=>{
  const f=communicationReaderFixture(t);
  f.mount(); f.take('').resolve({conversations:[]});
  const result=f.result(['01','02','03']); result.conversation.kind=kind;
  result.messages[0].sequence=81;
  result.messages[1].sequence=82;
  result.messages[1].replyToSequence=81;
  result.messages[1].sender={type:'human',name:'你'};
  f.take('/a').resolve(result);await f.flush();
  const html=f.query('.communication-messages').innerHTML;
  assert.deepEqual([...html.matchAll(/<\/strong>\s*<span class="message-sequence">#(\d+)<\/span>\s*<time/g)].map(m=>m[1]),['81','82']);
});

test('communication Markdown accents use the same exact member identity as its avatar', async t => {
  const avatars=[],f=communicationReaderFixture(t,{renderAvatar:(member,className)=>{if(className==='communication-message-avatar')avatars.push(member);return '';}});f.mount();
  f.take('').resolve({conversations:[]});
  const result=f.result(['01','02','03']);result.conversation.members=[{id:'one',name:'同名员工',color:'blue'},{id:'two',name:'同名员工',color:'green'}];
  result.messages.forEach((message,index)=>{message.sender={type:'agent',id:['one','two','missing'][index],name:'同名员工'};});
  f.take('/a').resolve(result);await f.flush();
  const html=f.query('.communication-messages').innerHTML;
  assert.deepEqual([...html.matchAll(/data-sender-color="([^"]+)"/g)].map(match=>match[1]),['blue','green','system']);
  assert.deepEqual(avatars.map(member=>member.color),['blue','green',undefined]);
});

test('communication list marks only incoming unread replies, never pending outgoing work', async t => {
  const f = communicationReaderFixture(t);
  f.mount();
  f.take('').resolve({ conversations: [{ id: 'a', kind: 'agent', name: 'Employee', unreadCount: 0, pending: 1 }] });
  f.take('/a').resolve(f.result([])); await f.flush();
  assert.doesNotMatch(f.query('.communication-list').innerHTML, /<i|communication-unread|待回复消息/);
  f.tick();
  f.take('').resolve({ conversations: [{ id: 'a', kind: 'agent', name: 'Employee', unreadCount: 2, pending: 1 }] });
  f.take('/a').resolve(f.result([])); await f.flush();
  assert.match(f.query('.communication-list').innerHTML, /aria-label="2 条未读"/);
  assert.doesNotMatch(f.query('.communication-list').innerHTML, /<i|待回复消息/);
});

test('attachment upload failure keeps a recoverable outbox without sending a partial message', async t => {
  const f = communicationReaderFixture(t);
  f.mount(); f.take('').resolve({ conversations: [] }); f.take('/a').resolve(f.result([])); await f.flush();
  const files = f.query('[data-chat-file]');
  files.files = [{ name: 'a.txt', size: 1 }, { name: 'b.txt', size: 1 }]; files.onchange({currentTarget:files});
  const input = f.query('textarea'); input.value = '保留原草稿'; notifyDraftChange(input);
  const sending = f.query('form').onsubmit({ preventDefault() {} });
  f.take('/a/attachments?name=a.txt').resolve({ attachment: { id: 'attachment-one' } }); await f.flush();
  f.take('/a/attachments?name=b.txt').reject(new Error('disk full')); await sending;
  assert.equal(input.value, '');
  assert.equal(f.pending.some(row => row.url.endsWith('/messages')), false);
  assert.equal(f.query('[data-chat-attachments]').innerHTML, '');
  assert.match(f.query('.communication-messages').innerHTML, /a\.txt/); assert.match(f.query('.communication-messages').innerHTML, /b\.txt/);
  const requestId=f.query('.communication-messages').innerHTML.match(/data-recover-chat-message="([^"]+)"/)[1];
  f.query(`[data-recover-chat-message="${requestId}"]`).onclick();
  assert.equal(input.value, '保留原草稿');
  const retry = f.query('form').onsubmit({ preventDefault() {} });
  assert.equal(f.pending.some(row => row.url.endsWith('name=a.txt')), false, 'successful upload is not repeated');
  f.take('/a/attachments?name=b.txt').resolve({ attachment: { id: 'attachment-two' } }); await f.flush();
  f.take('/a/messages').resolve({ message: { id: 'new', createdAt: '2026-01-01T00:00:00Z', sender: { type: 'human', name: '你' }, content: '保留原草稿', attachments: [] } });
  await retry; assert.equal(input.value, '');
});

test('chat list shows the first four group members in order without trimming the roster', async t => {
  const f = communicationReaderFixture(t, {renderAvatar: member => viewHtml`<i>${member.name}</i>`});
  const members = Array.from('ABCDE', name => ({id:name,name}));
  f.mount();
  f.take('').resolve({conversations:[{id:'group',kind:'group',name:'评审',members,updatedAt:'2026-01-01T00:00:00Z'}]});
  await f.flush();
  const list = f.query('.communication-list').innerHTML;
  assert.ok(list.includes('<i>A</i><i>B</i><i>C</i><i>D</i>'));
  assert.ok(!list.includes('<i>E</i>'));
  assert.equal(members.length,5);
});

function communicationReaderFixture(t, options = {}) {
  const pending = [], intervals = new Set();
  t.mock.method(globalThis, "setInterval", (callback) => { intervals.add(callback); return callback; });
  t.mock.method(globalThis, "clearInterval", (callback) => intervals.delete(callback));
  const node = () => ({ innerHTML: "", textContent: "", hidden: false, open:false, showModal(){this.open=true;}, close(){this.open=false;}, disabled: false, value: "", dataset: {}, classList: { toggle() {}, remove() {} }, setAttribute() {}, addEventListener() {}, focus() {}, scrollTop: 0, scrollHeight: 100, clientHeight: 100, selectionStart: 0, getBoundingClientRect:()=>({top:0}), ownerDocument:{getSelection:()=>null,defaultView:{requestAnimationFrame:callback=>{callback();return 0;},cancelAnimationFrame(){}}}, querySelector: () => null, querySelectorAll: () => [] });
  const nodes = new Map();
  const query = (selector) => { if (!nodes.has(selector)) nodes.set(selector, node()); return nodes.get(selector); };
  Object.defineProperty(query(".communication-messages"), "scrollHeight", { get() { return (this.innerHTML.match(/<article /g) || []).length * 100; } });
  query("form").querySelector = () => query('form [type="submit"]');
  const host = { isConnected: true, innerHTML: "", querySelector: query, querySelectorAll: selector => selector === '[data-recover-chat-message]' ? [...query('.communication-messages').innerHTML.matchAll(/data-recover-chat-message="([^"]+)"/g)].map(([,id])=>{const button=query(`[data-recover-chat-message="${id}"]`);button.dataset.recoverChatMessage=id;return button;}) : [] };
  const ui = createCommunicationUI({ api: (url, options) => new Promise((resolve, reject) => pending.push({ url, options, resolve, reject })), navigate() {}, notify() {}, ...options });
  const mount = (key = "a") => ui.mount(host, { agents: [], teams: [] }, key);
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  const take = (suffix) => { const index = pending.findIndex((item) => item.url === `/api/communications${suffix || "?page=1"}`); assert.notEqual(index, -1, `request ${suffix}`); const request=pending.splice(index,1)[0];return {...request,resolve:value=>request.resolve(suffix?value:{page:1,pageSize:20,total:value.conversations?.length||0,totalPages:1,hasMore:false,...value})}; };
  const result = (ids, { before = null, more = false, name = "A" } = {}) => ({ conversation: { id: name, kind: "agent", name, members: [] }, messages: ids.map((id) => ({ id, createdAt: `2026-01-01T00:00:${id.padStart(2, "0")}.000Z`, sender: { type: "agent", name }, content: `message-${id}` })), deliveries: [], nextBefore: before, hasMore: more });
  t.after(() => ui.unmount());
  const scrollTo = (top = 0) => {
    const history = query(".communication-messages");
    history.scrollTop = top;
    history.onscroll();
  };
  return { ui, host, query, mount, scrollTo, flush, take, pending, result, tick: () => [...intervals].forEach((callback) => callback()), intervals };
}

test('chat shows the recipient waiting for automatic retry on the original message', async t => {
  const f = communicationReaderFixture(t), result = f.result(['1']);
  result.conversation.members = [{id:'a',name:'A'}];
  result.deliveries = [{id:'delivery',messageId:'1',agentId:'a',status:'queued',autoRetry:{attempt:2,limit:3,nextRetryAt:'2026-01-01T00:03:00Z'}}];
  f.mount();
  f.take('').resolve({conversations:[]});
  f.take('/a').resolve(result);
  await f.flush();
  assert.match(f.query('.communication-messages').innerHTML, /A 等待自动重试（2\/3）/);
  assert.doesNotMatch(f.query('.communication-messages').innerHTML, /data-retry-chat-delivery/);
  t.diagnostic('chat message 1 shows recipient A waiting on retry 2/3');
});

test('conversation Console has one chat-header toggle and closes without rebuilding chat or losing draft', async t => {
  const f = communicationReaderFixture(t); f.mount();
  f.take('').resolve({ conversations: [] }); f.take('/a').resolve(f.result([])); await f.flush();
  const html = f.query('.communication-main').innerHTML;
  assert.match(html, /class="communication-chat">\s*<header class="communication-header">[\s\S]*?data-toggle-communication-console[\s\S]*?<\/header>/);
  assert.match(html, /<dialog[^>]*data-communication-console[^>]*>\s*<div class="communication-console-toolbar">/);
  assert.doesNotMatch(html, /communication-console-header|data-close-communication-console/);
  const toggle = f.query('[data-toggle-communication-console]');
  const attributes = {}; toggle.setAttribute = (name, value) => { attributes[name] = value; };
  const input = f.query('textarea'); input.value = '不可丢失的草稿'; notifyDraftChange(input);
  toggle.onclick(); assert.equal(attributes['aria-expanded'], 'true');
  assert.equal(f.query('[data-communication-console]').open, true);
  f.query('[data-close-chat-console]').onclick();
  assert.equal(attributes['aria-expanded'], 'false');
  assert.equal(f.query('[data-communication-console]').open, false);
  assert.equal(input.value, '不可丢失的草稿'); assert.equal(f.query('.communication-main').innerHTML, html);
  f.take('/a/console?limit=50').resolve({ agents: [], traces: [], events: [], hasMore: false, nextBefore: null }); await f.flush();
  assert.equal(f.query('[data-communication-console]').open, false, 'late response cannot reopen closed Console');
});

for (const count of [0, 1, 3]) test(`Console toolbar has only latest/refresh with ${count} members`, async t => {
  const f = communicationReaderFixture(t); f.mount();
  f.take('').resolve({ conversations: [] }); f.take('/a').resolve(f.result([])); await f.flush();
  const html = f.query('.communication-main').innerHTML;
  const toolbar = html.match(/<div class="communication-console-toolbar">([\s\S]*?)<\/div><\/div>/)[1];
  assert.equal((toolbar.match(/<button /g) || []).length, 3);
  assert.match(toolbar, /data-communication-console-latest/); assert.match(toolbar, /data-communication-console-refresh/);
  assert.doesNotMatch(toolbar, /data-communication-members|data-communication-console-older/);
  f.query('[data-toggle-communication-console]').onclick();
  const agents = Array.from({ length: count }, (_, i) => ({ id: `member-${i}`, name: `成员${i}`, running: false }));
  const result = { agents, traces: [], events: [], hasMore: false, nextBefore: null };
  f.take('/a/console?limit=50').resolve(result); await f.flush();
  if (count) { f.take('/a/console?limit=50&agentId=member-0').resolve(result); await f.flush(); }
  assert.doesNotMatch(f.query('.communication-main').innerHTML, /data-communication-members|data-communication-agent=/);
  assert.equal(f.query('[data-chat-console-name]').textContent, count ? '成员0' : '控制台');
});

test("unread replies persist and read acknowledgements cannot skip unseen replies or cross conversations", async t => {
  const root = await mkdtemp(join(tmpdir(), "af-unread-")), databasePath = join(root, "state.sqlite");
  let store = createStore({ databasePath });
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const employee = store.listAgents().find(item => item.kind !== "manager");
  const chat = store.openCommunication({ kind: "agent", targetId: employee.id });
  const reply = (requestId) => {
    store.sendCommunication(chat.id, { content: "fixture question", clientRequestId: requestId });
    const delivery = store.claimCommunication(chat.id);
    store.completeCommunication(chat.id, delivery.id, "fixture reply");
    return store.getCommunication(chat.id).messages.at(-1);
  };
  const first = reply("unread-fixture-1");
  assert.equal(store.getNavigationNotifications().communicationUnreadCount, 1);
  const second = reply("unread-fixture-2");
  assert.equal(store.markCommunicationRead(chat.id, first.id).unreadCount, 1);
  assert.equal(store.markCommunicationRead(chat.id, second.id).unreadCount, 0);
  assert.equal(store.markCommunicationRead(chat.id, first.id).unreadCount, 0);
  const other = store.openCommunication({kind:"group",name:"测试群聊",memberAgentIds:store.listTeams().find(team=>team.id===(store.listTeams()[0].id)).memberAgentIds});
  assert.throws(() => store.markCommunicationRead(other.id, second.id), /不属于/);
  reply("unread-fixture-3");
  store.close(); store = createStore({ databasePath });
  assert.equal(store.listCommunications().find(item => item.id === chat.id).unreadCount, 1);
  const legacy = new DatabaseSync(databasePath);
  store.close();
  legacy.exec("UPDATE workspace_entities SET value_json=json_remove(value_json,'$.humanReadThroughMessageId') WHERE collection='communicationConversations'");legacy.close();
  store = createStore({ databasePath });
  assert.equal(store.getNavigationNotifications().communicationUnreadCount, 0, "old messages establish the upgrade baseline");
  reply("unread-fixture-4");
  assert.equal(store.getNavigationNotifications().communicationUnreadCount, 1);
});

test("conversation only acknowledges the visible latest page, never a hidden window", async t => {
  const f = communicationReaderFixture(t);
  f.host.ownerDocument = { visibilityState: "hidden" };
  f.mount("a");
  const result = f.result(["1", "2"]); result.conversation.id = "a"; result.conversation.unreadCount = 2;
  f.take("").resolve({ conversations: [result.conversation] }); f.take("/a").resolve(result);
  await f.flush();
  assert.equal(f.pending.some(item => item.url.endsWith("/read")), false);
  f.host.ownerDocument.visibilityState = "visible";
  f.query(".communication-messages").onscroll();
  const read = f.take("/a/read"); read.resolve({ conversation: { ...result.conversation, unreadCount: 0 } });
  await f.flush();
  assert.match(f.query(".communication-list").innerHTML, /message-2|还没有会话|A/);
  assert.doesNotMatch(f.query(".communication-list").innerHTML, /2 条未读/);
});

test("communication reader distinguishes pending, empty and failed reads without erasing independent errors", async (t) => {
  const f = communicationReaderFixture(t); f.mount();
  assert.match(f.query(".communication-list").innerHTML, /正在读取会话/);
  assert.match(f.query(".communication-messages").innerHTML, /正在读取聊天记录/);
  f.take("/a").reject(new Error("history unavailable")); f.take("").resolve({ conversations: [] }); await f.flush();
  assert.match(f.query(".communication-error").textContent, /history unavailable/);
  assert.match(f.query(".communication-messages").innerHTML, /读取失败/);
  assert.equal(f.query(".communication-heading").textContent, "沟通");
  assert.match(f.query(".communication-list").innerHTML, /还没有会话/);
  f.tick(); f.take("").reject(new Error("list unavailable")); f.take("/a").resolve(f.result([])); await f.flush();
  assert.match(f.query(".communication-error").textContent, /list unavailable/);
  assert.match(f.query(".communication-messages").innerHTML, /从一句话/);
  assert.doesNotMatch(f.query(".communication-list").innerHTML, /还没有会话/);
  f.tick(); f.take("").resolve({ conversations: [] }); f.take("/a").resolve(f.result([])); await f.flush();
  assert.equal(f.query(".communication-error").textContent, "");
});

test("communication reader bounds polling and retains cache and draft across failure and remount", async (t) => {
  const f = communicationReaderFixture(t); f.mount(); f.mount(); f.tick(); f.tick();
  assert.equal(f.pending.length, 2); assert.equal(f.intervals.size, 1);
  f.take("").resolve({ conversations: [{ id: "a", name: "A", kind: "agent" }] }); f.take("/a").resolve(f.result(["10"], { before: "10", more: true })); await f.flush();
  f.query("textarea").value = "draft kept"; notifyDraftChange(f.query("textarea"));
  f.tick(); f.take("").reject(new Error("offline")); f.take("/a").reject(new Error("offline")); await f.flush();
  assert.match(f.query(".communication-list").innerHTML, />A</);
  assert.match(f.query(".communication-messages").innerHTML, /message-10/);
  assert.equal(f.query("textarea").value, "draft kept");
  f.ui.unmount(); assert.equal(f.intervals.size, 0); f.tick(); assert.equal(f.pending.length, 0);
  f.mount(); assert.match(f.query(".communication-main").innerHTML, /draft kept/);
  assert.equal(f.query(".communication-heading").textContent, "A");
  f.take("").resolve({ conversations: [] }); f.take("/a").reject(new Error("still offline")); await f.flush();
  assert.equal(f.query(".communication-heading").textContent, "A");
});

test("communication reader rejects old route success and errors including same-chat remount", async (t) => {
  const f = communicationReaderFixture(t); f.mount(); const oldList = f.take(""), oldA = f.take("/a");
  f.mount("b"); f.take("").resolve({ conversations: [] }); f.take("/b").resolve(f.result(["20"], { name: "B" })); await f.flush();
  oldList.reject(new Error("old list")); oldA.reject(new Error("old A")); await f.flush();
  assert.equal(f.query(".communication-heading").textContent, "B"); assert.equal(f.query(".communication-error").textContent, "");
  f.tick(); const oldB = f.take("/b"), oldBList = f.take(""); f.ui.unmount(); f.mount("b");
  f.take("/b").resolve(f.result(["30"], { name: "B new" })); f.take("").resolve({ conversations: [] }); await f.flush();
  oldB.resolve(f.result(["10"], { name: "B stale" })); oldBList.resolve({ conversations: [] }); await f.flush();
  assert.equal(f.query(".communication-heading").textContent, "B new"); assert.match(f.query(".communication-messages").innerHTML, /message-30/); assert.doesNotMatch(f.query(".communication-messages").innerHTML, /message-10/);
});

test("communication reader deduplicates older pages and invalidates them when latest reanchors", async (t) => {
  const f = communicationReaderFixture(t); f.mount(); f.take("").resolve({ conversations: [] }); f.take("/a").resolve(f.result(["20", "21"], { before: "20", more: true })); await f.flush();
  f.scrollTo(); f.scrollTo();
  assert.equal(f.pending.length, 1); assert.equal(f.query(".communication-history-loading").hidden, false);
  const oldPage = f.take("/a?before=20"); f.tick(); f.tick();
  assert.equal(f.pending.length, 2);
  f.take("").resolve({ conversations: [] }); f.take("/a").resolve(f.result(["40", "41"], { before: "40", more: true })); await f.flush();
  assert.equal(f.query(".communication-history-loading").hidden, true);
  f.scrollTo(); const freshPage = f.take("/a?before=40");
  oldPage.resolve(f.result(["10", "11"], { before: "10", more: true })); await f.flush();
  assert.equal(f.query(".communication-history-loading").hidden, false);
  assert.match(f.query(".communication-messages").innerHTML, /message-41/); assert.doesNotMatch(f.query(".communication-messages").innerHTML, /message-11/);
  freshPage.resolve(f.result(["30", "31"], { before: "30", more: true })); await f.flush();
  assert.match(f.query(".communication-messages").innerHTML, /message-31/); assert.match(f.query(".communication-messages").innerHTML, /message-41/);
  f.scrollTo(); f.take("/a?before=30").reject(new Error("older unavailable")); await f.flush();
  assert.equal(f.query(".communication-history-loading").hidden, true); assert.match(f.query(".communication-error").textContent, /older unavailable/);
  f.tick(); f.take("").resolve({ conversations: [] }); f.take("/a").resolve(f.result(["40", "41"], { before: "40", more: true })); await f.flush();
  assert.match(f.query(".communication-error").textContent, /older unavailable/);
  f.scrollTo(); f.take("/a?before=30").resolve(f.result(["29"], { before: "29", more: true })); await f.flush();
  assert.equal(f.query(".communication-error").textContent, "");
});

test("a reply committed during a live request is fetched without waiting for the next poll", async t => {
  const f=communicationReaderFixture(t);
  f.mount(); f.take("").resolve({conversations:[]});
  const previous=f.take("/a");
  f.ui.refreshLive(); f.ui.refreshLive();
  previous.resolve({...f.result(["20"]),revision:"initial"});await f.flush();
  f.take("/a?since=initial").resolve(f.result(["20","21"]));await f.flush();
  assert.match(f.query(".communication-messages").innerHTML,/message-21/);
});

test("communication latest polling preserves loaded older cursor, unique messages and reading anchor", async (t) => {
  const f = communicationReaderFixture(t); f.mount(); f.take("").resolve({ conversations: [] }); f.take("/a").resolve(f.result(["20", "21"], { before: "20", more: true })); await f.flush();
  f.scrollTo(15);
  assert.equal(f.pending.length,0);
  assert.equal(f.query(".communication-history-loading").hidden,true);
  f.scrollTo();
  assert.equal(f.query(".communication-history-loading").hidden,false);
  f.scrollTo(15);
  assert.equal(f.query(".communication-history-loading").hidden,true);
  f.take("/a?before=20").resolve(f.result(["18", "19"], { before: "18", more: true })); await f.flush();
  assert.equal(f.query(".communication-messages").scrollTop, 215);
  f.tick(); f.tick(); f.tick(); assert.equal(f.pending.length, 2);
  f.take("").resolve({ conversations: [] }); f.take("/a").resolve(f.result(["21", "22"], { before: "21", more: true })); await f.flush();
  assert.equal((f.query(".communication-messages").innerHTML.match(/message-21/g) || []).length, 1);
  assert.match(f.query(".communication-messages").innerHTML, /message-18/);
  assert.match(f.query(".communication-messages").innerHTML, /message-22/, "a single live reply arrives while browsing older messages");
  assert.equal(f.query(".communication-messages").scrollTop, 215);
  f.scrollTo(); f.take("/a?before=18").resolve(f.result(["17"])); await f.flush();
  f.scrollTo(); assert.equal(f.pending.length,0);
  assert.equal(f.query(".communication-history-loading").hidden, true);
});

test("disjoint live page survives unchanged polling and appears on scroll without a second send", async t => {
  const f = communicationReaderFixture(t);
  f.mount(); f.take("").resolve({conversations:[]}); f.take("/a").resolve(f.result(["20","21"], {before:"20",more:true})); await f.flush();
  const list = f.query(".communication-messages");
  list.scrollTop = 0;
  f.scrollTo(); f.take("/a?before=20").resolve(f.result(["18","19"],{before:"18",more:true})); await f.flush();
  list.scrollTop = 0;
  f.tick(); f.take("").resolve({conversations:[]});
  f.take("/a").resolve({...f.result(["50","51"],{before:"50",more:true}),revision:'r2'}); await f.flush();
  assert.match(list.innerHTML,/message-18/);
  assert.doesNotMatch(list.innerHTML,/message-51/);
  f.tick(); f.take("").resolve({conversations:[]}); f.take("/a?since=r2").resolve({unchanged:true,revision:'r2'}); await f.flush();
  list.scrollTop = list.scrollHeight;
  list.onscroll(); await f.flush();
  assert.match(list.innerHTML,/message-51/);
  assert.doesNotMatch(list.innerHTML,/message-18/);
  assert.equal(f.query(".communication-latest").hidden,true);
});

test("communication reanchor retains a persisted send acknowledged after the history request began", async (t) => {
  const f = communicationReaderFixture(t); f.mount(); f.take("").resolve({ conversations: [] }); f.take("/a").resolve(f.result(["10"])); await f.flush();
  f.tick(); const history = f.take("/a"); f.take("").resolve({ conversations: [] });
  f.query("textarea").value = "new persisted message"; notifyDraftChange(f.query("textarea"));
  const send = f.query("form").onsubmit({ preventDefault() {} });
  f.take("/a/messages").resolve({ message: { ...f.result(["30"]).messages[0], content: "new persisted message" } }); await send;
  history.resolve(f.result(["20"], { before: "20", more: true })); await f.flush();
  assert.match(f.query(".communication-messages").innerHTML, /message-20/);
  assert.match(f.query(".communication-messages").innerHTML, /new persisted message/);
  assert.doesNotMatch(f.query(".communication-messages").innerHTML, /message-10/);
});

test('outgoing chat appears immediately and a GET receipt before POST replaces it by request ID without clearing new input',async t=>{
  const f=communicationReaderFixture(t);f.mount();f.take('').resolve({conversations:[]});f.take('/a').resolve(f.result([]));await f.flush();
  const input=f.query('textarea');input.value='pending message';notifyDraftChange(input);
  const sending=f.query('form').onsubmit({preventDefault(){}}),post=f.take('/a/messages'),payload=JSON.parse(post.options.body);
  assert.match(f.query('.communication-messages').innerHTML,/data-outgoing-state="sending"/);
  assert.equal(input.value,'');assert.doesNotMatch(f.query('.communication-messages').innerHTML,/发送中/);
  input.value='new draft while pending';notifyDraftChange(input);
  const message={id:'confirmed-message',clientRequestId:payload.clientRequestId,content:payload.content,createdAt:'2026-01-01T00:01:00.000Z',sender:{type:'human',name:'你'}};
  f.tick();f.take('').resolve({conversations:[]});const result=f.result([]);result.messages=[message];f.take('/a').resolve(result);await f.flush();
  assert.equal((f.query('.communication-messages').innerHTML.match(/pending message/g)||[]).length,1);
  assert.doesNotMatch(f.query('.communication-messages').innerHTML,/data-outgoing-state/);
  assert.equal(input.value,'new draft while pending');
  post.resolve({message});await sending;assert.equal(input.value,'new draft while pending');
  assert.equal((f.query('.communication-messages').innerHTML.match(/pending message/g)||[]).length,1);
});

test('lost chat response retains a recoverable snapshot until its exact request ID is read',async t=>{
  const f=communicationReaderFixture(t);f.mount();f.take('').resolve({conversations:[]});f.take('/a').resolve(f.result([]));await f.flush();
  const files=f.query('[data-chat-file]');files.files=[{name:'proof.txt',size:3}];files.onchange({currentTarget:files});
  const input=f.query('textarea');input.value='saved but response lost';notifyDraftChange(input);const sending=f.query('form').onsubmit({preventDefault(){}});
  f.take('/a/attachments?name=proof.txt').resolve({attachment:{id:'attachment-proof'}});await f.flush();
  const post=f.take('/a/messages'),payload=JSON.parse(post.options.body);post.reject(new Error('connection closed'));await sending;
  assert.match(f.query('.communication-messages').innerHTML,/发送未确认/);assert.equal(input.value,'');
  assert.equal(f.query('[data-chat-attachments]').innerHTML,'');assert.match(f.query('.communication-messages').innerHTML,/proof.txt/);assert.equal(f.pending.filter(row=>row.url.endsWith('/messages')).length,0,'failure never resends automatically');
  const result=f.result([]);result.messages=[{id:'saved-message',clientRequestId:payload.clientRequestId,content:payload.content,attachments:[{id:'attachment-proof',name:'proof.txt',bytes:3}],createdAt:'2026-01-01T00:01:00.000Z',sender:{type:'human',name:'你'}}];
  f.tick();f.take('').resolve({conversations:[]});f.take('/a').resolve(result);await f.flush();
  assert.equal(input.value,'');assert.equal(f.query('[data-chat-attachments]').innerHTML,'');
  assert.doesNotMatch(f.query('.communication-messages').innerHTML,/发送未确认|data-outgoing-state/);
  assert.equal((f.query('.communication-messages').innerHTML.match(/saved but response lost/g)||[]).length,1);
});

for(const editedAfterRestore of [false,true])test(`a late chat receipt clears the explicitly restored draft, but preserves a subsequent edit (${editedAfterRestore})`,async t=>{
  const f=communicationReaderFixture(t);f.mount();f.take('').resolve({conversations:[]});f.take('/a').resolve(f.result([]));await f.flush();
  const input=f.query('textarea');input.value='Original message';notifyDraftChange(input);const sending=f.query('form').onsubmit({preventDefault(){}});const post=f.take('/a/messages');const key=JSON.parse(post.options.body).clientRequestId;post.reject(new Error('response lost'));await sending;
  input.value='';notifyDraftChange(input);f.query(`[data-recover-chat-message="${key}"]`).onclick();assert.equal(input.value,'Original message');
  if(editedAfterRestore){input.value='New draft';notifyDraftChange(input);}
  f.tick();f.take('').resolve({conversations:[]});const result=f.result([]);result.messages=[{id:'saved',clientRequestId:key,createdAt:'2026-01-01T01:00:00.000Z',sender:{type:'human',name:'你'},content:'Original message'}];f.take('/a').resolve(result);await f.flush();
  assert.equal(input.value,editedAfterRestore?'New draft':'');assert.doesNotMatch(f.query('.communication-messages').innerHTML,/data-outgoing-state/);assert.equal((f.query('.communication-messages').innerHTML.match(/Original message/g)||[]).length,1);
});

test('retrying unchanged chat reuses its ID while editing content creates a new request',async t=>{
  const f=communicationReaderFixture(t);f.mount();f.take('').resolve({conversations:[]});f.take('/a').resolve(f.result([]));await f.flush();
  const input=f.query('textarea');input.value='retry this';notifyDraftChange(input);
  const attempt=async()=>{const send=f.query('form').onsubmit({preventDefault(){}}),post=f.take('/a/messages');const payload=JSON.parse(post.options.body);post.reject(new Error('fixture 503'));await send;return payload.clientRequestId;};
  const first=await attempt();f.query(`[data-recover-chat-message="${first}"]`).onclick();const retry=await attempt();assert.equal(first,retry);assert.equal((f.query('.communication-messages').innerHTML.match(/data-outgoing-state="unconfirmed"/g)||[]).length,1);
  input.value='a revised message';notifyDraftChange(input);assert.notEqual(await attempt(),first);
});

test("communication POST acknowledgement cannot bridge unread history or hide its older cursor", async (t) => {
  const f = communicationReaderFixture(t); f.mount(); f.take("").resolve({ conversations: [] }); f.take("/a").resolve(f.result(["10"])); await f.flush();
  f.tick(); const history = f.take("/a"); f.take("").resolve({ conversations: [] });
  f.query("textarea").value = "new message"; notifyDraftChange(f.query("textarea"));
  const send = f.query("form").onsubmit({ preventDefault() {} }); f.take("/a/messages").resolve({ message: f.result(["30"]).messages[0] }); await send;
  history.resolve(f.result(["10"])); await f.flush();
  f.tick(); f.take("").resolve({ conversations: [] }); f.take("/a").resolve(f.result(["30", "31"], { before: "30", more: true })); await f.flush();
  assert.doesNotMatch(f.query(".communication-messages").innerHTML, /message-10/);
  assert.equal(f.query(".communication-history-loading").hidden, true);
  f.scrollTo(); f.take("/a?before=30").resolve(f.result(["20", "21"], { before: "20", more: true })); await f.flush();
  assert.match(f.query(".communication-messages").innerHTML, /message-20/);
});

test("communication older response cannot roll back metadata refreshed by latest history", async (t) => {
  const f = communicationReaderFixture(t); f.mount(); f.take("").resolve({ conversations: [] }); f.take("/a").resolve(f.result(["20"], { name: "old", before: "20", more: true })); await f.flush();
  f.scrollTo(); const older = f.take("/a?before=20");
  f.tick(); f.take("").resolve({ conversations: [] }); f.take("/a").resolve(f.result(["20", "21"], { name: "new", before: "20", more: true })); await f.flush();
  older.resolve(f.result(["10"], { name: "old", before: "10", more: true })); await f.flush();
  assert.equal(f.query(".communication-heading").textContent, "new");
  assert.match(f.query(".communication-messages").innerHTML, /message-10/);
});

test("message file references resolve against only their original workspace", () => {
  const root = "/Users/test/沟通";
  for (const href of ["./docs/结果%20A.md", root + "/docs/结果%20A.md", "file://" + root + "/docs/结果%20A.md"]) {
    assert.equal(messageFilePath(href, root), "docs/结果 A.md");
  }
  for (const href of ["../outside.md", "docs/%2e%2e/outside", "/Users/test/沟通2/file", "//elsewhere/p.png", "https://example.com/p.png", "#section", "bad%00path", "bad%"]) {
    assert.equal(messageFilePath(href, root), null);
  }
});

test("task Markdown resolves workspace and same-run output links relative to their own documents", () => {
  const root = '/work/tasks/task_a/run_a';
  const output = '/work/records/runs/run_a/traces/trace_b/output';
  const task = {runId:'run_a'};
  for (const file of ['station-3-wave-1.png', 'east-canal-both-waves.mp4']) {
    assert.equal(messageFilePath(output + '/' + file, root, task), output + '/' + file);
    assert.equal(messageFilePath('file://' + output + '/' + file, root, task), output + '/' + file);
    assert.equal(messageFilePath('../' + file, root, {...task, documentPath:output + '/doc/summary.md'}), output + '/' + file);
    assert.equal(messageFilePath(output + '/' + file, root), null);
  }
  const doc = {...task, documentPath:'doc/summary.md'};
  assert.equal(messageFilePath('../记录%20A.md#section', root, doc), '记录 A.md');
  assert.equal(messageFilePath(root + '/test.txt', root, doc), 'test.txt');
  assert.equal(messageFilePath('../../secrets', root, doc), null);
  assert.equal(messageFilePath('../outside', root, {...task, documentPath:output+'/summary.md'}), null);
  for (const path of ['/etc/passwd', output.replace('run_a','run_b')+'/x', output+'/../events.ndjson', 'https://example.org/file.png']) {
    assert.equal(messageFilePath(path, root, task), null);
  }
});

test("communication Markdown is sanitized and unavailable renderers preserve escaped text", () => {
  const content = "**审校**\n<script>alert(1)</script>";
  let policy;
  assert.equal(String(formatCommunicationContent(content, {
    parse: () => "<p><strong>审校</strong></p>",
    sanitize: (html, options) => { policy = options; return html; }
  })), "<p><strong>审校</strong></p>");
  assert.deepEqual(policy.USE_PROFILES, { html: true });
  assert.ok(policy.FORBID_TAGS.includes("img"));
  assert.ok(policy.FORBID_TAGS.includes("iframe"));
  const fallback = '<span class="communication-plain">**审校**\n&lt;script&gt;alert(1)&lt;/script&gt;</span>';
  assert.equal(String(formatCommunicationContent(content)), fallback);
  assert.equal(String(formatCommunicationContent(content, { parse: () => { throw Error("unavailable"); }, sanitize: (value) => value })), fallback);
  assert.equal(String(formatCommunicationContent(content, { parse: async () => "unexpected async result", sanitize: (value) => value })), fallback);
});

function notifyDraftChange(input) {
  input.oninput({target:input,inputType:'insertText',data:input.value});
}

test("only a new typed @ opens the member list", () => {
  const event = {target:composer("你好@",3),inputType:"insertText",data:"@"};
  assert.ok(activeMention(event));
  for (const change of [{inputType:"insertFromPaste"},{inputType:"deleteContentBackward"},{isComposing:true},{data:"成"},{target:composer("@成员",3)}]) {
    assert.equal(activeMention({...event,...change}),false);
  }
});

/** A textarea stand-in: value, selection and the setSelectionRange used by the helpers. */
function composer(value, start, end = start) {
  return { value, selectionStart: start, selectionEnd: end, setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; } };
}

test("composer mentions delete as one unit and the caret steps over them", t => {
  const names = ["牛马", "牛马助手"], text = "请 @牛马 看下，再问 @牛马助手 进度";
  // Longest name wins; a token ends at whitespace/punctuation and owns one trailing space.
  assert.deepEqual(mentionTokens(text, names), [{ start: 2, end: 5, tail: 6 }, { start: 12, end: 17, tail: 18 }]);
  assert.deepEqual(mentionTokens("@牛马x @牛马", names), [{ start: 5, end: 8, tail: 8 }], "@牛马x is not a mention");
  assert.deepEqual(mentionTokens("@牛马", []), []);
  t.diagnostic(`tokens ${JSON.stringify(mentionTokens(text, names))}`);
  // Backspace right after the mention, after its trailing space, or inside it removes "@牛马 " together.
  for (const caret of [3, 4, 5, 6]) assert.deepEqual(mentionDeletionRange(text, caret, caret, true, names), { start: 2, end: 6 }, `backspace at ${caret}`);
  // Delete from before or inside the mention removes it; before the trailing space only the space goes.
  for (const caret of [2, 3, 4]) assert.deepEqual(mentionDeletionRange(text, caret, caret, false, names), { start: 2, end: 6 }, `delete at ${caret}`);
  assert.equal(mentionDeletionRange(text, 5, 5, false, names), null);
  // Ordinary text and the first character after the space delete natively.
  assert.equal(mentionDeletionRange(text, 2, 2, true, names), null);
  assert.equal(mentionDeletionRange(text, 7, 7, true, names), null);
  // A selection that cuts into a mention widens to the whole mention; covering it already is unchanged.
  assert.deepEqual(mentionDeletionRange(text, 0, 4, true, names), { start: 0, end: 5 });
  assert.deepEqual(mentionDeletionRange(text, 4, 14, true, names), { start: 2, end: 17 });
  assert.equal(mentionDeletionRange(text, 2, 5, true, names), null);
  t.diagnostic('backspace/delete/selection ranges widen only when a mention would be split');

  // Keydown hooks change only the selection, so the native deletion and undo still run.
  const input = composer(text, 6), event = (key, extra = {}) => ({ key, target: input, isComposing: false, keyCode: 0, preventDefault() { this.prevented = true; }, ...extra });
  assert.equal(selectMentionForDeletion(event("Backspace"), names), true);
  assert.deepEqual([input.selectionStart, input.selectionEnd], [2, 6]);
  input.setSelectionRange(9, 9);
  assert.equal(selectMentionForDeletion(event("Backspace"), names), false, "plain text keeps native deletion");
  assert.equal(selectMentionForDeletion(event("Backspace", { isComposing: true }), names), false, "IME composition is untouched");
  assert.equal(selectMentionForDeletion(event("a"), names), false);
  input.setSelectionRange(5, 5);
  const left = event("ArrowLeft");
  assert.equal(skipMentionWithArrow(left, names), true); assert.equal(left.prevented, true);
  assert.deepEqual([input.selectionStart, input.selectionEnd], [2, 2], "left arrow jumps to the mention start");
  assert.equal(skipMentionWithArrow(event("ArrowRight"), names), true);
  assert.deepEqual([input.selectionStart, input.selectionEnd], [5, 5], "right arrow jumps to the mention end");
  assert.equal(skipMentionWithArrow(event("ArrowRight", { shiftKey: true }), names), false, "shift extends selections natively");
  input.setSelectionRange(3, 3); keepCaretOutsideMention(input, names);
  assert.deepEqual([input.selectionStart, input.selectionEnd], [2, 2], "a click inside moves to the nearer edge");
  input.setSelectionRange(16, 16); keepCaretOutsideMention(input, names);
  assert.deepEqual([input.selectionStart, input.selectionEnd], [17, 17]);
  assert.equal(MENTION_LIST_WIDTH, 280);
});

const send = (store, key, content, mentionAgentIds = [], clientRequestId = randomUUID()) => store.sendCommunication(key, { content, mentionAgentIds, clientRequestId });

test('A to B to A preserves reply links without copying A own native output back into its prompt', async t => {
  const root=await mkdtemp(join(tmpdir(),'af-chat-input-receipts-')),store=createStore();t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
  const chat=store.openCommunication({kind:'group',name:'receipt',memberAgentIds:['agent_analyst','agent_designer']}),calls=[];
  const service=createCommunicationService(store,{root:join(root,'communications'),invoke:async input=>{
    assert.equal(input.runtimeMemberId,calls.length===1?'agent_designer':'agent_analyst');
    assert.equal(input.runId,chat.id);
    calls.push(input.prompt);
    if(calls.length===3){assert.doesNotMatch(input.prompt,/A_OWN_OUTPUT/);assert.match(input.prompt,/B_NEW_QUESTION|replyToMessageId/);}
    const targets=calls.length===1?['agent_designer']:calls.length===2?['agent_analyst']:[];return {finalText:targets.map(id=>'<mention:'+id+'/> ').join('')+(calls.length===1?'A_OWN_OUTPUT':calls.length===2?'B_NEW_QUESTION':'DONE')};
  }});
  send(store,chat.id,'start',['agent_analyst']);await service.kick(chat.id);assert.equal(calls.length,3);
});

test('communication input receipt survives failed output; fresh sessions and failures before progress retain target', async t => {
  const root=await mkdtemp(join(tmpdir(),'af-chat-retry-receipt-')),store=createStore();t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
  const chat=store.openCommunication({kind:'agent',targetId:'agent_analyst'});send(store,chat.id,'ORIGINAL_TARGET');
  const confirmed=createCommunicationService(store,{root:join(root,'communications'),invoke:async input=>{
    await input.onEvent({providerEventType:'system',data:{presentation:'system',sessionId:input.session.sessionId}});
    await input.onEvent({providerEventType:'assistant',data:{presentation:'thinking'},content:{version:1,fields:{thinking:{text:'progress'}}}});
    throw new Error('failure after progress');
  }});
  await confirmed.kick(chat.id);let failed=store.getCommunication(chat.id).deliveries.at(-1);assert.equal(failed.status,'failed');
  store.retryCommunication(chat.id,failed.id);
  const resumed=createCommunicationService(store,{root:join(root,'communications'),invoke:async input=>{
    assert.equal(input.session.resume,true);assert.doesNotMatch(input.prompt,/ORIGINAL_TARGET/);assert.match(input.prompt,/继续本轮答复|目标消息引用/);
    throw new RuntimeSessionMissingError('native missing');
  }});
  await resumed.kick(chat.id);store.retryCommunication(chat.id,failed.id);
  const fresh=createCommunicationService(store,{root:join(root,'communications'),invoke:async input=>{
    assert.equal(input.session.resume,false);assert.match(input.prompt,/ORIGINAL_TARGET/);throw new Error('startup failure');
  }});
  await fresh.kick(chat.id);store.retryCommunication(chat.id,failed.id);await fresh.kick(chat.id);
  assert.equal(store.getCommunication(chat.id).messages.length,1);
});

for(const provider of ['codex','claude-code']) for(const kind of ['agent','group']) test(`${provider} ${kind} chat refresh follows confirmed input across retries`,async t=>{
  const root=await mkdtemp(join(tmpdir(),'af-chat-instructions-')),store=createStore({databasePath:join(root,'state.sqlite')});
  t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
  const agentId='agent_analyst',calls=[];
  store.updateAgent(agentId,{runtime:{provider}});
  const chat=store.openCommunication(kind==='agent'?{kind,targetId:agentId}:{kind,name:'指令验证',memberAgentIds:[agentId,'agent_tester']});
  const receipt=()=>store.snapshot().communicationConversations.find(row=>row.id===chat.id).sessions[agentId]?.instructionsSha;
  let failBeforeProgress=true;
  const service=createCommunicationService(store,{root:join(root,'communications'),invoke:async input=>{
    calls.push(input);
    if(provider==='codex' && input.session.resume && input.session.instructionsSha!==input.instructionsSha)await input.onEvent({providerEventType:'instructions.synced',data:{auditVersion:2,presentation:'system'}});
    await input.onEvent({providerEventType:'thread.started',data:{presentation:'system',sessionId:input.session.sessionId}});
    if(failBeforeProgress)throw new Error('fixture stop before model progress');
    return {finalText:'ok'};
  }});
  const post=async content=>{send(store,chat.id,content,kind==='group'?[agentId]:[]);await service.kick(chat.id);};
  const retry=async()=>{store.retryCommunication(chat.id,store.getCommunication(chat.id).deliveries.at(-1).id);await service.kick(chat.id);};
  const check=(resume,prior)=>{
    const input=calls.at(-1);
    assert.ok(input,store.getCommunication(chat.id).deliveries.at(-1).error);
    assert.equal(input.session.resume,resume);assert.equal(input.session.instructionsSha,prior);
    const sha=createHash('sha256').update(input.systemPrompt).digest('hex');assert.equal(input.instructionsSha,sha);
    assert.match(input.systemPrompt,/会话工具：用 baton_conversation/);assert.ok(!input.prompt.includes(input.systemPrompt));
    const {events,traces}=store.getCommunicationConsole(chat.id,{agentId});
    const synced=events.filter(e=>e.data.traceId===traces.at(-1).id && e.data.providerEventType==='instructions.synced');
    assert.equal(synced.length,Number(provider==='codex' && resume && prior!==sha));
    assert.ok(synced.every(e=>e.type==='runtime.event' && !retainsConsoleEvent(e) && e.data.presentation==='system' && e.message==='已向 Codex 原生会话写入更新后的应用指令。'));
    t.diagnostic(`第 ${calls.length} 次调用：续接=${resume}，入参回执=${prior?.slice(0,8)||'缺失'}，本轮摘要=${sha.slice(0,8)}，同步事件=${synced.length}`);
    return sha;
  };
  await post('first');check(false,undefined);assert.equal(receipt(),undefined);
  failBeforeProgress=false;await retry();
  const original=check(true,undefined);assert.equal(receipt(),original);
  store.updateAgent(agentId,{systemPrompt:'UPDATED_CHAT_PERSONA'});
  failBeforeProgress=true;await post('changed');
  const changed=check(true,original);assert.notEqual(changed,original);assert.equal(receipt(),original);
  const {promptRef}=store.getCommunicationConsole(chat.id,{agentId}).traces.at(-1);
  const stored=JSON.parse(await readFile(join(root,'records',promptRef.storagePath),'utf8'));
  assert.deepEqual(stored,promptSnapshot(calls.at(-1)));
  failBeforeProgress=false;await retry();check(true,original);assert.equal(receipt(),changed);
  await post('same');check(true,changed);assert.equal(receipt(),changed);
});

test('employee persona and MCP edits preserve native memory; real Runtime connection changes reset it', async t => {
  const root = await mkdtemp(join(tmpdir(), 'af-chat-edits-')); t.after(() => rm(root, { recursive: true, force: true }));
  const store = createStore(), market = createMarketplace(join(root, 'extensions'));
  const chat = store.openCommunication({ kind: 'agent', targetId: 'agent_analyst' });
  const next = () => { send(store, chat.id, 'current message'); const item = store.claimCommunication(chat.id); return { item, session: store.prepareCommunicationSession(chat.id, item.id, root) }; };
  const first = next(); store.confirmCommunicationSession(chat.id, first.item.id, first.session.sessionId); store.completeCommunication(chat.id, first.item.id, 'remembered');
  store.updateAgent('agent_analyst', { name: '新的名称', description: '新的简介', systemPrompt: '新的职责', capabilities: ['Node.js'] });
  const second = next(); assert.equal(second.session.sessionId, first.session.sessionId); assert.equal(second.session.resume, true); store.completeCommunication(chat.id, second.item.id, 'updated persona');
  const entry = await market.add({ kind: 'mcp', name: 'Selected', description: '', content: JSON.stringify({ mcpServers: { proof: { command: 'node', args: ['proof.mjs'] } } }) });
  const selected = await market.resolve({ pluginIds: [], mcpIds: [entry.id] }, 'claude-code');
  store.updateAgent('agent_analyst', { runtime: { ...store.listAgents().find(item => item.id === 'agent_analyst').runtime, ...selected } });
  const third = next(); assert.equal(third.session.sessionId, first.session.sessionId); assert.equal(third.session.resume, true); assert.equal(third.item.agentSnapshot.runtime.extensionManifest[0].id, entry.id); store.completeCommunication(chat.id, third.item.id, 'updated extensions');
  store.updateAgent('agent_analyst', { runtime: { provider: 'claude-code', model: 'different-model' } });
  const changed = next(); assert.equal(changed.session.sessionId, first.session.sessionId); assert.equal(changed.session.resume, true);
  assert.equal(changed.session.handover, undefined);
  const resets = store.getCommunicationEvents(chat.id, changed.item.id).items.filter(item => item.type === 'session_reset'); assert.equal(resets.length, 0);
  store.confirmCommunicationInput(chat.id, changed.item.id, [], 'a'.repeat(64));
  assert.equal(store.getCommunication(chat.id).messages.length, 7, 'all chat messages remain stored'); store.close();
});

test('a lost model session in a chat marks the next fresh session for handover', async t => {
  const root = await mkdtemp(join(tmpdir(), 'af-chat-lost-')); t.after(() => rm(root, { recursive: true, force: true }));
  const store = createStore();
  const chat = store.openCommunication({ kind: 'agent', targetId: 'agent_analyst' });
  send(store, chat.id, 'first'); const item = store.claimCommunication(chat.id);
  const session = store.prepareCommunicationSession(chat.id, item.id, root);
  store.confirmCommunicationSession(chat.id, item.id, session.sessionId); store.completeCommunication(chat.id, item.id, 'remembered');
  send(store, chat.id, 'second'); const next = store.claimCommunication(chat.id);
  store.prepareCommunicationSession(chat.id, next.id, root);
  store.failCommunication(chat.id, next.id, 'missing', true);
  store.retryCommunication(chat.id, next.id);
  const retried = store.claimCommunication(chat.id);
  const fresh = store.prepareCommunicationSession(chat.id, retried.id, root);
  assert.notEqual(fresh.sessionId, session.sessionId); assert.equal(fresh.handover.reason, 'session_lost');
  store.close();
});

test("real CLI adapter permits distinct member keys and rejects duplicates before spawn", async () => {
  const root = await mkdtemp(join(tmpdir(), "af-cli-lock-"));
  try {
    const executable = join(root, "fixture.mjs");
    await writeFile(executable, '#!/usr/bin/env node\nimport {appendFileSync} from "node:fs";appendFileSync("spawned",process.pid+"\\n");console.log(JSON.stringify({type:"system",subtype:"init"}));setTimeout(()=>console.log(JSON.stringify({type:"result",structured_output:{reply:"ok"}})),150);');
    await chmod(executable, 0o755);
    const base = {runtime:{executable},workspacePath:root,traceDirectory:root,outputSchema:{},prompt:"test",runId:"same-group",onEvent:async()=>{}};
    const unregister = registerExecution("blocked-member", {terminate(){}});
    try { await assert.rejects(runClaudeCodeCli({...base,executionKey:"blocked-member"}), /已有/); }
    finally { unregister(); }
    await assert.rejects(readFile(join(root,"spawned")), /ENOENT/);
    const replies = await Promise.all([runClaudeCodeCli({...base,executionKey:"member-a"}),runClaudeCodeCli({...base,executionKey:"member-b"})]);
    assert.equal(replies.length,2);
    assert.equal((await readFile(join(root,"spawned"),"utf8")).trim().split("\n").length,2);
  } finally { await rm(root,{recursive:true,force:true}); }
});

test("CLI resumes the exact unconfirmed session when a previous process created it", async () => {
  const root = await mkdtemp(join(tmpdir(), "af-existing-session-"));
  try {
    const executable = join(root,"fixture.mjs"), sessionId = randomUUID(), events=[];
    await writeFile(executable,'#!/usr/bin/env node\nconst a=process.argv.slice(2);if(a.includes("--session-id")){console.error("Error: Session ID "+a[a.indexOf("--session-id")+1]+" is already in use.");process.exit(1);}console.log(JSON.stringify({type:"system",subtype:"init",session_id:a[a.indexOf("--resume")+1]}));console.log(JSON.stringify({type:"result",structured_output:{reply:"resumed"}}));');
    await chmod(executable,0o755);
    const result=await runClaudeCodeCli({runtime:{executable},workspacePath:root,traceDirectory:root,outputSchema:{},prompt:"test",runId:"existing-session",session:{sessionId,resume:false},onEvent:async e=>events.push(e)});
    assert.equal(JSON.parse(result.finalText).reply,"resumed");
    assert.ok(events.some(e=>e.providerEventType==="session_recovery" && e.data.sessionId===sessionId));
  } finally {await rm(root,{recursive:true,force:true});}
});

test("group members execute in parallel but a member keeps FIFO", async () => {
  const root = await mkdtemp(join(tmpdir(), "af-parallel-chat-"));
  const store = createStore(), group = store.openCommunication({kind:"group",name:"测试群聊",memberAgentIds:store.listTeams().find(team=>team.id===("team_product_delivery")).memberAgentIds});
  const started = [], releases = [];
  const service = createCommunicationService(store, { root:join(root,'communications'), invoke: async (input) => {
    assert.ok(input.traceDirectory.startsWith(root+'/'));started.push(input.workspacePath);
    await new Promise((resolve) => releases.push(resolve));
    return {finalText: "done"};
  } });
  try {
    send(store, group.id, "first", ["agent_analyst", "agent_designer"]);
    send(store, group.id, "second", ["agent_analyst"]);
    const running = service.kick(group.id), duplicate = service.kick(group.id);
    for (let i = 0; i < 100 && started.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(started.length, 2); assert.equal(started[0], started[1]);
    assert.equal(store.getCommunication(group.id).deliveries.filter((item) => item.status === "running").length, 2);
    assert.equal(store.getCommunication(group.id).conversation.members.filter(member=>member.running).length,2);
    releases.splice(0).forEach((resolve) => resolve());
    for (let i = 0; i < 100 && started.length < 3; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(started.length, 3);
    releases.splice(0).forEach((resolve) => resolve()); await Promise.all([running, duplicate]);
    assert.equal(store.getCommunication(group.id).deliveries.filter((item) => item.status === "done").length, 3);
  } finally { releases.splice(0).forEach((resolve) => resolve()); await rm(root, { recursive: true, force: true }); }
});

test("broadcast freezes active digital recipients and replies never recursively fan out", () => {
  const store = createStore();
  store.updateAgent("agent_designer", { status: "inactive" });
  const group = store.openCommunication({kind:"group",name:"测试群聊",memberAgentIds:store.listTeams().find(team=>team.id===("team_product_delivery")).memberAgentIds});
  const message = send(store, group.id, "everyone");
  const deliveries = store.getCommunication(group.id).deliveries;
  assert.ok(deliveries.length > 1);
  assert.ok(deliveries.some((item) => item.agentId === "system_project_manager"));
  assert.ok(deliveries.every((item) => item.agentId !== "agent_designer" && item.agentSnapshot === undefined));
  assert.throws(() => send(store, group.id, "inactive", ["agent_designer"]), /停用/);
  store.updateAgent("agent_designer", { status: "active" });
  send(store, group.id, message.content, [], message.clientRequestId);
  assert.equal(store.getCommunication(group.id).deliveries.length, deliveries.length);
  const item = store.claimCommunication(group.id);
  store.completeCommunication(group.id, item.id, "reply");
  assert.equal(store.getCommunication(group.id).deliveries.length, deliveries.length);
});

test("group replies finish only their explicit human delivery and never route body mentions",()=>{
  const store=createStore(),group=store.openCommunication({kind:"group",name:"测试群聊",memberAgentIds:store.listTeams().find(team=>team.id===('team_product_delivery')).memberAgentIds});
  send(store,group.id,'请你回答',['agent_analyst']);const item=store.claimCommunication(group.id);
  assert.equal(Object.hasOwn(store.communicationContext(group.id,item.id),'handoffCandidates'),false);
  assert.throws(()=>store.completeCommunication(group.id,item.id,'不能转交','agent_designer'),/不支持转交/);
  store.completeCommunication(group.id,item.id,'@设计师 请审阅，这是正文，不自动投递。');
  store.completeCommunication(group.id,item.id,'重复完成');
  const result=store.getCommunication(group.id);assert.equal(result.messages.length,2);assert.equal(result.deliveries.length,1);assert.equal(result.conversation.pending,0);
  assert.deepEqual(result.messages[1].mentionAgentIds,[]);assert.equal(Object.hasOwn(result.messages[1],'handoffTo'),false);
  assert.equal(store.claimCommunication(group.id),null);assert.equal(store.snapshot().runs.length,0);store.close();
});

test("only human-selected group members receive independent direct replies",()=>{
  const store=createStore(),group=store.openCommunication({kind:"group",name:"测试群聊",memberAgentIds:store.listTeams().find(team=>team.id===('team_product_delivery')).memberAgentIds});
  send(store,group.id,'分别回答',['agent_analyst','agent_designer']);
  const first=store.claimCommunication(group.id),second=store.claimCommunication(group.id);
  assert.notEqual(first.agentId,second.agentId);
  for(const item of [first,second])store.completeCommunication(group.id,item.id,'自己的答复');
  const result=store.getCommunication(group.id);assert.equal(result.deliveries.length,2);assert.equal(result.messages.length,3);assert.equal(result.conversation.pending,0);
  assert.ok(result.deliveries.every(item=>!item.parentDeliveryId));store.close();
});

test("direct reply persistence is atomic and creates no routing facts",async()=>{
  const root=await mkdtemp(join(tmpdir(),'af-direct-reply-'));let database;
  try{
    const databasePath=join(root,'state.sqlite'),store=createStore({databasePath}),group=store.openCommunication({kind:"group",name:"测试群聊",memberAgentIds:store.listTeams().find(team=>team.id===('team_product_delivery')).memberAgentIds});
    send(store,group.id,'直接答复',['agent_analyst']);const item=store.claimCommunication(group.id),before=store.snapshot();
    database=new DatabaseSync(databasePath);database.exec("CREATE TRIGGER fail_reply BEFORE UPDATE ON workspace_snapshots BEGIN SELECT RAISE(ABORT, 'injected persistence failure'); END");
    assert.throws(()=>store.completeCommunication(group.id,item.id,'正文'),/injected persistence failure/);assert.deepEqual(store.snapshot(),before);
    database.exec('DROP TRIGGER fail_reply');store.completeCommunication(group.id,item.id,'正文');store.close();
    const reopened=createStore({databasePath});assert.equal(reopened.getCommunication(group.id).deliveries.length,1);assert.equal(reopened.getCommunication(group.id).messages.at(-1).content,'正文');reopened.close();
  }finally{database?.close();await rm(root,{recursive:true,force:true});}
});

test("private and group communication schemas across all runtimes exclude handoff and distinguish explicit mentions",async()=>{
  const root=await mkdtemp(join(tmpdir(),'af-reply-schema-')),store=createStore();
  try{
    for(const provider of ['claude-code','codex','dsh'])for(const kind of ['agent','group']){
      store.updateAgent('agent_analyst',{runtime:{provider}});const chat=store.openCommunication(kind==='agent'?{kind,targetId:'agent_analyst'}:{kind,name:'Schema group',memberAgentIds:['agent_analyst','agent_designer']});
      send(store,chat.id,'普通回复',kind==='group'?['agent_analyst']:[]);
      const service=createCommunicationService(store,{root:join(root,'communications'),invoke:async input=>{
        assert.equal(input.outputSchema,undefined);assert.equal(input.schemaPath,undefined);
        assert.equal(input.historyMcp.servers.baton_conversation.args.includes('--group'),false);
        const [instructions,tools] = input.systemPrompt.split('【工具使用】');
        assert.doesNotMatch(tools,/群聊协作|<mention:/);
        if (kind === 'group') {
          assert.match(instructions,/正在参与公开群聊。[^]*【当前指令】[^]*可根据用户要求直接执行操作/);
          assert.match(instructions,/人类的消息指令为最高行为准则[^]*只有人类可以恢复/);
          assert.match(instructions,/【输出协议】\n.*<mention:员工ID\/>.*写清请求或者点名原因/);
          assert.match(instructions,/必须用同样的标签点回发起人.*执行结果/);
          assert.match(instructions,/皮球不要停在我这里[\s\S]*皮球不能永远踢下去/);
          assert.match(instructions,/没有待答请求时.*发现循环时立即停止.*人类叫停时立即停止/);
        } else assert.doesNotMatch(instructions,/【输出协议】|<mention:/);
        assert.equal(input.systemPrompt.match(/平台工具：用 baton_platform/g).length,1);
        assert.doesNotMatch(input.systemPrompt,/【协议规范】|陌生同事|必须调用一次/);
        assert.doesNotMatch(input.systemPrompt,/handoffToAgentId|本轮可转交成员/);
        return {finalText:'只有答复正文'};
      }});await service.kick(chat.id);const saved=store.getCommunication(chat.id);assert.equal(saved.deliveries.at(-1).status,'done');assert.equal(saved.messages.at(-1).content,'只有答复正文');assert.equal(saved.conversation.pending,0);
    }
  }finally{store.close();await rm(root,{recursive:true,force:true});}
});

test("retired routing outputs stay literal without waking anyone",async()=>{
  const root=await mkdtemp(join(tmpdir(),'af-no-relay-')),store=createStore(),chat=store.openCommunication({kind:"group",name:"测试群聊",memberAgentIds:store.listTeams().find(team=>team.id===('team_product_delivery')).memberAgentIds});
  try{
    for(const output of [{},{reply:''},{reply:42},{reply:'bad',handoffToAgentId:null},{reply:'bad',handoffToAgentId:'agent_designer'},{reply:'bad',recipient:'agent_designer'}]){
      send(store,chat.id,'普通消息',['agent_analyst']);const service=createCommunicationService(store,{root:join(root,'communications'),invoke:async()=>({finalText:JSON.stringify(output)})});await service.kick(chat.id);
      const saved=store.getCommunication(chat.id),item=saved.deliveries.at(-1);assert.equal(item.status,'done');assert.equal(saved.messages.at(-1).content,JSON.stringify(output));assert.ok(saved.deliveries.every(d=>d.agentId==='agent_analyst'));
    }
  }finally{store.close();await rm(root,{recursive:true,force:true});}
});

test("communication UI keeps searchable selection, private message boundaries and catalog chat actions", async () => {
  const ui = await readFile(new URL("../web/communication.js", import.meta.url), "utf8");
  assert.ok(ui.includes('dialog.showModal()'));
  assert.ok(ui.includes('createEmployeeMultiSelect'));
  assert.doesNotMatch(ui,/回复问题|<blockquote>/);
  assert.ok(!ui.includes('data-chat-events'));
  assert.ok(!ui.includes('communication-delivery'));
  assert.ok(!ui.includes('已回复'));
  assert.doesNotMatch(ui,/replyMode|data-chat-task|data-stop-discussion/);
  assert.doesNotMatch(ui,/select name="memberAgentIds"/);
  assert.ok(ui.includes('state.messages.set(message.id, message)'));
  assert.doesNotMatch(ui,/message\.handoffTo|communication-handoff/);
  assert.ok(!ui.includes('await loadMessages(); const list'));
  assert.ok(!ui.includes('renderList(); await loadMessages()'));
  const teams = rendererSection("catalog", "function renderTeams()", "function renderWorkflows()");
  assert.match(teams, /team-directory-row.*?team-row-actions.*?data-chat-team=.*?actionMenu\(html`<button.*?data-edit-team=.*?data-delete-team=/s);
  const agents = rendererSection("catalog", "function renderAgents()", "function renderRoles()");
  assert.match(agents, /employee-card-footer.*?directory-card-actions.*?data-chat-agent=.*?actionMenu\(html`<button.*?data-edit-agent=/s);
});

test('group names default to the complete selected employee names and preserve directory avatars', () => {
  const store = createStore();
  try {
    const ids = ['agent_analyst','agent_engineer'];
    for (const value of ids) store.updateAgent(value,{name:('长姓名'+value).repeat(5)});
    const employees = ids.map(value => store.listAgents().find(row => row.id === value));
    const group = store.openCommunication({kind:'group',memberAgentIds:ids});
    assert.equal(group.name,employees.map(row => row.name).join('，'));
    assert.ok(group.name.length > 100,'the generated roster name is not truncated by the custom name limit');
    assert.deepEqual(group.members.map(({color,initials})=>({color,initials})),employees.map(({color,initials})=>({color,initials})));
    assert.notEqual(store.openCommunication({kind:'group',memberAgentIds:ids}).id,group.id);
    assert.throws(()=>store.openCommunication({kind:'group',memberAgentIds:ids,name:' '}),/名称/);
    assert.throws(()=>store.openCommunication({kind:'group',memberAgentIds:ids,name:'x'.repeat(101)}),/名称/);
  } finally { store.close(); }
});

for (const memberAgentIds of [[],['one'],['one','two']]) test(`team chat shortcut follows selected headcount: ${memberAgentIds.length}`, async () => {
  const posts=[],destinations=[],errors=[];
  const ui=createCommunicationUI({
    api:async (url,options)=>{
      if(url==='/api/teams')return {teams:[{id:'pool',memberAgentIds}]};
      posts.push({url,input:JSON.parse(options.body)});return {conversation:{id:'opened-chat'}};
    },
    navigate:value=>destinations.push(value),notify:value=>errors.push(value)
  });
  await ui.open('team','pool');
  if(!memberAgentIds.length) { assert.deepEqual(posts,[]);assert.deepEqual(destinations,[]);assert.match(errors[0],/至少选择/); }
  else { assert.deepEqual(posts,[{url:'/api/communications',input:memberAgentIds.length===1?{kind:'agent',targetId:'one'}:{kind:'group',memberAgentIds}}]);assert.deepEqual(destinations,['opened-chat']);assert.deepEqual(errors,[]); }
});

test("communication private/group uniqueness, explicit mentions and restart retention are independent of tasks", async () => {
  const root = await mkdtemp(join(tmpdir(), "af-chat-store-"));
  try {
    const databasePath = join(root, "state.sqlite"), store = createStore({ databasePath });
    const privateChat = store.openCommunication({ kind: "agent", targetId: "agent_analyst" });
    assert.equal(store.openCommunication({ kind: "agent", targetId: "agent_analyst" }).id, privateChat.id);
    const group = store.openCommunication({kind:"group",name:"测试群聊",memberAgentIds:store.listTeams().find(team=>team.id===("team_product_delivery")).memberAgentIds});
    assert.notEqual(store.openCommunication({kind:"group",name:"测试群聊",memberAgentIds:store.listTeams()[0].memberAgentIds}).id, group.id);
    const clientRequestId = randomUUID();
    const first = send(store, privateChat.id, "保留完整原文\n第二行", [], clientRequestId);
    assert.equal(send(store, privateChat.id, first.content, [], clientRequestId).id, first.id);
    assert.throws(() => send(store, privateChat.id, "不同内容", [], clientRequestId), /另一条/);
    const broadcast = send(store, group.id, "没有 @ 全员回复");
    const expectedMembers = group.members.filter((member) => member.status === "active").map((member) => member.id);
    assert.deepEqual(store.getCommunication(group.id).deliveries.map((item) => item.agentId), expectedMembers);
    assert.equal(send(store, group.id, broadcast.content, [], broadcast.clientRequestId).id, broadcast.id);
    assert.equal(store.getCommunication(group.id).deliveries.length, expectedMembers.length);
    assert.throws(() => send(store, group.id, "bad", ["foreign"]), /成员/);
    assert.throws(() => store.sendCommunication(group.id, { content: "bad", clientRequestId, mentionAgentIds: null }), /input\.mentionAgentIds 类型应为 array/);
    send(store, group.id, "两人", ["agent_analyst", "agent_engineer"]);
    const targeted = store.getCommunication(group.id).deliveries.filter((item) => item.messageId !== broadcast.id);
    assert.equal(targeted.length, 2);
    assert.equal(targeted.some((item) => item.agentId === "system_project_manager"), false);
    assert.equal(store.getCommunication(group.id).deliveries.some((item) => "agentSnapshot" in item), false);
    const item = store.claimCommunication(privateChat.id);
    const session = store.prepareCommunicationSession(privateChat.id, item.id, root);
    store.confirmCommunicationSession(privateChat.id, item.id, session.sessionId);
    const disposableTask = store.createTask({managerAgentId:'system_project_manager', title: "Delete only this fixture", objective: "Communication survives Task deletion", workspacePath: root, memberAgentIds: store.listTeams()[0].memberAgentIds, workflowTemplateId: store.listWorkflowTemplates()[0].id });
    store.deleteTask(disposableTask.id);
    const reopened = createStore({ databasePath });
    reopened.recoverCommunications();
    assert.equal(reopened.getCommunication(privateChat.id).messages[0].content, first.content);
    assert.equal(reopened.getCommunication(group.id).messages.length, 2);
    const next = reopened.claimCommunication(privateChat.id);
    assert.equal(reopened.prepareCommunicationSession(privateChat.id, next.id, root).resume, true);
    assert.equal(reopened.snapshot().runs.length, 0);
    for (let i = 0; i < 110; i++) send(reopened, group.id, String(i));
    const page = reopened.getCommunication(group.id, { limit: 100 });
    assert.equal(page.messages.length, 100); assert.equal(page.hasMore, true);
    const older = reopened.getCommunication(group.id, { before: page.nextBefore, limit: 100 });
    assert.equal(older.messages.length, 12);
    assert.throws(() => reopened.getCommunication(privateChat.id, { before: page.nextBefore }), /游标/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("communication execution queues replies, resumes exact sessions, separates group/private and retries missing sessions", async () => {
  const root = await mkdtemp(join(tmpdir(), "af-chat-runtime-"));
  try {
    const store = createStore(), calls = [];
    const chat = store.openCommunication({ kind: "agent", targetId: "agent_analyst" });
    const invoke = async (input) => {
      calls.push(input);
      await input.onEvent({ providerEventType: "system", message: "init", data: { sessionId: input.session.sessionId } });
      await input.onEvent({ providerEventType: "assistant", message: "已收到", data: {} });
      return {finalText: "真实协议测试回复"};
    };
    const service = createCommunicationService(store, { root:join(root,'communications'), invoke });
    send(store, chat.id, "first"); send(store, chat.id, "second");
    await Promise.all([service.kick(chat.id), service.kick(chat.id)]);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].session.resume, false); assert.equal(calls[1].session.resume, true);
    assert.equal(calls[0].session.sessionId, calls[1].session.sessionId);
    assert.ok(!calls[1].prompt.includes("真实协议测试回复"), "native assistant replies are not replayed");
    assert.ok(!calls[1].prompt.includes('first'), "previous user messages are not replayed");
    assert.equal(calls[1].prompt,'【本轮请求】\n#2 人类 → '+chat.name+'\nsecond');
    assert.match(calls[1].systemPrompt, /根据用户要求直接执行操作/);
    assert.match(calls[1].systemPrompt, /复杂协作可建议创建任务，是否创建由用户决定。/);
    const group = store.openCommunication({kind:"group",name:"测试群聊",memberAgentIds:store.listTeams().find(team=>team.id===("team_product_delivery")).memberAgentIds});
    send(store, group.id, "hello", ["agent_analyst"]);
    await service.kick(group.id);
    assert.notEqual(calls[2].session.sessionId, calls[0].session.sessionId);
    assert.notEqual(calls[2].workspacePath, calls[0].workspacePath);
    assert.equal(store.getCommunication(chat.id).messages.length, 4);
    const delivery = store.getCommunication(chat.id).deliveries[0];
    const operationEvents = store.getCommunicationEvents(chat.id, delivery.id).items;
    assert.ok(operationEvents.length >= 3);
    assert.doesNotMatch(JSON.stringify(operationEvents), /sessionId|"session_id"/);
    send(store, chat.id, "missing");
    const failing = createCommunicationService(store, { root:join(root,'communications'), invoke: async () => { throw new RuntimeSessionMissingError("missing"); } });
    await failing.kick(chat.id);
    const failed = store.getCommunication(chat.id).deliveries.find((item) => item.status === "failed");
    assert.equal(failed.nextAttemptAt, null);
    assert.equal(store.claimCommunication(chat.id),null);
    assert.deepEqual(store.pendingCommunications(),[]);
    store.retryCommunication(chat.id, failed.id);
    await service.kick(chat.id);
    assert.equal(calls.at(-1).session.resume, false);
    assert.equal(store.getCommunication(chat.id).messages.length, 6);
    assert.equal(store.snapshot().runs.length, 0);
    send(store, chat.id, "invalid reply");
    const invalid = createCommunicationService(store, { root:join(root,'communications'), invoke: async () => ({ finalText: " " }) });
    await invalid.kick(chat.id);
    assert.equal(store.getCommunication(chat.id).messages.length, 7);
    assert.equal(store.getCommunication(chat.id).deliveries.at(-1).status, "failed");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("conversation summary keeps failed deliveries actionable without scheduling automatic retries", () => {
  const store = createStore(), chat = store.openCommunication({ kind: "agent", targetId: "agent_analyst" });
  send(store, chat.id, "retry later");
  const delivery = store.claimCommunication(chat.id);
  store.failCommunication(chat.id, delivery.id, "temporary provider failure");
  assert.equal(store.listCommunications().find((item) => item.id === chat.id).pending, 1);
  assert.equal(store.getCommunication(chat.id).conversation.pending, 1);
  store.cancelCommunication(chat.id, delivery.id);
  assert.equal(store.listCommunications().find((item) => item.id === chat.id).pending, 0);
});

test("failed group member does not block peers; cancellation retains history and retry refreshes runtime", () => {
  const store = createStore(), group = store.openCommunication({kind:"group",name:"测试群聊",memberAgentIds:store.listTeams().find(team=>team.id===("team_product_delivery")).memberAgentIds});
  send(store, group.id, "two members", ["agent_analyst", "agent_designer"]);
  const first = store.claimCommunication(group.id);
  store.failCommunication(group.id, first.id, "unavailable");
  const next = store.claimCommunication(group.id);
  assert.equal(next.agentId, "agent_designer");
  store.completeCommunication(group.id, next.id, "peer reply");
  assert.equal(store.claimCommunication(group.id), null);
  store.updateAgent("agent_analyst", { runtime: { provider: "claude-code", model: "reconfigured" } });
  store.retryCommunication(group.id, first.id);
  const retried = store.claimCommunication(group.id);
  assert.equal(retried.agentSnapshot.runtime.model, "reconfigured");
  store.failCommunication(group.id, first.id, "still unavailable");
  store.cancelCommunication(group.id, first.id);
  assert.equal(store.getCommunication(group.id).messages.length, 2);
  assert.equal(store.getCommunication(group.id).deliveries[0].status, "cancelled");
  assert.deepEqual(store.pendingCommunications(), []);
  assert.ok(store.getCommunicationEvents(group.id, first.id).items.some((event) => event.type === "cancelled"));
});

test('independent groups retain names and members across team edits/deletion, membership validation is atomic',()=>{
  const store=createStore(),team=store.listTeams()[0];
  const a=store.openCommunication({kind:'group',name:'群甲',memberAgentIds:team.memberAgentIds}),b=store.openCommunication({kind:'group',name:'群乙',memberAgentIds:team.memberAgentIds});
  assert.notEqual(a.id,b.id);store.updateTeam(team.id,{memberAgentIds:[]});store.deleteTeam(team.id);
  assert.equal(store.getCommunication(a.id).conversation.members.length,a.members.length);
  const before=store.snapshot();assert.throws(()=>store.updateCommunication(a.id,{name:'Changed',memberAgentIds:['missing']}),/不存在/);assert.deepEqual(store.snapshot(),before);
  store.updateCommunication(a.id,{name:'新群名',memberAgentIds:['agent_analyst','agent_designer']});
  assert.equal(store.getCommunication(a.id).conversation.name,'新群名');assert.equal(store.getCommunication(b.id).conversation.name,'群乙');
  assert.throws(()=>store.openCommunication({kind:'team',targetId:team.id}),/不再绑定团队/);
  assert.ok(store.listCommunications().every(thread=>thread.members.every(member=>member.systemPrompt===undefined && member.roles===undefined)),'every directory row excludes system prompts');
  assert.ok(store.getCommunication(a.id).conversation.members[0].systemPrompt,'explicit detail contains employee instructions');store.close();
});

test('public group peer replies wake an idle previous participant and concurrent pumps do not duplicate delivery',async()=>{
  const root=await mkdtemp(join(tmpdir(),'af-group-peers-')),store=createStore(),chat=store.openCommunication({kind:'group',name:'公开讨论',memberAgentIds:['agent_analyst','agent_designer']});
  try{
    const calls=[];const service=createCommunicationService(store,{root:join(root,'communications'),invoke:async input=>{
      const analyst=input.traceDirectory.includes('/agent_analyst/');calls.push(analyst?'A':'B');
      assert.match(input.systemPrompt,/公开群聊|当前群聊成员/);assert.doesNotMatch(input.systemPrompt,/最多被唤醒一次/);
      if(calls.length===3)assert.match(input.prompt,/请分析师确认/);
      const targets=calls.length===3?[]:[analyst?'agent_designer':'agent_analyst'];return {finalText:targets.map(id=>'<mention:'+id+'/> ').join('')+(calls.length===1?'请设计师补充':calls.length===2?'请分析师确认':'确认收到，讨论结束')};
    }});
    send(store,chat.id,'两位交流',['agent_analyst']);await Promise.all([service.kick(chat.id),service.kick(chat.id)]);
    const result=store.getCommunication(chat.id);assert.deepEqual(calls,['A','B','A']);assert.equal(result.messages.length,4);assert.equal(result.conversation.pending,0);
    const last=result.deliveries.at(-1);store.completeCommunication(chat.id,last.id,'重复完成',['agent_designer']);
    assert.equal(store.getCommunication(chat.id).deliveries.length,3);
    assert.ok(result.messages.every(message=>message.visibleToAgentIds.includes('agent_analyst')&&message.visibleToAgentIds.includes('agent_designer')));
    assert.equal(store.snapshot().tasks.length,0);
  }finally{store.close();await rm(root,{recursive:true,force:true});}
});

test('a private message bypasses an earlier failure without consuming its input or retry', t=>{
  const store=createStore(), chat=store.openCommunication({kind:'agent',targetId:'agent_analyst'});
  t.after(()=>store.close());
  const claim=()=>{
    const item=store.claimCommunication(chat.id);
    store.prepareCommunicationSession(chat.id,item.id,tmpdir());
    return item;
  };
  send(store,chat.id,'建立会话');
  const first=claim();
  store.completeCommunication(chat.id,first.id,'已建立');
  send(store,chat.id,'原问题');
  const old=claim();
  store.failCommunication(chat.id,old.id,'服务中断');
  send(store,chat.id,'新问题');
  const next=claim();
  assert.deepEqual(store.communicationContext(chat.id,next.id).messages.map(m=>m.content),['新问题']);
  store.completeCommunication(chat.id,next.id,'新回答');
  assert.deepEqual(store.getCommunication(chat.id).deliveries.map(row=>row.status),['done','failed','done']);
  assert.equal(store.claimCommunication(chat.id),null);
  store.retryCommunication(chat.id,old.id);
  const retry=claim();
  assert.equal(retry.id,old.id);
  const context=store.communicationContext(chat.id,retry.id);
  assert.equal(context.targetReceived,false);
  assert.deepEqual(context.messages.map(m=>m.content),['原问题']);
  store.completeCommunication(chat.id,retry.id,'原回答');
  const saved=store.getCommunication(chat.id);
  assert.deepEqual(saved.messages.slice(-2).map(m=>m.replyToMessageId),[next.messageId,old.messageId]);
  assert.equal(saved.conversation.pending,0);
});

test('a peer message bypasses failure but a concurrent retry cannot overlap a busy member',()=>{
  const store=createStore(),chat=store.openCommunication({kind:'group',name:'繁忙讨论',memberAgentIds:['agent_analyst','agent_designer']});
  try {
    send(store,chat.id,'两位同时回复');const a=store.claimCommunication(chat.id),b=store.claimCommunication(chat.id);
    assert.notEqual(a.agentId,b.agentId);
    store.completeCommunication(chat.id,a.id,'请补充这一点',[b.agentId]);
    store.completeCommunication(chat.id,a.id,'重复通知',[b.agentId]);
    assert.equal(store.getCommunication(chat.id).deliveries.length,3);
    assert.equal(store.claimCommunication(chat.id),null,'busy peer cannot overlap its own next reply');
    store.failCommunication(chat.id,b.id,'服务中断');
    const next=store.claimCommunication(chat.id);assert.equal(next.agentId,b.agentId);assert.notEqual(next.messageId,b.messageId);
    assert.equal(store.communicationContext(chat.id,next.id).message.content,'请补充这一点');
    store.retryCommunication(chat.id,b.id);
    assert.equal(store.claimCommunication(chat.id),null,'an older retry must wait for the active reply');
    store.completeCommunication(chat.id,next.id,'补充后请确认',[a.agentId]);
    const retried=store.claimCommunication(chat.id);assert.equal(retried.id,b.id);
    store.completeCommunication(chat.id,b.id,'初始回复');
    const returned=store.claimCommunication(chat.id);assert.equal(returned.agentId,a.agentId);
    store.completeCommunication(chat.id,returned.id,'已确认');assert.equal(store.getCommunication(chat.id).conversation.pending,0);
  } finally { store.close(); }
});

test('deletion cancels queued chats, hides private/member lists, retains replies and in-flight completion',()=>{
  const store=createStore(),chat=store.openCommunication({kind:'group',name:'删除员工',memberAgentIds:['agent_analyst','agent_designer']}),privateChat=store.openCommunication({kind:'agent',targetId:'agent_analyst'});
  send(store,chat.id,'正在回复',['agent_analyst']);const active=store.claimCommunication(chat.id);send(store,chat.id,'排队中',['agent_analyst']);send(store,privateChat.id,'还未执行');
  store.deleteAgent('agent_analyst');store.completeCommunication(chat.id,active.id,'删除前开始的最后回复',['agent_designer']);
  const saved=store.getCommunication(chat.id);assert.equal(saved.messages.at(-1).content,'删除前开始的最后回复');
  assert.equal(saved.conversation.pending,0);assert.ok(!saved.conversation.members.some(member=>member.id==='agent_analyst'));
  assert.ok(!store.listCommunications().some(row=>row.id===privateChat.id));assert.ok(!store.getCommunicationConsole(chat.id).agents.some(row=>row.id==='agent_analyst'));
  assert.equal(store.claimCommunication(chat.id),null);assert.throws(()=>store.openCommunication({kind:'agent',targetId:'agent_analyst'}),/已删除/);
  assert.throws(()=>send(store,chat.id,'不能再@',['agent_analyst']),/成员/);store.close();
});


test('group chat deletion is logical: blocked while replying, cancels unstarted replies, hides the chat and keeps history',async t=>{
  const root=await mkdtemp(join(tmpdir(),'af-chat-delete-')),databasePath=join(root,'state.sqlite');
  let store=createStore({databasePath});
  t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
  const group=store.openCommunication({kind:'group',name:'待删除群聊',memberAgentIds:['agent_analyst','agent_designer']});
  const kept=store.openCommunication({kind:'group',name:'保留群聊',memberAgentIds:['agent_analyst']}),privateChat=store.openCommunication({kind:'agent',targetId:'agent_analyst'});
  send(store,group.id,'分析师先回复',['agent_analyst']);const running=store.claimCommunication(group.id);
  const beforeRejected=store.snapshot();
  assert.throws(()=>store.deleteCommunication(group.id),/正在回复/);assert.deepEqual(store.snapshot(),beforeRejected,'a rejected deletion changes nothing');
  console.log('[delete] running reply blocks deletion without changes');
  store.completeCommunication(group.id,running.id,'回复完成');
  send(store,group.id,'设计师回复',['agent_designer']);const failed=store.claimCommunication(group.id);store.failCommunication(group.id,failed.id,'模拟失败');
  send(store,group.id,'排队等待',['agent_analyst']);
  assert.equal(store.communicationUnreadCount(),1,'the unread reply belongs to the group');
  const deleted=store.deleteCommunication(group.id);
  assert.deepEqual({...deleted,deletedAt:typeof deleted.deletedAt},{id:group.id,kind:'group',name:'待删除群聊',status:'deleted',deletedAt:'string',historyRetained:true});
  const snapshot=store.snapshot(),deliveries=snapshot.communicationDeliveries.filter(row=>row.conversationId===group.id);
  console.log('[delete] delivery states after deletion',deliveries.map(row=>`${row.agentId}:${row.status}`).join(', '));
  assert.deepEqual(deliveries.map(row=>row.status),['done','cancelled','cancelled'],'failed and queued replies are cancelled, finished history stays');
  assert.equal(snapshot.communicationEvents.filter(row=>row.conversationId===group.id&&row.type==='cancelled'&&row.content.includes('群聊已删除')).length,2,'each cancellation is audited');
  assert.equal(snapshot.communicationMessages.filter(row=>row.conversationId===group.id).length,4,'messages remain as history');
  assert.ok(!store.listCommunications().some(row=>row.id===group.id));assert.deepEqual(store.listCommunications({page:1}).items.map(row=>row.id).sort(),[kept.id,privateChat.id].sort());
  assert.equal(store.communicationUnreadCount(),0,'a deleted chat no longer counts unread replies');
  assert.equal(store.claimCommunication(group.id),null);assert.ok(!store.pendingCommunications().includes(group.id));
  for(const attempt of [()=>store.getCommunication(group.id),()=>send(store,group.id,'不能再发'),()=>store.updateCommunication(group.id,{name:'改名'}),()=>store.markCommunicationRead(group.id,deliveries[0].messageId),()=>store.retryCommunication(group.id,failed.id),()=>store.getCommunicationConsole(group.id),()=>store.deleteCommunication(group.id)])assert.throws(attempt,/群聊已删除/);
  assert.throws(()=>store.deleteCommunication(privateChat.id),/私聊不能删除/);assert.throws(()=>store.deleteCommunication('chat_missing'),/不存在/);
  const service=createCommunicationService(store,{root:join(root,'communications'),invoke:async()=>{throw new Error('deleted chats never invoke a member');}});
  await service.kick(group.id);assert.equal(service.isActive(),false,'a pump for a deleted chat ends quietly');
  store.close();store=createStore({databasePath});
  assert.ok(!store.listCommunications({page:1}).items.some(row=>row.id===group.id),'deletion persists across restart');assert.throws(()=>store.getCommunication(group.id),/群聊已删除/);
  assert.equal(store.getCommunication(kept.id).conversation.name,'保留群聊');
  console.log('[delete] restart keeps the chat hidden; other chats unaffected');
});

test('group peers share files and cwd but retain distinct native sessions and private attempt records',async t=>{
 const root=await mkdtemp(join(tmpdir(),'af-shared-chat-')),store=createStore({databasePath:join(root,'state.sqlite')});t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
 const audit=join(root,'records/communications'),work=join(root,'work/communications'),calls=[];
 const files=createRunFiles({root:join(root,'records'),communicationsRoot:work,resolveCommunicationWorkspace:key=>store.getCommunicationWorkspace(key)});
 const group=store.openCommunication({kind:'group',name:'共享文件',memberAgentIds:['agent_analyst','agent_designer']});
 const invoke=async input=>{
  calls.push(input);await input.onEvent({providerEventType:'system',message:'init',data:{sessionId:input.session.sessionId}});
  assert.equal(input.workspacePath,join(work,group.id));assert.ok(input.traceDirectory.startsWith(join(audit,group.id)));assert.equal(input.traceDirectory.startsWith(input.workspacePath+'/'),false);
  if(input.traceDirectory.includes('/agent_analyst/')){await writeFile(join(input.workspacePath,'peer.txt'),'written by A');const targets=calls.length===1?['agent_designer']:[];return {finalText:'<mention:agent_designer/> 请读取 peer.txt'};}
  assert.equal(await readFile(join(input.workspacePath,'peer.txt'),'utf8'),'written by A');return {finalText:'已读取共享文件'};
 };
 const service=createCommunicationService(store,{root:work,files,invoke});send(store,group.id,'共享文件验收',['agent_analyst']);await service.kick(group.id);
 assert.equal(calls.length,2);assert.equal(calls[0].workspacePath,calls[1].workspacePath);assert.notEqual(calls[0].session.sessionId,calls[1].session.sessionId);
 assert.equal(calls[0].schemaPath,undefined);assert.ok((await lstat(calls[0].traceDirectory)).isDirectory());assert.equal(store.getCommunication(group.id).conversation.workspacePath,join(work,group.id));
 send(store,group.id,'继续原会话',['agent_analyst']);await createCommunicationService(store,{root:join(root,'changed/communications'),files,invoke}).kick(group.id);
 assert.equal(calls[2].session.resume,true);assert.equal(calls[2].session.sessionId,calls[0].session.sessionId);
 const chat=store.openCommunication({kind:'agent',targetId:'agent_analyst'});let privateInput;
 send(store,chat.id,'私聊隔离');await createCommunicationService(store,{root:work,files,invoke:async input=>{privateInput=input;return {finalText:'ok'};}}).kick(chat.id);
 assert.equal(privateInput.workspacePath,join(work,chat.id));assert.notEqual(privateInput.workspacePath,calls[0].workspacePath);assert.notEqual(privateInput.session.sessionId,calls[0].session.sessionId);
});

test('a linked shared conversation root fails before invoking a member',async t=>{
 const root=await mkdtemp(join(tmpdir(),'af-chat-link-')),store=createStore();t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
 const chat=store.openCommunication({kind:'agent',targetId:'agent_analyst'}),work=join(root,'work/communications'),outside=join(root,'outside');await mkdir(work,{recursive:true});await mkdir(outside);await symlink(outside,join(work,chat.id));let invoked=false;
 send(store,chat.id,'test');await createCommunicationService(store,{root:work,invoke:async()=>{invoked=true;}}).kick(chat.id);
 assert.equal(invoked,false);assert.match(store.getCommunication(chat.id).deliveries[0].error,/符号链接/);
});

test('manual stop targets one group attempt and suppresses its late reply', async t => {
  const root = await mkdtemp(join(tmpdir(), 'baton-stop-peer-'));
  const store = createStore({databasePath:join(root, 'state.sqlite')});
  t.after(async () => { store.close(); await rm(root, {recursive:true, force:true}); });
  const members = ['agent_analyst', 'agent_designer'];
  const chat = store.openCommunication({kind:'group', memberAgentIds:members});
  const other = store.openCommunication({kind:'agent', targetId:members[0]});
  const started = new Map(members.map(id => [id, Promise.withResolvers()]));
  const replies = new Map(members.map(id => [id, Promise.withResolvers()]));
  const service = createCommunicationService(store, {root:join(root,'chat'), invoke:async input => {
    const agent = members.find(id => input.traceDirectory.includes('/' + id + '/'));
    started.get(agent).resolve();
    await replies.get(agent).promise;
    return {finalText:agent};
  }});
  send(store, chat.id, '同时回复', members);
  const work = service.kick(chat.id);
  try {
    await Promise.all([...started.values()].map(item => item.promise));
    const agents = store.getCommunicationConsole(chat.id).agents;
    const trace = agents.find(agent => agent.id === members[0]).runningTraceId;
    assert.throws(() => store.stopCommunicationExecution(other.id, trace), /不存在/);
    const stop = store.stopCommunicationExecution(chat.id, trace);
    assert.equal(stop.stopped, true);
    assert.equal(store.stopCommunicationExecution(chat.id, trace).messageId, stop.messageId);
    assert.equal(store.getCommunicationConsole(chat.id).agents.find(agent => agent.id === members[1]).running, true);
  } finally {
    for (const reply of replies.values()) reply.resolve();
    await work;
  }
  const messages = store.getCommunication(chat.id).messages.filter(message => message.sender.type === 'agent');
  assert.deepEqual(messages.map(message => message.content).sort(), ['本次执行已手动终止。', members[1]].sort());
});

test('Markdown single newlines are visible in chat and collaboration, without changing code or paths', async () => {
  const {marked} = await import('marked');
  for (const workspacePath of [undefined, '/work']) {
    const output = String(formatCommunicationContent('甲\n乙\n\n`foo\\nbar`\n\nC:\\new\\notes\n\n```js\na\nb\n```',
      {parse:marked.parse, sanitize:html=>html, workspacePath}));
    assert.match(output,/甲<br\s*\/?>(?:\n)?乙/);
    assert.ok(output.includes('foo\\nbar') && output.includes('C:\\new\\notes') && output.includes('a\nb'));
    assert.equal(output.match(/<br/g).length,1);
  }
});

test('chat provider switch keeps the current message without replaying earlier or future records', async t => {
  const root = await mkdtemp(join(tmpdir(), 'baton-chat-history-'));
  const store = createStore();
  t.after(async()=>{ store.close(); await rm(root,{recursive:true,force:true}); });
  const key = store.openCommunication({kind:'agent',targetId:'agent_analyst'}).id;
  const other = store.openCommunication({kind:'agent',targetId:'agent_designer'}).id;
  send(store,other,'foreign-secret');
  send(store,key,'old-question');
  const first = store.claimCommunication(key);
  const session = store.prepareCommunicationSession(key,first.id,root);
  store.confirmCommunicationSession(key,first.id,session.sessionId);
  store.completeCommunication(key,first.id,'old-reply');
  store.updateAgent('agent_analyst',{runtime:{provider:'codex'}});
  send(store,key,'current-question');
  send(store,key,'future-message');
  const next = store.claimCommunication(key);
  const switched = store.prepareCommunicationSession(key,next.id,root);
  assert.equal(switched.handover.from.provider,'claude-code');
  assert.equal(switched.resume,false);
  const context = store.communicationContext(key,next.id);
  assert.equal('history' in context,false);
  assert.deepEqual(context.messages.map(m=>m.content),['current-question']);
  const {message} = context;
  assert.equal(message.content,'current-question');
});

import { resolveAddresses } from '../client/contracts/addresses.mjs';

test('typed addresses distinguish names and do not wake quoted members',()=>{
  const people = [{id:'1',name:'Kai'},{id:'2',name:'Kai Lee'}];
  assert.deepEqual(resolveAddresses('> @Kai\n@Kai Lee，看看 `@Kai` 或 a@Kai.com',people).ids,['2']);
  assert.equal(resolveAddresses('@Kai',people.concat({id:'3',name:'Kai'})).issue,'ambiguous');
  const chinese = [{name:'小王',id:'w'}];
  assert.deepEqual(resolveAddresses('请@小王 核对',chinese).ids,['w']);
  assert.equal(resolveAddresses('@小王子 核对',chinese).issue,'unknown');
  assert.equal(resolveAddresses('@Kaito',people).issue,'unknown');
});

test('group policies, topics, delegation and bounded stops are independent',async t=>{
  const workspaceRoot=await mkdtemp(join(tmpdir(),'topics-'));
  const store=createStore({workspaceRoot});t.after(async()=>{store.close();await rm(workspaceRoot,{recursive:true,force:true});});
  const [a,b]=['agent_analyst','agent_designer'];
  const group=store.openCommunication({kind:'group',memberAgentIds:[a,b]});
  const topic=store.openCommunication({kind:'group',parentId:group.id,name:'QA'});
  const send=(key,body={})=>store.sendCommunication(key,{content:'test',clientRequestId:randomUUID(),...body});
  const root=send(topic.id,{mentionAgentIds:[a]});
  const item=store.claimCommunication(topic.id);
  assert.equal(item.agentId,a);
  assert.equal(store.claimCommunication(topic.id),null);
  store.completeCommunication(topic.id,item.id,'work',[b],'delegate');
  const next=store.claimCommunication(topic.id);
  assert.equal(next.agentId,b);
  store.completeCommunication(topic.id,next.id,'done',[a],'report');
  const returned=store.claimCommunication(topic.id);
  assert.equal(returned.agentId,a);
  const report=store.getCommunication(topic.id).messages.at(-1);
  assert.equal(returned.messageId,report.id);
  store.completeCommunication(topic.id,returned.id,'summary',[],'reply');
  assert.equal(store.claimCommunication(topic.id),null);
  assert.equal(report.rootMessageId,root.id);assert.equal(report.recipientId,a);
  assert.equal(store.getCommunication(group.id).messages.length,0);
  assert.throws(()=>store.updateCommunication(group.id,{replyMode:'mentions'}));
  assert.throws(()=>send(group.id,{audienceRevision:'outdated'}),/变化/);
  const other=send(group.id);
  assert.deepEqual(store.getCommunication(group.id).deliveries.map(d=>d.agentId).sort(),[a,b].sort());
  const one=store.claimCommunication(group.id);
  assert.deepEqual(store.stopDiscussion(group.id,other.id).traces,[one.id+'_1']);
  assert.throws(()=>store.completeCommunication(group.id,one.id,'too late',[b]));
  assert.equal(store.claimCommunication(group.id),null);
  assert.throws(()=>store.stopDiscussion(group.id,root.id));
  send(group.id,{mentionAgentIds:[b]});assert.equal(store.claimCommunication(group.id).agentId,b);
  const input={title:'QA',objective:'work',managerAgentId:'system_project_manager',memberAgentIds:[a,'system_project_manager'],
    sourceChat:{conversationId:topic.id,messageId:root.id}};
  const task=store.createTask(input);
  assert.deepEqual(task.sourceChat,input.sourceChat);
  assert.throws(()=>store.createTask(input),/关联/);
  assert.throws(()=>store.createTask({...input,sourceChat:{...input.sourceChat,conversationId:group.id}}),/来源/);
  const run=store.createRun(task.id);
  assert.equal(store.getCommunication(topic.id).conversation.linkedTasks[0].runId,run.id);
  store.addMessage({runId:run.id, traceId:'trace_report', sender:{type:'agent',id:run.manager.id,name:run.manager.name},
    kind:'manager_decision',content:'验收报告正文'});
  store.requestHumanAcceptance(run.id,{traceId:'trace_report',summary:'决策理由'});
  assert.equal(store.getCommunication(topic.id).conversation.linkedTasks[0].summary,'验收报告正文');
  assert.equal(store.getCommunication(group.id).conversation.linkedTasks.length,0);
  assert.equal(store.claimCommunication(topic.id),null);
});

test('conversation previews resolve mention tags before truncation without changing message content', t => {
  const store=createStore(); t.after(()=>store.close());
  const chat=store.openCommunication({kind:'group',memberAgentIds:['agent_analyst','agent_designer']});
  const [a,b]=chat.members;
  const content='<mention:'+a.id+'/> 和 <mention:'+b.id+'/> '+ '核对'.repeat(60);
  store.sendCommunication(chat.id,{content,mentionAgentIds:[a.id,b.id],clientRequestId:randomUUID()});
  const expected=('@'+a.name+' 和 @'+b.name+' '+'核对'.repeat(60)).slice(0,100);
  assert.equal(store.listCommunications().find(row=>row.id===chat.id).preview,expected);
  assert.equal(store.getCommunication(chat.id).messages.at(-1).content,content);
  const delivery=store.claimCommunication(chat.id);
  const peer=delivery.agentId===a.id?b:a;
  store.completeCommunication(chat.id,delivery.id,'<mention:'+peer.id+'/> 请查看 @原文',[peer.id]);
  assert.equal(store.getCommunication(chat.id).conversation.preview,'@'+peer.name+' 请查看 @原文');
  store.updateCommunication(chat.id,{memberAgentIds:[delivery.agentId]});
  assert.equal(store.getCommunication(chat.id).conversation.preview,'@… 请查看 @原文');
});

test('group mentions continue beyond twelve deliveries but cannot reactivate a stopped peer',t=>{
  const store=createStore();t.after(()=>store.close());
  const [a,b]=['agent_analyst','agent_designer'];
  const {id}=store.openCommunication({kind:'group',memberAgentIds:[a,b]});
  store.sendCommunication(id,{content:'test',clientRequestId:randomUUID(),mentionAgentIds:[a]});
  for(let i=0;i<16;i++) {
    const item=store.claimCommunication(id);
    assert.equal(item?.agentId,i%2===0?a:b);
    store.completeCommunication(id,item.id,'more',[item.agentId===a?b:a],'ask');
  }
  const last=store.claimCommunication(id);
  assert.equal(last?.agentId,a);
  store.completeCommunication(id,last.id,'已收到结果，不再点名',[],'reply');
  assert.equal(store.claimCommunication(id),null);
  store.sendCommunication(id,{content:'test',clientRequestId:randomUUID()});
  const left=store.claimCommunication(id),right=store.claimCommunication(id);
  store.stopCommunicationExecution(id,left.id+'_1');
  store.completeCommunication(id,right.id,'more',[left.agentId],'ask');
  assert.equal(store.claimCommunication(id),null);
});

test('implicit group addresses and exact answers return only to the requester', t => {
  const store=createStore(); t.after(()=>store.close());
  const [a,b]=['agent_analyst','agent_designer'];
  const chat=store.openCommunication({kind:'group',memberAgentIds:[a,b]});
  const name=chat.members.find(m=>m.id===a).name;
  const input={content:'请@'+name+' 核对',clientRequestId:randomUUID()};
  const first=store.sendCommunication(chat.id,input);
  assert.deepEqual(first.mentionAgentIds,[a]);
  assert.equal(store.sendCommunication(chat.id,input).id,first.id);
  assert.throws(()=>store.sendCommunication(chat.id,{content:'@'+name+'子 核对',clientRequestId:randomUUID()}),/点名/);
  const claim=()=>store.claimCommunication(chat.id);
  const requester=claim(); assert.equal(claim(),null);
  store.completeCommunication(chat.id,requester.id,'question',[b],'ask');
  const worker=claim();
  assert.throws(()=>store.completeCommunication(chat.id,worker.id,'wrong',[],'report'),/关联/);
  store.completeCommunication(chat.id,worker.id,'result',[a],'answer');
  store.completeCommunication(chat.id,worker.id,'duplicate',[],'answer');
  const back=claim(); assert.equal(back.agentId,a);
  assert.equal(back.rootMessageId,first.id);
  assert.equal(store.communicationContext(chat.id,back.id).message.action,'answer');
  const context=store.communicationContext(chat.id,back.id);
  assert.equal(context.originalRequest,undefined);
  assert.ok(!context.messages.some(m=>m.content==='question'));
  store.completeCommunication(chat.id,back.id,'thanks',[],'tell');
  assert.equal(claim(),null);
});

test('group history is chronological on first contact and advances only for that employee', t=>{
  const store=createStore(); t.after(()=>store.close());
  const [a,b]=['agent_analyst','agent_designer'];
  const chat=store.openCommunication({kind:'group',memberAgentIds:[a,b]});
  send(store,chat.id,'背景需求',[a]);
  store.completeCommunication(chat.id,store.claimCommunication(chat.id).id,'需求说明');
  send(store,chat.id,'第一轮',[b]);
  const first=store.claimCommunication(chat.id);
  store.prepareCommunicationSession(chat.id,first.id,tmpdir());
  const {messages}=store.communicationContext(chat.id,first.id);
  assert.deepEqual(messages.map(m=>m.content),['背景需求','需求说明','第一轮']);
  store.confirmCommunicationInput(chat.id,first.id,messages.map(m=>m.id));
  assert.deepEqual(store.communicationContext(chat.id,first.id).messages,[]);
  store.completeCommunication(chat.id,first.id,'我的答复');
  send(store,chat.id,'第二轮',[b]);
  const next=store.claimCommunication(chat.id);
  assert.deepEqual(store.communicationContext(chat.id,next.id).messages.map(m=>m.content),['第二轮']);
});

for(const count of [10,20,21,45]) test('new group member gets the latest unseen history before the target: '+count,async t=>{
  const {communicationPrompt}=await import('../server/prompts.mjs');
  const store=createStore();t.after(()=>store.close());
  const [a,b]=['agent_analyst','agent_designer'];
  const {id}=store.openCommunication({kind:'group',memberAgentIds:[a]});
  for(let n=1;n<=count;n++) send(store,id,'记录'+n,[a]);
  store.updateCommunication(id,{memberAgentIds:[a,b]});
  send(store,id,'请核对',[b]);
  send(store,id,'未来消息',[a]);
  const pending=store.claimCommunication(id);
  assert.equal(pending.agentId,a);
  const item=store.claimCommunication(id);
  assert.equal(item.agentId,b);
  store.prepareCommunicationSession(id,item.id,tmpdir());
  const context=store.communicationContext(id,item.id);
  const {prompt}=communicationPrompt({context,agent:item.agentSnapshot,messages:context.messages,cwd:tmpdir()});
  const expected=Array.from({length:Math.min(count,20)+1},(_,i)=>Math.max(1,count-19)+i);
  assert.deepEqual(context.messages.map(m=>m.sequence),expected);
  assert.deepEqual([...prompt.matchAll(/^#(\d+)/gm)].map(m=>Number(m[1])),expected);
  assert.equal(prompt.includes('read_conversation（conversationId='+id+'，limit=20）'),count>20);
  assert.doesNotMatch(prompt,/未来消息/);
  const page=store.getCommunication(id,{limit:5});
  assert.equal(store.getCommunication(id,{limit:5,before:page.nextBefore}).messages.at(-1).sequence,count-3);
  store.confirmCommunicationInput(id,item.id,context.messages.map(m=>m.id));
  assert.equal(store.communicationContext(id,item.id).messages.length,0);
});

for(const [ask,answer] of [['ask','answer'],['delegate','report']]) test(answer+' without an explicit mention never wakes the requester', t=>{
  const store=createStore();t.after(()=>store.close());
  const [a,b]=['agent_analyst','agent_designer'];
  const {id}=store.openCommunication({kind:'group',memberAgentIds:[a,b]});
  send(store,id,'开始',[a]);
  store.completeCommunication(id,store.claimCommunication(id).id,'请核对',[b],ask);
  store.completeCommunication(id,store.claimCommunication(id).id,'已经完成',[],answer);
  assert.equal(store.claimCommunication(id),null);
  const {messages,deliveries}=store.getCommunication(id);
  assert.equal(messages[2].replyToMessageId,messages[1].id);
  assert.equal(deliveries.length,2);
});

test('a completed conversation remount shows recent messages without another page request',async t=>{
  const f=communicationReaderFixture(t);
  f.mount();
  f.take('').resolve({conversations:[]});
  f.take('/a').resolve(f.result(['1','2']));
  await f.flush();
  f.ui.unmount();
  f.mount();
  assert.match(f.query('.communication-messages').innerHTML,/message-2/);
  assert.equal(f.pending.length,0);
  f.ui.refreshLive();
  assert.ok(f.take('/a'));
  assert.ok(f.take(''));
});

import { editMentions, insertMention, mentionParts, encodeMentions, messageMentions } from '../client/contracts/addresses.mjs';
test('only selected tags address members, including names with spaces and duplicate names',()=>{
  const members=[{id:'one',name:'Kai Lee'},{id:'two',name:'Kai Lee'}];
  const text='普通 @未知 @Kai Lee @k';
  const picked=insertMention(text,[],text.lastIndexOf('@'),text.length,members[1]);
  assert.deepEqual(resolveAddresses(text,members,[]),{ids:[]});
  assert.deepEqual(resolveAddresses(picked.value,members,picked.mentions),{ids:['two']});
  const next='🙂'+picked.value;
  const tags=editMentions(picked.value,next,picked.mentions,2);
  assert.equal(tags[0].start,picked.mentions[0].start+2);
  assert.deepEqual(mentionParts(next,tags).filter(p=>p.tag),[{text:'@Kai Lee',tag:true}]);
  assert.deepEqual(editMentions(next,next.slice(0,tags[0].start),tags),[]);
  assert.deepEqual(editMentions(next,next.replace(/Lee $/,'Li '),tags),[]);
  const again=insertMention(next,tags,next.length,next.length,members[1]);
  assert.deepEqual(resolveAddresses(again.value,members,again.mentions).ids,['two']);
  assert.equal(again.mentions.length,2);
});
test('stored mentions preserve ID, duplicate names and literal text without synthesizing missing labels',()=>{
  const people=[{id:'1',name:'Docker'},{id:'2',name:'Docker'}];
  const picked=insertMention('@Docker @',[],8,9,people[1]);
  const wire=encodeMentions(picked.value,picked.mentions);
  assert.equal(wire,'@Docker <mention:2/> ');
  assert.deepEqual(messageMentions(wire,people),[people[1]]);
  assert.deepEqual(messageMentions('@Docker 请核对 <mention:unknown/>',people),[]);
});

test('a queued employee mention sees later human corrections without consuming a human delivery',async t=>{
  const store=createStore();t.after(()=>store.close());
  const [a,b]=['agent_analyst','agent_designer'];
  const chat=store.openCommunication({kind:'group',memberAgentIds:[a,b]});
  const send=(content,id)=>store.sendCommunication(chat.id,{content,mentionAgentIds:[id],clientRequestId:randomUUID()});
  send('讨论方案',a);
  store.completeCommunication(chat.id,store.claimCommunication(chat.id).id,'<mention:'+b+'/> 继续讨论',[b]);
  const stop=send('停止讨论，不再点名',b);
  const work=store.claimCommunication(chat.id);
  const ctx=store.communicationContext(chat.id,work.id);
  assert.equal(ctx.message.sender.id,a);
  assert.equal(ctx.laterHuman[0].content,stop.content);
  const {communicationPrompt}=await import('../server/prompts.mjs');
  const {prompt}=communicationPrompt({context:ctx,agent:work.agentSnapshot,messages:ctx.messages,cwd:'/work'});
  assert.match(prompt,/【未读会话历史】[^]*#3 人类\n停止讨论，不再点名[^]*【本轮请求】[^]*继续讨论/);
  assert.doesNotMatch(prompt,/【点名后的人类消息】/);
  store.completeCommunication(chat.id,work.id,'已停止');
  const next=store.claimCommunication(chat.id);
  assert.equal(next.messageId,stop.id);
  assert.equal(store.communicationContext(chat.id,next.id).laterHuman,undefined);
});

test('repeated host log lines survive Markdown alongside code and reference links', async () => {
  const {marked} = await import('marked');
  const lines = ['调度目标10.0.0.1:8000','任务运行中','任务运行失败'].map(line => '[10.0.0.1:8000]: '+line);
  const content = [...lines,'[日志][link]','[link]: https://example.org','```\n[server:80]: raw\n```'].join('\n\n');
  const body = String(formatCommunicationContent(content,{parse:marked.parse,sanitize:value=>value}));
  for (const line of lines) assert.ok(body.includes(line));
  assert.match(body, /href="https:\/\/example.org"/);
  assert.ok(body.includes('<code>[server:80]: raw'));
});

test('composer accepts image drops without intercepting dragged text', () => {
  const listeners={},received=[];
  const input={addEventListener:(type,fn)=>{listeners[type]=fn;}};
  bindImagePaste(input,files=>received.push(...files));
  const image=new File(['png'],'a.PNG',{type:'image/png'});
  const drop={dataTransfer:{types:['Files'],files:[image,new File(['text'],'a.txt')]},preventDefault(){this.prevented=true;}};
  listeners.dragover(drop);
  assert.equal(drop.dataTransfer.dropEffect,'copy');
  drop.prevented=false;
  listeners.drop(drop);
  assert.equal(drop.prevented,true);
  assert.deepEqual(received,[image]);
  listeners.drop({dataTransfer:{files:[],items:[]},preventDefault(){assert.fail('text must keep its default behavior');}});
  input.disabled=true;
  listeners.drop(drop);
  assert.deepEqual(received,[image]);
});

test('chat starts uploading on selection and shares the request with immediate send',async t=>{
  const f=communicationReaderFixture(t);
  f.mount(); f.take('').resolve({conversations:[]});f.take('/a').resolve(f.result([]));await f.flush();
  const picker=f.query('[data-chat-image-file]');
  picker.files=[new File(['data'],'one.png',{type:'image/png'})];
  picker.onchange({currentTarget:picker});
  const upload=f.take('/a/attachments?name=one.png');
  const sending=f.query('form').onsubmit({preventDefault(){}});
  assert.equal(f.pending.length,0);
  upload.resolve({attachment:{id:'image-id'}});await f.flush();
  const post=f.take('/a/messages');
  assert.deepEqual(JSON.parse(post.options.body).attachmentIds,['image-id']);
  assert.equal(f.pending.length,0);
  post.reject(Error('recoverable'));
  await sending;
  assert.match(f.query('.communication-messages').innerHTML,/data-recover-chat-message/);
});

test('chat retries a failed image preupload on send without losing the draft',async t=>{
  const f=communicationReaderFixture(t);
  f.mount();f.take('').resolve({conversations:[]});f.take('/a').resolve(f.result([]));await f.flush();
  const picker=f.query('[data-chat-image-file]');
  picker.files=[new File(['image'],'retry.png',{type:'image/png'})];
  picker.onchange({currentTarget:picker});
  f.take('/a/attachments?name=retry.png').reject(Error('offline'));await f.flush();
  assert.match(f.query('[data-chat-attachments]').innerHTML,/loading="eager"/);
  assert.equal(f.pending.length,0);
  const sending=f.query('form').onsubmit({preventDefault(){}});
  assert.match(f.query('.communication-messages').innerHTML,/loading="eager"/);
  f.take('/a/attachments?name=retry.png').resolve({attachment:{id:'retried'}});await f.flush();
  const post=f.take('/a/messages');
  assert.deepEqual(JSON.parse(post.options.body).attachmentIds,['retried']);
  post.reject(Error('offline'));await sending;
  assert.equal(f.pending.length,0);
});
