import { AppLauncherError } from '../../data/app-launchers';
import type { AppLauncherErrorKind, UnsupportedFileReason } from '../../data/app-launchers';

/** i18n key of each error kind (spec §8.5), one per kind; `unsupported_file` has one per reason. */
const KEYS: Readonly<Record<Exclude<AppLauncherErrorKind, 'cancelled'>, string>> = {
  declined: 'apps.errors.declined',
  dialog_busy: 'apps.errors.dialogBusy',
  window_hidden: 'apps.errors.windowHidden',
  unsupported_file: 'apps.errors.unsupportedFile.path',
  already_exists: 'apps.errors.alreadyExists',
  limit_reached: 'apps.errors.limitReached',
  missing: 'apps.errors.missing',
  changed: 'apps.errors.changed',
  unconfirmed: 'apps.errors.unconfirmed',
  throttled: 'apps.errors.throttled',
  elevation_required: 'apps.errors.elevationRequired',
  launch_failed: 'apps.errors.launchFailed',
  unavailable: 'apps.errors.unavailable',
  not_found: 'apps.errors.notFound',
  busy: 'apps.errors.busy',
  storage: 'apps.errors.storage',
  invalid_input: 'apps.errors.invalidInput',
  corrupt_data: 'apps.errors.corruptData',
  unknown: 'apps.errors.unknown',
};

const REASON_KEYS: Readonly<Record<UnsupportedFileReason, string>> = {
  extension: 'extension',
  network: 'network',
  path: 'path',
  link: 'link',
  not_a_file: 'notAFile',
  empty: 'empty',
  offline: 'offline',
};

export interface AppLauncherMessage {
  readonly key: string;
  readonly params: Readonly<Record<string, number>>;
}

/** Wait shown by `dialog_busy` and `throttled`, in whole seconds (at least 1). */
function seconds(error: AppLauncherError): number {
  return Math.max(1, Math.ceil((error.retryAfterMs ?? 0) / 1000));
}

/**
 * Message of a command failure, or null when nothing must be shown (`cancelled`: the user closed
 * the file picker). Anything that is not an AppLauncherError reads as `unknown`.
 */
export function appLauncherMessage(
  error: unknown,
  action: 'request' | 'reconfirm' = 'request',
): AppLauncherMessage | null {
  if (!(error instanceof AppLauncherError)) return { key: KEYS.unknown, params: {} };
  if (error.kind === 'cancelled') return null;
  if (error.kind === 'declined' && action === 'reconfirm') {
    return { key: 'apps.errors.declinedReconfirm', params: {} };
  }
  if (error.kind === 'unsupported_file') {
    return {
      key: `apps.errors.unsupportedFile.${REASON_KEYS[error.reason ?? 'path']}`,
      params: {},
    };
  }
  return { key: KEYS[error.kind], params: { s: seconds(error) } };
}

export type AppLauncherMessageSeverity = 'info' | 'attention' | 'danger';

/** `declined` is a choice, not a failure; busy dialog and hidden window only ask to retry. */
export function appLauncherMessageSeverity(error: unknown): AppLauncherMessageSeverity {
  if (!(error instanceof AppLauncherError)) return 'danger';
  if (error.kind === 'declined') return 'info';
  if (
    error.kind === 'dialog_busy' ||
    error.kind === 'window_hidden' ||
    error.kind === 'throttled' ||
    error.kind === 'unavailable'
  ) {
    return 'attention';
  }
  return 'danger';
}
