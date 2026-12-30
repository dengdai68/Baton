import { readFileSync } from 'node:fs';

const scenes = new Set(['direct', 'group', 'leader', 'member']);

// Only parse repository text. Role and message contents are substituted once,
// preserving their line breaks and any literal template-like strings.
export function compileTemplate(source, file) {
  const fail = message => { throw new Error(`提示词模板 ${file}：${message}`); };
  if (!source.trim()) fail('模板内容为空');
  const token = /{{([a-zA-Z]\w*)}}/g;
  if (/{{|}}/.test(source.replace(token, ''))) fail('占位符格式错误');
  const paragraphs = source.replaceAll('\r\n', '\n').trim().split(/\n{2,}/).map(block => block.split('\n'));
  return (values = {}) => {
    const get = (_, key) => Object.hasOwn(values,key) ? values[key] ?? '' : fail('未知变量 ' + key);
    return paragraphs.map(lines => lines.map(line => line.replace(token, get))
      .filter(Boolean).join('\n')).filter(Boolean).join('\n\n');
  };
}

function read(file) {
  return readFileSync(new URL(file, import.meta.url), 'utf8');
}

// Load a snapshot per turn. Only a known scene can select files, never a
// workspace path, participant name or text supplied by a conversation.
export function loadTemplates(scene) {
  if (scene !== undefined && !scenes.has(scene)) throw new Error('未知提示词场景');
  const templates = new Map();
  for (const type of ['system', 'user']) {
    if (scene) {
      const file = scene + '.' + type + '.txt';
      templates.set(type, compileTemplate(read(file),file));
    }
    const file = 'shared.' + type + '.txt';
    const [body,...sections] = read(file).split(/^@@ /m);
    if (body.trim() || !sections.length) throw new Error('提示词片段缺少 @@ 标题：' + file);
    for (const section of sections) {
      const first = section.indexOf('\n');
      const key = section.slice(0, first).trim();
      if (first < 1 || !/^\w+$/.test(key) || templates.has(key) || ['system','user'].includes(key)) {
        throw new Error(`提示词片段无效或重复：${file} / ${key}`);
      }
      templates.set(key, compileTemplate(section.slice(first+1), file + ' / ' + key));
    }
  }
  const text = (key, values) => {
    const render = templates.get(key);
    if (!render) throw new Error('找不到提示词片段 ' + key);
    return render(values);
  };
  text.label = (type, key) => templates.get(type + '_' + key)?.() ?? key;
  return text;
}
