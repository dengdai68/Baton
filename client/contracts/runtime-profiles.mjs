import { str, object, operation } from './schema.mjs';
import { RUNTIME_IDS } from '../runtime-providers.mjs';

const connection = {
  ...object({
    enabled: { type: 'boolean', description: 'Runtime 可用开关；停用阻止新调用，不终止已开始的调用或移除员工绑定。' },
    model: str('模型名；空字符串使用 CLI 默认，可从 runtimes models PROVIDER 查询或手工输入。DeepSeek Harness 使用 Provider/模型 ID，省略前缀为 deepseek-official；当前接入内置 DeepSeek API Key/账号路由。'),
    effort: {
      type: 'string',
      maxLength: 64,
      pattern: '^[a-zA-Z0-9_.-]*$',
      description: '思考等级；空字符串为 CLI 默认。以 runtimes models 的逐模型 levels 为准；Cursor/Gemini/OpenCode 需先选择 model。Qwen/Kimi 使用原生思考配置；Pi 含 max；OpenCode 接受所选模型的原生 variant 名称。未支持的 Provider 档位由同一服务端校验拒绝。'
    }
  }),
  minProperties: 1
};

export const runtimeProfiles = {
  list: operation(),
  get: operation(),
  update: operation(connection),
  test: operation(),
  models: operation(undefined, object({
    provider: { type: 'string', enum: RUNTIME_IDS, description: 'Runtime 标识。' },
    refresh: { type: 'boolean', enum: [true], description: '刷新模型目录。' }
  }, ['provider']))
};
