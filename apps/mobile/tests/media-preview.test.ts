import assert from 'node:assert/strict';
import test from 'node:test';
import { maxPreviewBytes, mediaPreviewKind } from '../src/lib/media-preview.ts';

test('only server-verified media selects a native player', t => {
  assert.equal(mediaPreviewKind({ audio: true, bytes: 49 }), 'audio');
  assert.equal(mediaPreviewKind({ video: true, bytes: 100 }), 'video');
  assert.equal(mediaPreviewKind({ bytes: 10 }), null);
  t.diagnostic('audio and video select separate players; ordinary files retain their existing preview');
});

test('media above 500 MiB or with unknown size cannot mount the automatic downloader', t => {
  for (const kind of ['audio', 'video'] as const) {
    assert.equal(mediaPreviewKind({ [kind]: true, bytes: maxPreviewBytes }), kind);
    for (const bytes of [maxPreviewBytes + 1, undefined, NaN, -1]) assert.equal(mediaPreviewKind({ [kind]: true, bytes }), 'large');
  }
  t.diagnostic(`last automatic byte count = ${maxPreviewBytes}; both media types require manual sharing above it`);
});

test('chat and task Markdown recognize only bounded flowchart fences', async () => {
  const { lexer, walkTokens } = await import('marked');
  const { flowchartDefinition } = await import('../../../client/flowcharts.mjs');
  const definitions: string[] = [];
  walkTokens(lexer('~~~flowchart\nA[开始] --> B[结束]\n~~~\n\n~~~mermaid\ngraph LR\nA --> B\n~~~'), token => {
    if (token.type === 'code') definitions.push(flowchartDefinition(token.lang, token.text));
  });
  assert.deepEqual(definitions, ['flowchart TD\nA[开始] --> B[结束]', 'graph LR\nA --> B']);
  assert.equal(flowchartDefinition('js', 'flowchart TD\nA --> B'), '');
  assert.equal(flowchartDefinition('mermaid', 'sequenceDiagram'), '');
  assert.equal(flowchartDefinition('flowchart', 'A --> B' + '\n'.repeat(80)), '');
  assert.equal(flowchartDefinition('flowchart', 'graph LR\n' + 'x'.repeat(4096)), '');
});
