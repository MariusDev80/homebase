import { inject } from '@angular/core';
import type { CanDeactivateFn } from '@angular/router';
import { AppLock } from '../../core/lock';

export interface LeavableEditor {
  /** Writes what is pending; false (and shows why) when something would be lost. */
  canLeave(url: string): Promise<boolean>;
}

export const articleSavedGuard: CanDeactivateFn<LeavableEditor> = (editor, _route, _state, next) =>
  // Under the lock `appUnlockedGuard` refuses anyway, and nothing must be written.
  inject(AppLock).isLocked() ? false : editor.canLeave(next.url);
