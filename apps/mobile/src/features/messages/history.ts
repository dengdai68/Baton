// In an inverted list increasing offset means moving towards older messages.
type Page = { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown };
type Scroll = { nativeEvent: { contentOffset: { y: number }; velocity?: { y: number }; contentSize: { height: number }; layoutMeasurement: { height: number } } };

export function messageListProps(page: Page, drag: { current: number | null }) {
  function scroll({ nativeEvent: e }: Scroll) {
    if (drag.current === null || e.contentOffset.y <= drag.current) return;
    const remaining = e.contentSize.height - e.layoutMeasurement.height - e.contentOffset.y;
    if (remaining > e.layoutMeasurement.height * 0.3) return;
    drag.current = null;
    if (page.hasNextPage && !page.isFetchingNextPage) void page.fetchNextPage();
  }
  return {
    inverted: true,
    initialNumToRender: 10,
    maintainVisibleContentPosition: { minIndexForVisible: 0, autoscrollToTopThreshold: 64 },
    onScrollBeginDrag: (event: Scroll) => { drag.current = event.nativeEvent.contentOffset.y; },
    onScroll: scroll,
    onScrollEndDrag: (event: Scroll) => {
      scroll(event);
      if (!event.nativeEvent.velocity?.y) drag.current = null;
    },
    onMomentumScrollEnd: () => { drag.current = null; },
    scrollEventThrottle: 64,
  };
}

/** A late acknowledgement must not erase a new draft typed while sending. */
export function remainingDraft(current: string, submitted: string) {
  return current.trim() === submitted.trim() ? '' : current;
}

export function remainingAttachments<T extends {key: string}>(current: T[], submitted: {key: string}[]) {
  const sent = new Set(submitted.map(file => file.key));
  return current.filter(file => !sent.has(file.key));
}

export function hasMessageReceipt(pages: { items: { clientRequestId?: string | null }[] }[] | undefined, id: string) {
  return pages?.some(page => page.items.some(item => item.clientRequestId === id)) ?? false;
}
