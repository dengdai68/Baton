// Run: npm test   (node --test with built-in TypeScript type stripping)
import assert from 'node:assert/strict';
import test from 'node:test';

import { directoryRows, fileTreeRows } from '../src/lib/file-tree.ts';

type Change = { path: string; status: string };
const changes: Change[] = [
  { path: 'web/login.css', status: 'M' },
  { path: 'tests/login.test.ts', status: 'A' },
  { path: 'web/icons/new.svg', status: 'A' },
  { path: 'README.md', status: 'M' },
];
const describe = (rows: ReturnType<typeof fileTreeRows<Change>>) =>
  rows.map((row) => '  '.repeat(row.depth) + (row.kind === 'directory' ? row.name + '/' : row.name));

test('changes start collapsed and refresh only shows manually expanded levels', () => {
  const expanded = new Set<string>();
  const rows = (items: Change[]) => describe(fileTreeRows(items, item => item.path, item => item.path, expanded));
  assert.deepEqual(rows(changes), ['tests/', 'web/', 'README.md']);
  expanded.add('web');
  assert.deepEqual(rows([...changes, { path: 'web/new/a.ts', status: 'A' }]),
    ['tests/', 'web/', '  icons/', '  new/', '  login.css', 'README.md']);
  expanded.delete('web');
  assert.deepEqual(rows(changes), ['tests/', 'web/', 'README.md']);
});

test('flat change paths nest into folders, folders first', () => {
  const rows = fileTreeRows(changes, (item) => item.path, (item) => item.path, new Set(['web', 'web/icons', 'tests']));
  console.log(describe(rows).join('\n'));
  assert.deepEqual(describe(rows), ['tests/', '  login.test.ts', 'web/', '  icons/', '    new.svg', '  login.css', 'README.md']);
});

test('a closed folder hides everything below it', () => {
  const rows = fileTreeRows(changes, (item) => item.path, (item) => item.path, new Set(['tests', 'web/icons']));
  console.log(describe(rows).join('\n'));
  assert.deepEqual(describe(rows), ['tests/', '  login.test.ts', 'web/', 'README.md']);
});

test('edge cases: no files, root-level files only, and two versions of one path stay distinct', () => {
  assert.deepEqual(fileTreeRows<Change>([], (item) => item.path, (item) => item.path, new Set()), []);
  const flat = fileTreeRows([{ path: 'b.md', status: 'M' }, { path: 'a.md', status: 'M' }], (item) => item.path, (item) => item.path, new Set());
  assert.deepEqual(flat.map((row) => row.kind + ':' + row.name), ['file:a.md', 'file:b.md']);
  const versions = fileTreeRows([{ id: 'v1', name: 'docs/r.md' }, { id: 'v2', name: 'docs/r.md' }], (item) => item.name, (item) => item.id, new Set(['docs']));
  console.log('versions:', versions.map((row) => row.kind === 'file' ? row.key : row.path));
  assert.deepEqual(versions.map((row) => (row.kind === 'file' ? row.key : 'dir:' + row.path)), ['dir:docs', 'v1', 'v2']);
});

test('working files and changes retain every level past the seventh directory', () => {
  const parts = Array.from({ length: 15 }, (_, i) => 'dir' + i);
  const folders = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
  const file = folders.at(-1) + '/readme.md';
  const listings = new Map(['', ...folders].map((folder, i) => [folder, [{
    type: i < parts.length ? 'directory' as const : 'file' as const,
    name: parts[i] ?? 'readme.md', path: folders[i] ?? file,
  }]]));
  const current = () => directoryRows('', path => listings.get(path));
  const changes = fileTreeRows([file], path => path, path => path, new Set(folders));
  assert.deepEqual(current().map(row => row.depth), [...folders, file].map((_, i) => i));
  assert.deepEqual(current().map(row => row.path), changes.map(row => row.path));
  assert.deepEqual(current().map(row => row.depth), changes.map(row => row.depth));
  listings.delete(folders[6]);
  assert.equal(current().length, 7);
});
