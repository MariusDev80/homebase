import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../../tauri-runtime';
import { DataError } from '../data-error';
import { translateCommandError } from './invoke-command';

/** Calls a Tauri command with a raw binary body; same errors as `invokeCommand`. */
export async function invokeRaw<T>(
  name: string,
  body: Uint8Array,
  headers: Record<string, string>,
): Promise<T> {
  if (!isTauriRuntime()) {
    throw new DataError('unavailable', 'Homebase doit être lancé via Tauri');
  }
  try {
    return await invoke<T>(name, body, { headers });
  } catch (error) {
    throw translateCommandError(error);
  }
}
