import type { Query, QueryClient, QueryFilters } from '@tanstack/react-query';

const delays = [1000, 2000, 4000];
export const retryDelay = (attempt: number) => delays[attempt] ?? 15000;
export function transient(error: unknown) {
  const e = error as {code?: string; status?: number} | null;
  return e?.code === 'NETWORK' || e?.code === 'TRANSPORT' || [408,502,503,504].includes(e?.status ?? 0);
}
export const retryRead = (attempt: number, error: unknown) => attempt < delays.length && transient(error);
export const streamReach = (attempt: number) => attempt < delays.length ? 'connecting' : 'offline';

// Keep one trailing read per busy query. An unrelated slow page must not hold up chat.
export function workspaceRefresh(cache: QueryClient, id: string) {
  const queued = new WeakSet<Query>();
  let disposed = false;
  function refresh(predicate?: QueryFilters['predicate']) {
    if (disposed) return;
    const filters = {queryKey: ['ws', id], predicate};
    for (const query of cache.getQueryCache().findAll(filters)) {
      if (!query.isActive() || query.state.fetchStatus === 'idle' || !query.promise || queued.has(query)) continue;
      queued.add(query);
      const flush = () => {
        queued.delete(query);
        if (!disposed && query.isActive() && cache.getQueryCache().get(query.queryHash) === query)
          void cache.invalidateQueries({predicate: candidate => candidate === query}, {cancelRefetch: false});
      };
      void query.promise.then(flush, flush);
    }
    void cache.invalidateQueries(filters, {cancelRefetch: false});
  }
  return {refresh, dispose: () => { disposed = true; }};
}
