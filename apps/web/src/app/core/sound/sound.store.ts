import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, Signal, effect, inject, signal, untracked } from '@angular/core';
import {
  CLOCK,
  DataError,
  type InstantIso,
  type SoundAlert,
  type SoundAlertKey,
  type SoundState,
  type SoundTestOutcome,
} from '../../data';
import { SOUND_REPOSITORY } from '../../data/schedule.tokens';
import { isTauriRuntime } from '../../tauri-runtime';
import { AppLock } from '../lock/app-lock';
import { DueRefresher } from '../time/due-refresher';
import { addDuration, durationBetween } from '../time/zoned';
import { GestureGuard } from './gesture-guard';
import { SoundChanges } from './sound-changes';

/** Waits of spec 5.3; DueRefresher adds 1 s to them. */
const IDLE_WAIT_MS = 29_000;
const RINGING_WAIT_MS = 4_000;

export type StopResult = 'ok' | 'stop-failed' | 'close-failed';

export function alertKey(alert: SoundAlert): SoundAlertKey {
  return alert.kind === 'session'
    ? { kind: 'session', id: alert.id }
    : { kind: 'reminder', reminderId: alert.reminderId, occurrenceKey: alert.occurrenceKey };
}

export function keyId(key: SoundAlertKey | SoundAlert): string {
  return key.kind === 'session' ? `s|${key.id}` : `r|${key.reminderId}|${key.occurrenceKey}`;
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

  private readonly pendingVolumeSignal = signal<number | null>(null);
  /** Volume still to write; `wantedVolume` is null once it has left. */
  private wantedVolume: number | null = null;
  private volumeDrain: Promise<boolean> | null = null;

  /** Latest volume asked and not yet settled, whatever page asked it; null when none. */
  readonly pendingVolume: Signal<number | null> = this.pendingVolumeSignal.asReadonly();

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

  /**
   * One write at a time, then only the latest value asked meanwhile. Resolves once nothing is left:
   * false when Rust refused the last one, and the volume and the sound are then unchanged by it.
   */
  setVolume(volume: number): Promise<boolean> {
    this.wantedVolume = volume;
    this.pendingVolumeSignal.set(volume);
    this.volumeDrain ??= this.writeVolumes();
    return this.volumeDrain;
  }

  /** The writes in progress, for a page that comes back during them. */
  volumeWrites(): Promise<boolean> | null {
    return this.volumeDrain;
  }

  private async writeVolumes(): Promise<boolean> {
    let saved = true;
    try {
      while (this.wantedVolume !== null) {
        const volume: number = this.wantedVolume;
        this.wantedVolume = null;
        saved = await this.act(async () => {
          try {
            await this.repository.setVolume(volume);
          } catch {
            return false;
          }
          this.update((state) => ({ ...state, volume }));
          return true;
        });
      }
    } finally {
      this.volumeDrain = null;
      this.pendingVolumeSignal.set(null);
    }
    return saved;
  }

  /** Changes no state, so no read is held. Never rejects. */
  async test(volume: number): Promise<SoundTestOutcome> {
    try {
      return await this.repository.test(volume);
    } catch {
      return 'failed';
    }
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
    if (!ownClosing && changedLines(previous, next)) this.guard.changed();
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
function changedLines(previous: SoundState | null, next: SoundState): boolean {
  const before = previous?.alerts ?? [];
  // Over 200 open lines, older ones move up after a closing: same total, so nothing arrived.
  const movedUp =
    previous !== null && previous.total > before.length && next.total === previous.total;
  const after = movedUp ? next.alerts.slice(0, before.length) : next.alerts;
  if (before.length !== after.length) return true;
  const ringing = new Map(before.map((a) => [keyId(a), a.leftMs !== null]));
  return after.some((a) => ringing.get(keyId(a)) !== (a.leftMs !== null));
}
