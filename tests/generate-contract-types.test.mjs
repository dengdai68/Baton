import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { object, operation } from '../client/contracts/schema.mjs';
import { checkContractTypes, generateContractTypes } from '../scripts/generate-contract-types.mjs';

test('generate HTTP request and query types from the same contract fixture', t => {
  const choice = { type: 'integer', enum: [0, 1] };
  const body = object({
    'item.id': { type: ['string', 'null'] },
    rows: { type: 'array', items: object({ enabled: { type: 'boolean' }, choice }, ['enabled']) }
  }, ['item.id']);
  const fixture = { samples: {
    'save-draft': operation(body, object({ choice, limit: { type: 'integer' } }), object({ local: { type: 'string' } })),
    reset: operation()
  } };
  assert.equal(generateContractTypes(fixture), `// 自动生成，勿手改。生成命令：npm run generate:contracts

export type SampleSaveDraftInputRowsItemChoice = 0 | 1;

export type SampleSaveDraftInput = {
  "item.id": string | null;
  rows?: Array<{
    enabled: boolean;
    choice?: SampleSaveDraftInputRowsItemChoice;
  }>;
};

export type SampleSaveDraftQuery = {
  choice?: SampleSaveDraftInputRowsItemChoice;
  limit?: number;
};

export type SampleResetInput = Record<string, never>;

export type SampleResetQuery = Record<string, never>;
`);
  t.diagnostic('2 operations, 4 transport types, 1 shared numeric union, no CLI-only field');
});

test('check reports missing or edited output without writing it and accepts regeneration', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'contract-types-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'contracts.generated.ts');
  const expected = generateContractTypes({ tasks: { list: operation() } });
  await assert.rejects(checkContractTypes(file, expected), /npm run generate:contracts/);
  await writeFile(file, expected + '// edited\n');
  await assert.rejects(checkContractTypes(file, expected), /npm run generate:contracts/);
  assert.equal(await readFile(file, 'utf8'), expected + '// edited\n');
  await writeFile(file, expected);
  await checkContractTypes(file, expected);
  t.diagnostic('missing → rejected, manual edit → rejected and preserved, regenerated → accepted');
});
