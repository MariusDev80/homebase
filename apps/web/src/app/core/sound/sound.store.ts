import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, Signal, effect, inject, signal, untracked } from '@angular/core';
import {
  CLOCK,
  DataError,
  type Clock,
  type InstantIso,
  type SoundAlert,
  type SoundAlertKey,
  type SoundState,
} from '../../data';
import { SOUND_REPOSITORY } from '../../data/schedule.tokens';
import { isTauriRuntime } from '../../tauri-runtime';
import { AppLock } from '../lock/app-lock';
import { DueRefresher } from '../time/due-refresher';
import { addDuration, durationBetween } from '../time/zoned';
import { SoundChanges } from './sound-changes';

/** Waits of spec 5.3; DueRefresher adds 1 s to them. */
const IDLE_WAIT_MS = 29_000;
const RINGING_WAIT_MS = 4_000;
/** Time during which a closing gesture is ignored after a change the user did not make. */
export const GESTURE_SETTLE_MS = 500;

export type StopResult = 'ok' | 'stop-failed' | 'close-failed';

export function alertKey(alert: SoundAlert): SoundAlertKey {
  return alert.kind === 'session'
    ? { kind: 'session', id: alert.id }
    : { kind: 'reminder', reminderId: alert.reminderId, occurrenceKey: alert.occurrenceKey };
}

export function keyId(key: SoundAlertKey | SoundAlert): string {
  return key.kind === 'session' ? `s|${key.id}` : `r|${key.reminderId}|${key.occurrenceKey}`;
}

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

/**
 * State of the sound bar (spec reliable-reminders 5.3), used by the bar, the list and Settings.
 * Rust is the only writer and there is no push: the store re-reads at first use, on `SoundChanges`,
 * when the window comes back and at the next instant something may change. While an action runs no
 * read leaves, and a read that left before it is ignored.
 */
@Injectable({ providedIn: 'root' })
export class SoundStore {
  private readonly repository = inject(SOUND_REPOSITORY);
  private readonly clock = inject(CLOCK);
  private readonly lock = inject(AppLock);
  private readonly changes = inject(SoundChanges);
  private readonly refresher = new DueRefresher(
    inject(DOCUMENT),
    this.clock,
    inject(DestroyRef),
    () => void this.refresh(),
  );

  private readonly stateSignal = signal<SoundState | null>(null);
  private sequence = 0;
  private actions = 0;
  /** No backend (outside Tauri): nothing is read again. */
  private unavailable = false;

  /** null before the first successful read. */
  readonly state: Signal<SoundState | null> = this.stateSignal.asReadonly();
  readonly guard = new GestureGuard(this.clock);

  constructor() {
    // Also the first read.
    effect(() => {
      this.changes.version();
      untracked(() => void this.refresh());
    });
  }

  /** Never rejects. Held until the running actions end. */
  async refresh(): Promise<void> {
    if (this.unavailable || this.actions > 0) return;
    const mine = ++this.sequence;
    try {
      const next = await this.repository.state();
      if (mine !== this.sequence) return;
      this.apply(next);
      this.refresher.arm(this.nextRead(next));
    } catch (error) {
      if (mine !== this.sequence) return;
      // Inside Tauri, Rust also answers `unavailable` for a while (restoration, database closed).
      if (error instanceof DataError && error.kind === 'unavailable' && !isTauriRuntime()) {
        this.unavailable = true;
        this.stateSignal.set(null);
        this.refresher.arm(null);
      } else {
        this.refresher.arm(addDuration(this.clock.nowIso(), IDLE_WAIT_MS));
      }
    }
  }

  /**
   * Stops the sound, then closes the lines of `named` (what the bar wrote), unless the application
   * is locked. The silence never waits for the database (R-T8).
   */
  stop(named: readonly SoundAlertKey[]): Promise<StopResult> {
    return this.act(async () => {
      try {
        await this.repository.stop();
      } catch {
        return 'stop-failed';
      }
      const closing = this.lock.isLocked() ? [] : named;
      const ids = new Set(closing.map(keyId));
      const removed = (this.stateSignal()?.alerts ?? []).filter((a) => ids.has(keyId(a)));
      this.update((state) => ({
        ...state,
        alerts: state.alerts.filter((a) => !ids.has(keyId(a))).map(silenced),
        total: state.total - removed.length,
      }));
      if (closing.length === 0) return 'ok';
      try {
        await this.repository.close(closing);
      } catch {
        this.update((state) => ({
          ...state,
          alerts: [...state.alerts, ...removed.map(silenced)].sort(byDueDescending),
          total: state.total + removed.length,
        }));
        return 'close-failed';
      }
      return 'ok';
    });
  }

  /** false when Rust refused: the lines and the sound are unchanged. */
  close(keys: readonly SoundAlertKey[]): Promise<boolean> {
    return this.act(async () => {
      try {
        await this.repository.close(keys);
      } catch {
        return false;
      }
      const ids = new Set(keys.map(keyId));
      this.update((state) => {
        const alerts = state.alerts.filter((a) => !ids.has(keyId(a)));
        return { ...state, alerts, total: state.total - (state.alerts.length - alerts.length) };
      }, true);
      return true;
    });
  }

  setMuted(muted: boolean): Promise<boolean> {
    return this.act(async () => {
      try {
        await this.repository.setMuted(muted);
      } catch {
        return false;
      }
      this.update((state) => ({
        ...state,
        muted,
        alerts: muted ? state.alerts.map(silenced) : state.alerts,
      }));
      return true;
    });
  }

  private async act<T>(action: () => Promise<T>): Promise<T> {
    this.actions++;
    this.sequence++;
    try {
      return await action();
    } finally {
      this.actions--;
      // One read once the last action ends, whatever was asked meanwhile.
      void this.refresh();
    }
  }

  private update(change: (state: SoundState) => SoundState, ownClosing = false): void {
    const state = this.stateSignal();
    if (state !== null) this.apply(change(state), ownClosing);
  }

  /** Tells the guard when the lines or the ringing change for another reason than a closing. */
  private apply(next: SoundState, ownClosing = false): void {
    const previous = this.stateSignal();
    if (!ownClosing && changedLines(previous?.alerts ?? [], next.alerts)) this.guard.changed();
    this.stateSignal.set(next);
  }

  private nextRead(state: SoundState): InstantIso {
    const now = this.clock.nowIso();
    let wait = IDLE_WAIT_MS;
    let ringing = false;
    for (const alert of state.alerts) {
      if (alert.leftMs !== null) {
        ringing = true;
        wait = Math.min(wait, RINGING_WAIT_MS, Math.max(0, Math.trunc(alert.leftMs)));
      }
    }
    const fallback = addDuration(now, wait);
    const due = state.nextDueAt;
    if (due === null || durationBetween(due, fallback) <= 0) return fallback;
    // A deadline already past is retried with a growing delay, too slow to follow a ring.
    return ringing && durationBetween(now, due) <= 0 ? fallback : due;
  }
}

function silenced(alert: SoundAlert): SoundAlert {
  return alert.leftMs === null ? alert : { ...alert, leftMs: null };
}

function byDueDescending(a: SoundAlert, b: SoundAlert): number {
  return durationBetween(a.dueAt, b.dueAt);
}

/** An item arrived or left, or started or stopped ringing. */
function changedLines(before: readonly SoundAlert[], after: readonly SoundAlert[]): boolean {
  if (before.length !== after.length) return true;
  const ringing = new Map(before.map((a) => [keyId(a), a.leftMs !== null]));
  return after.some((a) => ringing.get(keyId(a)) !== (a.leftMs !== null));
}
