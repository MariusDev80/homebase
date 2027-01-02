import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideAppI18n } from '../../core/i18n';
import { ReminderStore } from '../../core/reminders';
import { FakeReminderRepository } from '../../core/testing/fake-reminder.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { FakeTimeSessionRepository } from '../../core/testing/fake-time-session.repository';
import { SYSTEM_TIME_ZONE_READER, resolveLocal } from '../../core/time';
import { ManualClock } from '../../core/time/testing/manual-clock';
import { PendingWrites, WIDGET_CONTEXT } from '../../core/widgets';
import type { GridSize, WidgetContext } from '../../core/widgets';
import { CLOCK, DataError, SETTINGS_REPOSITORY } from '../../data';
import type { Reminder, ReminderInput, TimeSession } from '../../data';
import { REMINDER_REPOSITORY, TIME_SESSION_REPOSITORY } from '../../data/schedule.tokens';
import { TimersComponent } from './timers.component';
import type { TimersConfig } from './timers.config';
import { STOPWATCH_DETAIL_SAVE_DEBOUNCE_MS } from './stopwatch-detail.component';

/** The real repository has Rust compute the next occurrence; the fake needs it done by hand. */
class SchedulingReminders extends FakeReminderRepository {
  /** Number of upcoming create/update results left without a next occurrence. */
  unscheduled = 0;

  override async create(input: ReminderInput & { readonly id?: string }): Promise<Reminder> {
    return this.settle(await super.create(input));
  }

  override async update(id: string, input: ReminderInput): Promise<Reminder> {
    return this.settle(await super.update(id, input));
  }

  private settle(reminder: Reminder): Reminder {
    if (this.unscheduled > 0) {
      this.unscheduled--;
      return reminder;
    }
    this.schedule(
      reminder.id,
      resolveLocal(reminder.startLocal, reminder.timeZone),
      reminder.startLocal,
    );
    return this.items.find((r) => r.id === reminder.id) ?? reminder;
  }
}

// 11:00 on 2026-11-16 in Paris (CET).
const NOW = '2026-11-16T10:00:00.000Z';
const MIN = 60_000;

interface Options {
  now?: string;
  zone?: string;
  prepare?: (sessions: FakeTimeSessionRepository, reminders: FakeReminderRepository) => void;
}

function finished(id: string, label: string, startedAt: string, minutes: number): TimeSession {
  const endedAt = new Date(Date.parse(startedAt) + minutes * MIN).toISOString();
  return {
    id,
    kind: 'countdown',
    label,
    startedAt,
    endsAt: endedAt,
    endedAt,
    endReason: 'completed',
    pausedAt: null,
    pausedMs: 0,
    ringing: false,
    createdAt: startedAt,
    updatedAt: endedAt,
  };
}

async function render(options: Options = {}) {
  const clock = new ManualClock(options.now ?? NOW);
  const sessions = new FakeTimeSessionRepository(clock);
  const reminders = new SchedulingReminders(clock);
  options.prepare?.(sessions, reminders);
  const ctx: WidgetContext<TimersConfig> = {
    instanceId: 'inst-1',
    type: 'timers',
    config: signal<TimersConfig>({}),
    size: signal<GridSize>({ w: 4, h: 4 }),
    permissions: new Set(['notifications']),
    updateConfig: () => Promise.resolve(),
  };
  TestBed.configureTestingModule({
    providers: [
      provideAppI18n(),
      { provide: WIDGET_CONTEXT, useValue: ctx },
      { provide: CLOCK, useValue: clock },
      { provide: TIME_SESSION_REPOSITORY, useValue: sessions },
      { provide: REMINDER_REPOSITORY, useValue: reminders },
      { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
      { provide: SYSTEM_TIME_ZONE_READER, useValue: () => options.zone ?? 'Europe/Paris' },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(TimersComponent);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
  const all = (id: string) => Array.from(el.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`));
  const text = (id: string) => q(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const settle = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };
  const elapse = async (ms: number) => {
    clock.advance(ms);
    await settle(ms);
  };
  const click = async (target: HTMLElement | null) => {
    if (!target) throw new Error('element not found');
    target.click();
    await settle();
  };
  const type = async (id: string, value: string) => {
    const input = q<HTMLInputElement>(id);
    if (!input) throw new Error(`input ${id} not found`);
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  const tab = (id: 'timer' | 'stopwatch' | 'alarm') => click(q(`timers-tab-${id}`));
  const startStopwatch = async () => {
    await tab('stopwatch');
    await click(q('timers-start-stopwatch'));
  };
  await settle();
  return {
    fixture,
    el,
    clock,
    sessions,
    reminders,
    q,
    all,
    text,
    settle,
    elapse,
    click,
    type,
    tab,
    startStopwatch,
  };
}

describe('TimersComponent', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('shows the sections and the empty state', async () => {
    const t = await render();
    expect(t.text('timers-empty')).toBe('Aucun minuteur en cours.');
    expect(t.q('timers-start')).not.toBeNull();
    expect(t.q('timers-ringing')).toBeNull();
    expect(t.all('timers-preset').map((b) => b.textContent?.trim())).toEqual([
      '1 min',
      '5 min',
      '10 min',
      '15 min',
      '30 min',
      '45 min',
    ]);
    // Every field has a visible label.
    const labelled = (id: string) => {
      const field = t.q<HTMLInputElement>(id);
      expect(t.el.querySelector(`label[for="${field?.id}"]`), id).not.toBeNull();
    };
    for (const id of ['timers-minutes', 'timers-seconds', 'timers-label']) labelled(id);
    await t.tab('stopwatch');
    expect(t.text('timers-stopwatch-empty')).toBe('Aucun chrono en cours.');
    labelled('timers-stopwatch-label');
    await t.tab('alarm');
    expect(t.text('timers-alarms-empty')).toBe('Aucune alarme programmée.');
    for (const id of ['timers-alarm-time', 'timers-alarm-label']) labelled(id);
  });

  it('starts a countdown from a preset, counts down and shows the end time', async () => {
    const t = await render();
    await t.click(t.all('timers-preset')[2]);
    expect(t.q<HTMLInputElement>('timers-minutes')?.value).toBe('10');
    await t.type('timers-label', 'Thé');
    await t.click(t.q('timers-start'));
    expect(t.all('timers-row')).toHaveLength(1);
    expect(t.text('timers-row-name')).toBe('Thé');
    expect(t.text('timers-row-clock')).toBe('10:00');
    expect(t.text('timers-row-detail')).toBe('10 min · Fin à 11:10');
    await t.elapse(1000);
    expect(t.text('timers-row-clock')).toBe('9:59');
    // The value that scrolls is not a live region.
    expect(t.q('timers-row-clock')?.closest('[aria-live]')).toBeNull();
    expect(t.q('timers-row-clock')?.getAttribute('aria-live')).toBeNull();
  });

  it('shows Terminé in a status region at 0, then re-reads and shows it as ringing', async () => {
    const t = await render();
    await t.type('timers-minutes', '0');
    await t.type('timers-seconds', '5');
    await t.click(t.q('timers-start'));
    expect(t.text('timers-row-clock')).toBe('0:05');
    await t.elapse(5000);
    expect(t.text('timers-row-clock')).toBe('0:00');
    expect(t.text('timers-row-finished')).toBe('Terminé');
    // One permanent status region announces it; only its text changes.
    const zone = t.q('timers-finished-status');
    expect(zone?.getAttribute('role')).toBe('status');
    expect(zone?.textContent?.trim()).toBe('Minuteur : terminé');
    expect(t.q('timers-row-stop')).toBeNull();
    // The store re-reads 1 s after the deadline.
    await t.elapse(1000);
    expect(t.all('timers-row')).toHaveLength(0);
    expect(t.text('timers-ring-name')).toBe('Minuteur');
    expect(zone?.textContent?.trim()).toBe('Minuteur : terminé');
    await t.click(t.q('timers-ring-done'));
    expect(t.q('timers-ringing')).toBeNull();
    await t.click(t.q('timers-history'));
    expect(t.all('timer-history-row')).toHaveLength(1);
  });

  it('refuses an invalid duration without calling the repository', async () => {
    const t = await render();
    await t.type('timers-minutes', '0');
    await t.type('timers-seconds', '0');
    await t.click(t.q('timers-start'));
    expect(t.text('timers-duration-error')).toContain('entre 1 seconde et 24 heures');
    expect(t.sessions.calls.start).toBe(0);
    await t.type('timers-minutes', '1441');
    await t.click(t.q('timers-start'));
    expect(t.text('timers-duration-error')).toContain('de 0 à 1440');
    expect(t.q('timers-minutes')?.getAttribute('max')).toBe('1440');
    expect(t.sessions.calls.start).toBe(0);
  });

  it('starts a stopwatch and stops a timer', async () => {
    const t = await render();
    await t.startStopwatch();
    expect(t.text('timers-stopwatch-name')).toBe('Chrono');
    await t.elapse(65 * MIN);
    expect(t.text('timers-stopwatch-since')).toBe('depuis 11:00');
    expect(t.text('timers-stopwatch-clock')).toBe('1:05:00');
    await t.click(t.q('timers-stopwatch-stop'));
    expect(t.all('timers-stopwatch')).toHaveLength(0);
    expect(t.sessions.items[0].endReason).toBe('stopped');
  });

  it('explains a failed start (limit reached) with an alert', async () => {
    const t = await render();
    t.sessions.failNext(new DataError('forbidden', 'Too many sessions'));
    await t.startStopwatch();
    const error = t.q('timers-action-error');
    expect(error?.getAttribute('role')).toBe('alert');
    expect(error?.textContent).toContain(
      'Trop de sessions en cours (20 au plus : minuteurs, chronos et pomodoro).',
    );
  });

  it('refuses a hidden character in the label before calling the repository', async () => {
    const t = await render();
    await t.tab('stopwatch');
    await t.type('timers-stopwatch-label', 'a\u200Bb');
    await t.click(t.q('timers-start-stopwatch'));
    expect(t.q('timers-action-error')?.textContent).toContain(
      'Le libellé est trop long ou contient des caractères non autorisés.',
    );
    expect(t.all('timers-stopwatch')).toHaveLength(0);
    expect(t.sessions.items).toHaveLength(0);
  });

  it('shows the desktop-only banner outside Tauri and disables the start buttons', async () => {
    const t = await render({
      prepare: (sessions) => sessions.failNext(new DataError('unavailable', 'no tauri')),
    });
    expect(t.text('timers-unavailable')).toBe("Disponible uniquement dans l'application Windows.");
    expect(t.q<HTMLButtonElement>('timers-start')?.disabled).toBe(true);
    await t.tab('alarm');
    expect(t.q<HTMLButtonElement>('timers-alarm-set')?.disabled).toBe(true);
  });

  describe('stopwatch detail', () => {
    async function openDetail() {
      const t = await render();
      await t.tab('stopwatch');
      await t.type('timers-stopwatch-label', 'Rédaction');
      await t.click(t.q('timers-start-stopwatch'));
      await t.click(t.q('timers-row-open'));
      return t;
    }

    it('opens a panel with the start, the elapsed time and the same-label sessions', async () => {
      const t = await render({
        prepare: (sessions) => {
          sessions.items.push(finished('old', 'Rédaction', '2026-11-15T08:00:00.000Z', 30));
          sessions.items.push(finished('other', 'Autre', '2026-11-15T09:00:00.000Z', 10));
        },
      });
      await t.tab('stopwatch');
      await t.type('timers-stopwatch-label', 'Rédaction');
      await t.click(t.q('timers-start-stopwatch'));
      await t.click(t.q('timers-row-open'));
      expect(t.q('stopwatch-detail')?.getAttribute('role')).toBe('group');
      expect(t.q<HTMLInputElement>('stopwatch-detail-label')?.value).toBe('Rédaction');
      expect(t.text('stopwatch-detail-started')).toContain('16 nov. 2026');
      expect(t.text('stopwatch-detail-elapsed')).toBe('0:00');
      const past = t.q('stopwatch-detail-past');
      expect(past?.querySelectorAll('li')).toHaveLength(1);
      expect(past?.textContent).toContain('30 min');
      await t.elapse(2000);
      expect(t.text('stopwatch-detail-elapsed')).toBe('0:02');
      expect(document.activeElement).toBe(t.q('stopwatch-detail-label'));
    });

    it('saves the label 800 ms after the last keystroke', async () => {
      const t = await openDetail();
      await t.type('stopwatch-detail-label', 'Relecture');
      await t.settle(STOPWATCH_DETAIL_SAVE_DEBOUNCE_MS - 1);
      expect(t.sessions.calls.rename).toBe(0);
      await t.settle(1);
      expect(t.sessions.calls.rename).toBe(1);
      expect(t.sessions.items[0].label).toBe('Relecture');
      expect(t.text('stopwatch-detail-status')).toBe('Enregistré');
    });

    it('flushes on Retour, returns the focus to the row and closes on Escape', async () => {
      const t = await openDetail();
      await t.type('stopwatch-detail-label', 'Relecture');
      await t.click(t.q('stopwatch-detail-back'));
      expect(t.sessions.items[0].label).toBe('Relecture');
      expect(t.q('stopwatch-detail')).toBeNull();
      expect(t.text('timers-stopwatch-name')).toBe('Relecture');
      expect(document.activeElement).toBe(t.q('timers-row-open'));

      await t.click(t.q('timers-row-open'));
      t.q('stopwatch-detail')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await t.settle();
      expect(t.q('stopwatch-detail')).toBeNull();
    });

    it('shows an alert when the label cannot be saved', async () => {
      const t = await openDetail();
      t.sessions.failNext(new DataError('busy', 'busy'));
      await t.type('stopwatch-detail-label', 'Relecture');
      await t.settle(STOPWATCH_DETAIL_SAVE_DEBOUNCE_MS);
      expect(t.text('stopwatch-detail-error')).toBe(
        'Homebase est occupé : réessayez dans un instant.',
      );
    });

    it('refuses a hidden character in the renamed label without calling the repository', async () => {
      const t = await openDetail();
      await t.type('stopwatch-detail-label', 'Re\u202Electure');
      await t.settle(STOPWATCH_DETAIL_SAVE_DEBOUNCE_MS);
      expect(t.sessions.calls.rename).toBe(0);
      expect(t.text('stopwatch-detail-error')).toBe(
        'Le libellé est trop long ou contient des caractères non autorisés.',
      );
    });

    it('closes when the stopwatch was stopped elsewhere', async () => {
      const t = await openDetail();
      await t.sessions.stop(t.sessions.items[0].id);
      await t.elapse(0);
      // Re-read happens on focus / action; simulate the window coming back.
      window.dispatchEvent(new Event('focus'));
      await t.elapse(300);
      expect(t.q('stopwatch-detail')).toBeNull();
    });
  });

  describe('history', () => {
    const prepare = (sessions: FakeTimeSessionRepository) => {
      sessions.items.push(
        finished('a', 'Thé', '2026-11-16T08:00:00.000Z', 5),
        { ...finished('b', '', '2026-11-16T07:00:00.000Z', 3), endReason: 'stopped' },
        finished('c', 'Hier', '2026-11-15T09:00:00.000Z', 25),
      );
    };

    it('groups finished sessions by local day with a total, newest day first', async () => {
      const t = await render({ prepare });
      await t.click(t.q('timers-history'));
      const days = t.all('timer-history-day');
      expect(days).toHaveLength(2);
      expect(t.all('timer-history-day-title')[0].textContent).toContain('lundi 16 novembre 2026');
      expect(t.all('timer-history-day-total')[0].textContent?.trim()).toBe('Total : 8 min');
      expect(t.all('timer-history-day-total')[1].textContent?.trim()).toBe('Total : 25 min');
      const rows = t.all('timer-history-row');
      expect(rows).toHaveLength(3);
      expect(rows[0].textContent).toContain('Thé');
      expect(rows[0].textContent).toContain('09:00');
      expect(rows[0].textContent).toContain('5 min');
      expect(rows[1].textContent).toContain('Minuteur');
      expect(rows[1].textContent).toContain('Arrêté');
      expect(rows[0].textContent).not.toContain('Arrêté');
    });

    it('uses the user time zone for the day', async () => {
      const t = await render({
        zone: 'America/Los_Angeles',
        prepare: (sessions) =>
          sessions.items.push(finished('z', 'Nuit', '2026-11-16T03:00:00.000Z', 5)),
      });
      await t.click(t.q('timers-history'));
      // 03:00Z is still the 15th at 19:00 in Los Angeles.
      expect(t.all('timer-history-day-title')[0].textContent).toContain('dimanche 15 novembre');
    });

    it('puts sessions that just ended in a head block, apart from their day', async () => {
      const t = await render({
        prepare: (sessions) => {
          sessions.items.push(
            // Started first, ended 07:30Z (5 min before "now" below).
            finished('fresh', 'Récent', '2026-11-16T05:00:00.000Z', 150),
            // Started later, ended 07:03Z (32 min before).
            finished('old', 'Ancien', '2026-11-16T07:00:00.000Z', 3),
          );
        },
      });
      t.clock.set('2026-11-16T07:35:00.000Z');
      await t.click(t.q('timers-history'));
      const names = t.all('timer-history-name').map((n) => n.textContent?.trim());
      expect(names).toEqual(['Récent', 'Ancien']);
      const titles = t.all('timer-history-day-title').map((n) => n.textContent?.trim());
      expect(titles[0]).toBe("Terminées à l'instant");
      expect(titles).toHaveLength(2);
      expect(t.all('timer-history-day')[1].textContent).not.toContain('Récent');
    });

    it('includes a stopwatch started on another day in the head block', async () => {
      const t = await render({
        prepare: (sessions) =>
          sessions.items.push({
            ...finished('long', 'Long', '2026-11-14T08:00:00.000Z', 0),
            kind: 'stopwatch',
            endsAt: null,
            endedAt: '2026-11-16T09:55:00.000Z',
            endReason: 'stopped',
          }),
      });
      await t.click(t.q('timers-history'));
      expect(t.all('timer-history-day-title')[0].textContent?.trim()).toBe("Terminées à l'instant");
      expect(t.all('timer-history-day')).toHaveLength(1);
      expect(t.all('timer-history-row')[0].textContent).toContain('Long');
      expect(t.all('timer-history-row')[0].textContent).toContain('2 j 1 h');
    });

    it('deletes a session after an inline confirmation', async () => {
      const t = await render({ prepare });
      await t.click(t.q('timers-history'));
      await t.click(t.all('timer-history-remove')[0]);
      expect(t.sessions.calls.remove).toBe(0);
      expect(document.activeElement).toBe(t.q('timer-history-confirm-no'));
      await t.click(t.q('timer-history-confirm-no'));
      expect(t.all('timer-history-row')).toHaveLength(3);
      await t.click(t.all('timer-history-remove')[0]);
      await t.click(t.q('timer-history-confirm-yes'));
      expect(t.sessions.calls.remove).toBe(1);
      expect(t.all('timer-history-row')).toHaveLength(2);
    });

    it('offers "Voir plus" only when another page exists', async () => {
      const t = await render({
        prepare: (sessions) => {
          for (let i = 0; i < 101; i++) {
            const start = new Date(Date.parse('2026-11-01T00:00:00.000Z') + i * 10 * MIN);
            sessions.items.push(
              finished(`s${String(i).padStart(3, '0')}`, '', start.toISOString(), 1),
            );
          }
        },
      });
      await t.click(t.q('timers-history'));
      expect(t.all('timer-history-row')).toHaveLength(100);
      await t.click(t.q('timer-history-more'));
      expect(t.all('timer-history-row')).toHaveLength(101);
      expect(t.q('timer-history-more')).toBeNull();
    });

    it('shows an empty state, closes on Escape and returns the focus to the button', async () => {
      const t = await render();
      await t.click(t.q('timers-history'));
      expect(t.q('timer-history-empty')).not.toBeNull();
      expect(document.activeElement).toBe(t.q('timer-history-back'));
      t.q('timer-history')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await t.settle();
      expect(t.q('timer-history')).toBeNull();
      expect(document.activeElement).toBe(t.q('timers-history'));
    });
  });

  describe('alarm', () => {
    it('creates a one-shot reminder for tomorrow when the time has passed (MV5)', async () => {
      const t = await render();
      await t.tab('alarm');
      await t.type('timers-alarm-time', '07:00');
      await t.click(t.q('timers-alarm-set'));
      expect(t.reminders.items).toHaveLength(1);
      expect(t.reminders.items[0]).toMatchObject({
        title: 'Alarme',
        startLocal: '2026-11-17T07:00:00',
        timeZone: 'Europe/Paris',
        rrule: null,
        exdates: [],
        enabled: true,
        alarm: true,
      });
      const message = t.q('timers-alarm-message');
      expect(message?.getAttribute('role')).toBe('status');
      expect(message?.textContent?.trim()).toBe('Alarme réglée pour demain à 07:00');
      expect(t.q('timers-alarm-note')).toBeNull();
    });

    it('rings today when the time is ahead, with the typed label', async () => {
      const t = await render();
      await t.tab('alarm');
      await t.type('timers-alarm-time', '18:30');
      await t.type('timers-alarm-label', 'Sortir le pain');
      await t.click(t.q('timers-alarm-set'));
      expect(t.reminders.items[0]).toMatchObject({
        title: 'Sortir le pain',
        startLocal: '2026-11-16T18:30:00',
      });
      expect(t.text('timers-alarm-message')).toBe("Alarme réglée pour aujourd'hui à 18:30");
    });

    it('announces a time that does not exist (spring forward) and the time used', async () => {
      const t = await render({ now: '2027-03-27T23:30:00.000Z' });
      await t.tab('alarm');
      await t.type('timers-alarm-time', '02:30');
      await t.click(t.q('timers-alarm-set'));
      expect(t.reminders.items[0].startLocal).toBe('2027-03-28T03:30:00');
      expect(t.text('timers-alarm-text')).toBe("Alarme réglée pour aujourd'hui à 03:30");
      expect(t.text('timers-alarm-note')).toContain("Cette heure n'existe pas ce jour-là");
    });

    it('announces an ambiguous time (fall back)', async () => {
      const t = await render({ now: '2026-10-24T22:30:00.000Z' });
      await t.tab('alarm');
      await t.type('timers-alarm-time', '02:30');
      await t.click(t.q('timers-alarm-set'));
      expect(t.text('timers-alarm-note')).toContain('existe deux fois');
    });

    it('asks for a time when none is chosen', async () => {
      const t = await render();
      await t.tab('alarm');
      await t.click(t.q('timers-alarm-set'));
      expect(t.text('timers-alarm-error')).toBe("Choisissez une heure pour l'alarme.");
      expect(t.reminders.calls.create).toBe(0);
    });

    it('reports a refusal from the commands', async () => {
      const t = await render();
      await t.tab('alarm');
      // The reminder store is created on first use and reads at once: let that read pass.
      TestBed.inject(ReminderStore);
      await t.settle();
      t.reminders.failNext(new DataError('forbidden', 'Too many reminders'));
      await t.type('timers-alarm-time', '07:00');
      await t.click(t.q('timers-alarm-set'));
      expect(t.text('timers-alarm-error')).toContain('Trop de rappels');
      expect(t.text('timers-alarm-message')).toBe('');
    });
  });

  describe('review fixes', () => {
    const typeInto = async (t: Awaited<ReturnType<typeof render>>, id: string, value: string) => {
      const input = t.q<HTMLInputElement>(id);
      if (!input) throw new Error(id);
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await t.settle();
      return input;
    };

    async function openDetail(label = 'Rédaction') {
      const t = await render();
      await t.tab('stopwatch');
      await t.type('timers-stopwatch-label', label);
      await t.click(t.q('timers-start-stopwatch'));
      await t.click(t.q('timers-row-open'));
      return t;
    }

    it('keeps the draft as typed, trailing space included, after the debounced save', async () => {
      const t = await openDetail();
      const input = await typeInto(t, 'stopwatch-detail-label', 'a ');
      await t.settle(STOPWATCH_DETAIL_SAVE_DEBOUNCE_MS);
      expect(t.sessions.items[0].label).toBe('a');
      expect(input.value).toBe('a ');
      expect(t.q<HTMLInputElement>('stopwatch-detail-label')?.value).toBe('a ');
      await typeInto(t, 'stopwatch-detail-label', input.value + 'b');
      await t.settle(STOPWATCH_DETAIL_SAVE_DEBOUNCE_MS);
      expect(t.sessions.items[0].label).toBe('a b');
      expect(t.q<HTMLInputElement>('stopwatch-detail-label')?.value).toBe('a b');
    });

    it('writes the draft when the pending writes are flushed', async () => {
      const t = await openDetail();
      await typeInto(t, 'stopwatch-detail-label', 'Urgent');
      expect(t.sessions.calls.rename).toBe(0);
      await TestBed.inject(PendingWrites).flushAll();
      expect(t.sessions.items[0].label).toBe('Urgent');
    });

    it('does not write again on destruction after a failure was reported', async () => {
      const t = await openDetail();
      t.sessions.failNext(new DataError('busy', 'busy'));
      await typeInto(t, 'stopwatch-detail-label', 'Relecture');
      await t.settle(STOPWATCH_DETAIL_SAVE_DEBOUNCE_MS);
      expect(t.sessions.calls.rename).toBe(1);
      t.fixture.destroy();
      await t.settle();
      expect(t.sessions.calls.rename).toBe(1);
    });

    it('does not show "cannot read" after a failed rename once the panel is closed', async () => {
      const t = await openDetail();
      vi.spyOn(t.sessions, 'rename').mockRejectedValue(new DataError('busy', 'busy'));
      await typeInto(t, 'stopwatch-detail-label', 'Relecture');
      await t.settle(STOPWATCH_DETAIL_SAVE_DEBOUNCE_MS);
      await t.click(t.q('stopwatch-detail-back'));
      await t.click(t.q('stopwatch-detail-back'));
      expect(t.q('stopwatch-detail')).toBeNull();
      expect(t.q('timers-load-error')).toBeNull();
    });

    it('keeps the last typed value when a blur arrives during a save', async () => {
      const t = await openDetail();
      const real = t.sessions.rename.bind(t.sessions);
      let release = () => undefined as void;
      let first = true;
      const spy = vi.spyOn(t.sessions, 'rename').mockImplementation(async (id, label) => {
        if (first) {
          first = false;
          await new Promise<void>((resolve) => (release = resolve));
        }
        return real(id, label);
      });
      await typeInto(t, 'stopwatch-detail-label', 'a');
      await t.settle(STOPWATCH_DETAIL_SAVE_DEBOUNCE_MS);
      expect(spy).toHaveBeenCalledTimes(1);
      const input = await typeInto(t, 'stopwatch-detail-label', 'ab');
      input.dispatchEvent(new Event('blur'));
      release();
      await t.settle();
      await t.settle();
      expect(t.sessions.items[0].label).toBe('ab');
    });

    it('clears a failed action message after a successful re-read', async () => {
      const t = await render();
      t.sessions.failNext(new DataError('forbidden', 'Too many sessions'));
      await t.startStopwatch();
      expect(t.q('timers-action-error')).not.toBeNull();
      expect(t.q('timers-load-error')).toBeNull();
      window.dispatchEvent(new Event('focus'));
      await t.elapse(300);
      expect(t.q('timers-action-error')).toBeNull();
    });

    it('shows "cannot read" for a failed read', async () => {
      const t = await render({
        prepare: (sessions) => sessions.failNext(new DataError('busy', 'busy')),
      });
      expect(t.q('timers-load-error')).not.toBeNull();
    });

    it('uses text-xl (24 px) for the countdown value', async () => {
      const t = await render();
      await t.click(t.q('timers-start'));
      expect(t.q('timers-row-clock')?.className).toContain('text-xl');
      expect(t.q('timers-row-clock')?.className).not.toContain('text-2xl');
    });

    it('prefixes the detail ids with the widget instance', async () => {
      const t = await openDetail();
      expect(t.q('stopwatch-detail-label')?.id).toBe('stopwatch-detail-label-inst-1');
    });

    it('moves the focus to the next row after Arrêter, else to the heading', async () => {
      const t = await render();
      await t.startStopwatch();
      await t.click(t.q('timers-start-stopwatch'));
      expect(t.all('timers-stopwatch')).toHaveLength(2);
      await t.click(t.all('timers-stopwatch-stop')[0]);
      expect(t.all('timers-stopwatch')).toHaveLength(1);
      expect(document.activeElement).toBe(t.q('timers-stopwatch-pause'));
      await t.click(t.q('timers-stopwatch-stop'));
      expect(document.activeElement?.id).toBe('timers-stopwatches-inst-1');
    });

    it('reports a failed stop (not_found) and keeps the focus on the button', async () => {
      const t = await render();
      await t.startStopwatch();
      const stop = t.q('timers-stopwatch-stop');
      stop?.focus();
      t.sessions.failNext(new DataError('not_found', 'gone'));
      await t.click(stop);
      expect(t.text('timers-action-error')).toContain("Ce minuteur n'existe plus.");
      expect(t.q('timers-load-error')).toBeNull();
    });

    it('treats unreadable text in a number field as an error, not zero', async () => {
      const t = await render();
      const input = t.q<HTMLInputElement>('timers-minutes');
      if (!input) throw new Error('minutes');
      Object.defineProperty(input, 'validity', { value: { badInput: true }, configurable: true });
      await typeInto(t, 'timers-minutes', '');
      await t.type('timers-seconds', '30');
      await t.click(t.q('timers-start'));
      expect(t.text('timers-duration-error')).toContain('de 0 à 1440');
      expect(t.sessions.calls.start).toBe(0);
    });

    it('links the duration error to both fields', async () => {
      const t = await render();
      await t.type('timers-minutes', '0');
      await t.type('timers-seconds', '0');
      await t.click(t.q('timers-start'));
      const id = t.q('timers-duration-error')?.id;
      expect(id).toBeTruthy();
      expect(t.q('timers-minutes')?.getAttribute('aria-describedby')).toBe(id);
      expect(t.q('timers-seconds')?.getAttribute('aria-describedby')).toBe(id);
    });

    it('shows an error when "Voir plus" fails, then recovers', async () => {
      const t = await render({
        prepare: (sessions) => {
          for (let i = 0; i < 101; i++) {
            const start = new Date(Date.parse('2026-11-01T00:00:00.000Z') + i * 10 * MIN);
            sessions.items.push(
              finished(`s${String(i).padStart(3, '0')}`, '', start.toISOString(), 1),
            );
          }
        },
      });
      await t.click(t.q('timers-history'));
      t.sessions.failNext(new DataError('busy', 'busy'));
      await t.click(t.q('timer-history-more'));
      expect(t.text('timer-history-error')).toBe(
        'Homebase est occupé : réessayez dans un instant.',
      );
      expect(t.all('timer-history-row')).toHaveLength(100);
      // The failed page is not a load failure of the widget itself.
      expect(t.q('timers-load-error')).toBeNull();
      await t.click(t.q('timer-history-more'));
      expect(t.q('timer-history-error')).toBeNull();
      expect(t.all('timer-history-row')).toHaveLength(101);
    });

    it('keeps the focus in the history panel when a deletion fails', async () => {
      const t = await render({
        prepare: (sessions) =>
          sessions.items.push(finished('a', 'Thé', '2026-11-16T08:00:00.000Z', 5)),
      });
      await t.click(t.q('timers-history'));
      await t.click(t.q('timer-history-remove'));
      t.sessions.failNext(new DataError('busy', 'busy'));
      await t.click(t.q('timer-history-confirm-yes'));
      expect(t.q('timer-history-error')).not.toBeNull();
      expect(t.q('timer-history')?.contains(document.activeElement)).toBe(true);
    });

    describe('alarm', () => {
      it('uses the instant returned by the command for the message', async () => {
        const t = await render();
        await t.tab('alarm');
        await t.type('timers-alarm-time', '07:00');
        await t.click(t.q('timers-alarm-set'));
        expect(t.reminders.items[0].nextFireAt).toBe('2026-11-17T06:00:00.000Z');
        expect(t.text('timers-alarm-text')).toBe('Alarme réglée pour demain à 07:00');
      });

      it('reschedules once for the next day when nothing is ahead, then confirms', async () => {
        const t = await render();
        await t.tab('alarm');
        TestBed.inject(ReminderStore);
        await t.settle();
        t.reminders.unscheduled = 1;
        await t.type('timers-alarm-time', '18:30');
        await t.click(t.q('timers-alarm-set'));
        expect(t.reminders.calls.create).toBe(1);
        expect(t.reminders.calls.update).toBe(1);
        expect(t.reminders.items[0].startLocal).toBe('2026-11-17T18:30:00');
        expect(t.text('timers-alarm-text')).toBe('Alarme réglée pour demain à 18:30');
        expect(t.q('timers-alarm-error')).toBeNull();
      });

      it('shows an error when the second attempt is not scheduled either', async () => {
        const t = await render();
        await t.tab('alarm');
        TestBed.inject(ReminderStore);
        await t.settle();
        t.reminders.unscheduled = 2;
        await t.type('timers-alarm-time', '18:30');
        await t.click(t.q('timers-alarm-set'));
        expect(t.reminders.calls.update).toBe(1);
        expect(t.text('timers-alarm-error')).toContain('aucune occurrence à venir');
        expect(t.text('timers-alarm-text')).toBe('');
        expect(t.reminders.items).toHaveLength(0);
      });

      it('removes the created reminder when the retry update fails', async () => {
        const t = await render();
        await t.tab('alarm');
        TestBed.inject(ReminderStore);
        await t.settle();
        t.reminders.unscheduled = 1;
        vi.spyOn(t.reminders, 'update').mockRejectedValue(new DataError('busy', 'busy'));
        await t.type('timers-alarm-time', '18:30');
        await t.click(t.q('timers-alarm-set'));
        expect(t.q('timers-alarm-error')).not.toBeNull();
        expect(t.reminders.items).toHaveLength(0);
      });

      it('links the time field to its error with aria-describedby', async () => {
        const t = await render();
        await t.tab('alarm');
        const input = t.q('timers-alarm-time')!;
        expect(input.getAttribute('aria-describedby')).toBeNull();
        await t.type('timers-alarm-time', '');
        await t.click(t.q('timers-alarm-set'));
        const error = t.q('timers-alarm-error')!;
        expect(error.id).not.toBe('');
        expect(input.getAttribute('aria-describedby')).toBe(error.id);
      });

      it('explains an invalid_input refusal of the label', async () => {
        const t = await render();
        await t.tab('alarm');
        TestBed.inject(ReminderStore);
        await t.settle();
        t.reminders.failNext(
          new DataError('invalid_input', 'title', {
            cause: { kind: 'invalid_input', field: 'title' },
          }),
        );
        await t.type('timers-alarm-time', '07:00');
        await t.click(t.q('timers-alarm-set'));
        expect(t.text('timers-alarm-error')).toContain('Le libellé est trop long');
      });

      it.each([
        ['Europe/Paris', '2026-11-17T18:00:00'],
        ['America/Los_Angeles', '2026-11-16T18:00:00'],
        ['Asia/Tokyo', '2026-11-17T18:00:00'],
      ])('follows the user time zone: %s', async (zone, startLocal) => {
        // 23:30Z on the 16th: 00:30 on the 17th in Paris, 15:30 on the 16th in Los Angeles.
        const t = await render({ now: '2026-11-16T23:30:00.000Z', zone });
        await t.tab('alarm');
        await t.type('timers-alarm-time', '18:00');
        await t.click(t.q('timers-alarm-set'));
        expect(t.reminders.items[0]).toMatchObject({ startLocal, timeZone: zone });
      });
    });
  });

  describe('tabs', () => {
    const selected = (t: Awaited<ReturnType<typeof render>>) =>
      t.el.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-tab');
    const press = async (t: Awaited<ReturnType<typeof render>>, key: string) => {
      t.el
        .querySelector('[role="tab"][aria-selected="true"]')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      await t.settle();
    };

    it('moves with the arrows, Home and End, with a roving tabindex', async () => {
      const t = await render();
      expect(selected(t)).toBe('timer');
      for (const [key, expected] of [
        ['ArrowRight', 'stopwatch'],
        ['ArrowRight', 'alarm'],
        ['ArrowRight', 'timer'],
        ['ArrowLeft', 'alarm'],
        ['Home', 'timer'],
        ['End', 'alarm'],
      ]) {
        await press(t, key);
        expect(selected(t), key).toBe(expected);
        const tab = t.q(`timers-tab-${expected}`)!;
        expect(document.activeElement).toBe(tab);
        const panel = document.getElementById(tab.getAttribute('aria-controls')!);
        expect(panel?.hidden).toBe(false);
        expect(panel?.getAttribute('aria-labelledby')).toBe(tab.id);
        expect(t.el.querySelectorAll('[role="tab"][tabindex="0"]')).toHaveLength(1);
      }
      // Every tab points to a panel that exists.
      for (const tab of t.el.querySelectorAll('[role="tab"]')) {
        expect(document.getElementById(tab.getAttribute('aria-controls')!)).not.toBeNull();
      }
    });

    it('shows the number of active items of each tab', async () => {
      const t = await render();
      expect(t.all('timers-tab-count')).toHaveLength(0);
      await t.click(t.q('timers-start'));
      expect(t.q('timers-tab-timer')?.textContent).toContain('Actifs : 1');
    });
  });

  describe('pause, restart and progress', () => {
    const value = (t: Awaited<ReturnType<typeof render>>) =>
      t.q('timers-row-progress')?.getAttribute('aria-valuenow');

    it('freezes the countdown and the bar while paused, then resumes', async () => {
      const t = await render();
      await t.click(t.all('timers-preset')[2]);
      await t.type('timers-label', 'Thé');
      await t.click(t.q('timers-start'));
      expect(value(t)).toBe('0');
      expect(t.q('timers-row-progress')?.getAttribute('aria-label')).toBe('Progression de Thé');
      expect(t.q<HTMLInputElement>('timers-label')?.value).toBe('');
      expect(t.q<HTMLInputElement>('timers-minutes')?.value).toBe('10');
      await t.elapse(4 * MIN);
      expect(value(t)).toBe('40');
      const pause = t.q('timers-row-pause')!;
      expect(pause.getAttribute('aria-label')).toBe('Mettre en pause Thé');
      pause.focus();
      await t.click(pause);
      expect(t.text('timers-row-status')).toBe('En pause');
      expect(t.text('timers-row-detail')).toBe('10 min');
      expect(t.q('timers-row-progress')?.firstElementChild?.className).toContain('bg-attention');
      // The same button now resumes and keeps the focus.
      expect(pause.getAttribute('aria-label')).toBe('Reprendre Thé');
      expect(document.activeElement).toBe(pause);
      await t.elapse(60 * MIN);
      expect(t.text('timers-row-clock')).toBe('6:00');
      expect(value(t)).toBe('40');
      expect(t.q('timers-ringing')).toBeNull();
      await t.click(pause);
      expect(t.text('timers-row-status')).toBe('En cours');
      expect(t.text('timers-row-clock')).toBe('6:00');
      await t.elapse(3 * MIN);
      expect(value(t)).toBe('70');
    });

    it('restarts a running timer and focuses the new card', async () => {
      const t = await render();
      await t.click(t.q('timers-start'));
      await t.elapse(2 * MIN);
      await t.click(t.q('timers-row-restart'));
      expect(t.all('timers-row')).toHaveLength(1);
      expect(t.text('timers-row-clock')).toBe('5:00');
      expect(t.sessions.items[0].endReason).toBe('stopped');
      expect(document.activeElement).toBe(t.q('timers-row-restart'));
    });

    it('leaves the pauses out of the history durations', async () => {
      const t = await render();
      await t.click(t.q('timers-start'));
      await t.elapse(MIN);
      await t.click(t.q('timers-row-pause'));
      await t.elapse(60 * MIN);
      await t.click(t.q('timers-row-stop'));
      await t.click(t.q('timers-history'));
      expect(t.text('timer-history-duration')).toBe('1 min');
      expect(t.text('timer-history-day-total')).toBe('Total : 1 min');
    });

    it('pauses a stopwatch', async () => {
      const t = await render();
      await t.startStopwatch();
      await t.elapse(MIN);
      await t.click(t.q('timers-stopwatch-pause'));
      await t.elapse(5 * MIN);
      expect(t.text('timers-stopwatch-clock')).toBe('1:00');
      expect(t.text('timers-stopwatch-status')).toBe('En pause');
    });

    it('reports a failed pause and restart', async () => {
      const t = await render();
      await t.click(t.q('timers-start'));
      t.sessions.failNext(new DataError('busy', 'busy'));
      await t.click(t.q('timers-row-pause'));
      expect(t.text('timers-action-error')).toContain('Homebase est occupé');
      t.sessions.failNext(new DataError('not_found', 'gone'));
      await t.click(t.q('timers-row-restart'));
      expect(t.text('timers-action-error')).toContain("Ce minuteur n'existe plus.");
    });
  });

  describe('ringing', () => {
    async function ring(label = 'Pâtes') {
      const t = await render();
      await t.type('timers-minutes', '0');
      await t.type('timers-seconds', '5');
      await t.type('timers-label', label);
      await t.click(t.q('timers-start'));
      await t.elapse(6000);
      return t;
    }

    it('stays above the tabs in every tab and view, outside the live regions', async () => {
      const t = await ring();
      const visible = () => expect(t.text('timers-ring-name')).toBe('Pâtes');
      visible();
      expect(t.q('timers-ringing')?.closest('[aria-live], [role="status"]')).toBeNull();
      await t.tab('stopwatch');
      visible();
      await t.tab('alarm');
      visible();
      await t.tab('stopwatch');
      await t.click(t.q('timers-history'));
      visible();
      await t.click(t.q('timer-history-back'));
      await t.click(t.q('timers-start-stopwatch'));
      await t.click(t.q('timers-row-open'));
      visible();
      await t.click(t.q('timers-ring-done'));
      expect(t.q('timers-ringing')).toBeNull();
      expect(document.activeElement).toBe(t.q('stopwatch-detail-back'));
      expect(t.sessions.calls.acknowledge).toBe(1);
    });

    it('acknowledges and gives the focus to the selected tab', async () => {
      const t = await ring();
      await t.click(t.q('timers-ring-done'));
      expect(t.q('timers-ringing')).toBeNull();
      expect(t.text('timers-finished-status')).toBe('');
      expect(document.activeElement).toBe(t.q('timers-tab-timer'));
    });

    it('restarts from the ringing row', async () => {
      const t = await ring();
      const restart = t.q('timers-ring-restart')!;
      expect(restart.getAttribute('aria-label')).toBe('Relancer Pâtes');
      await t.click(restart);
      expect(t.q('timers-ringing')).toBeNull();
      expect(t.text('timers-row-name')).toBe('Pâtes');
      expect(t.text('timers-row-clock')).toBe('0:05');
    });

    it('keeps the row and reports a failed acknowledgement', async () => {
      const t = await ring();
      t.sessions.failNext(new DataError('busy', 'busy'));
      await t.click(t.q('timers-ring-done'));
      expect(t.q('timers-ringing')).not.toBeNull();
      expect(t.text('timers-action-error')).toContain('Homebase est occupé');
    });

    it('still shows an alarm that fell while muted, which did not ring', async () => {
      const t = await render({
        prepare: (_, reminders) =>
          reminders.addDelivery({
            reminderId: 'a',
            title: 'Réveil',
            alarm: true,
            outcome: 'on_time',
            rang: false,
          }),
      });
      expect(t.all('timers-ring-name').map((n) => n.textContent?.trim())).toEqual(['Réveil']);
    });

    it('rings for an unseen alarm delivery, not for a missed one or a plain reminder', async () => {
      const t = await render({
        prepare: (_, reminders) => {
          const add = (id: string, alarm: boolean, outcome: 'on_time' | 'late' | 'missed') =>
            reminders.addDelivery({ reminderId: id, title: id, alarm, outcome });
          add('Réveil', true, 'on_time');
          add('Tard', true, 'late');
          add('Manqué', true, 'missed');
          add('Rappel', false, 'on_time');
        },
      });
      expect(t.all('timers-ring-name').map((n) => n.textContent?.trim())).toEqual([
        'Réveil',
        'Tard',
      ]);
      expect(t.q('timers-ring-restart')).toBeNull();
      await t.click(t.all('timers-ring-done')[0]);
      expect(t.reminders.deliveries[0].seenAt).not.toBeNull();
      expect(t.all('timers-ring-name')).toHaveLength(1);
      expect(document.activeElement).toBe(t.q('timers-ring-done'));
    });
  });

  describe('alarm list', () => {
    it('lists the scheduled alarms by due time and deletes one', async () => {
      const t = await render();
      await t.tab('alarm');
      for (const [time, label] of [
        ['07:00', 'Demain'],
        ['18:30', 'Ce soir'],
      ]) {
        await t.type('timers-alarm-time', time);
        await t.type('timers-alarm-label', label);
        await t.click(t.q('timers-alarm-set'));
      }
      expect(t.all('timers-alarm').map((a) => a.textContent?.replace(/\s+/g, ''))).toEqual([
        "18:30CesoirAujourd'hui",
        '07:00DemainDemain',
      ]);
      const remove = t.all('timers-alarm-remove')[0];
      expect(remove.getAttribute('aria-label')).toBe("Supprimer l'alarme Ce soir de 18:30");
      await t.click(remove);
      expect(t.reminders.calls.remove).toBe(0);
      expect(document.activeElement).toBe(t.q('timers-alarm-confirm-no'));
      expect(t.q('timers-alarm-confirm-no')?.getAttribute('aria-label')).toBe(
        "Annuler la suppression de l'alarme Ce soir de 18:30",
      );
      expect(t.q('timers-alarm-confirm-yes')?.getAttribute('aria-label')).toBe(
        "Supprimer l'alarme Ce soir de 18:30",
      );
      await t.click(t.q('timers-alarm-confirm-no'));
      expect(document.activeElement).toBe(t.all('timers-alarm-remove')[0]);
      await t.click(t.all('timers-alarm-remove')[0]);
      t.q('timers-alarm-confirm-no')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await t.settle();
      expect(t.q('timers-alarm-confirm-yes')).toBeNull();
      await t.click(t.all('timers-alarm-remove')[0]);
      // The second click of a double click does not confirm.
      t.q('timers-alarm-confirm-yes')?.dispatchEvent(new MouseEvent('click', { detail: 2 }));
      await t.settle();
      expect(t.reminders.calls.remove).toBe(0);
      await t.click(t.q('timers-alarm-confirm-yes'));
      expect(t.all('timers-alarm')).toHaveLength(1);
      expect(document.activeElement).toBe(t.q('timers-alarm-remove'));
      await t.click(t.q('timers-alarm-remove'));
      t.reminders.failNext(new DataError('busy', 'busy'));
      await t.click(t.q('timers-alarm-confirm-yes'));
      expect(document.activeElement).toBe(t.q('timers-alarm-remove'));
      expect(t.text('timers-action-error')).toContain('Homebase est occupé');
      expect(t.all('timers-alarm')).toHaveLength(1);
    });

    it('rings by itself at the due time', async () => {
      const t = await render();
      await t.tab('alarm');
      await t.type('timers-alarm-time', '11:01');
      await t.click(t.q('timers-alarm-set'));
      const [alarm] = t.reminders.items;
      vi.spyOn(t.reminders, 'unseenDeliveries').mockImplementation(async () => {
        t.reminders.addDelivery({ reminderId: alarm.id, title: alarm.title, alarm: true });
        return t.reminders.deliveries.slice(0, 1);
      });
      await t.elapse(MIN + 1000);
      expect(t.text('timers-ring-name')).toBe('Alarme');
    });

    it('says when the alarms cannot be read', async () => {
      const t = await render({
        prepare: (_, reminders) => reminders.failNext(new DataError('busy', 'busy')),
      });
      expect(t.q('timers-alarm-load-error')).not.toBeNull();
    });
  });

  describe('ringing focus and narrow layout', () => {
    async function start(t: Awaited<ReturnType<typeof render>>, seconds: number, name: string) {
      await t.type('timers-minutes', '0');
      await t.type('timers-seconds', String(seconds));
      await t.type('timers-label', name);
      await t.click(t.q('timers-start'));
    }

    it('gives the focus to the next Terminer, never to Relancer', async () => {
      const t = await render();
      await start(t, 5, 'Un');
      await start(t, 5, 'Deux');
      await t.elapse(6000);
      expect(t.all('timers-ring')).toHaveLength(2);
      await t.click(t.all('timers-ring-done')[0]);
      expect(t.all('timers-ring')).toHaveLength(1);
      expect(document.activeElement).toBe(t.q('timers-ring-done'));
      expect(t.sessions.calls.restart).toBe(0);
    });

    it('lets the buttons wrap below the name', async () => {
      const t = await render();
      await start(t, 5, 'Un');
      await t.elapse(6000);
      const block = t.q('timers-ring-name')?.parentElement;
      expect(block?.className).toContain('basis-40');
      expect(block?.className).not.toContain('flex-1');
    });

    it('moves the focus to Terminer when the timer under it ends by itself', async () => {
      const t = await render();
      await start(t, 5, 'Un');
      t.q('timers-row-pause')?.focus();
      await t.elapse(5000);
      expect(t.q('timers-row-pause')).toBeNull();
      await t.elapse(1000);
      expect(document.activeElement).toBe(t.q('timers-ring-done'));
    });

    it('moves the focus as well when a re-read finds the timer ended', async () => {
      const t = await render();
      await start(t, 5, 'Un');
      t.q('timers-row-restart')?.focus();
      t.clock.advance(10_000);
      window.dispatchEvent(new Event('focus'));
      await t.settle();
      await t.settle();
      expect(document.activeElement).toBe(t.q('timers-ring-done'));
    });

    it('does not take the focus from elsewhere', async () => {
      const t = await render();
      await start(t, 5, 'Un');
      t.q('timers-label')?.focus();
      await t.elapse(6000);
      expect(document.activeElement).toBe(t.q('timers-label'));
    });

    it('leaves a focus moved away between 0 and the re-read', async () => {
      const t = await render();
      await start(t, 5, 'Un');
      t.q('timers-row-pause')?.focus();
      await t.elapse(5000);
      t.q('timers-label')?.focus();
      await t.elapse(1000);
      expect(document.activeElement).toBe(t.q('timers-label'));
    });
  });

  describe('instants between two ticks', () => {
    it('never shows more than the planned duration', async () => {
      const t = await render({ now: '2026-11-16T10:00:00.400Z' });
      // The clock moves, the one second tick does not.
      t.clock.advance(300);
      await t.click(t.q('timers-start'));
      expect(t.text('timers-row-clock')).toBe('5:00');
      t.clock.advance(300);
      await t.click(t.q('timers-row-restart'));
      expect(t.text('timers-row-clock')).toBe('5:00');
    });

    it('does not step a resumed stopwatch back', async () => {
      const t = await render({ now: '2026-11-16T10:00:00.400Z' });
      await t.startStopwatch();
      t.clock.advance(10_300);
      await t.click(t.q('timers-stopwatch-pause'));
      expect(t.text('timers-stopwatch-clock')).toBe('0:10');
      t.clock.advance(60_000);
      await t.click(t.q('timers-stopwatch-pause'));
      expect(t.text('timers-stopwatch-clock')).toBe('0:10');
    });

    it('keeps moving after the clock was set back', async () => {
      const t = await render();
      await t.click(t.q('timers-start'));
      await t.elapse(60_000);
      t.clock.advance(-10_000);
      await t.elapse(1000);
      const before = t.text('timers-row-clock');
      await t.elapse(2000);
      expect(t.text('timers-row-clock')).not.toBe(before);
    });

    it('keeps the seconds of the planned duration only', async () => {
      const t = await render();
      await t.type('timers-minutes', '1');
      await t.type('timers-seconds', '30');
      await t.click(t.q('timers-start'));
      expect(t.text('timers-row-detail')).toContain('1 min 30 s');
    });
  });

  describe('double clicks and fields', () => {
    const second = async (t: Awaited<ReturnType<typeof render>>, id: string) => {
      t.q(id)?.dispatchEvent(new MouseEvent('click', { detail: 2, bubbles: true }));
      await t.settle();
    };

    it('ignores the second click of a double click on the stop buttons', async () => {
      const t = await render();
      await t.click(t.q('timers-start'));
      await second(t, 'timers-row-stop');
      await t.startStopwatch();
      await second(t, 'timers-stopwatch-stop');
      expect(t.sessions.calls.stop).toBe(0);
      t.q('timers-stopwatch-stop')?.dispatchEvent(new MouseEvent('click', { detail: 1 }));
      await t.settle();
      expect(t.sessions.calls.stop).toBe(1);
    });

    it('does not restart the timer that a double click finds under the pointer', async () => {
      const t = await render();
      await t.click(t.q('timers-start'));
      await t.elapse(1000);
      await t.click(t.q('timers-start'));
      const [, other] = t.sessions.items;
      await t.click(t.q('timers-row-restart'));
      await second(t, 'timers-row-restart');
      expect(t.sessions.calls.restart).toBe(1);
      expect(t.sessions.items.find((s) => s.id === other.id)?.endedAt).toBeNull();
    });

    it('does not restart the next ringing timer on a double click', async () => {
      const t = await render();
      for (const seconds of ['5', '6']) {
        await t.type('timers-minutes', '0');
        await t.type('timers-seconds', seconds);
        await t.click(t.q('timers-start'));
      }
      await t.elapse(8000);
      await t.elapse(2000);
      expect(t.all('timers-ring-restart')).toHaveLength(2);
      await t.click(t.q('timers-ring-restart'));
      await second(t, 'timers-ring-restart');
      expect(t.sessions.calls.restart).toBe(1);
      expect(t.all('timers-ring-restart')).toHaveLength(1);
    });

    async function unreadable() {
      const t = await render();
      const input = t.q<HTMLInputElement>('timers-minutes')!;
      Object.defineProperty(input, 'validity', { value: { badInput: true }, configurable: true });
      await t.type('timers-minutes', '');
      await t.type('timers-seconds', '30');
      return t;
    }

    it('keeps the unreadable flag when the current tab is clicked again', async () => {
      const t = await unreadable();
      await t.tab('timer');
      await t.click(t.q('timers-start'));
      expect(t.sessions.calls.start).toBe(0);
      expect(t.q('timers-duration-error')).not.toBeNull();
    });

    it('forgets it once the fields were recreated', async () => {
      const t = await unreadable();
      await t.click(t.q('timers-history'));
      await t.click(t.q('timer-history-back'));
      expect(t.q<HTMLInputElement>('timers-minutes')?.value).toBe('');
      await t.click(t.q('timers-start'));
      expect(t.sessions.calls.start).toBe(1);
    });
  });
});
