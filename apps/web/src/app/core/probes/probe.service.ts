import { Injectable, inject } from '@angular/core';
import { WidgetContext, assertWidgetPermission } from '../widgets';
import { PROBE_API } from './probe-api';
import { ProbeError, toProbeError } from './probe-error';
import { parseProbePayload } from './probe.schemas';
import type { ProbeResult } from './probe.types';

/** At most 50 consented targets exist (spec §5.3); the memory copy never outgrows that. */
export const PROBE_CACHE_MAX_ENTRIES = 50;

type ProbeContext = Pick<WidgetContext, 'type' | 'permissions'>;

/**
 * Gateway to the probe command (permission `network`): validates every payload and keeps the last result
 * per target in memory, so a widget can show something while a probe is pending or rejected. An
 * unreachable target is a normal result (`reachable: false`), not an error. Rust stays the
 * authority on pacing (30 s cache, per-host regulator): the service has no timer; polling belongs
 * to the widget. A target Rust reports as `not_found` or `wrong_kind` is forgotten.
 */
@Injectable({ providedIn: 'root' })
export class ProbeService {
  private readonly api = inject(PROBE_API);
  /** Insertion order = recency (least recently stored first): the eviction order. */
  private readonly results = new Map<string, ProbeResult>();

  /** Last result received for this target, without any access. */
  cached(ctx: ProbeContext, targetId: string): ProbeResult | null {
    assertWidgetPermission(ctx, 'network');
    return this.results.get(targetId) ?? null;
  }

  /** Probes the target (or replays Rust's 30 s cache: `fromCache: true`). */
  async run(ctx: ProbeContext, targetId: string): Promise<ProbeResult> {
    assertWidgetPermission(ctx, 'network');
    let result: ProbeResult;
    try {
      result = parseProbePayload(await this.api.run(targetId));
      if (result.targetId !== targetId) {
        throw new ProbeError('invalid_response');
      }
    } catch (error) {
      const failure = toProbeError(error);
      if (failure.kind === 'not_found' || failure.kind === 'wrong_kind') {
        this.results.delete(targetId);
      }
      throw failure;
    }
    this.remember(result);
    return result;
  }

  private remember(result: ProbeResult): void {
    this.results.delete(result.targetId);
    this.results.set(result.targetId, result);
    while (this.results.size > PROBE_CACHE_MAX_ENTRIES) {
      const oldest = this.results.keys().next();
      if (oldest.done) break;
      this.results.delete(oldest.value);
    }
  }
}
