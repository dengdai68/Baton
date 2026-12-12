// Select the persisted locale before translated projection tables are evaluated.
import { workspaceStore, type Preferences } from '@/workspace/store';
import { applyLanguage } from './index';

function load(): Preferences | null {
  try { return workspaceStore.preferences(); }
  catch { return null; } // The device keychain may still be locked.
}
export const startupPreferences = load();
applyLanguage(startupPreferences?.language ?? 'system');
