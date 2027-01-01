import { messageFilePath } from '../../../client/console-projections.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { hasMessageReceipt, messageListProps, remainingDraft, remainingAttachments } from '../src/features/messages/history.ts';

const at = (y: number, height = 2000, velocity = 0) => ({
  nativeEvent: { contentOffset: { y }, contentSize: { height }, layoutMeasurement: { height: 600 }, velocity: { y: velocity } },
});

function reader() {
  let requests = 0;
  const page = { hasNextPage: true, isFetchingNextPage: false, fetchNextPage: () => { requests++; } };
  const drag = { current: null as number | null };
  return { page, props: () => messageListProps(page, drag), count: () => requests };
}

test('opening and resizing a latest-first list never requests history', () => {
  const { props, count } = reader();
  assert.equal(props().inverted, true);
  assert.equal(props().initialNumToRender, 10);
  assert.equal(props().maintainVisibleContentPosition.autoscrollToTopThreshold, 64);
  for (const height of [0, 400, 700, 2000]) props().onScroll(at(0, height));
  props().onScroll(at(1400));
  assert.equal(count(), 0);
});

test('only a drag toward older rows loads a page, once even through momentum and rerender', () => {
  const { props, count } = reader();
  props().onScrollBeginDrag(at(1400));
  props().onScroll(at(1300));
  props().onScrollEndDrag(at(1300));
  props().onScroll(at(1400));
  assert.equal(count(), 0);
  props().onScrollBeginDrag(at(0));
  props().onScrollEndDrag(at(1000, 2000, 2));
  assert.equal(count(), 0);
  props().onScroll(at(1280));
  props().onScroll(at(1380));
  props().onMomentumScrollEnd();
  assert.equal(count(), 1);
  props().onScrollBeginDrag(at(1380));
  props().onScrollEndDrag(at(1390));
  assert.equal(count(), 2);
});

test('no duplicate or exhausted history requests', () => {
  const { page, props, count } = reader();
  for (const fetching of [true, false]) {
    page.isFetchingNextPage = fetching;
    page.hasNextPage = fetching;
    props().onScrollBeginDrag(at(900));
    props().onScroll(at(1360));
  }
  assert.equal(count(), 0);
});

test('a retry clears the submitted collaboration draft but keeps later edits and attachments', () => {
  assert.equal(remainingDraft(' 继续执行\n', '继续执行'), '');
  assert.equal(remainingDraft('', '继续执行'), '');
  assert.equal(remainingDraft(' 新草稿 ', '继续执行'), ' 新草稿 ');
  assert.deepEqual(remainingAttachments([{key:'old'}, {key:'new'}], [{key:'old'}]), [{key:'new'}]);
});

test('lost acknowledgement is resolved only by a matching saved request', () => {
  const pages = [{ items: [{ clientRequestId: null }] }, { items: [{ clientRequestId: 'sent' }] }];
  assert.equal(hasMessageReceipt(pages, 'sent'), true);
  assert.equal(hasMessageReceipt(pages, 'other'), false);
  assert.equal(hasMessageReceipt(undefined, 'sent'), false);
});

test('collaboration images resolve inside the workspace or current trace only', () => {
  const path = (url: string) => messageFilePath(url, '/work', { runId: 'one' });
  assert.equal(path('docs/image%20A.png'), 'docs/image A.png');
  assert.equal(path('file:///work/image.jpg'), 'image.jpg');
  const trace = '/records/runs/one/traces/trace_a/output/a.png';
  assert.equal(path(trace), trace);
  assert.equal(path(trace.replace('/one/', '/two/')), null);
  assert.equal(path('../outside.png'), null);
  assert.equal(path('https://example.org/remote.png'), null);
});

import { insertedMentionAt, editMentions, encodeMentions, messageMentions, insertMention, mentionParts, resolveAddresses } from '../../../client/contracts/addresses.mjs';

test('mobile draft keeps selected identities through mid-text edits, restores and group replies',()=>{
  const members=[{id:'a',name:'小李'},{id:'b',name:'小李'},{id:'c',name:'Kai Lee'}];
  const first=insertMention('请@ 看看 @普通文字',[],1,2,members[1]);
  const draft=insertMention(first.value,first.mentions,first.caret,first.caret,members[2]);
  const saved=JSON.parse(JSON.stringify(draft));
  const text='🔎'+saved.value;
  const tags=editMentions(saved.value,text,saved.mentions,2);
  assert.deepEqual(mentionParts(text,tags).filter(part=>part.tag).map(part=>part.text),['@小李','@Kai Lee']);
  assert.deepEqual(resolveAddresses(text,members,tags).ids,['b','c']);
  const rest=text.replace('@小李 ','');
  const remaining=editMentions(text,rest,tags,tags[0].start);
  assert.deepEqual(resolveAddresses(rest,members,remaining).ids,['c']);
  assert.deepEqual(messageMentions('请核对',members),[]);
  assert.deepEqual(messageMentions(encodeMentions(rest,remaining),members),[{id:'c',name:'Kai Lee'}]);
});

test('only a newly entered @ triggers suggestions, including mid-draft edits', () => {
  assert.equal(insertedMentionAt('前后','前@后',{start:1,end:1}),1);
  assert.equal(insertedMentionAt('前后','前@后',{start:2,end:2}),1);
  assert.equal(insertedMentionAt('前文后','前@后',{start:1,end:2}),1);
  assert.equal(insertedMentionAt('@','@成',{start:1,end:1}),null);
  assert.equal(insertedMentionAt('@成','@',{start:2,end:2}),null);
  assert.equal(insertedMentionAt('','@员工',{start:0,end:0}),null);
  assert.equal(insertedMentionAt('@','@',{start:1,end:1}),null);
});

test('mention highlights follow UTF-16 ranges across wraps, leaving typed names unmarked', () => {
  const member = {id:'qa', name:'小李'};
  const prefix = '🙂 @小李\n';
  const draft = insertMention(prefix+'@', [], prefix.length, prefix.length+1, member);
  const [tag] = draft.mentions;
  assert.deepEqual([tag.start, tag.end], [7, 10]);
  assert.deepEqual(mentionParts(draft.value, draft.mentions), [
    {text:prefix, tag:false}, {text:'@小李', tag:true}, {text:' ', tag:false},
  ]);
  assert.equal(mentionParts(draft.value.replace('\n@小李','\n@小陈'), draft.mentions).some(p=>p.tag), false);
});
