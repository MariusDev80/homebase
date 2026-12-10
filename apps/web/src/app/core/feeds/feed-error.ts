import * as v from 'valibot';

export type FeedErrorKind =
  // From the Rust commands (spec http-client §11.4).
  | 'invalid_input'
  | 'forbidden_address'
  | 'dns'
  | 'not_found'
  | 'wrong_kind'
  | 'client_unavailable'
  | 'network'
  | 'timeout'
  | 'upstream_status'
  | 'blocked'
  | 'too_many_redirects'
  | 'insecure_redirect'
  | 'too_large'
  | 'not_a_feed'
  | 'invalid_response'
  | 'throttled'
  | 'busy'
  | 'unavailable'
  | 'storage'
  // Front only.
  | 'unknown';

export interface FeedErrorDetails {
  readonly field?: string;
  readonly status?: number;
  readonly retryAfterMs?: number;
}

export class FeedError extends Error {
  readonly kind: FeedErrorKind;
  /** Set for `invalid_input`. */
  readonly field: string | null;
  /** Set for `upstream_status`. */
  readonly status: number | null;
  /** Set for `blocked`, `throttled` and sometimes `upstream_status` (429, 503). */
  readonly retryAfterMs: number | null;

  constructor(kind: FeedErrorKind, details: FeedErrorDetails = {}) {
    super(`Feed request failed (${kind})`);
    this.name = 'FeedError';
    this.kind = kind;
    this.field = details.field ?? null;
    this.status = details.status ?? null;
    this.retryAfterMs = details.retryAfterMs ?? null;
  }
}

// Tauri rejects with a plain string when an argument cannot be deserialized.
const INVALID_ARGS_MARKER = 'invalid args `';

const retryAfter = () => v.pipe(v.number(), v.integer(), v.minValue(0));

const BARE_KINDS = [
  'forbidden_address',
  'dns',
  'not_found',
  'wrong_kind',
  'client_unavailable',
  'network',
  'timeout',
  'too_many_redirects',
  'insecure_redirect',
  'too_large',
  'not_a_feed',
  'invalid_response',
  'busy',
  'unavailable',
  'storage',
] as const satisfies readonly FeedErrorKind[];

/** Closed translation of a rejected `feed_*` command (spec §11.4). Other kinds are `unknown`. */
const rustErrorSchema = v.union([
  v.object({ kind: v.literal('invalid_input'), field: v.pipe(v.string(), v.maxLength(64)) }),
  v.object({
    kind: v.literal('upstream_status'),
    status: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(999)),
    retryAfterMs: v.optional(retryAfter()),
  }),
  v.object({ kind: v.picklist(['blocked', 'throttled']), retryAfterMs: retryAfter() }),
  v.object({ kind: v.picklist(BARE_KINDS) }),
]);

/** FeedError as is; a payload of the closed table becomes a FeedError; anything else is `unknown`. */
export function toFeedError(error: unknown): FeedError {
  if (error instanceof FeedError) {
    return error;
  }
  if (typeof error === 'string' && error.includes(INVALID_ARGS_MARKER)) {
    return new FeedError('invalid_input');
  }
  const parsed = v.safeParse(rustErrorSchema, error);
  if (!parsed.success) {
    return new FeedError('unknown');
  }
  const payload: { kind: FeedErrorKind; field?: string; status?: number; retryAfterMs?: number } =
    parsed.output;
  return new FeedError(payload.kind, {
    field: payload.field,
    status: payload.status,
    retryAfterMs: payload.retryAfterMs,
  });
}

/** i18n key (`feeds.errors.…`, camelCase of the kind) of an error; `unknown` for anything else. */
export function feedErrorKey(error: unknown): string {
  const kind = error instanceof FeedError ? error.kind : 'unknown';
  const camel = kind.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
  return `feeds.errors.${camel}`;
}

/** Interpolation parameters of the message of `feedErrorKey`: `{ status }` for `upstream_status`. */
export function feedErrorParams(error: unknown): Record<string, number> {
  if (error instanceof FeedError && error.kind === 'upstream_status' && error.status !== null) {
    return { status: error.status };
  }
  return {};
}
