import { ApplicationInitStatus } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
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

const RINGING = { leftMs: 60_000 };
const MISSED = { outcome: 'missed', rang: false } as const;
const at = (minutes: number): string => addDuration(SOUND_NOW, minutes * 60_000);

describe('SoundBarComponent', () => {
  let clock: ManualClock;
  let repo: FakeSoundRepository;
  let fixture: ComponentFixture<SoundBarComponent>;
  let el: HTMLElement;
  let store: SoundStore;
  const attached: HTMLElement[] = [];

  const q = (testid: string): HTMLElement | null => el.querySelector(`[data-testid="${testid}"]`);
  const button = (testid: string): HTMLButtonElement => q(testid) as HTMLButtonElement;
  const text = (): string => q('sound-text')?.textContent ?? '';
  const segments = (): string[] =>
    Array.from(el.querySelectorAll('[data-testid="sound-segment"]'), (s) => s.textContent ?? '');
  const announced = (): string => q('sound-announce')?.textContent ?? '';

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
        provideRouter([]),
        { provide: CLOCK, useValue: clock },
        { provide: SOUND_REPOSITORY, useValue: repo },
        { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
        { provide: SYSTEM_TIME_ZONE_READER, useValue: () => 'Europe/Paris' },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    fixture = TestBed.createComponent(SoundBarComponent);
    el = fixture.nativeElement as HTMLElement;
    document.body.appendChild(el);
    attached.push(el);
    store = TestBed.inject(SoundStore);
    await settle();
  }

  /** Reads again, as after any change made by the scheduler or a widget. */
  async function reread(...alerts: SoundAlert[]): Promise<void> {
    repo.alerts = alerts;
    await store.refresh();
    await settle();
  }

  async function click(testid: string, detail = 1): Promise<void> {
    button(testid).dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
    await settle();
  }

  /**
   * The parts are flex items of the sentence itself (`contents` wrappers): only the names shrink,
   * they share the room and never exceed their own width. jsdom has no layout: classes only.
   */
  function expectShrinkingNamesOnly(): void {
    const sentence = q('sound-text') as HTMLElement;
    const parts = Array.from(sentence.querySelectorAll<HTMLElement>('bdi, span:not(.contents)'));
    for (const part of parts) {
      const wrapper = part.parentElement as HTMLElement;
      if (wrapper !== sentence) expect(wrapper.classList.contains('contents')).toBe(true);
      expect(wrapper.classList.contains('flex')).toBe(wrapper === sentence);
      if (part.tagName === 'BDI') {
        for (const name of ['min-w-0', 'max-w-max', 'flex-1', 'truncate']) {
          expect(part.classList.contains(name)).toBe(true);
        }
      } else {
        expect(part.classList.contains('flex-none')).toBe(true);
      }
    }
  }

  /** Past the delay during which a closing is ignored. */
  const wait = (ms = 600): void => clock.advance(ms);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    clock = new ManualClock(SOUND_NOW);
    repo = new FakeSoundRepository();
  });
  afterEach(() => {
    for (const node of attached.splice(0)) node.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe('ringing', () => {
    it.each([
      [reminderAlert('Dentiste', RINGING), 'Sonne : « Dentiste »'],
      [reminderAlert('Méditer', { ...RINGING, habit: true }), 'Sonne : habitude « Méditer »'],
      [sessionAlert('t', 'countdown', { ...RINGING, name: 'Pâtes' }), 'Sonne : minuteur « Pâtes »'],
      [sessionAlert('p', 'pomodoro_work', RINGING), 'Sonne : Pomodoro, travail terminé'],
      [
        sessionAlert('p', 'pomodoro_short_break', RINGING),
        'Sonne : Pomodoro, pause courte terminée',
      ],
      [
        sessionAlert('p', 'pomodoro_long_break', RINGING),
        'Sonne : Pomodoro, pause longue terminée',
      ],
    ])('names what rings: %#', async (alert, expected) => {
      await render(alert);
      expect(text()).toBe(expected);
      expect(button('sound-stop').textContent?.trim()).toBe('Arrêter la sonnerie');
      expect(button('sound-stop').title).toBe(
        'Arrête le son et retire la ligne, sans rien valider.',
      );
      expect(q('sound-lines')).toBeNull();
      expect(el.hasAttribute('data-sound-bar')).toBe(true);
    });

    it('names three items, and counts the other ringing ones only', async () => {
      await render(...['a', 'b', 'c'].map((id) => reminderAlert(id, RINGING)));
      expect(text()).toBe('Sonne : « a », « b », « c »');
      expect(q('sound-others')).toBeNull();
      await reread(...['a', 'b', 'c', 'd', 'e'].map((id) => reminderAlert(id, RINGING)));
      expect(text()).toBe('Sonne : « a », « b », « c » et 2 autres');
    });

    it('does not count the silent lines next to a ring', async () => {
      await render(
        sessionAlert('t', 'countdown', { ...RINGING, name: 'Pâtes' }),
        ...['a', 'b', 'c'].map((id) => reminderAlert(id, MISSED)),
      );
      expect(text()).toBe('Sonne : minuteur « Pâtes »');
    });

    it('names a labelled pomodoro during the ring, after it, in short and aloud', async () => {
      const session = sessionAlert('p', 'pomodoro_work', { name: 'Rédaction', dueAt: at(25) });
      await render({ ...session, ...RINGING });
      expect(text()).toBe('Sonne : Pomodoro « Rédaction », travail terminé');
      expect(announced()).toContain('Pomodoro « Rédaction » : travail terminé à 10:25');
      await reread(session);
      expect(text()).toBe('Pomodoro « Rédaction » : travail terminé à 10:25');
      await reread(session, reminderAlert('a'));
      expect(segments()[0]).toBe('Pomodoro « Rédaction », travail 10:25');
    });

    it('opens a manual popover in front of the dialogs and closes it after', async () => {
      const show = vi.fn();
      const hidePopover = vi.fn();
      let open = false;
      const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
      proto['showPopover'] = () => {
        open = true;
        show();
      };
      proto['hidePopover'] = () => {
        open = false;
        hidePopover();
      };
      const matches = Element.prototype.matches;
      vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, s) {
        return s === ':popover-open' ? open : matches.call(this, s);
      });
      try {
        await render(reminderAlert('a', RINGING));
        const ring = q('sound-ringing') as HTMLElement;
        expect(ring.getAttribute('popover')).toBe('manual');
        expect(ring.classList.contains('hidden')).toBe(false);
        expect(ring.classList.contains('fixed')).toBe(true);
        expect(q('sound-slot')?.classList.contains('h-8')).toBe(true);
        expect(show).toHaveBeenCalledTimes(1);
        await click('sound-stop');
        expect(hidePopover).toHaveBeenCalledTimes(1);
        expect(ring.classList.contains('hidden')).toBe(true);
        expect(q('sound-slot')).toBeNull();
      } finally {
        delete proto['showPopover'];
        delete proto['hidePopover'];
      }
    });

    it('leaves an open dialog and its input alone, and gives the focus back to it', async () => {
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.innerHTML = '<input value="en cours" />';
      document.body.appendChild(dialog);
      attached.push(dialog);
      const input = dialog.querySelector('input') as HTMLInputElement;
      await render(reminderAlert('a', RINGING));
      input.focus();
      expect(document.activeElement).toBe(input);
      button('sound-stop').focus();
      await click('sound-stop');
      expect(dialog.isConnected).toBe(true);
      expect(input.value).toBe('en cours');
      expect(document.activeElement).toBe(input);
    });
  });

  describe('stopping from the bar', () => {
    it.each([
      reminderAlert('a', RINGING),
      reminderAlert('h', { ...RINGING, habit: true }),
      sessionAlert('t', 'countdown', RINGING),
      sessionAlert('p', 'pomodoro_work', RINGING),
    ])('stops, then closes the only named line: %#', async (alert) => {
      await render(alert);
      await click('sound-stop');
      expect(repo.log.filter((m) => m !== 'state')).toEqual(['stop', 'close']);
      expect(repo.closed[0]).toHaveLength(1);
      expect(q('sound-lines')).toBeNull();
      expect(el.hasAttribute('data-sound-bar')).toBe(false);
    });

    it('closes the three named lines only, the others stay silent', async () => {
      await render(...['a', 'b', 'c', 'd', 'e'].map((id) => reminderAlert(id, RINGING)));
      await click('sound-stop');
      expect(repo.closed[0].map((k) => (k.kind === 'reminder' ? k.reminderId : k.id))).toEqual([
        'a',
        'b',
        'c',
      ]);
      expect(segments()).toEqual(['« d » 10:00', ', « e » 10:00']);
      expect(q('sound-stop')).toBeNull();
    });

    it('keeps the line of an item that fell but was not shown yet', async () => {
      await render(reminderAlert('a', RINGING));
      repo.alerts = [reminderAlert('b', RINGING), ...repo.alerts];
      await click('sound-stop');
      expect(text()).toBe('« b » a sonné, prévu à 10:00');
    });

    it('drops the stop failure once the sound has ended by itself', async () => {
      await render(reminderAlert('a', RINGING));
      repo.failNext('stop');
      await click('sound-stop');
      await reread(reminderAlert('a', RINGING));
      expect(q('sound-error')).not.toBeNull();
      await reread(reminderAlert('a'));
      expect(q('sound-error')).toBeNull();
      expect(text()).toBe('« a » a sonné, prévu à 10:00');
    });

    it('shows the restored line without "Sonne" even when the read fails too', async () => {
      await render(reminderAlert('a', RINGING));
      repo.failNext('close');
      repo.failNext('state');
      await click('sound-stop');
      expect(q('sound-ringing')?.classList.contains('hidden')).toBe(true);
      expect(q('sound-stop')).toBeNull();
      expect(q('sound-lines')).not.toBeNull();
      expect(button('sound-close')).not.toBeNull();
    });

    it('is silent at once, and brings the line back when the closing fails', async () => {
      await render(reminderAlert('a', RINGING));
      repo.failNext('close');
      const release = repo.hold('close');
      await click('sound-stop');
      expect(repo.count('stop')).toBe(1);
      expect(q('sound-lines')).toBeNull();
      expect(q('sound-ringing')?.classList.contains('hidden')).toBe(true);
      release();
      await settle();
      expect(q('sound-error')?.textContent?.trim()).toBe(
        "Son arrêté, mais la ligne n'a pas pu être retirée.",
      );
      expect(q('sound-error')?.getAttribute('role')).toBe('alert');
      expect(button('sound-close').textContent?.trim()).toBe('Fermer');
      // The error stays until the list changes.
      await reread(...repo.alerts);
      expect(q('sound-error')).not.toBeNull();
      await reread(...repo.alerts, reminderAlert('b'));
      expect(q('sound-error')).toBeNull();
    });

    it('closes nothing when the stop fails, and says how to stop', async () => {
      await render(reminderAlert('a', RINGING));
      repo.failNext('stop');
      await click('sound-stop');
      expect(repo.count('close')).toBe(0);
      expect(q('sound-error')?.textContent?.trim()).toBe(
        "Impossible d'arrêter la sonnerie. Utilisez l'icône de Homebase près de l'horloge.",
      );
      await click('sound-stop');
      expect(q('sound-error')).toBeNull();
      expect(repo.count('close')).toBe(1);
    });

    it('closes no other line on a double click', async () => {
      await render(reminderAlert('a', RINGING), reminderAlert('b'));
      await click('sound-stop', 1);
      // The second click lands on what took the place of the button.
      await click('sound-close', 2);
      await click('sound-close', 1);
      expect(repo.closed).toHaveLength(1);
      expect(text()).toBe('« b » a sonné, prévu à 10:00');
    });
  });

  describe('repeated clicks and keys', () => {
    const press = (target: EventTarget, type: 'keydown' | 'keyup', repeat = false): boolean => {
      const event = new KeyboardEvent(type, {
        key: 'Enter',
        repeat,
        cancelable: true,
        bubbles: true,
      });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };

    it('closes nothing on the second click of a double click on "Arrêter"', async () => {
      await render(reminderAlert('a', RINGING));
      await click('sound-stop', 2);
      expect(repo.count('stop')).toBe(1);
      expect(repo.count('close')).toBe(0);
      expect(text()).toBe('« a » a sonné, prévu à 10:00');
    });

    it('drops the repetitions of Enter held on "Arrêter"', async () => {
      await render(reminderAlert('a', RINGING));
      expect(press(button('sound-stop'), 'keydown', true)).toBe(true);
    });

    it('drops them on what receives the focus back, until the key is released', async () => {
      const input = document.createElement('input');
      document.body.appendChild(input);
      attached.push(input);
      const heard = vi.fn();
      input.addEventListener('keydown', heard);
      await render(reminderAlert('a', RINGING));
      input.focus();
      button('sound-stop').focus();
      await click('sound-stop');
      expect(document.activeElement).toBe(input);
      expect(press(input, 'keydown', true)).toBe(true);
      expect(heard).not.toHaveBeenCalled();
      press(input, 'keyup');
      expect(press(input, 'keydown', true)).toBe(false);
      expect(heard).toHaveBeenCalledTimes(1);
    });

    it('lets Space be held in a note after a closing with the mouse', async () => {
      const note = document.createElement('textarea');
      document.body.appendChild(note);
      attached.push(note);
      await render(reminderAlert('a'));
      wait();
      note.focus();
      button('sound-close').focus();
      await click('sound-close');
      expect(document.activeElement).toBe(note);
      const press = (repeat: boolean): boolean => {
        const event = new KeyboardEvent('keydown', {
          key: ' ',
          repeat,
          cancelable: true,
          bubbles: true,
        });
        note.dispatchEvent(event);
        return event.defaultPrevented;
      };
      expect([press(false), press(true), press(true)]).toEqual([false, false, false]);
    });

    it('drops a pending announcement with the bar', async () => {
      await render();
      await reread(reminderAlert('a'));
      await reread();
      await reread(reminderAlert('a', { occurrenceKey: '2027-01-01T10:00:01' }));
      // Emptied, the same words are about to be written again.
      const bar = fixture.componentInstance as unknown as { announcement: () => string };
      expect(bar.announcement()).toBe('');
      fixture.destroy();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(bar.announcement()).toBe('');
    });

    it('removes that listener with the bar', async () => {
      const input = document.createElement('input');
      document.body.appendChild(input);
      attached.push(input);
      await render(reminderAlert('a', RINGING));
      input.focus();
      button('sound-stop').focus();
      await click('sound-stop');
      fixture.destroy();
      expect(press(input, 'keydown', true)).toBe(false);
    });

    it('waits again after the sound ended by itself, without any line moving', async () => {
      await render(reminderAlert('a', RINGING), reminderAlert('b', RINGING));
      wait(10_000);
      await reread(reminderAlert('a'), reminderAlert('b'));
      await click('sound-close-all');
      expect(repo.closed).toHaveLength(0);
      wait();
      await click('sound-close-all');
      expect(repo.closed).toHaveLength(1);
    });

    it.each([
      ['a stop that closes its line', 1],
      ['a stop that only silences', 2],
    ])('waits again after %s', async (_case, detail) => {
      await render(reminderAlert('a', RINGING), reminderAlert('b'));
      wait(10_000);
      await click('sound-stop', detail);
      const close = q('sound-close-all') === null ? 'sound-close' : 'sound-close-all';
      const before = repo.closed.length;
      await click(close);
      expect(repo.closed).toHaveLength(before);
      wait();
      await click(close);
      expect(repo.closed).toHaveLength(before + 1);
    });
  });

  describe('silent lines', () => {
    it('shows one line in full, with its time, and closes it', async () => {
      await render(reminderAlert('Dentiste'));
      expect(text()).toBe('« Dentiste » a sonné, prévu à 10:00');
      expect(q('sound-close-all')).toBeNull();
      expect(button('sound-close').title).toBe('Retire de la barre sans rien valider.');
      wait();
      await click('sound-close');
      expect(repo.alerts).toEqual([]);
      expect(q('sound-lines')).toBeNull();
    });

    it('adds the day of a line of yesterday and the zone of another zone', async () => {
      await render(
        reminderAlert('a', {
          dueAt: '2026-12-31T09:00:00.000Z',
          timeZone: 'America/New_York',
          occurrenceKey: '2026-12-31T04:00:00',
        }),
      );
      expect(text()).toBe('« a » a sonné, prévu le jeu. 31 déc. à 10:00 (04:00 New York)');
    });

    it('says "sans son" under mute, with the mute on the same row', async () => {
      repo.muted = true;
      await render(reminderAlert('a', { rang: false }));
      expect(text()).toBe('« a », prévu à 10:00, sans son');
      const link = q('sound-lines')?.querySelector('[data-testid="sound-muted-link"]');
      expect(link?.getAttribute('aria-label')).toBe('Sourdine active. Ouvrir les réglages du son.');
      expect(link?.getAttribute('title')).toBe('Sourdine active. Ouvrir les réglages du son.');
      expect(link?.textContent?.trim()).toBe('');
      expect(q('sound-muted-row')).toBeNull();
    });

    it('shows the mute alone on a 24 px row linking to its setting', async () => {
      repo.muted = true;
      await render();
      expect(q('sound-muted-row')?.classList.contains('h-6')).toBe(true);
      const link = q('sound-muted-link') as HTMLAnchorElement;
      expect(link.getAttribute('href')).toBe('/settings#sound');
      expect(link.textContent?.trim()).toBe('Sourdine');
      expect(link.classList.contains('min-h-6')).toBe(true);
      expect(el.hasAttribute('data-sound-bar')).toBe(true);
      TestBed.inject(AppLock).lock('restore');
      await settle();
      expect(link.getAttribute('href')).toBeNull();
      expect(link.getAttribute('aria-disabled')).toBe('true');
    });

    it('takes no room with nothing to say', async () => {
      await render();
      expect(el.hasAttribute('data-sound-bar')).toBe(false);
      expect(q('sound-lines')).toBeNull();
      expect(q('sound-slot')).toBeNull();
      expect(q('sound-muted-row')).toBeNull();
    });

    it('writes the summary first, before newer lines, and closes it alone', async () => {
      await render(reminderAlert('new', { dueAt: at(5) }), reminderAlert('a', MISSED));
      expect(segments()).toEqual(['1 rappel manqué', ', « new » 10:05']);
      await reread(...['a', 'b', 'c'].map((id) => reminderAlert(id, MISSED)));
      expect(text()).toBe('3 rappels manqués');
      wait();
      await click('sound-close');
      expect(repo.closed[0]).toHaveLength(3);
      expect(q('sound-lines')).toBeNull();
    });

    it('names the only missed reminder', async () => {
      await render(reminderAlert('Dentiste', MISSED));
      expect(text()).toBe('Rappel manqué : « Dentiste », prévu à 10:00');
    });

    it('says "200+" when the read was cut', async () => {
      repo.total = 201;
      await render(...Array.from({ length: 200 }, (_, i) => reminderAlert(`m${i}`, MISSED)));
      expect(text()).toBe('200+ rappels manqués');
    });

    it('shows two recent lines wide and one narrow, with both counts', async () => {
      await render(
        ...['d', 'c', 'b', 'a'].map((id, i) => reminderAlert(id, { dueAt: at(-i) })),
        ...['x', 'y', 'z'].map((id) => reminderAlert(id, MISSED)),
      );
      expect(segments()).toEqual(['3 rappels manqués', ', « d » 10:00', ', « c » 09:59']);
      const [, first, second] = el.querySelectorAll('[data-testid="sound-segment"]');
      expect(first.className).not.toContain('@max-[60rem]:hidden');
      expect(second.className).toContain('@max-[60rem]:hidden');
      expect(q('sound-others-wide')?.textContent).toBe(' et 2 autres');
      expect(q('sound-others-wide')?.className).toContain('@max-[60rem]:hidden');
      expect(q('sound-others-narrow')?.textContent).toBe(' et 3 autres');
      expect(q('sound-others-narrow')?.className).toContain('hidden flex-none');
      expect(q('sound-others-narrow')?.className).toContain('@max-[60rem]:inline');
      expect(q('sound-lines')?.className).toContain('@container');
    });

    it('counts "et 1 autre" in a narrow bar only, with two lines', async () => {
      await render(reminderAlert('a'), reminderAlert('b'));
      expect(segments()).toHaveLength(2);
      expect(q('sound-others-wide')).toBeNull();
      expect(q('sound-others-narrow')?.textContent).toBe(' et 1 autre');
    });

    it.each([2, 200])('keeps one row and "Tout fermer" with %i lines', async (count) => {
      const observer = vi.fn();
      vi.stubGlobal('ResizeObserver', observer);
      await render(...Array.from({ length: count }, (_, i) => reminderAlert(`r${i}`)));
      expect(el.querySelectorAll('[data-testid="sound-lines"]')).toHaveLength(1);
      expect(q('sound-lines')?.classList.contains('h-8')).toBe(true);
      expect(segments()).toHaveLength(2);
      expect(button('sound-close-all').textContent?.trim()).toBe('Tout fermer');
      expect(button('sound-close-all').classList.contains('btn-compact')).toBe(true);
      wait();
      await click('sound-close-all');
      expect(repo.closed[0]).toHaveLength(count);
      expect(q('sound-lines')).toBeNull();
      expect(observer).not.toHaveBeenCalled();
    });

    it('truncates a 200 character title and nothing else', async () => {
      const title = 'x'.repeat(200);
      await render(
        reminderAlert(title),
        reminderAlert('b', { dueAt: at(-1) }),
        reminderAlert('m', MISSED),
      );
      const name = q('sound-text')?.querySelector('bdi') as HTMLElement;
      expect(name.getAttribute('title')).toBe(title);
      expectShrinkingNamesOnly();
      const [, first, second] = el.querySelectorAll('[data-testid="sound-segment"]');
      expect(first.classList.contains('@max-[60rem]:hidden')).toBe(false);
      expect(second.classList.contains('@max-[60rem]:hidden')).toBe(true);
      expect(q('sound-others-narrow')?.classList.contains('flex-none')).toBe(true);
      expect(button('sound-close-all').classList.contains('flex-none')).toBe(true);
    });

    it('lets three long names of a ring share the room the same way', async () => {
      await render(...['a', 'b', 'c'].map((id) => reminderAlert(id.repeat(200), RINGING)));
      expect(q('sound-text')?.querySelectorAll('bdi')).toHaveLength(3);
      expectShrinkingNamesOnly();
    });

    it('stays, with the others counted, when all that was read is closed and the read fails', async () => {
      repo.total = 201;
      await render(reminderAlert('a'), reminderAlert('b'));
      wait();
      repo.failNext('state');
      repo.total = null;
      await click('sound-close-all');
      expect(q('sound-lines')).not.toBeNull();
      expect(q('sound-others-wide')?.textContent).toBe(' et 199 autres');
      expect(q('sound-close-all')).toBeNull();
    });

    it('leaves a line that arrived after the click of "Tout fermer"', async () => {
      await render(reminderAlert('a'), reminderAlert('b'));
      wait();
      repo.alerts = [reminderAlert('c'), ...repo.alerts];
      await click('sound-close-all');
      expect(text()).toBe('« c » a sonné, prévu à 10:00');
    });

    it('keeps the lines and says so when closing fails', async () => {
      await render(reminderAlert('a'), reminderAlert('b'));
      wait();
      repo.failNext('close');
      await click('sound-close-all');
      expect(q('sound-error')?.textContent?.trim()).toBe('Impossible de fermer. Réessayez.');
      await click('sound-close-all');
      expect(q('sound-error')).toBeNull();
      expect(q('sound-lines')).toBeNull();
    });

    it('disables the closing buttons while the application is locked', async () => {
      await render(reminderAlert('a'));
      TestBed.inject(AppLock).lock('restore');
      await settle();
      expect(button('sound-close').disabled).toBe(true);
    });

    it('ignores "Tout fermer" 200 ms after an arrival and obeys 600 ms after', async () => {
      await render(reminderAlert('a'), reminderAlert('b'));
      wait();
      await reread(reminderAlert('c'), ...repo.alerts);
      wait(200);
      await click('sound-close-all');
      expect(repo.closed).toHaveLength(0);
      wait(400);
      await click('sound-close-all');
      expect(repo.closed[0]).toHaveLength(3);
    });

    it('obeys the next click at once after the user own closing', async () => {
      await render(reminderAlert('a'), reminderAlert('m', MISSED));
      wait();
      // The row loses the line the user closes, then shows what is left.
      await store.close([
        { kind: 'reminder', reminderId: 'a', occurrenceKey: '2027-01-01T10:00:00' },
      ]);
      await settle();
      await click('sound-close', 0);
      expect(repo.closed).toHaveLength(2);
    });

    it('waits again when a line left for another reason', async () => {
      await render(reminderAlert('a'), reminderAlert('b'));
      wait();
      await reread(reminderAlert('b'));
      await click('sound-close');
      expect(repo.closed).toHaveLength(0);
    });

    it('drops the repetitions of a held Enter', async () => {
      await render(reminderAlert('a'));
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        repeat: true,
        cancelable: true,
        bubbles: true,
      });
      button('sound-close').dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });
  });

  describe('focus', () => {
    it('never takes it by itself', async () => {
      await render(reminderAlert('a', RINGING));
      await reread(reminderAlert('a'), reminderAlert('b'));
      expect(document.activeElement).toBe(document.body);
    });

    it('goes to <main> when the focused button goes and nothing had it before', async () => {
      const main = document.createElement('main');
      main.tabIndex = -1;
      document.body.appendChild(main);
      attached.push(main);
      await render(reminderAlert('a'));
      wait();
      button('sound-close').focus();
      await click('sound-close');
      expect(document.activeElement).toBe(main);
    });

    it('goes to <main> when the focus came from <body> itself', async () => {
      const main = document.createElement('main');
      main.tabIndex = -1;
      document.body.appendChild(main);
      attached.push(main);
      await render(reminderAlert('a'));
      wait();
      button('sound-close').dispatchEvent(
        new FocusEvent('focusin', { bubbles: true, relatedTarget: document.body }),
      );
      button('sound-close').focus();
      await click('sound-close');
      expect(document.activeElement).toBe(main);
    });

    it('goes to <main> when what had it before is now inert', async () => {
      const main = document.createElement('main');
      main.tabIndex = -1;
      const frozen = document.createElement('div');
      frozen.innerHTML = '<input />';
      document.body.append(main, frozen);
      attached.push(main, frozen);
      await render(reminderAlert('a', RINGING));
      (frozen.querySelector('input') as HTMLInputElement).focus();
      button('sound-stop').focus();
      frozen.setAttribute('inert', '');
      await click('sound-stop');
      expect(document.activeElement).toBe(main);
    });

    it('is not moved when the user has gone elsewhere', async () => {
      const main = document.createElement('main');
      main.tabIndex = -1;
      document.body.appendChild(main);
      attached.push(main);
      await render(reminderAlert('a', RINGING));
      button('sound-stop').focus();
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      button('sound-stop').blur();
      await reread(reminderAlert('a'));
      expect(document.activeElement).toBe(document.body);
    });
  });

  describe('announcements', () => {
    const BUTTON = 'Bouton « Arrêter la sonnerie » en haut de la page.';

    it('speaks what the bar shows at first display, summary included', async () => {
      await render(
        reminderAlert('Dentiste'),
        reminderAlert('a', MISSED),
        reminderAlert('b', MISSED),
      );
      expect(announced()).toBe('2 rappels manqués. « Dentiste » a sonné, prévu à 10:00');
      expect(q('sound-announce')?.getAttribute('role')).toBe('status');
      expect(q('sound-announce')?.closest('[popover]')).toBeNull();
    });

    it('speaks a new ringing item and how to stop it, then keeps quiet', async () => {
      await render();
      expect(announced()).toBe('');
      await reread(reminderAlert('a', RINGING));
      const first = `« a » a sonné, prévu à 10:00. ${BUTTON}`;
      expect(announced()).toBe(first);
      // The sound ends by itself, a re-read without change, a closed line: nothing new.
      await reread(reminderAlert('a'));
      await reread(reminderAlert('a'));
      expect(announced()).toBe(first);
      wait();
      await click('sound-close');
      expect(announced()).toBe(first);
    });

    it('says at first display only what the row shows', async () => {
      await render(
        ...['a', 'b', 'c', 'd'].map((id, i) => reminderAlert(id, { dueAt: at(-i) })),
        reminderAlert('m', MISSED),
      );
      expect(announced()).toBe(
        '1 rappel manqué. « a » a sonné, prévu à 10:00. « b » a sonné, prévu à 09:59. et 2 autres',
      );
    });

    it('says at first display the named items of a ring and counts the others', async () => {
      await render(
        ...['a', 'b', 'c', 'd'].map((id) => reminderAlert(id, RINGING)),
        reminderAlert('silent'),
      );
      expect(announced()).toContain(`« c » a sonné, prévu à 10:00. et 1 autre. ${BUTTON}`);
      expect(announced()).not.toContain('« d »');
      expect(announced()).not.toContain('silent');
    });

    it('empties the region before saying the same words again', async () => {
      await render();
      await reread(reminderAlert('a'));
      const words = announced();
      await reread();
      await reread(reminderAlert('a', { occurrenceKey: '2027-01-01T10:00:01' }));
      expect(announced()).toBe('');
      await vi.advanceTimersByTimeAsync(100);
      fixture.detectChanges();
      expect(announced()).toBe(words);
    });

    it('keeps quiet when a line comes back after a failure', async () => {
      await render(reminderAlert('a', RINGING));
      const before = announced();
      repo.failNext('close');
      await click('sound-stop');
      expect(announced()).toBe(before);
    });

    it('speaks the mute changing', async () => {
      await render();
      repo.muted = true;
      await reread();
      expect(announced()).toBe('Sourdine active');
      repo.muted = false;
      await reread();
      expect(announced()).toBe('Sourdine désactivée');
    });
  });
});
