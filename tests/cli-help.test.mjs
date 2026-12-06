import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { run } from '../cli/main.mjs';
import { guide, resources } from '../cli/commands.mjs';

const fixtures = new URL('./fixtures/cli-help/', import.meta.url);

// Exercise the same parsing, rendering and newline convention as the CLI executable.
async function stdout(argv) {
  let output = '';
  const code = await run(argv, {
    columns: 100,
    write: line => { output += line + '\n'; },
    writeError: line => assert.fail(line),
    fetcher: () => assert.fail('offline documentation attempted a request'),
  });
  assert.equal(code, 0, argv.join(' '));
  return output;
}

test('offline CLI help, schemas and guide match the public command catalog byte for byte', async t => {
  const catalog = Object.fromEntries(Object.entries(resources).map(([group, resource]) => [group, resource.operations]));
  const groups = { root: [], ...catalog, auth: ['login', 'status', 'logout'], usage: [] };
  assert.deepEqual((await readdir(fixtures)).sort(), [...Object.keys(groups), 'guide.json', 'catalog.json'].sort());
  let topics = 0;
  for (const [group, operations] of Object.entries(groups)) {
    const directory = new URL(group + '/', fixtures);
    const files = [];
    for (const operation of ['', ...operations]) {
      const topic = group === 'root' ? [] : [group, ...(operation ? [operation] : [])];
      const help = [...topic, '--help'];
      const schema = ['schema', ...topic];
      const variants = [
        ['help.txt', help], ['schema.txt', schema], ['schema.json', [...schema, '--json']], ['schema.json', [...help, '--json']],
      ];
      for (const [suffix, argv] of variants) {
        const file = (operation || 'index') + '.' + suffix;
        const catalogSnapshot = group === 'root' && suffix === 'schema.json';
        const snapshot = catalogSnapshot ? new URL('catalog.json', fixtures) : new URL(file, directory);
        if (!catalogSnapshot) files.push(file);
        assert.equal(await stdout(argv), await readFile(snapshot, 'utf8'), argv.join(' '));
      }
      topics++;
    }
    assert.deepEqual((await readdir(directory)).sort(), [...new Set(files)].sort(), group);
  }
  assert.equal(JSON.stringify(guide, null, 2) + '\n', await readFile(new URL('guide.json', fixtures), 'utf8'));
  t.diagnostic(`${topics} topics, ${topics * 4} CLI invocations and the exported guide`);
});
