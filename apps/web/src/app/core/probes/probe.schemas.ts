import * as v from 'valibot';
import { hasInstantShape } from '../../data';
import { ProbeError } from './probe-error';
import { PROBE_FAILURES } from './probe.types';
import type { ProbeResult } from './probe.types';

/** A probe is bounded well below this (a few seconds); a larger latency is not credible. */
export const PROBE_LATENCY_MAX_MS = 600_000;

const resultSchema = v.pipe(
  v.strictObject({
    targetId: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
    checkedAt: v.pipe(v.string(), v.check(hasInstantShape)),
    fromCache: v.boolean(),
    reachable: v.boolean(),
    latencyMs: v.nullable(
      v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(PROBE_LATENCY_MAX_MS)),
    ),
    httpStatus: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(100), v.maxValue(599))),
    failure: v.nullable(v.picklist(PROBE_FAILURES)),
    // Lot OH5 replaces this literal by the Minecraft status schema.
    minecraft: v.null(),
  }),
  // `failure` is null exactly when the target is reachable (§11.3).
  v.check((result) => result.reachable === (result.failure === null)),
);

/** Defence in depth: the Rust side has already bounded the payload. */
export function parseProbePayload(raw: unknown): ProbeResult {
  const result = v.safeParse(resultSchema, raw);
  if (!result.success) {
    throw new ProbeError('invalid_response');
  }
  return result.output;
}
