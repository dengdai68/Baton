import assert from 'node:assert/strict';
import test from 'node:test';
import { contracts } from '../client/contracts/index.mjs';
import { object, str } from '../client/contracts/schema.mjs';
import { validateInput } from '../client/contracts/validate.mjs';
import { CliError, validateInput as validateCli } from '../cli/client.mjs';
import { resources } from '../cli/commands.mjs';

test('every documented operation has closed body and query contracts and its CLI examples validate', t => {
  const groups = { ...resources, auth: { operations: ['login', 'status', 'logout'] }, usage: { operations: ['get'] } };
  assert.deepEqual(Object.keys(contracts).sort(), Object.keys(groups).sort());
  let count = 0;
  for (const [group, resource] of Object.entries(groups)) {
    assert.deepEqual(Object.keys(contracts[group]).sort(), [...resource.operations].sort(), group);
    for (const [operation, { body, query, input }] of Object.entries(contracts[group])) {
      for (const schema of [body, query, input]) {
        assert.equal(schema.type, 'object', group + ' ' + operation);
        assert.equal(schema.additionalProperties, false);
        assert.equal(validateInput({ unknown: 1 }, schema, 'input', true).rule, 'additionalProperties');
      }
      const meta = resource.operationInputs?.[operation];
      const example = meta?.example ?? (['create', 'update', 'import'].includes(operation) ? resource.example : undefined);
      if (example) assert.equal(validateInput(example, input), null, group + ' ' + operation);
      count++;
    }
  }
  t.diagnostic(`${Object.keys(groups).length} command groups, ${count} operations with request, query and CLI input schemas`);
});

test('schema violations preserve path, first rule, Chinese CLI message and private-field hints', t => {
  const leaf = { ...str('名称'), maxLength: 4, pattern: '^[a-z]+$' };
  const list = { type: 'array', items: leaf, uniqueItems: true, minItems: 1, maxItems: 2 };
  const schema = { ...object({ tags: list }, ['tags']), minProperties: 1 };
  const bounded = { type: 'integer', minimum: 1, maximum: 10 };
  const rows = [
    [null, schema, 'input', 'type', 'input 类型应为 object'],
    [{}, schema, 'input', 'minProperties', 'input 至少提供 1 个字段'],
    [{ private: true }, schema, 'input.tags', 'required', 'input.tags 必填'],
    [{ tags: [], private: true }, schema, 'input.tags', 'minItems', 'input.tags 至少需要 1 项'],
    [{ tags: ['a', 'a'] }, schema, 'input.tags', 'uniqueItems', 'input.tags 不能包含重复项'],
    [{ tags: ['a', 'b', 'c'] }, schema, 'input.tags', 'maxItems', 'input.tags 最多允许 2 项'],
    [{ tags: ['a', 'bbbbb'] }, schema, 'input.tags[1]', 'maxLength', 'input.tags[1] 不符合长度或格式约束'],
    [{ tags: ['1'] }, schema, 'input.tags[0]', 'pattern', 'input.tags[0] 不符合长度或格式约束'],
    [{ tags: ['ok'], private: true }, schema, 'input', 'additionalProperties', 'input 包含未知字段'],
    [0, { type: 'integer', minimum: 1 }, 'input', 'minimum', 'input 必须介于 1–undefined'],
    [1.2, bounded, 'input', 'type', 'input 类型应为 integer'],
    [0, bounded, 'input', 'minimum', 'input 必须介于 1–10'],
    [11, bounded, 'input', 'maximum', 'input 必须介于 1–10'],
    ['no', { ...leaf, enum: ['yes'] }, 'input', 'enum', 'input 必须是 yes'],
    ['', { ...leaf, minLength: 1 }, 'input', 'minLength', 'input 不符合长度或格式约束'],
  ];
  for (const [value, inputSchema, path, rule, message] of rows) {
    assert.deepEqual(validateInput(value, inputSchema), { path, rule, message });
    const hint = rule === 'additionalProperties'
      ? '对照 schema 的 properties 修正字段；不会静默忽略或回显字段内容。'
      : '在原命令后加 --help 查看参数；完整字段示例可用 baton schema agents 查看。';
    assert.throws(() => validateCli(value, inputSchema), { constructor: CliError, code: 'USAGE', exitCode: 2, message, hint });
  }
  assert.equal(validateInput({ tags: ['ok'] }, schema), null);
  assert.equal(validateInput(null, contracts.tasks.create.input.properties.workflowTemplateId), null);
  const nested = object({ child: schema }, ['child']);
  assert.equal(validateInput({}, nested, 'body', true), null);
  assert.equal(validateInput({ child: { private: 1 } }, nested, 'body', true).path, 'body.child.tags');
  t.diagnostic(`${rows.length} error cases include nested paths, rule precedence and redacted unknown fields`);
});

test('HTTP shapes reflect the CLI transformations for uploads, storage confirmation and delivery retry', t => {
  const { tasks, communications, storage } = contracts;
  const message = { content: '', attachmentPaths: ['local.png'] };
  assert.equal(validateInput(message, tasks.message.input), null);
  assert.equal(validateInput(message, tasks.message.body).rule, 'additionalProperties');
  assert.equal(validateInput({ attachmentIds: ['uploaded'] }, tasks.message.body), null);
  assert.equal(tasks.reply.body, tasks.message.body);
  assert.equal(validateInput({ workspaceRoot: '/fixture', clearTaskHistory: true }, storage.update.body), null);
  assert.equal(validateInput({ clearTaskHistory: true, workspaceRoot: '/fixture' }, storage.update.input).rule, 'additionalProperties');
  assert.equal(validateInput({ deliveryId: 'delivery_1' }, communications.retry.input), null);
  assert.equal(validateInput({}, communications.retry.body), null);
  assert.equal(validateInput({}, contracts.automations.update.body).rule, 'minProperties');
  assert.equal(validateInput({ runtime: { extensionSelection: { pluginIds: [] } } }, contracts.agents.update.input).path, 'input.runtime.extensionSelection.mcpIds');
  t.diagnostic('uploads use stored attachment IDs, retry IDs travel in the route, storage confirmation travels in the HTTP body');
});

test('query contracts describe timeline cursors, usage filters, storage and notification inputs', t => {
  const { tasks, usage, storage, notifications } = contracts;
  assert.equal(validateInput({ at: 'event:abc', limit: 100, runtime: true }, tasks.timeline.query), null);
  assert.equal(validateInput({ before: 'invalid' }, tasks.timeline.query, 'query').path, 'query.before');
  assert.equal(validateInput({ limit: 101 }, tasks.timeline.query).rule, 'maximum');
  assert.equal(validateInput({ period: '7d', by: 'model' }, usage.get.query), null);
  assert.equal(validateInput({ run: 'run_a', from: '2026-01-01' }, tasks.usage.query), null);
  assert.equal(validateInput({ run: 'run_a' }, usage.get.query).rule, 'additionalProperties');
  assert.equal(validateInput({ from: 'yesterday' }, usage.get.query).rule, 'pattern');
  assert.equal(validateInput({ target: 'logs', olderThanDays: 7 }, storage.clean.body), null);
  assert.equal(validateInput({ target: 'logs', olderThanDays: 0 }, storage.clean.body).rule, 'minimum');
  assert.equal(validateInput({ events: { 'run.failed': { push: false } } }, notifications.update.body), null);
  assert.equal(validateInput({ events: { 'run.failed': {} } }, notifications.update.body).rule, 'minProperties');
  t.diagnostic('valid decoded queries and boundary errors verified for timeline, global/task usage, storage and notifications');
});
