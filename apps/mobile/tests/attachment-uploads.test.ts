import assert from 'node:assert/strict';
import test from 'node:test';
import { uploadAttachmentIds } from '../src/api/attachments.ts';
import type { LocalAttachment } from '../src/lib/attachments.ts';

test('only submit server IDs and reuse completed uploads after an interrupted message', async t => {
  const files: LocalAttachment[] = ['a', 'b'].map(name => ({ key: name, name, uri: 'file:///' + name }));
  const uploaded: string[] = [];
  const client = {
    // Interrupt the second upload once, then return normal server records.
    async upload<T>(path: string, uri: string, query?: { name?: string }): Promise<T> {
      assert.equal(path, '/attachments');
      assert.equal(uri, 'file:///' + query?.name);
      uploaded.push(uri);
      if (uploaded.length === 2) throw new Error('fixture offline');
      return { attachment: { id: 'server-' + query?.name, name: query?.name } } as T;
    }
  };
  await assert.rejects(uploadAttachmentIds(client, '/attachments', files), /fixture offline/);
  assert.equal(files[0].uploaded?.id, 'server-a');
  assert.equal(files[1].uploaded, undefined);
  assert.deepEqual(await uploadAttachmentIds(client, '/attachments', files), ['server-a', 'server-b']);
  assert.deepEqual(await uploadAttachmentIds(client, '/attachments', []), []);
  assert.deepEqual(uploaded, ['file:///a', 'file:///b', 'file:///b']);
  t.diagnostic('first ID retained after interruption; retry uploaded only b; attachment-free message yielded []');
});

test('task draft preserves existing file IDs and uploads only newly picked inputs in order', async () => {
  const files: LocalAttachment[] = [
    { key:'saved', uri:'', name:'旧图.png', uploaded:{id:'saved', name:'旧图.png'} },
    { key:'new', uri:'file:///new', name:'资料.pdf' },
  ];
  const client = {
    async upload<T>(path: string, uri: string, query?: { name?: string }): Promise<T> {
      assert.equal(path, '/api/tasks/attachments');
      assert.equal(uri, 'file:///new');
      assert.equal(query?.name, '资料.pdf');
      return { attachment: {id:'added', name:query.name} } as T;
    }
  };
  assert.deepEqual(await uploadAttachmentIds(client, '/api/tasks/attachments', files), ['saved','added']);
  assert.deepEqual(await uploadAttachmentIds(client, '/api/tasks/attachments', files.slice(1)), ['added']);
});

test('mobile Markdown keeps every host log line in the message', async () => {
  const { lexer, Tokenizer } = await import('marked');
  const { messageTokenizer } = await import('../../../client/contracts/addresses.mjs');
  const lines = ['[10.0.0.1:8000]: 运行中', '[10.0.0.1:8000]: 失败'];
  const tokens = lexer(lines.join('\n\n'), { tokenizer: messageTokenizer(Tokenizer) });
  assert.deepEqual(tokens.filter(t => t.type === 'paragraph').map(t => t.raw), lines);
});
