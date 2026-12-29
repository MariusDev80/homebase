import { afterNextRender } from '@angular/core';
import type { Injector } from '@angular/core';

/**
 * After the next render, focuses the first element of `host` carrying one of the
 * `data-focus-key` values (in order), else the host itself.
 */
export function focusByKey(
  host: HTMLElement,
  injector: Injector,
  ...keys: readonly (string | null)[]
): void {
  afterNextRender(
    () => {
      for (const key of keys) {
        if (key === null) continue;
        const target = host.querySelector<HTMLElement>(`[data-focus-key="${key}"]`);
        if (target !== null) {
          target.focus();
          return;
        }
      }
      host.focus();
    },
    { injector },
  );
}
