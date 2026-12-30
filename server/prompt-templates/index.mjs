import { readFileSync } from 'node:fs';

const scenes = new Set(['direct', 'group', 'leader', 'member']);

// Only parse repository text. Role and message contents are substituted once,
// preserving their line breaks and any literal template-like strings.
export function compileTemplate(source, file) {
  const fail = message => { throw new Error(`提示词模板 ${file}：${message}`); };
  if (!source.trim()) fail('模板内容为空');
  const token = /{{(?:([a-zA-Z]\w*)|\?([a-zA-Z]\w*):([^{}]*))}}/g;
  const paragraphs = source.replaceAll('\r\n', '\n').trim().split(/\n{2,}/).map(block => {
    const rows = block.split('\n');
    const condition = /^{{\?([a-zA-Z]\w*)}}$/.exec(rows[0])?.[1];
    if (condition) rows.shift();
    const lines = rows.map(line => {
      const flag = /^{{\?([a-zA-Z]\w*)}}/.exec(line);
      const body = line.slice(flag?.[0].length ?? 0);
      if (/{{|}}/.test(body.replace(token,''))) fail('占位符格式错误：' + line);
      return {flag:flag?.[1], body};
    });
    return {condition,lines};
  });
  return (values = {}, sections) => {
    const get = key => Object.hasOwn(values,key) ? values[key] : fail('未知变量 ' + key);
    return paragraphs.map(({condition,lines}) => {
      if (sections && !sections.includes(condition)) return '';
      if (condition && !get(condition)) return '';
      return lines.map(({flag,body}) => {
        if (flag && !get(flag)) return '';
        return body.replace(token, (_, key, test, literal) =>
          key ? get(key) ?? '' : get(test) ? literal : '');
      }).filter(Boolean).join('\n');
    }).filter(Boolean).join('\n\n');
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
    const shared = 'shared.' + type + '.txt';
    const [prefix,...sections] = read(shared).split(/^@@ /m);
    if (prefix.trim() || !sections.length) throw new Error('提示词片段缺少 @@ 标题：' + shared);
    for (const section of sections) {
      const first = section.indexOf('\n');
      const key = section.slice(0, first).trim();
      if (first < 1 || !/^\w+$/.test(key) || templates.has(key) || ['system','user'].includes(key)) {
        throw new Error(`提示词片段无效或重复：${shared} / ${key}`);
      }
      templates.set(key, compileTemplate(section.slice(first+1), shared + ' / ' + key));
    }
    if (scene) {
      const file = scene + '.' + type + '.txt';
      const [body, tools, extra] = read(file).split(/^@@ tools\r?$/m);
      if (type === 'system') {
        if (!tools || extra !== undefined) throw new Error('系统模板需要一个 @@ tools 分隔行：' + file);
        templates.set('tools', compileTemplate(tools, file + ' / tools'));
      } else if (tools !== undefined) throw new Error('用户模板不能包含 @@ tools：' + file);
      templates.set(type, compileTemplate(body, file));
    }
  }
  const text = (key, values, sections) => {
    const render = templates.get(key);
    if (!render) throw new Error('找不到提示词片段 ' + key);
    return render(values, sections);
  };
  text.label = (type, key) => templates.get(type + '_' + key)?.() ?? key;
  return text;
}
