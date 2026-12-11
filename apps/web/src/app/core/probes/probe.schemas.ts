import * as v from 'valibot';
import { hasInstantShape } from '../../data';
import { REMOVED_TEXT_CHARS } from '../feeds/feed.schemas';
import { ProbeError } from './probe-error';
import { PROBE_FAILURES } from './probe.types';
import type { ProbeResult } from './probe.types';

export const MC_MOTD_MAX_LINES = 4;
export const MC_MOTD_LINE_MAX_CHARS = 120;
export const MC_VERSION_MAX_CHARS = 100;
/** Rust `u32` upper bound of the player counts. */
export const MC_COUNT_MAX = 2_147_483_647;

/** 1 to `max` code points (Rust counts characters), no control, bidi or invisible character. */
const mcText = (max: number) =>
  v.pipe(
    v.string(),
    v.check((value) => {
      const length = [...value].length;
      return length >= 1 && length <= max && !REMOVED_TEXT_CHARS.test(value);
    }),
  );

const mcCount = () => v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(MC_COUNT_MAX));

/** Plain text only (N18): no icon, no player names, nothing else than these four fields. */
const mcStatusSchema = v.strictObject({
  motdLines: v.pipe(v.array(mcText(MC_MOTD_LINE_MAX_CHARS)), v.maxLength(MC_MOTD_MAX_LINES)),
  versionName: v.nullable(mcText(MC_VERSION_MAX_CHARS)),
  playersOnline: v.nullable(mcCount()),
  playersMax: v.nullable(mcCount()),
});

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
    minecraft: v.nullable(mcStatusSchema),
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
