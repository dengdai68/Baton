// Isolated desktop editing regression. No model calls or operator data changes.
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createFixtureStore } from '../tests/fixture-store.mjs';
import { createAuth } from '../server/auth.mjs';
import { storageDatabasePath, writeStorageLocation } from '../server/storage-layout.mjs';

const root = await mkdtemp(join(tmpdir(), 'baton-composer-caret-'));
const home = join(root, 'home'), data = join(home, '.baton'), workspace = join(root, 'work');
await mkdir(home, { recursive: true });
await mkdir(join(workspace, "records"), { recursive: true });
const password = randomBytes(20).toString('hex');
const auth = createAuth({ databasePath: join(data, 'auth.sqlite') });
await auth.setAdministrator('caret-qa', password); auth.close();
const store = createFixtureStore({ databasePath: storageDatabasePath(data), configurationDirectory: data, workspaceRoot: workspace });

const agents = store.listAgents().filter(row => row.status === 'active');
const memberAgentIds = Array.from({length: 14}, (_, i) => store.createAgent({name: '成员' + (i + 1)}).id);
const task = store.createTask({title:'长名单', objective:'检查键盘选择', managerAgentId:memberAgentIds[0], memberAgentIds});
const privateChat = store.openCommunication({ kind: 'agent', targetId: agents[0].id });
const group = store.openCommunication({ kind: 'group', name: '光标回归夹具', memberAgentIds });
store.sendCommunication(group.id,{content:'隔离点名',mentionAgentIds:[memberAgentIds[0]],clientRequestId:'mention-fixture'});
const source = store.claimCommunication(group.id);
store.completeCommunication(group.id,source.id,'<mention:'+memberAgentIds[1]+'/> 请核对示例',[memberAgentIds[1]],'ask');
const recipient = store.claimCommunication(group.id);
store.completeCommunication(group.id,recipient.id,'@成员2 收到',[],'answer');
const run = store.createRun(task.id); store.pauseRun(run.id); store.close();
await writeStorageLocation(data, { version: 1, workspaceRoot: workspace, previousRuntimeRoots: [] });
const bundle = process.env.BATON_COMPOSER_APP;
const app = await electron.launch({ ...(bundle ? { executablePath: join(resolve(bundle), 'Contents/MacOS/Baton') } : {}), args: bundle ? [] : ['apps/electron/main.mjs'], env: { ...process.env, HOME: home, BATON_DESKTOP_DATA_ROOT: data, BATON_LOG_DIR: join(root, 'logs') }, timeout: 60000 });
const evidence = { root, packaged: Boolean(bundle), cases: [], pageErrors: [] };
try {
  const page = await app.firstWindow(); page.on('pageerror', error => evidence.pageErrors.push(error.message));
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:/);
  const origin = new URL(page.url()).origin;
  await page.goto(origin + '/login'); await page.locator('#username').fill('caret-qa'); await page.locator('#password').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click(); await page.waitForFunction(() => document.querySelector('#account-name')?.textContent === 'caret-qa');
  const receiveRecord = async () => {
    const message = await page.evaluate(async runId => {
      const response = await fetch(`/api/runs/${runId}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '隔离夹具：编辑长草稿时收到新记录，任务保持暂停。' }) });
      if (!response.ok) throw new Error(`Fixture message HTTP ${response.status}`);
      return (await response.json()).message;
    }, run.id);
    await page.locator(`[data-collaboration-record="${message.id}"]`).waitFor();
  };
  for (const [theme, width] of [['minimal', 1280], ['warm', 760]]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 850), width);
    for (const [name, path, selector] of [['private', `/communication/${privateChat.id}`, '#communication-input'], ['group', `/communication/${group.id}`, '#communication-input'], ['task', `/runs/${run.id}`, '#instruction-text']]) {
      await page.goto(origin + path); const input = page.locator(selector); await input.waitFor(); await page.waitForLoadState('networkidle');
      await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
      if (name === 'group') {
        const tags = page.locator('.communication-message .member-mention');
        await tags.first().waitFor({timeout:5000});
        assert.deepEqual(await tags.allTextContents(),['@成员2']);
      }
      // Capture submit without sending a real message or waking a Provider.
      await input.evaluate(el => { document.body.dataset.submits = '0'; document.addEventListener('submit', event => { if (!event.target.querySelector('#' + el.id)) return; event.preventDefault(); event.stopImmediatePropagation(); document.body.dataset.submits = String(Number(document.body.dataset.submits) + 1); }, true); });
      const draft = Array.from({ length: 25 }, (_, i) => `第${i + 1}行：换行后应看到光标。`).join('\n');
      const metrics = () => input.evaluate(el => ({ top: el.scrollTop, max: el.scrollHeight - el.clientHeight, line: parseFloat(getComputedStyle(el).lineHeight), height: el.clientHeight, padding: parseFloat(getComputedStyle(el).paddingTop), selection: el.selectionEnd, length: el.value.length }));
      for (const key of ['Shift+Enter', 'Meta+Enter', 'Alt+Enter', 'Control+Enter']) {
        await input.fill(draft); await input.press('Meta+ArrowDown');
        for (let i = 0; i < 8; i++) await input.press(key);
        assert.equal(await input.inputValue(), draft + '\n'.repeat(8));
        const m = await metrics(); assert.ok(m.top > 0 && m.max - m.top <= m.padding + m.line / 2 + 2, `${name} ${key}: end caret hidden ${JSON.stringify(m)}`);
      }
      // A middle edit must follow that caret, not force the end of the draft.
      const short = Array.from({ length: 40 }, (_, i) => `行${i}`).join('\n');
      for (const key of ['Shift+Enter', 'Meta+Enter', 'Alt+Enter', 'Control+Enter']) {
        await input.fill(short); await input.press('Meta+ArrowUp');
        for (let i = 0; i < 5; i++) await input.press('ArrowDown');
        for (let i = 0; i < 5; i++) await input.press(key);
        const m = await metrics(), row = (await input.inputValue()).slice(0, m.selection).split('\n').length - 1;
        assert.ok(row * m.line + m.padding - m.top >= -2 && (row + 1) * m.line + m.padding - m.top <= m.height + 4, `${name} ${key}: middle caret hidden ${JSON.stringify(m)}`);
        assert.ok(m.top < m.max / 2, 'middle editing must not jump to bottom');
      }
      // Soft wraps and replacement selection use the actual narrow/wide editor.
      await input.fill('长文本自动折行。'.repeat(300)); await input.press('Meta+ArrowDown'); await input.press('Shift+Enter');
      let m = await metrics(); assert.ok(m.max - m.top <= m.padding + m.line / 2 + 2);
      await input.fill(draft); await input.press('Meta+ArrowDown'); await input.press('Shift+Enter'); await input.press('Meta+z'); assert.equal(await input.inputValue(), draft, 'native newline undo');
      await input.fill('第一行\n被替换内容\n最后一行'); await input.evaluate(el => el.setSelectionRange(4, 9)); await input.press('Shift+Enter'); assert.equal(await input.inputValue(), '第一行\n\n\n最后一行');
      await input.fill('中文输入中'); await input.evaluate(el => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true })); });
      assert.equal(await input.evaluate(() => document.body.dataset.submits), '0', 'IME Enter must not send');
      if (name !== 'private') {
        const popup = page.locator('.floating-list:popover-open').last();
        await input.fill('@');
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await popup.waitFor();
        await input.pressSequentially('成');
        await popup.waitFor({state:'hidden',timeout:1500});
        await input.press('Backspace');
        await input.press('ArrowLeft');
        await input.press('ArrowRight');
        await input.click();
        assert.equal(await popup.count(),0);
        await input.press('End');
        await input.pressSequentially('不存在的员工');
        await popup.waitFor({state:'hidden',timeout:1500});
        assert.equal(await input.inputValue(),'@不存在的员工');
        await input.fill('');
        await page.locator('.communication-composer-actions :is([data-chat-mention],[data-task-mention])').click();
        await popup.waitFor({timeout:1500});
        const options = popup.locator('button[aria-selected]');
        const count = await options.count();
        assert.ok(count >= 14);
        const checkSelected = async index => {
          const row = await options.nth(index).evaluate(button => {
            const list = button.parentElement, box = button.getBoundingClientRect();
            const top = list.getBoundingClientRect().top + list.clientTop;
            return {selected:button.getAttribute('aria-selected'), top:box.top - top, bottom:box.bottom - top, height:list.clientHeight, scroll:list.scrollTop};
          });
          assert.equal(row.selected, 'true');
          assert.ok(row.top >= -1 && row.bottom <= row.height + 1, JSON.stringify({name,width,index,...row}));
        };
        await checkSelected(0);
        await input.press('ArrowUp');
        await checkSelected(count - 1);
        await input.press('ArrowDown');
        await checkSelected(0);
        for (let i = 1; i < count; i++) {
          await input.press('ArrowDown');
          await checkSelected(i);
        }
        if (name === 'task') {
          await receiveRecord();
          await checkSelected(count - 1);
        }
        const last = await options.last().locator('.mention-name').textContent();
        await input.press('Enter');
        assert.equal((await input.inputValue()).trim(), '@' + last);
        const tag = input.locator('..').locator('.mention-layer span');
        assert.equal(await tag.textContent(), '@'+last);
        const chipBox=await input.locator('..').boundingBox();
        await page.screenshot({clip:chipBox,path:join(root,`tag-${name}-${theme}.png`)});
        assert.notEqual(await tag.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
        await input.press('Backspace');
        assert.equal(await input.inputValue(),'');
        assert.equal(await tag.count(),0);
        assert.equal(await input.evaluate(el => document.activeElement === el), true);
        await input.fill('@');
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await checkSelected(0);
        for (let i = count - 1; i >= 0; i--) {
          await input.press('ArrowUp');
          await checkSelected(i);
        }
        const firstName = await options.first().locator('.mention-name').textContent();
        await input.press('Tab');
        assert.equal((await input.inputValue()).trim(), '@' + firstName);
        await popup.waitFor({state:'hidden'});
        await input.fill('\n一二三四五六七八 ');
        await input.press('Meta+ArrowUp');
        await input.pressSequentially('@');
        const anchorEdge = () => popup.evaluate(el => { const r = el.getBoundingClientRect(); return {x:r.x, y:el.dataset.placement === 'top' ? r.bottom : r.top}; });
        const first = await anchorEdge();
        await input.press('Meta+ArrowDown');
        await popup.waitFor({state:'hidden',timeout:1500});
        await input.pressSequentially('@');
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const second = await anchorEdge();
        assert.ok(second.x > first.x + 30 && second.y > first.y, JSON.stringify({name,width,first,second}));
        // A mid-draft selection replaces only the mention before the caret.
        await input.fill('长句自动折行。'.repeat(60) + ' \n保留后文');
        await input.evaluate(el => {
          const caret = el.value.indexOf('\n');
          el.setSelectionRange(caret,caret);
          el.scrollTop = el.scrollHeight;
        });
        await input.pressSequentially('@');
        const bounds = await popup.boundingBox();
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= await page.evaluate(() => innerWidth));
        await input.press('Enter');
        assert.match(await input.inputValue(), /@.+ \n保留后文$/);
      }
      if (name !== 'private') { await input.fill('@'); await input.press('Enter'); assert.match(await input.inputValue(), /^@.+ /); assert.equal(await input.evaluate(() => document.body.dataset.submits), '0', '@ selection must not send'); }
      await input.fill('只验证发送快捷键，不发送到模型'); await input.press('Enter'); assert.equal(await input.evaluate(() => document.body.dataset.submits), '1');
      await input.fill(draft); await input.press('Meta+ArrowDown'); await input.press('Shift+Enter');
      if (name === 'task') {
        const before = await metrics();
        await receiveRecord();
        const after = await metrics(); assert.equal(after.selection, before.selection); assert.ok(Math.abs(after.top - before.top) <= 2, 'incoming collaboration must preserve the draft viewport');
        assert.equal(await input.evaluate(el => document.activeElement === el), true, 'incoming collaboration must preserve typing focus');
      }
      const clip = await input.boundingBox();
      assert.ok(clip);
      await page.screenshot({clip,path:join(root,`${name}-${theme}.png`)});
      evidence.cases.push({ name, theme, width, caret: await metrics() });
    }
  }
  // Exercise the real paused-task submission separately from the keyboard fixture.
  await page.goto(origin + '/runs/' + run.id, {waitUntil:'networkidle'});
  const input=page.locator('#instruction-text');
  await input.fill('@');
  await page.locator('[data-mention-id="'+memberAgentIds[1]+'"]').click();
  await input.press('End');
  await input.pressSequentially('@unknown');
  const sent=page.waitForResponse(r=>r.url().endsWith('/messages') && r.request().method()==='POST',{timeout:6000});
  await input.press('Enter');
  const result=await sent;
  assert.equal(result.request().postDataJSON().recipientAgentId,memberAgentIds[1]);
  const {message}=await result.json();
  assert.equal(message.content,'<mention:'+memberAgentIds[1]+'/> @unknown');
  const id=message.id;
  const label=page.locator('[data-collaboration-record="'+id+'"] .member-mention');
  await label.waitFor({timeout:5000});
  assert.equal(await label.textContent(),'@成员2');
  // Capture the group request before delivery. Pasted text must never add a second recipient.
  await page.goto(origin + '/communication/' + group.id, {waitUntil:'networkidle'});
  const groupInput=page.locator('#communication-input');
  const endpoint=origin+'/api/communications/'+group.id+'/messages';
  await page.route(endpoint,route=>route.request().method()==='POST'
    ? route.fulfill({status:503,json:{error:'fixture'}}) : route.continue());
  await groupInput.fill('@');
  await page.locator('[data-chat-mention="'+memberAgentIds[2]+'"]').click();
  await groupInput.press('End');
  await groupInput.pressSequentially(' @unknown @成员2 ');
  const posted=page.waitForRequest(r=>r.url()===endpoint && r.method()==='POST',{timeout:6000});
  await page.locator('.communication-composer [type=submit]').click();
  const payload = (await posted).postDataJSON();
  assert.deepEqual(payload.mentionAgentIds,[memberAgentIds[2]]);
  assert.equal(payload.content.trim(),'<mention:'+memberAgentIds[2]+'/>  @unknown @成员2');
  await page.locator('[data-recover-chat-message]').click({timeout:5000});
  assert.equal(await groupInput.locator('..').locator('.mention-layer span').textContent(),'@成员3');
  assert.deepEqual(evidence.pageErrors, []); evidence.status = 'passed'; console.log(JSON.stringify(evidence));
} catch (error) { evidence.error = error.message; throw error; }
finally { await writeFile(join(root, 'evidence.json'), JSON.stringify(evidence, null, 2)); await app.close(); }
