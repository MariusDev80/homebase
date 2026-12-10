import type { InstantIso } from '../../data';

/**
 * Why a target is not reachable (spec http-client §11.3). `invalid_response` only comes from the
 * Minecraft probe (lot OH5).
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
  /** Always `null` until lot OH5 (Minecraft status). */
  readonly minecraft: null;
}
