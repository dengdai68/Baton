// Return the first violation in CLI diagnostic order, or null for valid JSON input.
export function validateInput(value, schema, path = 'input', partial = false) {
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (!types.includes(type) && !(types.includes('integer') && Number.isInteger(value))) {
    return { path, rule: 'type', message: `${path} 类型应为 ${types.join('|')}` };
  }
  if (type === 'number') {
    const rule = value < schema.minimum ? 'minimum' : value > schema.maximum ? 'maximum' : null;
    if (rule) return { path, rule, message: `${path} 必须介于 ${schema.minimum}–${schema.maximum}` };
  }
  if (schema.enum && !schema.enum.includes(value)) {
    return { path, rule: 'enum', message: `${path} 必须是 ${schema.enum.join(' / ')}` };
  }
  if (type === 'string') {
    const rule = value.length > schema.maxLength ? 'maxLength' : value.length < schema.minLength ? 'minLength' : null;
    if (rule) return { path, rule, message: `${path} 不符合长度或格式约束` };
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return { path, rule: 'pattern', message: `${path} 不符合长度或格式约束` };
  }
  if (type === 'array') {
    if (schema.uniqueItems && new Set(value.map(item => JSON.stringify(item))).size !== value.length) {
      return { path, rule: 'uniqueItems', message: `${path} 不能包含重复项` };
    }
    if (value.length > schema.maxItems) return { path, rule: 'maxItems', message: `${path} 最多允许 ${schema.maxItems} 项` };
    if (value.length < schema.minItems) return { path, rule: 'minItems', message: `${path} 至少需要 ${schema.minItems} 项` };
    for (const [index, item] of value.entries()) {
      const issue = validateInput(item, schema.items, `${path}[${index}]`);
      if (issue) return issue;
    }
  }
  if (type === 'object') {
    if (Object.keys(value).length < schema.minProperties) {
      return { path, rule: 'minProperties', message: `${path} 至少提供 ${schema.minProperties} 个字段` };
    }
    for (const key of partial ? [] : schema.required || []) {
      if (!Object.hasOwn(value, key)) return { path: `${path}.${key}`, rule: 'required', message: `${path}.${key} 必填` };
    }
    for (const [key, item] of Object.entries(value)) {
      // Unknown input names can contain private content. Report their enclosing object.
      if (!Object.hasOwn(schema.properties, key)) return { path, rule: 'additionalProperties', message: `${path} 包含未知字段` };
      const issue = validateInput(item, schema.properties[key], `${path}.${key}`);
      if (issue) return issue;
    }
  }
  return null;
}
