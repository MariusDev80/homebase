import { Injectable, Signal, inject, signal } from '@angular/core';
import { SETTINGS_REPOSITORY } from '../../data';

/** Refresh rhythms offered for the service status probes, in minutes (spec service-status S5). */
export const PROBE_INTERVAL_MINUTES = [1, 2, 5, 15] as const;
export type ProbeIntervalMinutes = (typeof PROBE_INTERVAL_MINUTES)[number];
export const PROBE_INTERVAL_DEFAULT: ProbeIntervalMinutes = 2;
export const PROBE_INTERVAL_SETTING_KEY = 'net.probe-interval-minutes';

function toInterval(value: unknown): ProbeIntervalMinutes | null {
  return PROBE_INTERVAL_MINUTES.find((allowed) => allowed === value) ?? null;
}

/**
 * Global probe cadence, a display rhythm kept in the `settings` table. The Rust floors (30 s per
 * target, 60 s per public host) stay the authority. It is a preference, not a network access:
 * no permission check.
 */
@Injectable({ providedIn: 'root' })
export class ProbeIntervalSetting {
  private readonly settings = inject(SETTINGS_REPOSITORY);
  private readonly current = signal<ProbeIntervalMinutes>(PROBE_INTERVAL_DEFAULT);
  private loading: Promise<void> | null = null;

  readonly minutes: Signal<ProbeIntervalMinutes> = this.current.asReadonly();

  /** Single read, memoized; never rejects (absent, out of list or unreadable: default). */
  load(): Promise<void> {
    this.loading ??= this.read();
    return this.loading;
  }

  /** Out of list: TypeError, nothing written. A repository error is propagated, signal unchanged. */
  async set(minutes: ProbeIntervalMinutes): Promise<void> {
    const allowed = toInterval(minutes);
    if (allowed === null) {
      throw new TypeError(`Unsupported probe interval: ${String(minutes)}`);
    }
    // A read still in flight must not land after this write and overwrite the new value.
    await this.load();
    await this.settings.set(PROBE_INTERVAL_SETTING_KEY, allowed);
    this.current.set(allowed);
  }

  private async read(): Promise<void> {
    try {
      const raw = await this.settings.get(PROBE_INTERVAL_SETTING_KEY);
      this.current.set(toInterval(raw) ?? PROBE_INTERVAL_DEFAULT);
    } catch {
      this.current.set(PROBE_INTERVAL_DEFAULT);
    }
  }
}
