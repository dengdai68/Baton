import { object, str } from './schema.mjs';

export const page = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: '页码，从 1 开始。' };
export const pageSize = { type: 'integer', minimum: 1, maximum: 100, description: '每页条数。' };
export const search = str('搜索目录。');
export const directory = object({ page, pageSize, search });
export const activeStatus = {
  type: 'string', enum: ['', 'all', 'active', 'inactive'], description: '按可用或停用状态筛选。'
};
export const before = str('读取指定记录之前的一页。');
export const limit = { type: 'integer', minimum: 1, maximum: 200, description: '每页记录数。' };
export const history = object({ before, limit });
export const agentId = str('按员工 ID 筛选控制台事件。');
export const consoleQuery = object({ agentId, before, limit });
export const attachmentQuery = object({
  preview: { type: 'boolean', description: '预览已上传的附件。' },
  thumbnail: { type: 'boolean', description: '使用附件缩略图。' }
});

export const extensionUsage = { type: 'string', enum: ['all', 'unused'], default: 'all', description: '未被当前员工或角色使用；与搜索组合后分页' };
export const extensionDirectory = object({ page, search: { ...search, maxLength: 200 }, usage: extensionUsage });

// Decode scalar transport text before applying an operation's numeric or boolean rules.
export function queryScalar(raw, type) {
  if (type === 'integer' && /^-?\d+$/.test(raw)) return Number(raw);
  if (type === 'boolean' && ['true', 'false', '1', '0'].includes(raw)) return raw === 'true' || raw === '1';
  return raw;
}
