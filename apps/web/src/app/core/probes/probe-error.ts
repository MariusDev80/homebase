import * as v from 'valibot';

export type ProbeErrorKind =
  // From the Rust command (spec http-client §11.4).
  | 'invalid_input'
  | 'not_found'
  | 'wrong_kind'
  | 'client_unavailable'
  | 'throttled'
  | 'busy'
  | 'unavailable'
  | 'storage'
  // Front only.
  | 'invalid_response'
  | 'unknown';

export interface ProbeErrorDetails {
  readonly field?: string;
  readonly retryAfterMs?: number;
}

export class ProbeError extends Error {
  readonly kind: ProbeErrorKind;
  /** Set for `invalid_input`. */
  readonly field: string | null;
  /** Set for `throttled`. */
  readonly retryAfterMs: number | null;

  constructor(kind: ProbeErrorKind, details: ProbeErrorDetails = {}) {
    super(`Probe request failed (${kind})`);
    this.name = 'ProbeError';
    this.kind = kind;
    this.field = details.field ?? null;
    this.retryAfterMs = details.retryAfterMs ?? null;
  }
}

// Tauri rejects with a plain string when an argument cannot be deserialized.
const INVALID_ARGS_MARKER = 'invalid args `';

const BARE_KINDS = [
  'not_found',
  'wrong_kind',
  'client_unavailable',
  'busy',
  'unavailable',
  'storage',
] as const satisfies readonly ProbeErrorKind[];

/** Closed translation of a rejected the probe command (spec §11.4). Other kinds are `unknown`. */
const rustErrorSchema = v.union([
  v.object({ kind: v.literal('invalid_input'), field: v.pipe(v.string(), v.maxLength(64)) }),
  v.object({
    kind: v.literal('throttled'),
    retryAfterMs: v.pipe(v.number(), v.integer(), v.minValue(0)),
  }),
  v.object({ kind: v.picklist(BARE_KINDS) }),
]);

/** ProbeError as is; a payload of the closed table becomes a ProbeError; anything else is `unknown`. */
export function toProbeError(error: unknown): ProbeError {
  if (error instanceof ProbeError) {
    return error;
  }
  if (typeof error === 'string' && error.includes(INVALID_ARGS_MARKER)) {
    return new ProbeError('invalid_input');
  }
  const parsed = v.safeParse(rustErrorSchema, error);
  if (!parsed.success) {
    return new ProbeError('unknown');
  }
  const payload: { kind: ProbeErrorKind; field?: string; retryAfterMs?: number } = parsed.output;
  return new ProbeError(payload.kind, {
    field: payload.field,
    retryAfterMs: payload.retryAfterMs,
  });
}

/** i18n key (`probes.errors.…`, camelCase of the kind) of an error; `unknown` for anything else. */
export function probeErrorKey(error: unknown): string {
  const kind = error instanceof ProbeError ? error.kind : 'unknown';
  const camel = kind.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
  return `probes.errors.${camel}`;
}

/** i18n key (`probes.failure.…`) of the `failure` of an unreachable result. */
export function probeFailureKey(failure: string): string {
  return `probes.failure.${failure.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())}`;
}
