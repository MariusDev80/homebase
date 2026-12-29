import {
  AppLauncherError,
  APP_LAUNCHER_ERROR_KINDS,
  UNSUPPORTED_FILE_REASONS,
} from '../../data/app-launchers';
import fr from '../i18n/fr.json';
import { appLauncherMessage, appLauncherMessageSeverity } from './app-launcher-messages';

function lookup(path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node !== null && typeof node === 'object'
          ? (node as Record<string, unknown>)[part]
          : undefined,
      fr,
    );
}

describe('appLauncherMessage', () => {
  it.each(
    APP_LAUNCHER_ERROR_KINDS.filter((kind) => kind !== 'cancelled' && kind !== 'unsupported_file'),
  )('gives %s a French message', (kind) => {
    const message = appLauncherMessage(new AppLauncherError(kind, ''));
    expect(message).not.toBeNull();
    expect(typeof lookup(message?.key ?? '')).toBe('string');
  });

  it.each(UNSUPPORTED_FILE_REASONS)('gives the reason %s its own message', (reason) => {
    const message = appLauncherMessage(new AppLauncherError('unsupported_file', '', { reason }));
    expect(typeof lookup(message?.key ?? '')).toBe('string');
  });

  it('shows nothing for cancelled and reads anything else as unknown', () => {
    expect(appLauncherMessage(new AppLauncherError('cancelled', ''))).toBeNull();
    expect(appLauncherMessage(new Error('x'))?.key).toBe('apps.errors.unknown');
  });

  it('rounds the wait up to whole seconds', () => {
    const busy = (retryAfterMs: number) =>
      appLauncherMessage(new AppLauncherError('dialog_busy', '', { retryAfterMs }))?.params;
    expect(busy(8200)).toEqual({ s: 9 });
    expect(busy(0)).toEqual({ s: 1 });
  });

  it('reads declined as information and retryable refusals as attention', () => {
    expect(appLauncherMessageSeverity(new AppLauncherError('declined', ''))).toBe('info');
    expect(appLauncherMessageSeverity(new AppLauncherError('dialog_busy', ''))).toBe('attention');
    expect(appLauncherMessageSeverity(new AppLauncherError('storage', ''))).toBe('danger');
    expect(appLauncherMessageSeverity('x')).toBe('danger');
  });
});
