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
