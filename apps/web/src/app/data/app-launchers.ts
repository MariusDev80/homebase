// Programs the user allowed Homebase to launch (spec app-launchers §6, §8.1). Imported directly, not
// through the data barrel: only the lazy settings section and the lazy `core/apps` service use it, so
// it stays out of the initial bundle. No Tauri import here (see data/tauri/).
import * as v from 'valibot';
import { hasInstantShape } from './time-formats';

export type AppLauncherStatus = 'ready' | 'changed' | 'missing' | 'unconfirmed' | 'invalid';

export const APP_LAUNCHER_STATUSES: readonly AppLauncherStatus[] = [
  'ready',
  'changed',
  'missing',
  'unconfirmed',
  'invalid',
];

/** Shown only for these two states: they can be confirmed again in Settings. */
export function canReconfirm(status: AppLauncherStatus): boolean {
  return status === 'changed' || status === 'unconfirmed';
}

/** A stored program as returned by `app_launcher_*` (spec §6.1). The path is for display only. */
export interface AppLauncher {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly fileName: string;
  readonly status: AppLauncherStatus;
  /** Standard base64 of a PNG produced by Rust, or null (no icon, or `unconfirmed`). */
  readonly iconPng: string | null;
  readonly consentedAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Longest label (UTF-16 code units, like the Rust check). */
export const APP_LAUNCHER_LABEL_MAX = 80;
export const APP_LAUNCHER_PATH_MAX = 1024;
export const APP_LAUNCHER_FILE_NAME_MAX = 260;
/** Rust refuses a 31st program. */
export const APP_LAUNCHER_LIMIT = 30;

export type UnsupportedFileReason =
  'extension' | 'network' | 'path' | 'link' | 'not_a_file' | 'empty' | 'offline';

export const UNSUPPORTED_FILE_REASONS: readonly UnsupportedFileReason[] = [
  'extension',
  'network',
  'path',
  'link',
  'not_a_file',
  'empty',
  'offline',
];

/** Closed list of the `kind` values of a rejected command (spec §6.2), plus the two local ones. */
export type AppLauncherErrorKind =
  | 'invalid_input'
  | 'not_found'
  | 'limit_reached'
  | 'already_exists'
  | 'cancelled'
  | 'declined'
  | 'dialog_busy'
  | 'window_hidden'
  | 'unsupported_file'
  | 'missing'
  | 'changed'
  | 'unconfirmed'
  | 'throttled'
  | 'elevation_required'
  | 'launch_failed'
  | 'busy'
  | 'unavailable'
  | 'storage'
  | 'corrupt_data'
  | 'unknown';

export const APP_LAUNCHER_ERROR_KINDS: readonly AppLauncherErrorKind[] = [
  'invalid_input',
  'not_found',
  'limit_reached',
  'already_exists',
  'cancelled',
  'declined',
  'dialog_busy',
  'window_hidden',
  'unsupported_file',
  'missing',
  'changed',
  'unconfirmed',
  'throttled',
  'elevation_required',
  'launch_failed',
  'busy',
  'unavailable',
  'storage',
  'corrupt_data',
  'unknown',
];

export interface AppLauncherErrorDetails {
  readonly cause?: unknown;
  /** `unsupported_file` only. */
  readonly reason?: UnsupportedFileReason;
  /** `invalid_input` only. */
  readonly field?: string;
  /** `already_exists`: id of the program already in the list. */
  readonly existingId?: string;
  /** `dialog_busy`, `throttled`. */
  readonly retryAfterMs?: number;
}

/** Normalized error of the app launcher commands. The raw Rust payload is kept in `cause`. */
export class AppLauncherError extends Error {
  readonly kind: AppLauncherErrorKind;
  readonly reason?: UnsupportedFileReason;
  readonly field?: string;
  readonly existingId?: string;
  readonly retryAfterMs?: number;

  constructor(kind: AppLauncherErrorKind, message: string, details: AppLauncherErrorDetails = {}) {
    super(message, { cause: details.cause });
    this.name = 'AppLauncherError';
    this.kind = kind;
    this.reason = details.reason;
    this.field = details.field;
    this.existingId = details.existingId;
    this.retryAfterMs = details.retryAfterMs;
  }
}

// Tauri rejects with a plain string when an argument cannot be deserialized (wrong type,
// unknown field): "invalid args `id` for command `...`: ...".
const INVALID_ARGS_MARKER = 'invalid args `';

const KNOWN_KINDS: ReadonlySet<string> = new Set(
  APP_LAUNCHER_ERROR_KINDS.filter((kind) => kind !== 'corrupt_data' && kind !== 'unknown'),
);
const KNOWN_REASONS: ReadonlySet<string> = new Set(UNSUPPORTED_FILE_REASONS);

function field(error: object, key: string): unknown {
  return (error as Record<string, unknown>)[key];
}

function text(error: unknown): string | undefined {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return undefined;
}

/**
 * Closed translation of a rejection of an `app_launcher_*` command (spec §6.2, §8.1): an unknown
 * `reason` becomes `path`, an unknown `kind` becomes `unknown`.
 */
export function translateAppLauncherError(error: unknown): AppLauncherError {
  if (error instanceof AppLauncherError) return error;
  if (text(error)?.includes(INVALID_ARGS_MARKER) === true) {
    return new AppLauncherError('invalid_input', 'Command arguments were rejected', {
      cause: error,
    });
  }
  if (typeof error === 'object' && error !== null) {
    const kind = field(error, 'kind');
    if (typeof kind === 'string' && KNOWN_KINDS.has(kind)) {
      const reason = field(error, 'reason');
      const id = field(error, 'id');
      const fieldName = field(error, 'field');
      const retryAfterMs = field(error, 'retryAfterMs');
      return new AppLauncherError(kind as AppLauncherErrorKind, `Command failed (${kind})`, {
        cause: error,
        reason:
          kind === 'unsupported_file'
            ? typeof reason === 'string' && KNOWN_REASONS.has(reason)
              ? (reason as UnsupportedFileReason)
              : 'path'
            : undefined,
        field: typeof fieldName === 'string' ? fieldName : undefined,
        existingId: typeof id === 'string' ? id : undefined,
        retryAfterMs: typeof retryAfterMs === 'number' ? retryAfterMs : undefined,
      });
    }
  }
  return new AppLauncherError('unknown', 'Command failed (unexpected error)', { cause: error });
}

// ---- Validation of the Rust responses ------------------------------------------------------------

/** Longest base64 of a 16 384-byte PNG (4 * ceil(16384 / 3)). */
export const APP_ICON_BASE64_MAX = 21_848;
/** Shortest value accepted (a PNG is at least 57 bytes: 76 characters in practice). */
export const APP_ICON_BASE64_MIN = 16;
/** `iVBORw0KGgo` is the PNG signature in base64: anything else is not a PNG. */
const PNG_BASE64 = /^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const between = (min: number, max: number) =>
  v.pipe(
    v.string(),
    v.check((value) => value.length >= min && value.length <= max),
  );

/**
 * 1 to `max` code points: the V10 bound, which is what a restored archive is checked against. Rust
 * writes at most 80 UTF-16 units; a forged label of 41 to 80 astral characters must not take the whole
 * list down (spec §16.8).
 */
const codePoints = (min: number, max: number) =>
  v.pipe(
    v.string(),
    v.check((value) => {
      const length = [...value].length;
      return length >= min && length <= max;
    }),
  );

const iconSchema = v.nullable(
  v.pipe(
    v.string(),
    v.check(
      (value) =>
        value.length >= APP_ICON_BASE64_MIN &&
        value.length <= APP_ICON_BASE64_MAX &&
        value.length % 4 === 0 &&
        PNG_BASE64.test(value),
    ),
  ),
);

const instant = () => v.pipe(v.string(), v.check(hasInstantShape));

const appLauncherSchema = v.strictObject({
  id: v.pipe(v.string(), v.regex(UUID)),
  label: codePoints(1, APP_LAUNCHER_LABEL_MAX),
  path: between(1, APP_LAUNCHER_PATH_MAX),
  fileName: between(1, APP_LAUNCHER_FILE_NAME_MAX),
  status: v.picklist(APP_LAUNCHER_STATUSES),
  iconPng: iconSchema,
  consentedAt: instant(),
  createdAt: instant(),
  updatedAt: instant(),
});

function corrupt(): AppLauncherError {
  return new AppLauncherError('corrupt_data', 'Unexpected AppLauncher shape from Rust');
}

/** Checks one Rust AppLauncherDto; an unknown key or any invalid value is `corrupt_data`. */
export function parseAppLauncher(value: unknown): AppLauncher {
  const result = v.safeParse(appLauncherSchema, value);
  if (!result.success) throw corrupt();
  return result.output;
}

export function parseAppLauncherList(value: unknown): AppLauncher[] {
  if (!Array.isArray(value)) throw corrupt();
  return value.map(parseAppLauncher);
}

// ---- Icon ----------------------------------------------------------------------------------------

export const APP_ICON_SRC_PREFIX = 'data:image/png;base64,';

/**
 * The only way to build an image source from `iconPng` (spec §8.1): the constant prefix and the value
 * validated by `parseAppLauncher`, nothing else. Never bypass the Angular sanitizer with it.
 */
export function appIconSrc(item: Pick<AppLauncher, 'iconPng'>): string | null {
  return item.iconPng === null ? null : APP_ICON_SRC_PREFIX + item.iconPng;
}
