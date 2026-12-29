import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { provideAppI18n } from '../i18n';
import { backupErrorText } from './backup-error-text';

async function transloco(): Promise<TranslocoService> {
  TestBed.configureTestingModule({ providers: [provideAppI18n()] });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  return TestBed.inject(TranslocoService);
}

describe('backupErrorText', () => {
  it.each([
    [10_000, '10 s'],
    [1, '1 s'],
    [0, '1 s'],
  ])('dialog_busy with %i ms mentions %s', async (retryAfterMs, seconds) => {
    const text = backupErrorText(await transloco(), { kind: 'dialog_busy', retryAfterMs });
    expect(text).toContain(`Réessayez dans ${seconds}`);
  });

  it.each(['declined', 'window_hidden', 'invalid_time_zone'] as const)(
    'translates %s and never shows the key',
    async (kind) => {
      const text = backupErrorText(await transloco(), { kind });
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toContain('backup.errors');
    },
  );
});
