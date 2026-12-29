// Data hooks over the open workspace. Keys are scoped by workspace id so data
// from another Mac never shows after switching.
import type { Mention } from '@shared/contracts/addresses.mjs';
import { QueryObserver, type QueryKey, useMutation, type UseMutationOptions, useQuery, useQueryClient, type UseQueryOptions } from '@tanstack/react-query';

import { useIsFocused } from 'expo-router/react-navigation';
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';

import { type ApiClient, type Query } from '@/api/client';
import { useSession } from '@/workspace/session';

export function useWorkspaceKey(): QueryKey {
  const { active } = useSession();
  return ['ws', active?.id ?? 'none'];
}

/** Navigation can reuse current data. Hidden screens only receive invalidations. */
export function usePageQuery(staleTime: number, interval: number | false = false, enabled = true) {
  const focused = useIsFocused();
  return { enabled: enabled && focused, staleTime, refetchInterval: focused ? interval : false as const };
}

function useLocalValue<T>(suffix: QueryKey, initial: T, gcTime: number) {
  const cache = useQueryClient();
  const key = [...useWorkspaceKey(), ...suffix];
  const { data } = useQuery<T>({ queryKey: key, enabled: false, initialData: () => initial, gcTime, staleTime: Infinity });
  return [data ?? initial, (update: T | ((old: T) => T)) => {
    cache.setQueryData<T>(key, old => typeof update === 'function' ? (update as (value: T) => T)(old ?? initial) : update);
  }] as const;
}

/** Reading state expires after leaving the screen. Drafts live until logout. */
export function useReaderState<T>(runId: string, field: string, initial: T) {
  return useLocalValue(['reader', runId, field], initial, 5 * 60_000);
}

export function useWorkspaceDraft<T>(resource: string, id: string, field: string, initial: T) {
  return useLocalValue(['draft', resource, id, field], initial, Infinity);
}

type MessageDraft = {text:string; mentions:Mention[]};
const emptyDraft: MessageDraft = {text:"",mentions:[]};

/** TextInput must see each native edit in the same update, including mid-string edits. */
export function useMessageDraft(resource: 'chat' | 'run' | 'run-reply', id: string) {
  const client = useQueryClient();
  const { active } = useSession();
  const workspaceId = active?.id ?? 'none';
  const observer = useMemo(() => new QueryObserver<MessageDraft>(client, {
    queryKey: ['ws', workspaceId, 'draft', resource, id, 'draft'],
    enabled: false, initialData: emptyDraft, gcTime: Infinity, staleTime: Infinity,
  }), [client, workspaceId, resource, id]);
  // useQuery batches observer notifications onto a later tick. A controlled
  // native input can receive its previous value before that tick arrives.
  const subscribe = useCallback((notify: () => void) => observer.subscribe(notify), [observer]);
  const snapshot = () => client.getQueryData<MessageDraft>(observer.options.queryKey) ?? emptyDraft;
  const draft = useSyncExternalStore(subscribe, snapshot, snapshot);
  // Store the displayed string and its recipient ranges as one edit, including draft restoration.
  const change = (value: string | ((current:string)=>string), mentions?:Mention[]) =>
    client.setQueryData<MessageDraft>(observer.options.queryKey, (old=emptyDraft) => {
      const text = typeof value === 'function' ? value(old.text) : value;
      return {text, mentions:mentions ?? (text===old.text ? old.mentions : [])};
    });
  return [draft.text, change, draft.mentions] as const;
}

/** GET a JSON resource of the open workspace. */
export function useApi<T>(path: string | null, query?: Query, options: Omit<UseQueryOptions<T, Error>, 'queryKey' | 'queryFn'> = {}) {
  const { client } = useSession();
  const scope = useWorkspaceKey();
  return useQuery<T, Error>({
    queryKey: [...scope, path, query ?? null],
    queryFn: () => (client as ApiClient).get<T>(path as string, query),
    enabled: Boolean(client && path) && (options.enabled ?? true),
    ...options,
  });
}

/** A write against the open workspace; invalidates the workspace cache afterwards. */
export function useApiMutation<TInput, TResult = unknown>(
  run: (client: ApiClient, input: TInput) => Promise<TResult>,
  options: Omit<UseMutationOptions<TResult, Error, TInput>, 'mutationFn'> & { invalidate?: boolean } = {},
) {
  const { client } = useSession();
  const scope = useWorkspaceKey();
  const queryClient = useQueryClient();
  const { invalidate = true, onSuccess, ...rest } = options;
  return useMutation<TResult, Error, TInput>({
    mutationFn: (input) => run(client as ApiClient, input),
    onSuccess: async (...args) => {
      if (invalidate) await queryClient.invalidateQueries({ queryKey: scope });
      await onSuccess?.(...args);
    },
    ...rest,
  });
}


/** Poll only while this screen is focused (hidden tab/stack screens stop polling). */
export function useFocusedInterval(ms: number): number | false {
  return useIsFocused() ? ms : false;
}

/** Pull-to-refresh state: spins only for a refresh the user started, never for polling. */
export function useManualRefresh(refetch: () => Promise<unknown>) {
  const [refreshing, setRefreshing] = useState(false);
  return {
    refreshing,
    onRefresh: () => {
      setRefreshing(true);
      void refetch().finally(() => setRefreshing(false));
    },
  };
}
