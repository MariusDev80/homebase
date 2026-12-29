import type { InstantIso } from '../../data';

/**
 * Why a target is not reachable (spec http-client §11.3). `invalid_response` only comes from the
 * Minecraft probe.
 */
export const PROBE_FAILURES = [
  'refused',
  'timeout',
  'unreachable',
  'dns',
  'tls',
  'forbidden_address',
  'blocked',
  'network',
  'invalid_response',
] as const;

export type ProbeFailure = (typeof PROBE_FAILURES)[number];

/** Status of a Minecraft server (§7.5, §11.3): nothing else is ever exposed (N18). */
export interface McStatus {
  /** Up to 4 lines of 1 to 120 characters. */
  readonly motdLines: readonly string[];
  readonly versionName: string | null;
  readonly playersOnline: number | null;
  readonly playersMax: number | null;
}

/** What the probe command returns (§11.3). An unreachable target is a result, not a rejection. */
export interface ProbeResult {
  readonly targetId: string;
  /** When the probe ran; with `fromCache`, tells how old the replayed result is. */
  readonly checkedAt: InstantIso;
  readonly fromCache: boolean;
  readonly reachable: boolean;
  /** Milliseconds; `null` when unreachable. */
  readonly latencyMs: number | null;
  /** HTTP probes only (100 to 599). */
  readonly httpStatus: number | null;
  /** `null` when reachable. */
  readonly failure: ProbeFailure | null;
  /** Minecraft probe only, when reachable; `null` otherwise. Plain text, bounded. */
  readonly minecraft: McStatus | null;
}
