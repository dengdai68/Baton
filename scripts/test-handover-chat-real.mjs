// Isolated real Claude Code → Codex acceptance. Do not substitute a provider fixture.
import assert from 'node:assert/strict';
import { rm, mkdtemp, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createStore } from '../server/store.mjs';
import { createCommunicationService } from '../server/communication.mjs';
import { createRunFiles } from '../server/run-files.mjs';
import { runRuntime } from '../server/runtime/local-cli.mjs';

if (process.env.BATON_HANDOVER_REAL !== '1') throw new Error('Requires BATON_HANDOVER_REAL=1; never substitutes a fixture for real models');

const root = await mkdtemp(join(tmpdir(), 'baton-handover-chat-'));
let store;
try {
  const databasePath = join(root, 'state.sqlite');
  const records = join(root, 'records'), communications = join(root, 'communications'), workspace = join(root, 'work');
  await mkdir(workspace, { recursive: true });

  const claude = execFileSync('/usr/bin/which', ['claude'], { encoding: 'utf8' }).trim();
  const codex = execFileSync('/usr/bin/which', ['codex'], { encoding: 'utf8' }).trim();

  store = createStore({ databasePath, workspaceRoot: workspace });
  const profiles = Object.fromEntries(store.listRuntimeProfiles().map(p => [p.provider, p.id]));
  const employee = store.createAgent({
    name: '沟通交接验证',
    systemPrompt: '你在与用户私聊。根据本轮提供的历史直接作答。如实回答。',
    runtime: { profileId: profiles['claude-code'] },
  });
  const chat = store.openCommunication({ kind: 'agent', targetId: employee.id });
  const files = createRunFiles({ root: records, communicationsRoot: communications, resolveCommunicationWorkspace: key => store.getCommunicationWorkspace(key) });
  const code = randomUUID().slice(0, 10), second = randomUUID().slice(0,10);
  const service = createCommunicationService(store, { root: communications, files, invoke: input => {
    if (input.runtime.provider === 'codex') {
      assert.equal(input.session.resume, false);
      assert.ok(input.prompt.includes(code));
      assert.doesNotMatch(input.prompt, /baton communications console/);
    }
    return runRuntime(input);
  } });

  // Turn 1 on Claude: the user asks the employee to remember a code.
  store.updateAgent(employee.id, { runtime: { provider: 'claude-code', executable: claude } });
  store.sendCommunication(chat.id, { content: `记住这个校验码：${code}。仅在当前工作目录创建 handover.txt，内容为 first，校验码不要写入文件，回复"已记住"即可。`, mentionAgentIds: [], clientRequestId: randomUUID() });
  console.log('--- chat turn 1 (claude) ---');
  await service.kick(chat.id);
  let convo = store.getCommunication(chat.id);
  assert.ok(convo.messages.some(m => m.sender.type === 'agent'), 'claude replied');

  // Switch to Codex; the next reply must follow the new runtime with a handover.
  store.updateAgent(employee.id, { runtime: { provider: 'codex', executable: codex } });
  store.sendCommunication(chat.id, { content: `我刚才让你记住的校验码是什么？直接回答。记住第二个校验码 ${second}，在同一个文件末尾另起一行追加 second，不写校验码。`, mentionAgentIds: [], clientRequestId: randomUUID() });
  console.log('--- chat turn 2 (codex) ---');
  await service.kick(chat.id);
  convo = store.getCommunication(chat.id);
  const replies = convo.messages.filter(m => m.sender.type === 'agent');
  const codexReply = replies.at(-1);
  assert.ok(codexReply, 'codex replied');

  assert.equal(replies.length, 2);
  assert.ok(codexReply.content.includes(code), 'Codex recalled the previous code');
  const file = join(store.getCommunicationWorkspace(chat.id),'handover.txt');
  assert.equal((await readFile(file,'utf8')).trim(),'first\nsecond');
  store.updateAgent(employee.id, { runtime: { provider: 'claude-code', executable: claude } });
  store.sendCommunication(chat.id,{content:'按顺序复述两个校验码，继续在同一个文件末尾另起一行追加 third，不写校验码。',clientRequestId:randomUUID()});
  await service.kick(chat.id);
  const last = store.getCommunication(chat.id).messages.at(-1);
  assert.equal(last.sender.type,'agent');
  assert.ok(last.content.includes(code) && last.content.includes(second));
  assert.equal((await readFile(file,'utf8')).trim(),'first\nsecond\nthird');
  console.log('REAL CHAT HANDOVER ACCEPTANCE PASSED');
} finally {
  store?.close();
  await rm(root, {recursive:true,force:true});
}
