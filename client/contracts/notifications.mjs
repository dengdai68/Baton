import { object, operation } from './schema.mjs';
import { attentionTypes, reminderIntervals } from '../attention.mjs';

const channelPatch = { ...object({ desktop: { type: 'boolean' }, push: { type: 'boolean' } }), minProperties: 1 };

// Each selected event patches one or both delivery channels.
function preferences(channels) {
  return {
    ...object({
      events: { ...object(Object.fromEntries(attentionTypes.map(type => [type, channels]))), minProperties: 1 },
      reminderHours: { type: 'integer', enum: reminderIntervals, description: '0 关闭；默认 24 小时。' },
      showNames: { type: 'boolean', description: '推送显示任务、会话或员工名称。' }
    }),
    minProperties: 1
  };
}

const deliveryChannels = {
  ...channelPatch,
  properties: {
    desktop: { ...channelPatch.properties.desktop, description: '在 Mac 上显示此类通知。' },
    push: { ...channelPatch.properties.push, description: '向手机推送此类通知。' }
  }
};

export const notifications = {
  get: operation(),
  update: operation(preferences(deliveryChannels), undefined, preferences(channelPatch)),
  test: operation(object({
    deviceId: { type: 'string', pattern: '^[a-f0-9-]{32,36}$', description: '可选的已注册手机设备 ID。省略时测试全部已注册设备。' }
  }))
};
