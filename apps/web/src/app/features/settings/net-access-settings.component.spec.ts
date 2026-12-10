import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideAppI18n } from '../../core/i18n';
import { FakeNetAccessRepository } from '../../core/testing/fake-net-access.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { SYSTEM_TIME_ZONE_READER } from '../../core/time';
import { SETTINGS_REPOSITORY } from '../../data';
import { NetAccessError } from '../../data/net-access';
import { NET_ACCESS_REPOSITORY } from '../../data/net.tokens';
import { NetAccessSettingsComponent } from './net-access-settings.component';

async function setup(prepare?: (repo: FakeNetAccessRepository) => void) {
  const repo = new FakeNetAccessRepository();
  prepare?.(repo);
  TestBed.configureTestingModule({
    providers: [
      provideAppI18n(),
      { provide: NET_ACCESS_REPOSITORY, useValue: repo },
      { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
      { provide: SYSTEM_TIME_ZONE_READER, useValue: () => 'Europe/Paris' },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(NetAccessSettingsComponent);
  const el = fixture.nativeElement as HTMLElement;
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
  const text = (id: string): string => q(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const click = async (id: string): Promise<void> => {
    const node = q(id);
    if (node === null) throw new Error(`missing ${id}`);
    node.click();
    await settle();
  };
  const type = async (id: string, value: string): Promise<void> => {
    const input = q<HTMLInputElement>(id);
    if (input === null) throw new Error(`missing ${id}`);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  };
  const choose = async (id: string, value: string): Promise<void> => {
    const select = q<HTMLSelectElement>(id);
    if (select === null) throw new Error(`missing ${id}`);
    select.value = value;
    select.dispatchEvent(new Event('change'));
    await settle();
  };
  return { repo, el, q, text, click, type, choose, settle };
}

const NAS = {
  kind: 'http_probe',
  scope: 'lan',
  label: 'NAS',
  url: 'http://192.168.0.253/',
  host: '192.168.0.253',
} as const;

describe('NetAccessSettingsComponent', () => {
  it('shows the empty state', async () => {
    const { q } = await setup();
    expect(q('net-empty')).not.toBeNull();
    expect(q('net-add')).not.toBeNull();
  });

  it('lists the targets with the LAN badge, the address and the consent date', async () => {
    const { el, q, text } = await setup((repo) => {
      repo.seed(NAS);
      repo.seed({ kind: 'feed', label: 'SkyBlock', url: 'https://hypixel.net/x.rss' });
    });
    const rows = el.querySelectorAll('[data-testid="net-target-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('NAS');
    expect(rows[0].textContent).toContain('Réseau local');
    expect(rows[0].textContent).toContain('192.168.0.253:80');
    expect(rows[0].textContent).toContain('HTTP (non chiffré)');
    expect(rows[1].querySelector('[data-testid="net-target-lan"]')).toBeNull();
    expect(rows[1].textContent).toContain('Flux');
    expect(text('net-target-consented')).toContain('Autorisé le');
    expect(q('net-empty')).toBeNull();
  });

  it('adds a LAN target: request with the built input, no scope', async () => {
    const { repo, el, click, type, text } = await setup();
    await click('net-add');
    await click('net-mode-lan');
    await type('net-ip', '192.168.0.253');
    await type('net-label', 'NAS');
    await click('net-save');
    const call = repo.calls.find((c) => c.method === 'request');
    expect(call?.args).toEqual([
      { kind: 'http_probe', url: 'http://192.168.0.253:80/', label: 'NAS' },
    ]);
    expect(el.querySelector('[data-testid="net-form"]')).toBeNull();
    expect(text('net-target-label')).toBe('NAS');
  });

  it('adds an internet feed and a TCP port', async () => {
    const { repo, click, type, choose } = await setup();
    await click('net-add');
    await type('net-url', 'https://hypixel.net/x.rss');
    await click('net-save');
    expect(repo.calls.at(-1)?.args).toEqual([{ kind: 'feed', url: 'https://hypixel.net/x.rss' }]);
    await click('net-add');
    await choose('net-kind', 'tcp_probe');
    await type('net-host', 'example.com');
    await type('net-port', '443');
    await click('net-save');
    expect(repo.calls.at(-1)?.args).toEqual([
      { kind: 'tcp_probe', host: 'example.com', port: 443 },
    ]);
  });

  it('shows a waiting message while the Windows dialog is open, then the result', async () => {
    const { repo, q, click, type, settle } = await setup();
    let release!: () => void;
    repo.dialog = new Promise((resolve) => (release = resolve));
    await click('net-add');
    await type('net-url', 'https://a.example/rss');
    await click('net-save');
    expect(q('net-waiting')?.textContent).toContain('fenêtre Windows');
    expect(q<HTMLButtonElement>('net-save')?.disabled).toBe(true);
    release();
    await settle();
    expect(q('net-waiting')).toBeNull();
    expect(q('net-form')).toBeNull();
    expect(repo.targets).toHaveLength(1);
  });

  it('refuses a missing field locally without calling Rust', async () => {
    const { repo, q, click } = await setup();
    await click('net-add');
    await click('net-save');
    expect(q('net-field-error-url')).not.toBeNull();
    expect(q<HTMLInputElement>('net-url')?.getAttribute('aria-describedby')).toBe('net-err-url');
    expect(repo.calls.some((c) => c.method === 'request')).toBe(false);
  });

  it('shows each error by its i18n key and keeps the form usable', async () => {
    const { repo, q, text, click, type } = await setup();
    await click('net-add');
    await type('net-url', 'http://a.example/');
    const cases: [NetAccessError, string][] = [
      [
        new NetAccessError('forbidden_url', 'x', { reason: 'scheme' }),
        'Seules les adresses https:// sont acceptées',
      ],
      [
        new NetAccessError('dialog_busy', 'x', { retryAfterMs: 1000 }),
        'réessayez dans quelques secondes',
      ],
      [new NetAccessError('window_hidden', 'x'), 'Ouvrez la fenêtre de Homebase'],
      [new NetAccessError('declined', 'x'), 'Accès non autorisé.'],
      [new NetAccessError('private_name', 'x'), 'saisissez son adresse IP'],
      [new NetAccessError('already_exists', 'x', { existingId: 'o' }), 'Cet accès existe déjà.'],
      [new NetAccessError('limit_reached', 'x'), 'Nombre maximal'],
      [new NetAccessError('storage', 'x'), 'Enregistrement impossible.'],
    ];
    for (const [error, expected] of cases) {
      repo.nextFailure = error;
      await click('net-save');
      expect(text('net-form-error')).toContain(expected);
      expect(q<HTMLButtonElement>('net-save')?.disabled).toBe(false);
      expect(q('net-form')).not.toBeNull();
    }
  });

  it('shows a refusal as neutral, not as a danger', async () => {
    const { repo, q, click, type } = await setup();
    await click('net-add');
    await type('net-url', 'https://a.example/');
    repo.nextFailure = new NetAccessError('declined', 'x');
    await click('net-save');
    const banner = q('net-form-error');
    expect(banner?.className).not.toContain('flash-danger');
    repo.nextFailure = new NetAccessError('dns', 'x');
    await click('net-save');
    expect(q('net-form-error')?.className).toContain('flash-danger');
  });

  it('renames without a dialog when only the label changes', async () => {
    const { repo, click, type, text, q } = await setup((r) => r.seed(NAS));
    await click('net-target-edit');
    expect(q<HTMLInputElement>('net-ip')?.value).toBe('192.168.0.253');
    await type('net-label', 'Mon NAS');
    await click('net-save');
    expect(repo.calls.filter((c) => c.method === 'rename')).toEqual([
      { method: 'rename', args: ['net-1', 'Mon NAS'] },
    ]);
    expect(repo.calls.some((c) => c.method === 'update')).toBe(false);
    expect(text('net-target-label')).toBe('Mon NAS');
  });

  it('updates when the address changes, keeping the id', async () => {
    const { repo, click, type } = await setup((r) => r.seed(NAS));
    await click('net-target-edit');
    await type('net-port', '8080');
    await click('net-save');
    expect(repo.calls.find((c) => c.method === 'update')?.args).toEqual([
      'net-1',
      { kind: 'http_probe', url: 'http://192.168.0.253:8080/', label: 'NAS' },
    ]);
    expect(repo.targets[0].id).toBe('net-1');
  });

  it('does nothing when the edit changes nothing', async () => {
    const { repo, click, q } = await setup((r) => r.seed(NAS));
    await click('net-target-edit');
    await click('net-save');
    expect(repo.calls.map((c) => c.method)).toEqual(['list']);
    expect(q('net-form')).toBeNull();
  });

  it('does not let a feed become a probe', async () => {
    const { q, click } = await setup((r) =>
      r.seed({ kind: 'feed', label: 'F', url: 'https://a.example/rss' }),
    );
    await click('net-target-edit');
    const options = Array.from(q<HTMLSelectElement>('net-kind')?.options ?? []);
    expect(options.find((o) => o.value === 'feed')?.disabled).toBe(false);
    expect(options.find((o) => o.value === 'tcp_probe')?.disabled).toBe(true);
    expect(q<HTMLButtonElement>('net-mode-lan')?.disabled).toBe(true);
  });

  it('removes only after a confirmation that names the target', async () => {
    const { repo, click, text, q } = await setup((r) => r.seed(NAS));
    await click('net-target-remove');
    expect(text('net-remove-confirm')).toContain("Retirer l'accès à NAS ?");
    expect(repo.calls.some((c) => c.method === 'remove')).toBe(false);
    await click('net-remove-no');
    expect(q('net-remove-confirm')).toBeNull();
    await click('net-target-remove');
    await click('net-remove-yes');
    expect(repo.calls.find((c) => c.method === 'remove')?.args).toEqual(['net-1']);
    expect(q('net-empty')).not.toBeNull();
  });

  it('shows a removal error', async () => {
    const { repo, click, text } = await setup((r) => r.seed(NAS));
    await click('net-target-remove');
    repo.nextFailure = new NetAccessError('busy', 'x');
    await click('net-remove-yes');
    expect(text('net-remove-error')).toContain('Base occupée');
  });

  it('shows unavailable outside Tauri and offers no form', async () => {
    const { q, text } = await setup((repo) => {
      repo.nextFailure = new NetAccessError('unavailable', 'x');
    });
    expect(text('net-load-error')).toContain('Indisponible');
    expect(q('net-add')).toBeNull();
    expect(q('net-empty')).toBeNull();
  });

  it('offers a retry after another load error', async () => {
    const { repo, q, text, settle } = await setup((r) => {
      r.nextFailure = new NetAccessError('storage', 'x');
    });
    expect(text('net-load-error')).toContain('Impossible de lire la liste des accès.');
    repo.seed(NAS);
    const retry = q('net-load-error')?.querySelector('button');
    retry?.click();
    await settle();
    expect(text('net-target-label')).toBe('NAS');
    expect(q('net-add')).not.toBeNull();
  });

  it('keeps the original kind when an edited LAN probe switches to Internet (never "Flux")', async () => {
    const { repo, q, click, type } = await setup((r) => r.seed(NAS));
    await click('net-target-edit');
    await click('net-mode-internet');
    expect(q<HTMLSelectElement>('net-kind')?.value).toBe('http_probe');
    await type('net-url', 'https://nas.example/');
    await click('net-save');
    const update = repo.calls.find((c) => c.method === 'update');
    expect(update?.args[1]).toMatchObject({ kind: 'http_probe', url: 'https://nas.example/' });
  });

  it('does the same for a LAN TCP probe', async () => {
    const { repo, q, click, type } = await setup((r) =>
      r.seed({ kind: 'tcp_probe', scope: 'lan', label: 'SSH', host: '192.168.0.253', port: 22 }),
    );
    await click('net-target-edit');
    await click('net-mode-internet');
    expect(q<HTMLSelectElement>('net-kind')?.value).toBe('tcp_probe');
    await type('net-host', 'ssh.example.com');
    await click('net-save');
    expect(repo.calls.find((c) => c.method === 'update')?.args[1]).toEqual({
      kind: 'tcp_probe',
      host: 'ssh.example.com',
      port: 22,
      label: 'SSH',
    });
  });

  it('refuses an emptied label when editing, under the Nom field', async () => {
    const { repo, q, click, type } = await setup((r) => r.seed(NAS));
    await click('net-target-edit');
    await type('net-label', '  ');
    await click('net-save');
    expect(q('net-field-error-label')).not.toBeNull();
    expect(q('net-label')?.getAttribute('aria-describedby')).toBe('net-err-label');
    expect(repo.calls.map((c) => c.method)).toEqual(['list']);
  });

  it('replaces a stale default label when the address changes', async () => {
    const { repo, click, type } = await setup((r) => r.seed({ ...NAS, label: '192.168.0.253:80' }));
    await click('net-target-edit');
    await type('net-port', '8080');
    await click('net-save');
    expect(repo.calls.find((c) => c.method === 'update')?.args[1]).toEqual({
      kind: 'http_probe',
      url: 'http://192.168.0.253:8080/',
      label: '192.168.0.253:8080',
    });
  });

  it('shows a Rust invalid_input on the matching field only', async () => {
    const { repo, q, click, type } = await setup();
    await click('net-add');
    await type('net-url', 'https://a.example/');
    repo.nextFailure = new NetAccessError('invalid_input', 'x', { field: 'url' });
    await click('net-save');
    expect(q('net-field-error-url')).not.toBeNull();
    expect(q('net-url')?.getAttribute('aria-invalid')).toBe('true');
    expect(q('net-form-error')).toBeNull();
    repo.nextFailure = new NetAccessError('invalid_input', 'x', { field: 'id' });
    await click('net-save');
    expect(q('net-form-error')).not.toBeNull();
  });

  it('labels the mode group with "Modifier" when editing', async () => {
    const { q, click } = await setup((r) => r.seed(NAS));
    await click('net-target-edit');
    expect(q('net-mode-lan')?.parentElement?.getAttribute('aria-label')).toBe('Modifier');
    expect(q('net-label')?.getAttribute('maxlength')).toBe('100');
  });

  it('a double submit event sends a single request', async () => {
    const { repo, q, type, click, settle } = await setup();
    let release!: () => void;
    repo.dialog = new Promise((resolve) => (release = resolve));
    await click('net-add');
    await type('net-url', 'https://a.example/rss');
    const form = q('net-form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    release();
    await settle();
    expect(repo.calls.filter((c) => c.method === 'request')).toHaveLength(1);
  });

  it('removes the waiting message after an error', async () => {
    const { repo, q, type, click } = await setup();
    await click('net-add');
    await type('net-url', 'https://a.example/rss');
    repo.nextFailure = new NetAccessError('declined', 'x');
    await click('net-save');
    expect(q('net-waiting')).toBeNull();
    expect(q('net-form-error')).not.toBeNull();
  });

  it('rereads the list after not_found', async () => {
    const { repo, click, type } = await setup((r) => r.seed(NAS));
    await click('net-target-edit');
    await type('net-label', 'Autre');
    repo.nextFailure = new NetAccessError('not_found', 'x');
    await click('net-save');
    expect(repo.calls.filter((c) => c.method === 'list')).toHaveLength(2);
  });

  it('disables the remove buttons while a removal runs', async () => {
    const { repo, el, click, settle } = await setup((r) => {
      r.seed(NAS);
      r.seed({ kind: 'feed', label: 'F', url: 'https://a.example/rss' });
    });
    let release!: () => void;
    repo.removeGate = new Promise((resolve) => (release = resolve));
    await click('net-target-remove');
    await click('net-remove-yes');
    const buttons = Array.from(
      el.querySelectorAll<HTMLButtonElement>(
        '[data-testid="net-target-remove"], [data-testid="net-remove-yes"]',
      ),
    );
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every((b) => b.disabled)).toBe(true);
    release();
    await settle();
    expect(repo.targets).toHaveLength(1);
  });

  describe('focus', () => {
    it('moves to the first field on opening and back to the trigger on cancel', async () => {
      const { el, q, click } = await setup((r) => r.seed(NAS));
      await click('net-add');
      expect(document.activeElement).toBe(q('net-kind'));
      await click('net-cancel');
      expect(document.activeElement).toBe(q('net-add'));
      await click('net-target-edit');
      expect(el.querySelector('[data-testid="net-form"]')?.contains(document.activeElement)).toBe(
        true,
      );
      await click('net-cancel');
      expect(document.activeElement).toBe(q('net-target-edit'));
    });

    it('returns to a stable element after a successful save', async () => {
      const { q, click, type } = await setup();
      await click('net-add');
      await type('net-url', 'https://a.example/rss');
      await click('net-save');
      expect(document.activeElement).toBe(q('net-add'));
    });

    it('puts the focus on "Annuler" in the removal confirmation, then gives it back', async () => {
      const { q, click } = await setup((r) => r.seed(NAS));
      await click('net-target-remove');
      expect(document.activeElement).toBe(q('net-remove-no'));
      await click('net-remove-no');
      expect(document.activeElement).toBe(q('net-target-remove'));
      await click('net-target-remove');
      await click('net-remove-yes');
      expect(document.activeElement).toBe(q('net-add'));
    });
  });
});
