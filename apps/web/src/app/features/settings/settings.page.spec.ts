import { Location } from '@angular/common';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { TestBed } from '@angular/core/testing';
import { ApplicationInitStatus } from '@angular/core';
import { DASHBOARD_REPOSITORY, SETTINGS_REPOSITORY, WIDGET_INSTANCE_REPOSITORY } from '../../data';
import { TRASH_REPOSITORY } from '../../data/trash.tokens';
import { FakeDashboardRepository } from '../../core/testing/fake-dashboard.repository';
import { FakeTrashRepository } from '../../core/testing/fake-trash.repository';
import { FakeWidgetInstanceRepository } from '../../core/testing/fake-widget-instance.repository';
import { NET_ACCESS_REPOSITORY } from '../../data/net.tokens';
import { FakeNetAccessRepository } from '../../core/testing/fake-net-access.repository';
import { provideAppI18n } from '../../core/i18n';
import { SYSTEM_TIME_ZONE_READER, SUPPORTED_TIME_ZONES_READER } from '../../core/time';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { SPIKE_TOOLS_ENABLED, SystemService } from '../../core/system';
import { UserTimeZone } from '../../core/time';
import { BackupService, ConfigTransferService } from '../../core/backup';
import { SettingsPage } from './settings.page';
import { routes } from '../../app.routes';
import type { BackupOverview } from '../../core/backup';
import { AppLock } from '../../core/lock';
import {
  FakeAppLauncherRepository,
  fakeAppId,
} from '../../core/testing/fake-app-launcher.repository';
import { FakeResourceLinkRepository } from '../../core/testing/fake-resource-link.repository';
import { APP_LAUNCHER_REPOSITORY } from '../../data/app-launchers.tokens';
import { RESOURCE_LINK_REPOSITORY } from '../../data/resources.tokens';

function trashProviders() {
  const dashboards = new FakeDashboardRepository();
  const instances = new FakeWidgetInstanceRepository();
  return [
    { provide: DASHBOARD_REPOSITORY, useValue: dashboards },
    { provide: WIDGET_INSTANCE_REPOSITORY, useValue: instances },
    { provide: TRASH_REPOSITORY, useValue: new FakeTrashRepository(dashboards, instances) },
  ];
}

describe('SettingsPage system section', () => {
  function setup(opts: { available: boolean; autostart?: boolean; spikeTools?: boolean }) {
    const system = {
      isAvailable: vi.fn().mockReturnValue(opts.available),
      getAutostart: vi.fn().mockResolvedValue(opts.autostart ?? false),
      setAutostart: vi.fn().mockResolvedValue(undefined),
      scheduleTestNotification: vi.fn().mockResolvedValue(undefined),
    };
    TestBed.configureTestingModule({
      providers: [
        provideAppI18n(),
        provideRouter([]),
        { provide: BackupService, useValue: { isAvailable: () => false } },
        { provide: ConfigTransferService, useValue: { isAvailable: () => false } },
        { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
        ...trashProviders(),
        { provide: NET_ACCESS_REPOSITORY, useValue: new FakeNetAccessRepository() },
        { provide: SYSTEM_TIME_ZONE_READER, useValue: () => 'Europe/Paris' },
        { provide: SystemService, useValue: system },
        { provide: SPIKE_TOOLS_ENABLED, useValue: opts.spikeTools ?? true },
      ],
    });
    return system;
  }

  async function render() {
    await TestBed.inject(ApplicationInitStatus).donePromise;
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(SettingsPage);
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  it('calls the service when the test notification button is clicked', async () => {
    const system = setup({ available: true });
    const fixture = await render();
    const button = fixture.nativeElement.querySelector(
      '[data-testid="test-notification"]',
    ) as HTMLButtonElement;
    button.click();
    expect(system.scheduleTestNotification).toHaveBeenCalledWith(10);
  });

  it('hides the test notification button when spike tools are disabled (release)', async () => {
    setup({ available: true, spikeTools: false });
    const fixture = await render();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="test-notification"]')).toBeNull();
    expect(el.querySelector('[data-testid="autostart-toggle"]')).not.toBeNull();
  });

  it('keeps the sound switch off outside Tauri', async () => {
    setup({ available: false });
    const fixture = await render();
    const el = fixture.nativeElement as HTMLElement;
    const toggle = el.querySelector('#sound [data-testid="sound-muted"]') as HTMLInputElement;
    expect(toggle.getAttribute('role')).toBe('switch');
    expect(toggle.disabled).toBe(true);
  });

  it('shows the network access section', async () => {
    setup({ available: true });
    const fixture = await render();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('#network-access h2')?.textContent).toContain('Accès réseau');
    expect(el.querySelector('[data-testid="net-add"]')).not.toBeNull();
  });

  it('reflects the autostart state on load', async () => {
    setup({ available: true, autostart: true });
    const fixture = await render();
    const toggle = fixture.nativeElement.querySelector(
      '[data-testid="autostart-toggle"]',
    ) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
  });

  it('updates autostart when toggled', async () => {
    const system = setup({ available: true, autostart: false });
    const fixture = await render();
    const toggle = fixture.nativeElement.querySelector(
      '[data-testid="autostart-toggle"]',
    ) as HTMLInputElement;
    toggle.click();
    await fixture.whenStable();
    expect(system.setAutostart).toHaveBeenCalledWith(true);
  });

  it('explains that reminders ring while Homebase runs in the tray', async () => {
    setup({ available: true, autostart: false });
    const fixture = await render();
    const help = fixture.nativeElement.querySelector('[data-testid="autostart-help"]');
    expect(help?.textContent).toContain('Quitter');
    expect(fixture.nativeElement.textContent).not.toContain('expérimental');
  });

  it('disables controls outside Tauri', async () => {
    const system = setup({ available: false });
    const fixture = await render();
    const button = fixture.nativeElement.querySelector(
      '[data-testid="test-notification"]',
    ) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(system.getAutostart).not.toHaveBeenCalled();
  });
});

describe('SettingsPage time zone section', () => {
  let repo: FakeSettingsRepository;

  async function render(system = 'Europe/Paris') {
    TestBed.configureTestingModule({
      providers: [
        provideAppI18n(),
        provideRouter([]),
        { provide: BackupService, useValue: { isAvailable: () => false } },
        { provide: ConfigTransferService, useValue: { isAvailable: () => false } },
        { provide: SETTINGS_REPOSITORY, useValue: repo },
        ...trashProviders(),
        { provide: SYSTEM_TIME_ZONE_READER, useValue: () => system },
        {
          provide: SUPPORTED_TIME_ZONES_READER,
          useValue: () => ['Europe/Paris', 'America/Montreal'],
        },
        {
          provide: SystemService,
          useValue: {
            isAvailable: () => false,
            getAutostart: vi.fn(),
            setAutostart: vi.fn(),
            scheduleTestNotification: vi.fn(),
          },
        },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    await TestBed.inject(UserTimeZone).load();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(SettingsPage);
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  beforeEach(() => {
    repo = new FakeSettingsRepository();
  });

  it('shows the effective zone', async () => {
    const fixture = await render();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="timezone-effective"]')?.textContent).toContain(
      'Fuseau utilisé : Europe/Paris',
    );
    expect(el.querySelector('[data-testid="timezone-invalid"]')).toBeNull();
  });

  it('stores the selected zone, then removes it when following Windows', async () => {
    const fixture = await render();
    const select = fixture.nativeElement.querySelector(
      '[data-testid="timezone-select"]',
    ) as HTMLSelectElement;
    select.value = 'America/Montreal';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(repo.values.get('time.zone')).toBe('America/Montreal');
    select.value = '';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(repo.values.has('time.zone')).toBe(false);
  });

  it('resets the select and shows an error when saving fails', async () => {
    repo.failSet = true;
    const fixture = await render();
    const el = fixture.nativeElement as HTMLElement;
    const select = el.querySelector('[data-testid="timezone-select"]') as HTMLSelectElement;
    select.value = 'America/Montreal';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(select.value).toBe('');
    expect(el.querySelector('[data-testid="timezone-error"]')?.textContent).toContain(
      "Impossible d'enregistrer le fuseau horaire.",
    );
  });

  it('alerts when the stored value is invalid', async () => {
    repo.values.set('time.zone', 'Mars/Base');
    const fixture = await render();
    const alert = fixture.nativeElement.querySelector('[data-testid="timezone-invalid"]');
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain('Mars/Base');
  });

  it('alerts when the Windows zone is not recognised', async () => {
    const fixture = await render('Etc/Unknown');
    expect(fixture.nativeElement.querySelector('[data-testid="timezone-fallback"]')).not.toBeNull();
  });
});

describe('SettingsPage sections', () => {
  const overview: BackupOverview = {
    status: {
      lastAutoError: null,
      lastRestore: null,
      preMigrationFailed: false,
      dbMissingAlert: false,
      rawSafetyCopies: [],
    },
    backups: [],
    supportedSchemaVersion: 4,
  };
  let scrolled: string[];
  let main: HTMLElement;

  beforeEach(() => {
    scrolled = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id || this.getAttribute('data-app-id') || this.tagName);
    };
  });

  afterEach(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
    document.body.replaceChildren();
  });

  async function open(url: string, opts: { firstRead?: Promise<BackupOverview> } = {}) {
    const backup = {
      isAvailable: () => true,
      overview: vi.fn().mockResolvedValue(overview),
    };
    if (opts.firstRead) backup.overview.mockReturnValueOnce(opts.firstRead);
    const transfer = {
      isAvailable: () => true,
      pickAndAnalyze: vi.fn().mockResolvedValue({
        ok: true,
        plan: { dashboards: [], settings: [] },
        preview: {
          dashboards: 1,
          widgets: 1,
          settings: 0,
          unknownTypes: [],
          futureVersions: 0,
          removedDashboards: 0,
          removedWidgets: 0,
          replacedWidgets: 0,
        },
      }),
    };
    const apps = new FakeAppLauncherRepository();
    apps.seed({ status: 'changed' });
    apps.seed();
    const dashboards = new FakeDashboardRepository();
    const instances = new FakeWidgetInstanceRepository();
    const trash = new FakeTrashRepository(dashboards, instances);
    const trashList = vi.spyOn(trash, 'list');
    TestBed.configureTestingModule({
      providers: [
        provideAppI18n(),
        provideRouter(routes),
        { provide: BackupService, useValue: backup },
        { provide: ConfigTransferService, useValue: transfer },
        { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
        { provide: DASHBOARD_REPOSITORY, useValue: dashboards },
        { provide: WIDGET_INSTANCE_REPOSITORY, useValue: instances },
        { provide: TRASH_REPOSITORY, useValue: trash },
        { provide: NET_ACCESS_REPOSITORY, useValue: new FakeNetAccessRepository() },
        { provide: APP_LAUNCHER_REPOSITORY, useValue: apps },
        { provide: RESOURCE_LINK_REPOSITORY, useValue: new FakeResourceLinkRepository() },
        { provide: SYSTEM_TIME_ZONE_READER, useValue: () => 'Europe/Paris' },
        {
          provide: SystemService,
          useValue: { isAvailable: () => false, getAutostart: vi.fn() },
        },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const router = TestBed.inject(Router);
    router.setUpLocationChangeListener();
    const harness = await RouterTestingHarness.create();
    const el = harness.fixture.nativeElement as HTMLElement;
    main = document.createElement('main');
    Object.defineProperty(main, 'scrollTop', { writable: true, value: 0 });
    document.body.appendChild(main);
    main.appendChild(el);
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 3; i++) {
        await harness.fixture.whenStable();
        harness.detectChanges();
      }
    };
    const go = async (to: string): Promise<void> => {
      await harness.navigateByUrl(to);
      await settle();
    };
    const q = <T extends HTMLElement = HTMLElement>(selector: string): T => {
      const found = el.querySelector<T>(selector);
      if (!found) throw new Error(`missing ${selector}`);
      return found;
    };
    const shown = (): (string | undefined)[] =>
      Array.from(el.querySelectorAll<HTMLElement>('[data-section]'))
        .filter((section) => !section.hidden)
        .map((section) => section.dataset['section']);
    const link = (id: string): HTMLAnchorElement => q(`nav a[href="/settings#${id}"]`);
    const follow = async (id: string): Promise<void> => {
      link(id).focus();
      link(id).click();
      await settle();
    };
    await go(url);
    return { el, go, q, shown, link, follow, settle, backup, trashList, router };
  }

  const heading = (block: string): Element | null => document.querySelector(`#${block} h2`);

  it('puts every setting in its section, with only one section shown', async () => {
    const { el, q, shown } = await open('/settings');
    const places: [string, string][] = [
      ['#theme-heading', 'appearance'],
      ['#sound', 'sound'],
      ['#backups', 'data'],
      ['#configuration', 'data'],
      ['#trash', 'data'],
      ['#network-access', 'network-access'],
      ['#apps', 'apps'],
      ['#resource-links', 'resource-links'],
      ['#timezone-heading', 'system'],
      ['#system-heading', 'system'],
    ];
    for (const [selector, section] of places) {
      expect(q(selector).closest<HTMLElement>('[data-section]')?.dataset['section']).toBe(section);
    }
    expect(shown()).toEqual(['appearance']);
    expect(el.querySelectorAll('[data-section][hidden]')).toHaveLength(6);
    expect(Array.from(el.querySelectorAll('[data-section="data"] > * h2'), (h) => h.id)).toEqual([
      'backups-heading',
      'config-transfer-heading',
      'trash-heading',
    ]);
    expect(
      Array.from(el.querySelectorAll('[data-section="system"] h2'), (h) => h.textContent?.trim()),
    ).toEqual(['Fuseau horaire', 'Démarrage']);
  });

  it.each([
    ['backups', 'data', true],
    ['configuration', 'data', true],
    ['trash', 'data', true],
    ['sound', 'sound', false],
    ['network-access', 'network-access', false],
    ['apps', 'apps', false],
    ['resource-links', 'resource-links', false],
  ])('opens #%s on its section and focuses the block', async (block, section, scrolls) => {
    const { shown, go } = await open('/settings');
    main.scrollTop = 500;
    await go(`/settings#${block}`);
    expect(shown()).toEqual([section]);
    expect(document.activeElement).toBe(heading(block));
    if (scrolls) {
      expect(scrolled).toContain(block);
      expect(main.scrollTop).toBe(500);
    } else {
      expect(scrolled).toEqual([]);
      expect(main.scrollTop).toBe(0);
    }
  });

  it('focuses the block when the page opens on its fragment', async () => {
    const { shown } = await open('/settings#trash');
    expect(shown()).toEqual(['data']);
    expect(document.activeElement).toBe(heading('trash'));
    expect(scrolled).toContain('trash');
  });

  it.each([
    ['appearance', 'appearance'],
    ['data', 'data'],
    ['system', 'system'],
    ['', 'appearance'],
    ['unknown', 'appearance'],
    ['constructor', 'appearance'],
  ])('shows the top of the page for #%s', async (fragment, section) => {
    const { shown, go, router } = await open('/settings#sound');
    main.scrollTop = 500;
    scrolled.length = 0;
    const url = fragment === '' ? '/settings' : `/settings#${fragment}`;
    await go(url);
    expect(router.url).toBe(url);
    expect(shown()).toEqual([section]);
    expect(main.scrollTop).toBe(0);
    expect(scrolled).toEqual([]);
  });

  it('focuses the title when the focused section gets hidden', async () => {
    const { go, q } = await open('/settings#sound');
    expect(document.activeElement).toBe(heading('sound'));
    await go('/settings#system');
    expect(document.activeElement).toBe(q('h1'));
  });

  it('announces a change of section, not the opening', async () => {
    const { go, q } = await open('/settings#sound');
    const status = q('[data-testid="settings-announcement"]');
    expect(status.textContent?.trim()).toBe('');
    await go('/settings#data');
    expect(status.textContent?.trim()).toBe('Section Données affichée');
  });

  it('returns to the block on a second click, and to the former section with Back', async () => {
    const { shown, follow, link, settle, go, q } = await open('/settings');
    await follow('sound');
    await follow('data');
    expect(shown()).toEqual(['data']);
    expect(link('data').getAttribute('aria-current')).toBe('true');
    expect(link('sound').getAttribute('aria-current')).toBeNull();

    // Same address again: the router skips it.
    main.scrollTop = 500;
    await follow('data');
    expect(main.scrollTop).toBe(0);

    await go('/settings#trash');
    scrolled.length = 0;
    q('h1').focus();
    await go('/settings#trash');
    expect(scrolled).toEqual(['trash']);
    expect(document.activeElement).toBe(heading('trash'));

    TestBed.inject(Location).back();
    await vi.waitFor(async () => {
      await settle();
      expect(shown()).toEqual(['data']);
      expect(TestBed.inject(Router).url).toBe('/settings#data');
    });
    TestBed.inject(Location).back();
    await vi.waitFor(async () => {
      await settle();
      expect(shown()).toEqual(['sound']);
    });
  });

  it('keeps the focus in the summary and in the drop-down list', async () => {
    const { shown, follow, link, q, settle, router } = await open('/settings');
    await follow('sound');
    expect(shown()).toEqual(['sound']);
    expect(document.activeElement).toBe(link('sound'));

    const select = q<HTMLSelectElement>('[data-testid="settings-select"]');
    expect(select.value).toBe('sound');
    const navigate = vi.spyOn(router, 'navigate');
    select.focus();
    select.value = 'apps';
    select.dispatchEvent(new Event('change'));
    await settle();
    expect(shown()).toEqual(['apps']);
    expect(document.activeElement).toBe(select);
    expect(navigate.mock.calls[0][1]?.replaceUrl).toBe(true);
    expect(router.url).toBe('/settings#apps');
  });

  it.each([
    [1, 'app-reconfirm'],
    [2, null],
  ])('focuses the application %i asked by ?app=', async (n, button) => {
    const { q } = await open(`/settings?app=${fakeAppId(n)}#apps`);
    const row = `[data-testid="app-row"][data-app-id="${fakeAppId(n)}"]`;
    const expected = button ? q(`${row} [data-testid="${button}"]`) : q(row);
    await vi.waitFor(() => expect(document.activeElement).toBe(expected));
  });

  it('keeps what was typed and previewed across a round trip', async () => {
    const { q, go, settle } = await open('/settings#network-access');
    q('[data-testid="net-add"]').click();
    await settle();
    const input = q<HTMLInputElement>('[data-testid="net-form"] input:not([type="radio"])');
    input.value = 'kept';
    input.dispatchEvent(new Event('input'));
    await go('/settings#configuration');
    q('[data-testid="config-import"]').click();
    await settle();
    const preview = q('[data-testid="config-preview"]');
    await go('/settings#appearance');
    await go('/settings#network-access');
    expect(q('[data-testid="net-form"] input:not([type="radio"])')).toBe(input);
    expect(input.value).toBe('kept');
    await go('/settings#configuration');
    expect(q('[data-testid="config-preview"]')).toBe(preview);
  });

  it('reads the lists again only when coming back to the data section', async () => {
    const { go, backup, trashList } = await open('/settings#backups');
    const reads = () => [backup.overview.mock.calls.length, trashList.mock.calls.length];
    expect(reads()).toEqual([1, 1]);
    await go('/settings#trash');
    await go('/settings#configuration');
    await go('/settings#data');
    expect(reads()).toEqual([1, 1]);
    await go('/settings#sound');
    expect(reads()).toEqual([1, 1]);
    await go('/settings#data');
    expect(reads()).toEqual([2, 2]);

    await go('/settings#sound');
    TestBed.inject(AppLock).lock('restore');
    await go('/settings#data');
    expect(reads()).toEqual([2, 2]);
  });

  it('reads nothing more when the page opens elsewhere', async () => {
    const { backup, trashList, go } = await open('/settings');
    expect([backup.overview.mock.calls.length, trashList.mock.calls.length]).toEqual([1, 1]);
    await go('/settings#trash');
    expect([backup.overview.mock.calls.length, trashList.mock.calls.length]).toEqual([2, 2]);
  });

  it.each([true, false])(
    'scrolls to the trash again when the backups arrive (focus kept: %s)',
    async (kept) => {
      let release: (value: BackupOverview) => void = () => undefined;
      const firstRead = new Promise<BackupOverview>((resolve) => (release = resolve));
      const { q, settle } = await open('/settings#trash', { firstRead });
      expect(scrolled).toEqual(['trash']);
      if (!kept) q('h1').focus();
      release(overview);
      await settle();
      expect(scrolled).toEqual(kept ? ['trash', 'trash'] : ['trash']);
    },
  );

  it('describes what each block of data holds, with an ordinary create button', async () => {
    const { q } = await open('/settings#data');
    const summary = q('[data-testid="data-summary"]');
    expect(Array.from(summary.querySelectorAll('dt'), (dt) => dt.textContent)).toEqual([
      'Sauvegardes',
      'Configuration',
      'Corbeille',
    ]);
    const texts = Array.from(summary.querySelectorAll('dd'), (dd) => dd.textContent);
    expect(texts[0]).toContain('avec les images des articles');
    expect(texts[1]).toContain('Pas le contenu');
    expect(texts[2]).toContain('pendant 30 jours');
    const create = q('[data-testid="backup-create"]');
    expect(create.classList).toContain('btn');
    expect(create.classList).not.toContain('btn-primary');
  });
});
