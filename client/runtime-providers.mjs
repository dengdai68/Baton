import { $t } from "./i18n.mjs";
// One fixed slot per native CLI. Installation and authentication are separate facts.
export const RUNTIME_PROVIDERS = Object.freeze({
  'claude-code': {label:'Claude Code',command:'claude',efforts:['low','medium','high','xhigh','max']},
  codex: {label:'Codex',command:'codex',efforts:['low','medium','high','xhigh','max','ultra']},
  dsh: {label:'DeepSeek Harness',command:'dsh',efforts:['off','low','high','max']},
  cursor: {label:'Cursor',command:'cursor-agent',efforts:['none','low','medium','high','xhigh','max']},
  gemini: {label:'Gemini CLI',command:'gemini',efforts:['minimal','low','medium','high']},
  qwen: {label:'Qwen Code',command:'qwen',efforts:['low','medium','high','xhigh','max']},
  kimi: {label:'Kimi Code',command:'kimi',efforts:['low','medium','high','xhigh','max']},
  pi: {label:'Pi',command:'pi',efforts:['off','minimal','low','medium','high','xhigh','max']},
  opencode: {label:'OpenCode',command:'opencode',efforts:['none','minimal','low','medium','high','xhigh','max']},
  antigravity: {label:'Antigravity CLI',command:'agy',efforts:['none','low','medium','high','xhigh','max']},
  grok: {label:'Grok Build',command:'grok',efforts:['low','medium','high']},
  muse: {label:'Muse Code',command:'muse',efforts:['none','minimal','low','medium','high','xhigh','max','ultra']},
  trae: {label:'TRAE CLI',command:'traecli',efforts:['low','medium','high','xhigh']},
  qoder: {label:'Qoder CLI',command:'qodercli',efforts:['low','medium','high']},
});
export const RUNTIME_IDS = Object.freeze(Object.keys(RUNTIME_PROVIDERS));
export const RUNTIME_EFFORT_LEVELS = Object.fromEntries(Object.entries(RUNTIME_PROVIDERS).map(([id,value])=>[id,value.efforts]));
export const runtimeLabel = id => RUNTIME_PROVIDERS[id]?.label || id || $t("未知 Runtime");
/** Provider label plus the configured model, e.g. "Codex · gpt-5.5"; used in handover records. */
export const runtimeDisplayName = ({ provider, model } = {}) => model ? `${runtimeLabel(provider)} · ${model}` : runtimeLabel(provider);
export const nativeSessionId = value => typeof value==='string'&&/^[A-Za-z0-9_-]{8,200}$/.test(value);

// These are capabilities of Baton's adapter, not promises about the upstream UI.
const adapters = {
  'claude-code': ['jsonl', 'json-schema', null, 'native'],
  codex: ['codex', 'output-schema', null, 'native'],
  dsh: ['sdk', 'hook', 'agent/turn-stopping', 'hook'],
  cursor: ['portable', 'hook', 'stop', 'hook-or-resume'],
  gemini: ['portable', 'model-schema', null, 'resume'],
  qwen: ['portable', 'json-schema', null, 'resume'],
  kimi: ['portable', 'hook', 'Stop', 'hook-or-resume'],
  pi: ['portable', 'hook', 'agent_before_settle', 'hook-or-resume'],
  antigravity: ['headless', 'json-schema', null, 'resume'],
  grok: ['headless', 'json-schema', null, 'resume'],
  muse: ['headless', 'output-schema', null, 'resume'],
  trae: ['headless', 'output-schema', null, 'resume'],
  qoder: ['headless', 'validation', null, 'resume'],
  opencode: ['portable', 'hook', 'experimental.idle', 'hook-or-resume']
};
export function runtimeCapabilities(provider, model = '') {
  if (!Object.hasOwn(adapters, provider)) throw new Error('不支持的真实运行时：' + provider);
  const [adapter, schema, stopHook, correction] = adapters[provider];
  const output = schema === 'model-schema' && !/^gemini-[34](?:[.-]|$)/.test(model) ? 'validation' : schema;
  return { adapter, output, stopHook, correction, resume: true, interrupt: true, steering: false,
    rollback: false, fork: false, handover: true, subagentEvents: ['claude-code','dsh'].includes(provider) };
}
export const PORTABLE_RUNTIME_IDS = Object.freeze(RUNTIME_IDS.filter(id => runtimeCapabilities(id).adapter === "portable"));
export const HEADLESS_RUNTIME_IDS = Object.freeze(RUNTIME_IDS.filter(id => runtimeCapabilities(id).adapter === "headless"));
export const STREAM_RUNTIME_IDS = Object.freeze([...PORTABLE_RUNTIME_IDS, ...HEADLESS_RUNTIME_IDS]);
