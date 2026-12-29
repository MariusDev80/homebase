import { isTauri } from '@tauri-apps/api/core';

/** True when running inside the Tauri shell. The single detection used by data/ and core/. */
export function isTauriRuntime(): boolean {
  return isTauri() || '__TAURI_INTERNALS__' in globalThis;
}

/**
 * i18n key for a Rust `unavailable` error. Rust also answers it while a restore waits for a
 * restart or when the database cannot be opened, so the "outside Homebase" wording is only
 * right when the Tauri runtime is really absent.
 */
export function unavailableTextKey(): 'common.desktopOnly' | 'common.unavailable' {
  return isTauriRuntime() ? 'common.unavailable' : 'common.desktopOnly';
}
