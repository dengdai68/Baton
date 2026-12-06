import type { ApiClient } from './client';
import type { LocalAttachment } from '@/lib/attachments';

/** Upload once per file, retaining successful IDs if a later upload or the message fails. */
export async function uploadAttachmentIds(client: Pick<ApiClient, 'upload'>, path: string, files: LocalAttachment[]): Promise<string[]> {
  const ids: string[] = [];
  for (const item of files) {
    item.uploaded ??= (await client.upload<{ attachment: NonNullable<LocalAttachment['uploaded']> }>(path, item.uri, { name: item.name })).attachment;
    ids.push(item.uploaded.id);
  }
  return ids;
}
