// Paired workspaces and their device tokens live in the iOS Keychain (expo-secure-store).
import type { SessionTokens } from '@/api/client';
import * as SecureStore from 'expo-secure-store';

export type SavedWorkspace = {
  id: string;
  installationId?: string;
  origin: string;
  /** Certificate fingerprint for local workspaces; null uses system trust. */
  pin: string | null;
  name: string;
  mode: 'local' | 'cloud';
  relay?: string;
  deviceKey?: string;
  user: string;
  device: string;
  addedAt: number;
  lastUsedAt: number;
};
export type Preferences = { theme: 'system' | 'light' | 'dark'; language: 'system' | 'zh-CN' | 'zh-TW' | 'en' };

export type Login = {workspace:SavedWorkspace;pair:SessionTokens};
const PREFERENCES = 'baton.preferences';
export const defaultPreferences: Preferences = { theme: 'system', language: 'system' };

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const value = await SecureStore.getItemAsync(key);
    return value ? (JSON.parse(value) as T) : fallback;
  } catch {
    return fallback;
  }
}

const addressesKey = 'baton.login.addresses';
export const workspaceStore = {
  addresses: () => readJson<string[]>(addressesKey, []),
  async remember(origin: string) {
    const addresses = await workspaceStore.addresses();
    const next = [origin, ...addresses.filter(address => address !== origin)];
    await SecureStore.setItemAsync(addressesKey, JSON.stringify(next));
    return next;
  },
  async forget(origin: string) {
    const addresses = (await workspaceStore.addresses()).filter(address => address !== origin);
    await SecureStore.setItemAsync(addressesKey, JSON.stringify(addresses));
    return addresses;
  },
  async load() {
    const json = await SecureStore.getItemAsync('baton.sessions.index');
    if (json !== null) {
      const index: {ids:string[]; active:string|null} = JSON.parse(json);
      const entries = await Promise.all(index.ids.map(async id => {
        const value = await SecureStore.getItemAsync('baton.sessions.' + id);
        if (!value) throw Error('工作空间授权无法读取');
        return JSON.parse(value) as Login;
      }));
      return {entries, active:index.active};
    }
    const legacy = await SecureStore.getItemAsync('baton.login.v1');
    const previous:Login|null = legacy ? JSON.parse(legacy) : null;
    if (previous) {
      await workspaceStore.write(previous);
      await workspaceStore.select([previous.workspace.id], previous.workspace.id);
      await SecureStore.deleteItemAsync('baton.login.v1');
    }
    return {entries:previous ? [previous] : [],active:previous?.workspace.id ?? null};
  },
  write: (entry:Login) => SecureStore.setItemAsync('baton.sessions.' + entry.workspace.id,JSON.stringify(entry)),
  select: (ids:string[], active:string|null) => SecureStore.setItemAsync('baton.sessions.index',JSON.stringify({ids,active})),
  remove: (id:string) => SecureStore.deleteItemAsync('baton.sessions.' + id),
  preferences(): Preferences {
    const raw = SecureStore.getItem(PREFERENCES);
    return raw ? {...defaultPreferences, ...JSON.parse(raw)} : defaultPreferences;
  },
  updatePreferences(change: Partial<Preferences>): Preferences {
    const next = {...workspaceStore.preferences(), ...change};
    SecureStore.setItem(PREFERENCES, JSON.stringify(next));
    return next;
  },
};

/** Stable identifier for a workspace: same origin and certificate means the same pairing target. */
export function workspaceId(origin: string, pin: string | null): string {
  let hash = 2166136261;
  for (const char of origin + '|' + (pin ?? 'system')) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return 'ws' + hash.toString(36);
}
