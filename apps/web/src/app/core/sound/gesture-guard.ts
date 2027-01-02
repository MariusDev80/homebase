import type { Clock, InstantIso } from '../../data';
import { durationBetween } from '../time/zoned';

/** Time during which a closing gesture is ignored after a change the user did not make. */
export const GESTURE_SETTLE_MS = 500;

/** Holding Enter or Space closes one line only: call it from `keydown`. */
export function ignoreKeyRepeat(event: KeyboardEvent): void {
  if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
}

/**
 * Repeated clicks on "Fermer" and "Tout fermer" (spec 5.1), shared by the bar and the list: the
 * second click of a double click is ignored, and so is any gesture just after a change that the
 * user did not make by closing (the button may have moved under the pointer).
 */
export class GestureGuard {
  private changedAt: InstantIso | null = null;

  constructor(private readonly clock: Clock) {}

  changed(): void {
    this.changedAt = this.clock.nowIso();
  }

  accepts(event: MouseEvent): boolean {
    if (event.detail > 1) return false;
    if (this.changedAt === null) return true;
    const elapsed = durationBetween(this.changedAt, this.clock.nowIso());
    // Negative: the clock was set back, which must not freeze the buttons.
    return elapsed < 0 || elapsed >= GESTURE_SETTLE_MS;
  }
}
