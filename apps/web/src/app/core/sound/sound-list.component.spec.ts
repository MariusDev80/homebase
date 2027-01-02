import { ApplicationInitStatus } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { CLOCK, SETTINGS_REPOSITORY, type SoundAlert } from '../../data';
import { SOUND_REPOSITORY } from '../../data/schedule.tokens';
import { provideAppI18n } from '../i18n';
import { AppLock } from '../lock';
import { FakeSettingsRepository } from '../testing/fake-settings.repository';
import { FakeSoundRepository } from '../testing/fake-sound.repository';
import { SOUND_NOW, reminderAlert, sessionAlert } from '../testing/sound-alerts';
import { SYSTEM_TIME_ZONE_READER } from '../time';
import { ManualClock } from '../time/testing/manual-clock';
import { addDuration } from '../time/zoned';
import { SoundBarComponent } from './sound-bar.component';
import { SoundStore } from './sound.store';

// The list is only reachable through its bar: both are tested together (spec 5.1, CA of F3).
const RINGING = { leftMs: 60_000 };
const MISSED = { outcome: 'missed', rang: false } as const;
const at = (minutes: number): string => addDuration(SOUND_NOW, minutes * 60_000);

describe('SoundListComponent', () => {
  let clock: ManualClock;
  let repo: FakeSoundRepository;
  let fixture: ComponentFixture<SoundBarComponent>;
  let el: HTMLElement;
  let store: SoundStore;
  const attached: HTMLElement[] = [];

  const q = (testid: string): HTMLElement | null => el.querySelector(`[data-testid="${testid}"]`);
  const all = (testid: string): HTMLElement[] =>
    Array.from(el.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`));
  const button = (testid: string): HTMLButtonElement => q(testid) as HTMLButtonElement;
  const closers = (): HTMLButtonElement[] =>
    Array.from(el.querySelectorAll<HTMLButtonElement>('[data-closer]'));
  const list = (): HTMLElement | null => q('sound-list');
  const title = (): HTMLElement => el.querySelector('#sound-list-title') as HTMLElement;
  const clean = (node: Element | null): string =>
    (node?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const texts = (): string[] => all('sound-list-text').map(clean);

  async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(0);
      TestBed.tick();
      fixture.detectChanges();
    }
  }

  async function render(...alerts: SoundAlert[]): Promise<void> {
    repo.alerts = alerts;
    TestBed.configureTestingModule({
      providers: [
        provideAppI18n(),
        provideRouter([{ path: 'elsewhere', children: [] }]),
        { provide: CLOCK, useValue: clock },
        { provide: SOUND_REPOSITORY, useValue: repo },
        { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
        { provide: SYSTEM_TIME_ZONE_READER, useValue: () => 'Europe/Paris' },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    fixture = TestBed.createComponent(SoundBarComponent);
    el = fixture.nativeElement as HTMLElement;
    attach(el);
    store = TestBed.inject(SoundStore);
    await settle();
  }

  function attach<T extends HTMLElement>(node: T): T {
    document.body.appendChild(node);
    attached.push(node);
    return node;
  }

  function dialogWithInput(): HTMLInputElement {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.innerHTML = '<input value="en cours" />';
    attach(dialog);
    return dialog.querySelector('input') as HTMLInputElement;
  }

  async function reread(...alerts: SoundAlert[]): Promise<void> {
    repo.alerts = alerts;
    await store.refresh();
    await settle();
  }

  async function click(target: HTMLElement, detail = 1): Promise<void> {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
    await settle();
  }

  /** As in a browser, where a click focuses the button. */
  async function press(target: HTMLElement, detail = 1): Promise<void> {
    target.focus();
    await click(target, detail);
  }

  const open = (): Promise<void> => press(button('sound-list-toggle'));

  const key = (target: EventTarget, name: string, repeat = false): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', {
      key: name,
      repeat,
      cancelable: true,
      bubbles: true,
    });
    target.dispatchEvent(event);
    return event;
  };

  async function escape(target: EventTarget = document.activeElement ?? document.body) {
    const event = key(target, 'Escape');
    await settle();
    return event;
  }

  const wait = (ms = 600): void => clock.advance(ms);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    clock = new ManualClock(SOUND_NOW);
    repo = new FakeSoundRepository();
  });
  afterEach(() => {
    for (const node of attached.splice(0)) node.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('"Voir la liste"', () => {
    it('is there from two open items, with the total, ringing or not', async () => {
      await render(reminderAlert('a', RINGING));
      expect(button('sound-list-toggle')).toBeNull();
      await reread(reminderAlert('a', RINGING), reminderAlert('m', MISSED));
      expect(clean(button('sound-list-toggle'))).toBe('Voir la liste (2)');
      expect(q('sound-ringing')?.contains(button('sound-list-toggle'))).toBe(true);
      expect(q('sound-others')).toBeNull();
      repo.total = 201;
      await reread(reminderAlert('a'), reminderAlert('m', MISSED));
      expect(all('sound-list-toggle')).toHaveLength(1);
      expect(clean(button('sound-list-toggle'))).toBe('Voir la liste (201)');
      expect(q('sound-lines')?.contains(button('sound-list-toggle'))).toBe(true);
      expect(button('sound-list-toggle').classList.contains('flex-none')).toBe(true);
    });

    it('opens the list on request only, and tells it', async () => {
      await render(reminderAlert('a'), reminderAlert('b'));
      await reread(reminderAlert('c', RINGING), ...repo.alerts);
      expect(list()).toBeNull();
      const toggle = () => button('sound-list-toggle');
      expect(toggle().getAttribute('aria-expanded')).toBe('false');
      expect(toggle().getAttribute('aria-controls')).toBeNull();
      await open();
      expect(list()?.id).toBe('sound-list');
      expect(toggle().getAttribute('aria-expanded')).toBe('true');
      expect(toggle().getAttribute('aria-controls')).toBe('sound-list');
      expect(document.activeElement).toBe(title());
      expect(title().getAttribute('tabindex')).toBe('-1');
      await press(toggle());
      expect(list()).toBeNull();
    });

    it('stays open on the second click of a double click', async () => {
      await render(reminderAlert('a'), reminderAlert('b'));
      await open();
      await click(button('sound-list-toggle'), 2);
      expect(list()).not.toBeNull();
    });

    it('comes after the rows of the bar in the page, for the tab order', async () => {
      await render(reminderAlert('a'), reminderAlert('b'));
      await open();
      const order = q('sound-lines')!.compareDocumentPosition(list()!);
      expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('is a manual popover under the bar which scrolls inside', async () => {
      const show = vi.fn();
      const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
      proto['showPopover'] = function (this: HTMLElement) {
        if (this.id === 'sound-list') show();
      };
      try {
        await render(reminderAlert('a'), reminderAlert('b'));
        await open();
        expect(show).toHaveBeenCalledTimes(1);
        expect(list()?.getAttribute('popover')).toBe('manual');
        for (const name of [
          'fixed',
          'top-9',
          'right-4',
          'w-[min(480px,calc(100vw-88px))]',
          'max-h-[min(320px,60dvh)]',
        ]) {
          expect(list()?.classList.contains(name)).toBe(true);
        }
        expect(q('sound-list-scroll')?.classList.contains('overflow-y-auto')).toBe(true);
        expect(q('sound-list-scroll')?.classList.contains('min-h-0')).toBe(true);
      } finally {
        delete proto['showPopover'];
      }
    });
  });

  describe('content', () => {
    it('lists every line, the most recent first, then the missed group', async () => {
      await render(
        reminderAlert('Dentiste', { ...RINGING, dueAt: at(0) }),
        sessionAlert('t', 'countdown', { name: 'Pâtes', dueAt: at(-1) }),
        reminderAlert('Méditer', { habit: true, dueAt: at(-2), skippedCount: 3 }),
        reminderAlert('Loyer', {
          ...MISSED,
          dueAt: '2026-12-31T09:00:00.000Z',
          skippedCount: 2,
        }),
        reminderAlert('Appel', {
          ...MISSED,
          dueAt: '2026-12-31T08:00:00.000Z',
          timeZone: 'America/New_York',
          occurrenceKey: '2026-12-31T03:00:00',
        }),
      );
      await open();
      expect(clean(title())).toBe('Rappels et minuteurs');
      expect(texts()).toEqual([
        '« Dentiste » a sonné, prévu à 10:00',
        'Minuteur « Pâtes » terminé à 09:59',
        'Habitude « Méditer » : rappel de 09:58',
      ]);
      const lines = all('sound-list-line');
      expect(clean(lines[0].querySelector('[data-testid="sound-list-ringing"]'))).toBe('sonne');
      expect(all('sound-list-ringing')).toHaveLength(1);
      // A habit never counts what it skipped.
      expect(lines[2].textContent).not.toContain('+3');
      expect(clean(q('sound-list-missed')!.querySelector('h3'))).toBe(
        'Manqués pendant que Homebase était fermé ou en veille',
      );
      expect(all('sound-list-missed-line').map(clean)).toEqual([
        '« Loyer » Prévu : jeu. 31 déc., 10:00+22 occurrences précédentes sautées',
        '« Appel » Prévu : jeu. 31 déc., 09:00 (03:00 New York)',
      ]);
      const groupButtons = q('sound-list-missed')!.querySelectorAll('button');
      expect(groupButtons).toHaveLength(1);
      // To the right of the title of the group, as in Rappels.
      expect(q('sound-list-missed-head')!.lastElementChild).toBe(groupButtons[0]);
      expect(q('sound-list-missed-head')!.firstElementChild?.tagName).toBe('H3');
      const order = lines[2].compareDocumentPosition(q('sound-list-missed')!);
      expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(clean(button('sound-list-close-all'))).toBe('Tout fermer');
      expect(list()?.querySelector('input')).toBeNull();
      expect(list()?.textContent).not.toContain('OK');
    });

    it('shows "+N" on a rung line, and "sans son" under mute', async () => {
      await render(
        reminderAlert('a', { skippedCount: 4 }),
        reminderAlert('b', { rang: false, skippedCount: 1 }),
      );
      await open();
      const badges = all('sound-list-skipped');
      expect(clean(badges[0].querySelector('[aria-hidden="true"]'))).toBe('+4');
      expect(clean(badges[0].querySelector('.sr-only'))).toBe('4 occurrences précédentes sautées');
      expect(clean(badges[1].querySelector('.sr-only'))).toBe('1 occurrence précédente sautée');
      expect(texts()[1]).toBe('« b », prévu à 10:00, sans son');
    });

    it('does not render an empty group', async () => {
      await render(reminderAlert('a'), reminderAlert('b'));
      await open();
      expect(q('sound-list-missed')).toBeNull();
      expect(q('sound-list-newest')).toBeNull();
      await reread(reminderAlert('m', MISSED), reminderAlert('n', MISSED));
      expect(all('sound-list-line')).toEqual([]);
      expect(list()?.querySelector('ul.divide-y')).not.toBeNull();
      expect(list()?.querySelectorAll('ul')).toHaveLength(1);
    });

    it('says how many are shown beyond 200', async () => {
      repo.total = 250;
      await render(...Array.from({ length: 200 }, (_, i) => reminderAlert(`r${i}`)));
      await open();
      expect(clean(q('sound-list-newest'))).toBe('Les 200 plus récents sur 250');
      expect(all('sound-list-line')).toHaveLength(200);
    });

    it('writes titles as text only, whole and isolated', async () => {
      const name = `<img src=x onerror=alert(1)> ${'x'.repeat(200)}`;
      await render(reminderAlert(name), reminderAlert('m', { ...MISSED, name: '' }));
      await open();
      expect(list()?.querySelector('img')).toBeNull();
      const bdi = all('sound-list-line')[0].querySelector('bdi') as HTMLElement;
      expect(bdi.textContent).toBe(name);
      expect(bdi.closest('.truncate')).toBeNull();
      expect(clean(all('sound-list-missed-line')[0].querySelector('p'))).toBe('rappel');
    });

    it('names each "Fermer" in full', async () => {
      await render(
        reminderAlert('Dentiste'),
        reminderAlert('Méditer', { habit: true }),
        sessionAlert('t', 'countdown', { name: 'Pâtes' }),
        reminderAlert('m', MISSED),
      );
      await open();
      expect(closers().map((b) => b.getAttribute('aria-label'))).toEqual([
        'Fermer : « Dentiste »',
        'Fermer : habitude « Méditer »',
        'Fermer : minuteur « Pâtes »',
        'Fermer : rappels manqués',
      ]);
    });
  });

  describe('closing', () => {
    const four = () => [
      reminderAlert('a'),
      reminderAlert('b'),
      reminderAlert('c'),
      reminderAlert('m', MISSED),
      reminderAlert('n', MISSED),
    ];
    const ids = (call: number): string[] =>
      repo.closed[call].map((k) => (k.kind === 'reminder' ? k.reminderId : k.id));

    it('closes one line after the other, each click at once, the focus following', async () => {
      await render(...four());
      wait();
      await open();
      await press(closers()[1]);
      expect(ids(0)).toEqual(['b']);
      expect(document.activeElement).toBe(closers()[1]);
      expect(closers()[1].getAttribute('aria-label')).toBe('Fermer : « c »');
      // No time passes between the user's own closings.
      await click(closers()[1]);
      expect(ids(1)).toEqual(['c']);
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Fermer : rappels manqués');
      // The last one: back to the previous "Fermer".
      await click(document.activeElement as HTMLElement);
      expect(ids(2)).toEqual(['m', 'n']);
      expect(q('sound-list-missed')).toBeNull();
      expect(document.activeElement).toBe(closers()[0]);
    });

    it('hides the list when it empties and gives the focus to what had it before', async () => {
      const input = attach(document.createElement('input'));
      await render(reminderAlert('a'), reminderAlert('b'));
      wait();
      input.focus();
      await open();
      await press(closers()[0]);
      await press(closers()[0]);
      expect(list()).toBeNull();
      expect(repo.closed).toHaveLength(2);
      expect(document.activeElement).toBe(input);
      // A new item does not bring the list back.
      await reread(reminderAlert('c'), reminderAlert('d'));
      expect(list()).toBeNull();
    });

    it('closes all that was read, and gives the title the focus when more remains', async () => {
      repo.total = 201;
      await render(reminderAlert('a'), reminderAlert('m', MISSED));
      wait();
      await open();
      await press(button('sound-list-close-all'));
      expect(ids(0)).toEqual(['a', 'm']);
      expect(list()).not.toBeNull();
      expect(document.activeElement).toBe(title());
    });

    it('closes a single line on a double click', async () => {
      await render(...four());
      wait();
      await open();
      await press(closers()[0], 1);
      await click(closers()[0], 2);
      expect(repo.closed).toHaveLength(1);
    });

    it('closes a single line while Enter is held', async () => {
      await render(...four());
      wait();
      await open();
      for (const b of [...closers(), button('sound-list-close-all'), button('sound-list-hide')]) {
        expect(key(b, 'Enter', true).defaultPrevented).toBe(true);
        expect(key(b, 'Enter').defaultPrevented).toBe(false);
      }
    });

    it('ignores "Tout fermer" 200 ms after an arrival and obeys 600 ms after', async () => {
      await render(reminderAlert('a'), reminderAlert('b'));
      wait();
      await open();
      await reread(reminderAlert('c'), ...repo.alerts);
      wait(200);
      await press(button('sound-list-close-all'));
      await press(closers()[0]);
      expect(repo.closed).toHaveLength(0);
      wait(400);
      await press(button('sound-list-close-all'));
      expect(repo.closed[0]).toHaveLength(3);
      expect(list()).toBeNull();
    });

    it('keeps the line, the focus and the list, and says so, when closing fails', async () => {
      await render(reminderAlert('a'), reminderAlert('b'));
      wait();
      await open();
      repo.failNext('close');
      const target = closers()[0];
      await press(target);
      expect(clean(q('sound-error'))).toBe('Impossible de fermer. Réessayez.');
      expect(closers()).toHaveLength(2);
      expect(document.activeElement).toBe(target);
    });

    it('keeps the focus on the next line when an item arrived meanwhile', async () => {
      await render(reminderAlert('a'), reminderAlert('b'), reminderAlert('c'));
      wait();
      await open();
      const release = repo.hold('close');
      await press(closers()[0]);
      repo.alerts = [reminderAlert('new'), ...repo.alerts];
      release();
      await settle();
      expect(closers().map((button) => button.getAttribute('aria-label'))).toEqual([
        'Fermer : « new »',
        'Fermer : « b »',
        'Fermer : « c »',
      ]);
      expect(document.activeElement).toBe(closers()[1]);
    });

    it('gives the focus back to what had it before when the focused line leaves', async () => {
      const input = attach(document.createElement('input'));
      await render(reminderAlert('a'), reminderAlert('b'), reminderAlert('c'));
      input.focus();
      await open();
      closers()[1].focus();
      // Treated in its widget.
      await reread(reminderAlert('a'), reminderAlert('c'));
      expect(list()).not.toBeNull();
      expect(document.activeElement).toBe(input);
    });

    it('does not take the focus back from where the user went meanwhile', async () => {
      await render(reminderAlert('a'), reminderAlert('b'), reminderAlert('c'));
      wait();
      await open();
      const release = repo.hold('close');
      await press(closers()[0]);
      button('sound-list-hide').focus();
      release();
      await settle();
      expect(document.activeElement).toBe(button('sound-list-hide'));
    });

    it('stays open with a ring arriving on top, the focus unmoved', async () => {
      await render(reminderAlert('a'), reminderAlert('b'));
      await open();
      closers()[1].focus();
      const held = closers()[1];
      await reread(reminderAlert('c', RINGING), ...repo.alerts);
      expect(texts()[0]).toBe('« c » a sonné, prévu à 10:00');
      expect(document.activeElement).toBe(held);
    });

    it('stays open on "Arrêter la sonnerie", which is on the bar', async () => {
      await render(reminderAlert('a', RINGING), reminderAlert('b'), reminderAlert('c'));
      await open();
      button('sound-stop').dispatchEvent(new Event('pointerdown', { bubbles: true }));
      await press(button('sound-stop'));
      expect(list()).not.toBeNull();
      expect(texts()).toHaveLength(2);
    });
  });

  describe('more than 200 open lines', () => {
    let backlog: SoundAlert[];
    const id = (a: SoundAlert): string => (a.kind === 'reminder' ? a.reminderId : a.id);
    const announced = (): string => q('sound-announce')?.textContent ?? '';
    const serve = (): void => {
      repo.alerts = backlog.slice(0, 200);
      repo.total = backlog.length;
    };

    /** The 200 most recent of the backlog are read; closing makes older ones move up. */
    async function renderBacklog(count: number): Promise<void> {
      backlog = Array.from({ length: count }, (_, i) => reminderAlert(`r${i}`, { dueAt: at(-i) }));
      repo.total = count;
      await render(...backlog.slice(0, 200));
      vi.spyOn(repo, 'close').mockImplementation(async (items) => {
        repo.closed.push(items);
        const gone = new Set(items.map((k) => (k.kind === 'reminder' ? k.reminderId : k.id)));
        backlog = backlog.filter((a) => !gone.has(id(a)));
        serve();
        return items.length;
      });
      wait();
      await open();
    }

    it('lets the next "Fermer" act at once, and announces no line moving up', async () => {
      await renderBacklog(201);
      const before = announced();
      await press(closers()[0]);
      expect(closers()).toHaveLength(200);
      expect(announced()).toBe(before);
      await press(closers()[0]);
      expect(repo.closed).toHaveLength(2);
    });

    it('announces nothing after "Tout fermer"', async () => {
      await renderBacklog(250);
      const before = announced();
      await press(button('sound-list-close-all'));
      expect(all('sound-list-line')).toHaveLength(50);
      expect(announced()).toBe(before);
    });

    it('still counts an arrival as one', async () => {
      await renderBacklog(201);
      backlog = [reminderAlert('new', { dueAt: at(1) }), ...backlog];
      serve();
      await store.refresh();
      await settle();
      wait(200);
      await press(closers()[1]);
      expect(repo.closed).toHaveLength(0);
      expect(announced()).toContain('« new »');
    });
  });

  describe('a held Escape', () => {
    const release = (target: EventTarget): void => {
      target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }));
    };

    it.each([
      ['given back to the field', false],
      ['already in the field', true],
    ])('never reaches the dialog, with the focus %s', async (_case, typing) => {
      const dialog = vi.fn();
      const input = dialogWithInput();
      document.addEventListener('keydown', dialog);
      try {
        await render(reminderAlert('a'), reminderAlert('b'));
        input.focus();
        await open();
        if (typing) input.focus();
        await escape();
        expect(list()).toBeNull();
        expect(document.activeElement).toBe(input);
        for (let i = 0; i < 2; i++) {
          expect(key(input, 'Escape', true).defaultPrevented).toBe(true);
          await settle();
        }
        expect(dialog).not.toHaveBeenCalled();
        // Released, then pressed again: this one is the dialog's.
        release(input);
        await escape(input);
        expect(dialog).toHaveBeenCalledTimes(1);
      } finally {
        document.removeEventListener('keydown', dialog);
      }
    });

    it('closes one layer only, whatever listens after the list', async () => {
      await render(reminderAlert('a'), reminderAlert('b'));
      await open();
      const other = vi.fn();
      const listeners = new AbortController();
      document.addEventListener('keydown', other, { capture: true, signal: listeners.signal });
      await escape();
      listeners.abort();
      expect(other).not.toHaveBeenCalled();
    });
  });

  describe('"Voir la liste" holding the focus', () => {
    it.each([
      ['ends', true],
      ['starts', false],
    ])('keeps it on the other row when the sound %s', async (_case, ringingFirst) => {
      const input = attach(document.createElement('input'));
      const a = (ringing: boolean) => reminderAlert('a', ringing ? RINGING : {});
      await render(a(ringingFirst), reminderAlert('b'));
      input.focus();
      const first = button('sound-list-toggle');
      first.focus();
      await reread(a(!ringingFirst), reminderAlert('b'));
      expect(button('sound-list-toggle')).not.toBe(first);
      expect(document.activeElement).toBe(button('sound-list-toggle'));
      // What had the focus before the bar is still remembered.
      await reread(a(!ringingFirst));
      expect(document.activeElement).toBe(input);
    });
  });

  describe('one line left', () => {
    it('keeps the list open, the focus on the remaining "Fermer"', async () => {
      await render(reminderAlert('a'), reminderAlert('b'), reminderAlert('c'));
      wait();
      await open();
      await press(closers()[0]);
      await press(closers()[0]);
      expect(list()).not.toBeNull();
      expect(button('sound-list-toggle')).toBeNull();
      expect(closers()).toHaveLength(1);
      expect(document.activeElement).toBe(closers()[0]);
    });
  });

  describe('hiding', () => {
    const two = () => [reminderAlert('a'), reminderAlert('b')];

    it('goes with "Masquer la liste", closing no line, back to "Voir la liste"', async () => {
      await render(...two());
      await open();
      expect(button('sound-list-hide').getAttribute('aria-label')).toBe('Masquer la liste');
      await press(button('sound-list-hide'));
      expect(list()).toBeNull();
      expect(repo.count('close')).toBe(0);
      expect(document.activeElement).toBe(button('sound-list-toggle'));
    });

    it('takes Escape before the dialog, with the focus on <body>', async () => {
      const dialog = vi.fn();
      const input = dialogWithInput();
      // How the dialogs of Homebase listen.
      document.addEventListener('keydown', dialog);
      try {
        await render(...two());
        input.focus();
        await open();
        (document.activeElement as HTMLElement).blur();
        expect(document.activeElement).toBe(document.body);
        const first = await escape(document.body);
        expect(list()).toBeNull();
        expect(first.defaultPrevented).toBe(true);
        expect(dialog).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(input);
        expect(input.value).toBe('en cours');
        // The listener left with the list: the second Escape is the dialog's.
        const second = await escape(input);
        expect(second.defaultPrevented).toBe(false);
        expect(dialog).toHaveBeenCalledTimes(1);
      } finally {
        document.removeEventListener('keydown', dialog);
      }
    });

    it('gives the focus back to the element of the dialog, not to "Voir la liste"', async () => {
      const input = dialogWithInput();
      const heard = vi.fn();
      input.addEventListener('keydown', heard);
      await render(...two());
      input.focus();
      await open();
      await press(button('sound-list-hide'));
      expect(document.activeElement).toBe(input);
      // Enter still held must not validate the dialog.
      expect(key(input, 'Enter', true).defaultPrevented).toBe(true);
      expect(heard).not.toHaveBeenCalled();
    });

    it('returns to "Voir la liste" on Escape without a dialog', async () => {
      const input = attach(document.createElement('input'));
      await render(...two());
      input.focus();
      await open();
      await escape();
      expect(document.activeElement).toBe(button('sound-list-toggle'));
    });

    it('leaves the focus that is elsewhere on the page', async () => {
      const input = attach(document.createElement('input'));
      await render(...two());
      await open();
      input.focus();
      await escape(input);
      expect(list()).toBeNull();
      expect(document.activeElement).toBe(input);
    });

    it('goes with a press outside, which keeps the focus, not with one on the bar', async () => {
      const input = attach(document.createElement('input'));
      await render(...two());
      await open();
      const down = async (target: EventTarget): Promise<void> => {
        target.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        await settle();
      };
      await down(q('sound-lines') as HTMLElement);
      await down(q('sound-list-scroll') as HTMLElement);
      expect(list()).not.toBeNull();
      await down(input);
      input.focus();
      await settle();
      expect(list()).toBeNull();
      expect(document.activeElement).toBe(input);
    });

    it('goes with a change of page', async () => {
      await render(...two());
      await open();
      void TestBed.inject(Router).navigateByUrl('/elsewhere');
      await settle();
      expect(list()).toBeNull();
    });

    it('goes when there is nothing left, and removes its Escape listener', async () => {
      await render(...two());
      await open();
      await reread();
      expect(list()).toBeNull();
      expect((await escape(document.body)).defaultPrevented).toBe(false);
    });

    it('goes while the application is locked, and stays hidden after', async () => {
      await render(...two());
      await open();
      const lock = TestBed.inject(AppLock);
      lock.lock('restore');
      await settle();
      expect(list()).toBeNull();
      expect(button('sound-list-toggle').disabled).toBe(true);
      lock.unlock();
      await settle();
      expect(list()).toBeNull();
      expect(button('sound-list-toggle').disabled).toBe(false);
    });

    it('removes its Escape listener with the bar', async () => {
      await render(...two());
      await open();
      fixture.destroy();
      expect(key(document.body, 'Escape').defaultPrevented).toBe(false);
    });
  });
});
