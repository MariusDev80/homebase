import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { of } from 'rxjs';
import { provideAppI18n } from '../../core/i18n';
import {
  FakeAppLauncherRepository,
  TINY_PNG_BASE64,
  fakeAppId,
} from '../../core/testing/fake-app-launcher.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { SYSTEM_TIME_ZONE_READER } from '../../core/time';
import { SETTINGS_REPOSITORY } from '../../data';
import { AppLauncherError } from '../../data/app-launchers';
import type { AppLauncherErrorKind, UnsupportedFileReason } from '../../data/app-launchers';
import { APP_LAUNCHER_REPOSITORY } from '../../data/app-launchers.tokens';
import { AppLauncherSettingsComponent } from './app-launcher-settings.component';

/** Every kind of §8.5 (cancelled shows nothing) with its message. */
const MESSAGES: readonly (readonly [AppLauncherErrorKind, string, UnsupportedFileReason?])[] = [
  ['declined', 'Ajout annulé.'],
  ['dialog_busy', 'Réessayez dans 3 s.'],
  ['window_hidden', 'Affichez la fenêtre de Homebase pour lancer un programme.'],
  ['unsupported_file', 'Seuls les programmes .exe sont acceptés.', 'extension'],
  ['unsupported_file', 'lecteur réseau ne sont pas acceptés', 'network'],
  ['unsupported_file', 'un lien, un alias', 'link'],
  ['unsupported_file', 'fichier OneDrive à la demande', 'offline'],
  ['unsupported_file', 'Ce fichier ne peut pas être utilisé.', 'path'],
  ['unsupported_file', 'Ce fichier ne peut pas être utilisé.', 'not_a_file'],
  ['unsupported_file', 'Ce fichier ne peut pas être utilisé.', 'empty'],
  ['already_exists', 'Ce programme est déjà dans la liste.'],
  ['limit_reached', '30 programmes au plus.'],
  ['missing', 'Programme introuvable'],
  ['changed', 'Ce programme a changé depuis votre accord.'],
  ['unconfirmed', 'Accord à confirmer sur ce PC.'],
  ['throttled', 'Lancement déjà demandé'],
  ['elevation_required', 'Homebase ne lance pas de programme en administrateur'],
  ['launch_failed', "Windows n'a pas pu lancer ce programme."],
  [
    'unavailable',
    'Indisponible (restauration en attente de redémarrage, ou application lancée hors Homebase).',
  ],
  ['not_found', "Ce programme n'est plus dans la liste."],
  ['busy', 'Base occupée, réessayez.'],
  ['storage', 'Enregistrement impossible.'],
  ['invalid_input', 'Valeur refusée.'],
  ['corrupt_data', 'Données des applications illisibles.'],
  ['unknown', 'Erreur inattendue.'],
];

async function setup(
  prepare?: (repo: FakeAppLauncherRepository) => void,
  queryApp: string | null = null,
) {
  const repo = new FakeAppLauncherRepository();
  prepare?.(repo);
  TestBed.configureTestingModule({
    providers: [
      provideAppI18n(),
      { provide: APP_LAUNCHER_REPOSITORY, useValue: repo },
      { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
      { provide: SYSTEM_TIME_ZONE_READER, useValue: () => 'Europe/Paris' },
      {
        provide: ActivatedRoute,
        useValue: {
          queryParamMap: of(convertToParamMap(queryApp === null ? {} : { app: queryApp })),
        },
      },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(AppLauncherSettingsComponent);
  const el = fixture.nativeElement as HTMLElement;
  document.body.appendChild(el);
  const settle = async (): Promise<void> => {
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  fixture.detectChanges();
  await settle();
  const q = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
    el.querySelector<T>(`[data-testid="${id}"]`);
  const all = (id: string): HTMLElement[] =>
    Array.from(el.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`));
  const text = (id: string): string => q(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const click = async (id: string, scope: ParentNode = el): Promise<void> => {
    const node = scope.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    if (node === null) throw new Error(`missing ${id}`);
    node.click();
    await settle();
  };
  const row = (id: string): HTMLElement => {
    const found = all('app-row').find((li) => li.dataset['appId'] === id);
    if (found === undefined) throw new Error(`no row ${id}`);
    return found;
  };
  return { repo, fixture, el, q, all, text, click, row, settle };
}

describe('AppLauncherSettingsComponent', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('shows the empty state and the anchor', async () => {
    const { q, el } = await setup();
    expect(q('apps-empty')).not.toBeNull();
    expect(q('app-add')).not.toBeNull();
    expect(el.querySelector('section#apps')).not.toBeNull();
  });

  it('lists the programs with state, path, consent date and bidi-isolated label', async () => {
    const { all, row } = await setup((repo) => {
      repo.seed({ label: 'Bloc-notes', path: 'C:\\Windows\\notepad.exe' });
      repo.seed({ label: 'Vieux', status: 'changed' });
      repo.seed({ label: 'Perdu', status: 'missing' });
      repo.seed({ label: 'Autre', status: 'unconfirmed' });
      repo.seed({ label: 'Alias', status: 'invalid' });
    });
    expect(all('app-row')).toHaveLength(5);
    const first = row(fakeAppId(1));
    expect(first.querySelector('bdi')?.textContent).toBe('Bloc-notes');
    expect(first.querySelector('[data-testid="app-path"]')?.getAttribute('title')).toBe(
      'C:\\Windows\\notepad.exe',
    );
    expect(first.querySelector('[data-testid="app-status"]')?.textContent).toContain('Prêt');
    expect(first.querySelector('[data-testid="app-consented"]')?.textContent).toContain(
      'Autorisé le',
    );
    const states = all('app-status').map((s) => s.textContent?.replace(/\s+/g, ' ').trim());
    expect(states).toEqual([
      'Prêt',
      'A changé',
      'Introuvable',
      'À confirmer',
      'Non pris en charge',
    ]);
  });

  it('offers "Vérifier et autoriser" only for changed and unconfirmed', async () => {
    const { row } = await setup((repo) => {
      for (const status of ['ready', 'changed', 'missing', 'unconfirmed', 'invalid'] as const) {
        repo.seed({ status });
      }
    });
    const has = (n: number) =>
      row(fakeAppId(n)).querySelector('[data-testid="app-reconfirm"]') !== null;
    expect([1, 2, 3, 4, 5].map(has)).toEqual([false, true, false, true, false]);
  });

  it('renders an icon as an img with the data URL, else the initial badge', async () => {
    const { row } = await setup((repo) => {
      repo.seed({ label: 'Avec', iconPng: TINY_PNG_BASE64 });
      repo.seed({ label: 'Sans' });
    });
    const img = row(fakeAppId(1)).querySelector('img');
    expect(img?.getAttribute('src')).toBe('data:image/png;base64,' + TINY_PNG_BASE64);
    expect(img?.getAttribute('alt')).toBe('');
    expect(row(fakeAppId(2)).querySelector('img')).toBeNull();
    expect(row(fakeAppId(2)).querySelector('[data-testid="app-initial"]')?.textContent).toContain(
      'S',
    );
  });

  it('falls back to the initial badge when the image fails to load', async () => {
    const { row, settle } = await setup((repo) => {
      repo.seed({ label: 'Avec', iconPng: TINY_PNG_BASE64 });
    });
    row(fakeAppId(1)).querySelector('img')?.dispatchEvent(new Event('error'));
    await settle();
    expect(row(fakeAppId(1)).querySelector('img')).toBeNull();
    expect(row(fakeAppId(1)).querySelector('[data-testid="app-initial"]')).not.toBeNull();
  });

  it('adds a program with the user time zone, and disables the button while pending', async () => {
    let release: () => void = () => undefined;
    const { repo, q, all, click, settle } = await setup((r) => {
      r.dialog = new Promise<void>((resolve) => (release = resolve));
    });
    const pending = click('app-add');
    await settle();
    expect(q<HTMLButtonElement>('app-add')?.disabled).toBe(true);
    expect(q('apps-waiting')).not.toBeNull();
    release();
    await pending;
    await settle();
    expect(repo.calls).toEqual([
      { method: 'list', args: [] },
      { method: 'request', args: ['Europe/Paris'] },
    ]);
    expect(all('app-row')).toHaveLength(1);
    expect(q<HTMLButtonElement>('app-add')?.disabled).toBe(false);
    expect(q('apps-waiting')).toBeNull();
  });

  it('ignores a second click while a request is pending', async () => {
    let release: () => void = () => undefined;
    const { repo, q, click, settle } = await setup((r) => {
      r.dialog = new Promise<void>((resolve) => (release = resolve));
    });
    const pending = click('app-add');
    await settle();
    q('app-add')?.click();
    release();
    await pending;
    expect(repo.calls.filter((c) => c.method === 'request')).toHaveLength(1);
  });

  it('shows nothing when the picker is cancelled', async () => {
    const { repo, q, click } = await setup();
    repo.nextFailure = new AppLauncherError('cancelled', '');
    await click('app-add');
    expect(q('app-error')).toBeNull();
  });

  it('shows the message of the dialog_busy wait', async () => {
    const { repo, text, click } = await setup();
    repo.nextFailure = new AppLauncherError('dialog_busy', '', { retryAfterMs: 8200 });
    await click('app-add');
    expect(text('app-error')).toContain('Réessayez dans 9 s.');
  });

  it.each(MESSAGES)(
    'shows the French message of %s on add (%s)',
    async (kind, expected, reason) => {
      const { repo, text, click } = await setup();
      repo.nextFailure = new AppLauncherError(kind as AppLauncherErrorKind, '', {
        reason: reason as UnsupportedFileReason | undefined,
        retryAfterMs: 3000,
      });
      await click('app-add');
      expect(text('app-error')).toContain(expected);
      expect(text('app-error')).not.toContain('apps.errors');
    },
  );

  it('disables adding at the limit of 30 programs', async () => {
    const { q } = await setup((repo) => {
      for (let i = 0; i < 30; i++) repo.seed();
    });
    expect(q<HTMLButtonElement>('app-add')?.disabled).toBe(true);
    expect(q('apps-limit')?.textContent).toContain('30 programmes au plus');
  });

  it('reconfirms through the dialog and replaces the row', async () => {
    const { repo, row, click, settle } = await setup((r) => {
      r.seed({ status: 'changed' });
    });
    await click('app-reconfirm', row(fakeAppId(1)));
    await settle();
    expect(repo.calls.at(-1)).toEqual({
      method: 'reconfirm',
      args: [fakeAppId(1), 'Europe/Paris'],
    });
    expect(row(fakeAppId(1)).querySelector('[data-testid="app-reconfirm"]')).toBeNull();
    expect(row(fakeAppId(1)).textContent).toContain('Prêt');
  });

  it('renames inline, refuses an empty name without a call', async () => {
    const { repo, q, row, click, settle } = await setup((r) => {
      r.seed({ label: 'Ancien' });
    });
    await click('app-rename', row(fakeAppId(1)));
    const input = q<HTMLInputElement>('app-rename-input');
    expect(input?.value).toBe('Ancien');
    expect(input?.getAttribute('maxlength')).toBe('80');
    input!.value = '   ';
    input!.dispatchEvent(new Event('input'));
    await click('app-rename-save');
    expect(q('app-name-error')?.textContent).toContain('Le nom ne peut pas être vide.');
    expect(q('app-rename-input')?.getAttribute('aria-invalid')).toBe('true');
    expect(q('app-rename-input')?.getAttribute('aria-describedby')).toBe('app-name-error');
    expect(repo.calls.some((c) => c.method === 'rename')).toBe(false);
    input!.value = ' Nouveau ';
    input!.dispatchEvent(new Event('input'));
    await click('app-rename-save');
    await settle();
    expect(repo.calls.at(-1)).toEqual({ method: 'rename', args: [fakeAppId(1), 'Nouveau'] });
    expect(q('app-label')?.textContent).toBe('Nouveau');
    expect(q('app-rename-form')).toBeNull();
  });

  it.each(['\u2028', '\u2060', '\u061C', '\u180E'])(
    'refuses a name with U+%s without a call',
    async (c) => {
      const { repo, q, row, click } = await setup((r) => {
        r.seed({ label: 'Ancien' });
      });
      await click('app-rename', row(fakeAppId(1)));
      const input = q<HTMLInputElement>('app-rename-input');
      input!.value = `a${c}b`;
      input!.dispatchEvent(new Event('input'));
      await click('app-rename-save');
      expect(q('app-name-error')?.textContent).toContain('caractère de contrôle');
      expect(repo.calls.some((c2) => c2.method === 'rename')).toBe(false);
    },
  );

  it('isolates the label in the remove confirmation and the aria-labels (U+202E)', async () => {
    const { q, row, click } = await setup((r) => {
      r.seed({ label: 'a\u202Eb' });
    });
    const r = row(fakeAppId(1));
    const labels = ['app-rename', 'app-remove'].map((id) =>
      r.querySelector(`[data-testid="${id}"]`)?.getAttribute('aria-label'),
    );
    for (const l of labels) expect(l).toContain('\u2068a\u202Eb\u2069');
    await click('app-remove', r);
    const group = q('app-remove-confirm');
    expect(group?.textContent).toContain('\u2068a\u202Eb\u2069');
    const named = group?.getAttribute('aria-labelledby');
    expect(named).not.toBeNull();
    expect(document.getElementById(named ?? '')?.textContent).toContain('Retirer');
  });

  it('keeps the form of row B when the rename of row A completes', async () => {
    let release: () => void = () => undefined;
    const { repo, q, all, row, click, settle } = await setup((r) => {
      r.seed({ label: 'A' });
      r.seed({ label: 'B' });
      r.renameGate = new Promise<void>((resolve) => (release = resolve));
    });
    await click('app-rename', row(fakeAppId(1)));
    const input = q<HTMLInputElement>('app-rename-input')!;
    input.value = 'A2';
    input.dispatchEvent(new Event('input'));
    const pending = click('app-rename-save');
    await settle();
    const other = row(fakeAppId(2)).querySelector<HTMLButtonElement>('[data-testid="app-rename"]');
    expect(other?.disabled).toBe(true);
    other?.click();
    release();
    await pending;
    await settle();
    expect(repo.apps[0].label).toBe('A2');
    expect(all('app-rename-form').length).toBe(0);
  });

  it('shows "Autorisation non renouvelée." when a reconfirmation is declined', async () => {
    const { repo, text, row, click } = await setup((r) => {
      r.seed({ status: 'changed' });
    });
    repo.nextFailure = new AppLauncherError('declined', '');
    await click('app-reconfirm', row(fakeAppId(1)));
    expect(text('app-error')).toContain('Autorisation non renouvelée.');
  });

  it('cancels a rename without a call', async () => {
    const { repo, q, row, click } = await setup((r) => {
      r.seed({ label: 'Ancien' });
    });
    await click('app-rename', row(fakeAppId(1)));
    await click('app-rename-cancel');
    expect(q('app-rename-form')).toBeNull();
    expect(repo.calls.some((c) => c.method === 'rename')).toBe(false);
  });

  it('removes only after a confirmation', async () => {
    const { repo, q, all, row, click } = await setup((r) => {
      r.seed({ label: 'Ancien' });
    });
    await click('app-remove', row(fakeAppId(1)));
    expect(q('app-remove-confirm')?.textContent).toContain('Ancien');
    expect(repo.calls.some((c) => c.method === 'remove')).toBe(false);
    await click('app-remove-no');
    expect(q('app-remove-confirm')).toBeNull();
    expect(all('app-row')).toHaveLength(1);
    await click('app-remove', row(fakeAppId(1)));
    await click('app-remove-yes');
    expect(repo.calls.at(-1)).toEqual({ method: 'remove', args: [fakeAppId(1)] });
    expect(all('app-row')).toHaveLength(0);
    expect(q('apps-empty')).not.toBeNull();
  });

  it('shows the section as unavailable outside Tauri, without add button', async () => {
    const { q, text } = await setup((repo) => {
      repo.nextFailure = new AppLauncherError('unavailable', '');
    });
    expect(text('apps-load-error')).toContain(
      'Indisponible (restauration en attente de redémarrage, ou application lancée hors Homebase).',
    );
    expect(q('app-add')).toBeNull();
  });

  it('offers a retry on a read failure', async () => {
    const { repo, q, all, settle } = await setup((r) => {
      r.seed();
      r.nextFailure = new AppLauncherError('storage', '');
    });
    expect(q('apps-load-error')).not.toBeNull();
    const retry = q('apps-load-error')?.querySelector('button');
    expect(retry).not.toBeNull();
    retry?.click();
    await settle();
    expect(repo.calls.filter((c) => c.method === 'list').length).toBeGreaterThanOrEqual(2);
    expect(all('app-row').length).toBeGreaterThan(0);
  });

  describe('?app=<id>', () => {
    it('focuses the reconfirm button of the row, without calling reconfirm', async () => {
      const { repo } = await setup((r) => {
        r.seed({ status: 'ready' });
        r.seed({ status: 'changed' });
      }, fakeAppId(2));
      await Promise.resolve();
      const active = document.activeElement as HTMLElement | null;
      expect(active?.dataset['testid']).toBe('app-reconfirm');
      expect(active?.closest('[data-testid="app-row"]')?.getAttribute('data-app-id')).toBe(
        fakeAppId(2),
      );
      expect(repo.calls.some((c) => c.method === 'reconfirm')).toBe(false);
    });

    it('focuses the row itself when it has no reconfirm button', async () => {
      await setup((r) => {
        r.seed({ status: 'missing' });
      }, fakeAppId(1));
      const active = document.activeElement as HTMLElement | null;
      expect(active?.dataset['testid']).toBe('app-row');
    });

    it.each([['not-a-uuid'], [fakeAppId(99)], ['']])('ignores %s', async (value) => {
      const { repo } = await setup((r) => {
        r.seed({ status: 'changed' });
      }, value);
      const active = document.activeElement as HTMLElement | null;
      expect(active?.dataset['testid']).not.toBe('app-reconfirm');
      expect(repo.calls.some((c) => c.method === 'reconfirm')).toBe(false);
    });
  });
});
