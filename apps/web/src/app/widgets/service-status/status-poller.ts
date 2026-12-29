import { Signal, signal } from '@angular/core';
import { ProbeError, toProbeError } from '../../core/probes/probe-error';
import type { ProbeResult } from '../../core/probes/probe.types';
import { durationBetween } from '../../core/time/zoned';
import type { InstantIso } from '../../data';

export type TargetProbeState =
  /** No result yet, a probe is expected or running. */
  | { readonly kind: 'checking' }
  | { readonly kind: 'result'; readonly result: ProbeResult }
  /** No result, the last call was rejected. */
  | { readonly kind: 'error'; readonly error: ProbeError }
  | { readonly kind: 'missing'; readonly reason: 'not_found' | 'wrong_kind' };

export interface StatusPollerDeps {
  run(targetId: string): Promise<ProbeResult>;
  cached(targetId: string): ProbeResult | null;
  nowIso(): InstantIso;
  intervalMs(): number;
}

interface Entry {
  state: TargetProbeState;
  lastAttemptAt: InstantIso | null;
  /** null: never probed again until resume() or refresh(). */
  delayMs: number | null;
  inFlight: boolean;
  /** A short retry delay (throttled), shorter than the interval: a new cadence must not lengthen it. */
  shortRetry: boolean;
}

const MIN_RETRY_MS = 1000;

/**
 * Probe scheduler of the service status widget (spec service-status section 5.2). One timer for
 * the whole widget, armed on the nearest due date; none while paused. Never more than one call in
 * flight per target. Rust keeps the real floors (30 s per target, 60 s per public host).
 */
export class StatusPoller {
  private readonly entries = new Map<string, Entry>();
  private readonly statesSignal = signal<ReadonlyMap<string, TargetProbeState>>(new Map());
  private readonly inFlightSignal = signal<ReadonlySet<string>>(new Set());
  private timer: ReturnType<typeof setTimeout> | null = null;
  private paused = false;
  private destroyed = false;

  readonly states: Signal<ReadonlyMap<string, TargetProbeState>> = this.statesSignal.asReadonly();
  readonly inFlight: Signal<ReadonlySet<string>> = this.inFlightSignal.asReadonly();

  constructor(private readonly deps: StatusPollerDeps) {}

  /** Adds or removes entries, then probes the new targets that are due. */
  setTargets(ids: readonly string[]): void {
    if (this.destroyed) return;
    const wanted = new Set(ids);
    for (const id of [...this.entries.keys()]) {
      if (!wanted.has(id)) this.entries.delete(id);
    }
    for (const id of wanted) {
      if (!this.entries.has(id)) this.entries.set(id, this.createEntry(id));
    }
    this.publish();
    if (!this.paused) this.probeDue();
    this.schedule();
  }

  pause(): void {
    this.paused = true;
    this.clearTimer();
  }

  resume(): void {
    if (this.destroyed) return;
    this.paused = false;
    this.rearmStopped();
    this.probeDue();
    this.schedule();
  }

  /** Probes every target not missing and not in flight, now. Resolves when they are done. */
  async refresh(): Promise<void> {
    if (this.destroyed) return;
    this.rearmStopped();
    const running: Promise<void>[] = [];
    for (const [id, entry] of this.entries) {
      if (entry.state.kind === 'missing' || entry.inFlight) continue;
      running.push(this.probe(id, entry));
    }
    this.schedule();
    await Promise.all(running);
  }

  /** After a change of cadence: due dates are recomputed with the new interval. */
  reschedule(): void {
    if (this.destroyed) return;
    const interval = this.deps.intervalMs();
    for (const entry of this.entries.values()) {
      if (entry.delayMs === null) continue;
      entry.delayMs = entry.shortRetry ? Math.min(entry.delayMs, interval) : interval;
    }
    this.schedule();
  }

  destroy(): void {
    this.destroyed = true;
    this.clearTimer();
    this.entries.clear();
  }

  private createEntry(id: string): Entry {
    const cached = this.deps.cached(id);
    if (cached !== null) {
      return {
        state: { kind: 'result', result: cached },
        lastAttemptAt: cached.checkedAt,
        delayMs: this.deps.intervalMs(),
        inFlight: false,
        shortRetry: false,
      };
    }
    return {
      state: { kind: 'checking' },
      lastAttemptAt: null,
      delayMs: this.deps.intervalMs(),
      inFlight: false,
      shortRetry: false,
    };
  }

  /** Entries stopped by `unavailable` get their normal delay back. */
  private rearmStopped(): void {
    const interval = this.deps.intervalMs();
    for (const entry of this.entries.values()) {
      if (entry.delayMs === null && entry.state.kind !== 'missing') entry.delayMs = interval;
    }
  }

  private remainingMs(entry: Entry): number {
    if (entry.delayMs === null) return Number.POSITIVE_INFINITY;
    if (entry.lastAttemptAt === null) return 0;
    const elapsed = durationBetween(entry.lastAttemptAt, this.deps.nowIso());
    // A negative duration means the clock went backwards: due.
    return elapsed < 0 ? 0 : Math.max(0, entry.delayMs - elapsed);
  }

  private probeDue(): boolean {
    let started = false;
    for (const [id, entry] of this.entries) {
      if (entry.inFlight || this.remainingMs(entry) > 0) continue;
      started = true;
      void this.probe(id, entry);
    }
    return started;
  }

  private schedule(minDelayMs = 0): void {
    this.clearTimer();
    if (this.paused || this.destroyed) return;
    let next = Number.POSITIVE_INFINITY;
    for (const entry of this.entries.values()) {
      if (entry.inFlight) continue;
      next = Math.min(next, this.remainingMs(entry));
    }
    if (!Number.isFinite(next)) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        const started = this.probeDue();
        // Nothing due although the timer fired (clock lagging): do not spin.
        this.schedule(started ? 0 : MIN_RETRY_MS);
      },
      Math.max(next, minDelayMs),
    );
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * Another widget instance, or a refresh, may call `run` for the same target at the same time:
   * the Rust per-target lock makes the second call wait, then replay the 30 s cache, so the double
   * call costs no extra network request.
   */
  private async probe(id: string, entry: Entry): Promise<void> {
    entry.inFlight = true;
    this.publishInFlight();
    let outcome: { result: ProbeResult } | { error: ProbeError };
    try {
      outcome = { result: await this.deps.run(id) };
    } catch (cause) {
      outcome = { error: toProbeError(cause) };
    }
    if (this.destroyed || this.entries.get(id) !== entry) {
      this.publishInFlight();
      return;
    }
    entry.inFlight = false;
    entry.lastAttemptAt = this.deps.nowIso();
    entry.shortRetry = false;
    const interval = this.deps.intervalMs();
    if ('result' in outcome) {
      entry.state = { kind: 'result', result: outcome.result };
      entry.delayMs = interval;
    } else {
      this.applyError(entry, outcome.error, interval);
    }
    this.publish();
    this.schedule();
  }

  private applyError(entry: Entry, error: ProbeError, interval: number): void {
    switch (error.kind) {
      case 'throttled':
        entry.delayMs = Math.max(MIN_RETRY_MS, Math.min(error.retryAfterMs ?? 0, interval));
        entry.shortRetry = entry.delayMs < interval;
        return;
      case 'not_found':
      case 'wrong_kind':
        entry.state = { kind: 'missing', reason: error.kind };
        entry.delayMs = null;
        return;
      case 'unavailable':
      case 'client_unavailable':
        entry.delayMs = null;
        break;
      default:
        entry.delayMs = interval;
    }
    if (entry.state.kind !== 'result') entry.state = { kind: 'error', error };
  }

  private publish(): void {
    this.statesSignal.set(new Map([...this.entries].map(([id, e]) => [id, e.state])));
    this.publishInFlight();
  }

  private publishInFlight(): void {
    this.inFlightSignal.set(
      new Set([...this.entries].filter(([, e]) => e.inFlight).map(([id]) => id)),
    );
  }
}
