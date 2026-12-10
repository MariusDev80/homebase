// Outbound allow-list of the user (spec http-client §5, §11). Imported directly, not through the
// data barrel: the settings section that uses it is lazy, so this stays out of the initial bundle.

export type NetTargetKind = 'feed' | 'http_probe' | 'tcp_probe' | 'minecraft_probe';

/** Deduced by Rust, never chosen by the front. */
export type NetTargetScope = 'public' | 'lan';

export const NET_TARGET_KINDS: readonly NetTargetKind[] = [
  'feed',
  'http_probe',
  'tcp_probe',
  'minecraft_probe',
];

/** Longest label (UTF-16 code units, like the Rust check). */
export const NET_TARGET_LABEL_MAX = 100;

/** A stored target as returned by the Rust commands (§11.3). */
export interface NetTarget {
  readonly id: string;
  readonly kind: NetTargetKind;
  readonly scope: NetTargetScope;
  readonly label: string;
  /** Present for `feed` and `http_probe`. */
  readonly url: string | null;
  readonly host: string;
  /** Present for `tcp_probe` and `minecraft_probe`. */
  readonly port: number | null;
  readonly consentedAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Allowed feed refresh intervals, in minutes (spec §8.7, CA-OH3-11). */
export const FEED_INTERVAL_MINUTES = [15, 30, 60, 120] as const;

export type FeedIntervalMinutes = (typeof FEED_INTERVAL_MINUTES)[number];

/** Global network settings (§11.2). */
export interface NetSettings {
  readonly feedIntervalMinutes: FeedIntervalMinutes;
}

/** Input of `request` and `update` (§11.2). Never carries a `scope`: Rust deduces it. */
export type NetTargetInput =
  | { readonly kind: 'feed'; readonly url: string; readonly label?: string }
  | { readonly kind: 'http_probe'; readonly url: string; readonly label?: string }
  | {
      readonly kind: 'tcp_probe';
      readonly host: string;
      readonly port: number;
      readonly label?: string;
    }
  | {
      readonly kind: 'minecraft_probe';
      readonly host: string;
      readonly port: number;
      readonly label?: string;
    };

export type ForbiddenUrlReason =
  | 'invalid'
  | 'scheme'
  | 'credentials'
  | 'too_long'
  | 'port'
  | 'local_name'
  | 'single_label'
  | 'lan_not_allowed';

export const FORBIDDEN_URL_REASONS: readonly ForbiddenUrlReason[] = [
  'invalid',
  'scheme',
  'credentials',
  'too_long',
  'port',
  'local_name',
  'single_label',
  'lan_not_allowed',
];

/** Closed list of the `kind` values of a rejected network command (§11.4), plus the two local ones. */
export type NetAccessErrorKind =
  | 'invalid_input'
  | 'forbidden_url'
  | 'forbidden_address'
  | 'private_name'
  | 'dns'
  | 'already_exists'
  | 'limit_reached'
  | 'declined'
  | 'dialog_busy'
  | 'window_hidden'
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
  | 'corrupt_data'
  | 'unknown';

export const NET_ACCESS_ERROR_KINDS: readonly NetAccessErrorKind[] = [
  'invalid_input',
  'forbidden_url',
  'forbidden_address',
  'private_name',
  'dns',
  'already_exists',
  'limit_reached',
  'declined',
  'dialog_busy',
  'window_hidden',
  'not_found',
  'wrong_kind',
  'client_unavailable',
  'network',
  'timeout',
  'upstream_status',
  'blocked',
  'too_many_redirects',
  'insecure_redirect',
  'too_large',
  'not_a_feed',
  'invalid_response',
  'throttled',
  'busy',
  'unavailable',
  'storage',
  'corrupt_data',
  'unknown',
];

export interface NetAccessErrorDetails {
  readonly cause?: unknown;
  /** `forbidden_url` only. */
  readonly reason?: ForbiddenUrlReason;
  /** `invalid_input` only. */
  readonly field?: string;
  /** `already_exists`: id of the target that already holds this identity. */
  readonly existingId?: string;
  /** `dialog_busy`, `blocked`, `throttled`, `upstream_status`. */
  readonly retryAfterMs?: number;
  readonly status?: number;
}

/** Normalized error of the network access commands. The raw Rust payload is kept in `cause`. */
export class NetAccessError extends Error {
  readonly kind: NetAccessErrorKind;
  readonly reason?: ForbiddenUrlReason;
  readonly field?: string;
  readonly existingId?: string;
  readonly retryAfterMs?: number;
  readonly status?: number;

  constructor(kind: NetAccessErrorKind, message: string, details: NetAccessErrorDetails = {}) {
    super(message, { cause: details.cause });
    this.name = 'NetAccessError';
    this.kind = kind;
    this.reason = details.reason;
    this.field = details.field;
    this.existingId = details.existingId;
    this.retryAfterMs = details.retryAfterMs;
    this.status = details.status;
  }
}
