import { object, strings } from './schema.mjs';

export const attachmentFields = {
  attachmentPaths: {
    ...strings('可选本机文件路径（图片或文件），CLI 经认证 HTTP 上传后随消息发送；单文件最多20 MiB、每条最多10个；只发附件时 content 填空字符串。'),
    maxItems: 10
  },
  attachmentIds: { ...strings('可选：当前 Run 已上传的附件 ID，不接受其他任务附件。'), maxItems: 10, uniqueItems: true }
};

export const clientRequestId = {
  type: 'string',
  minLength: 8,
  maxLength: 100,
  pattern: '^[A-Za-z0-9_-]{8,100}$',
  description: '可选：同 Run 内逻辑发送的稳定请求 ID，也可用 --client-request-id。相同命令重试返回原消息，不重复派工；编辑内容、接收人、回复或附件必须使用新 ID。'
};

// Uploaded IDs are sent over HTTP. Local paths are consumed before sending the request.
export function uploadedMessage(input, required = input.required) {
  const { attachmentPaths, ...fields } = input.properties;
  return object(fields, required);
}
