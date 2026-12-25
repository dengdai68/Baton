import assert from 'node:assert/strict';
import test from 'node:test';
import { messageListProps } from '../src/features/messages/history.ts';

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
