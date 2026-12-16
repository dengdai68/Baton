// Real-model acceptance for the communication runtime handover.
// A private chat starts on Claude, the employee switches to Codex, and the next
// reply must open with the handover block, use the Baton CLI console, and summarize
// before answering.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createStore } from '../server/store.mjs';
import { createCommunicationService } from '../server/communication.mjs';
import { createRunFiles } from '../server/run-files.mjs';
import { queryHistory } from '../server/history/bridge.mjs';

if (process.env.BATON_HANDOVER_REAL !== '1') throw new Error('Requires BATON_HANDOVER_REAL=1; never substitutes a fixture for real models');

const root = await mkdtemp(join(tmpdir(), 'baton-handover-chat-'));
console.log('EVIDENCE ' + root);
const databasePath = join(root, 'state.sqlite');
const records = join(root, 'records'), communications = join(root, 'communications'), workspace = join(root, 'work');
await mkdir(workspace, { recursive: true });

const claude = execFileSync('/usr/bin/which', ['claude'], { encoding: 'utf8' }).trim();
const codex = execFileSync('/usr/bin/which', ['codex'], { encoding: 'utf8' }).trim();

const store = createStore({ databasePath, workspaceRoot: workspace });
const profiles = Object.fromEntries(store.listRuntimeProfiles().map(p => [p.provider, p.id]));
const employee = store.createAgent({
  name: '沟通交接验证',
  systemPrompt: '你在与用户私聊。需要回顾之前的对话进度时使用本轮交接中给出的 Baton CLI 命令。如实回答。',
  runtime: { profileId: profiles['claude-code'] },
});
const chat = store.openCommunication({ kind: 'agent', targetId: employee.id });
const files = createRunFiles({ root: records, communicationsRoot: communications, resolveCommunicationWorkspace: key => store.getCommunicationWorkspace(key) });
const service = createCommunicationService(store, { root: communications, files });

// Turn 1 on Claude: the user asks the employee to remember a code.
store.updateAgent(employee.id, { runtime: { provider: 'claude-code', executable: claude } });
store.sendCommunication(chat.id, { content: '记住这个校验码：BLUE-7391。回复"已记住"即可。', mentionAgentIds: [], clientRequestId: randomUUID() });
console.log('--- chat turn 1 (claude) ---');
await service.kick(chat.id);
let convo = store.getCommunication(chat.id);
console.log('messages', convo.messages.map(m => [m.sender.type, m.content.slice(0, 60)]));
assert.ok(convo.messages.some(m => m.sender.type === 'agent'), 'claude replied');

// Switch to Codex; the next reply must follow the new runtime with a handover.
store.updateAgent(employee.id, { runtime: { provider: 'codex', executable: codex } });
store.sendCommunication(chat.id, { content: '我刚才让你记住的校验码是什么？先回顾再回答。', mentionAgentIds: [], clientRequestId: randomUUID() });
console.log('--- chat turn 2 (codex) ---');
await service.kick(chat.id);
convo = store.getCommunication(chat.id);
const replies = convo.messages.filter(m => m.sender.type === 'agent');
console.log('replies', replies.map(m => m.content.slice(0, 120)));
const codexReply = replies.at(-1);
assert.ok(codexReply, 'codex replied');

// The codex reply must show it reviewed the console and recalled the code.
const consolePage = await queryHistory(store, employee.id, 'read_console', { conversationId: chat.id, from: 'start', limit: 100 }, files);
const readConsoleCalled = consolePage.items.some(i => (i.kind === 'tool' || i.type === 'tool') && JSON.stringify(i).includes('baton communications console'));
console.log('CLI console called in chat:', readConsoleCalled);
assert.ok(readConsoleCalled, 'the codex chat turn actually used the Baton CLI console');
assert.match(codexReply.content, /BLUE-7391/, 'the codex reply recalled the code from the console review');

console.log('\nREAL CHAT HANDOVER ACCEPTANCE PASSED');
store.close();
