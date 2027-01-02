import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideAppI18n } from '../../core/i18n';
import { ReminderStore } from '../../core/reminders';
import { FakeReminderRepository } from '../../core/testing/fake-reminder.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { RECURRENCE_ENGINE, SYSTEM_TIME_ZONE_READER, TimeError } from '../../core/time';
import type { Occurrence, RecurrenceEngine, RecurrenceSpec } from '../../core/time';
import { ManualClock } from '../../core/time/testing/manual-clock';
import { WIDGET_CONTEXT } from '../../core/widgets';
import type { GridSize, WidgetContext } from '../../core/widgets';
import { CLOCK, DataError, SETTINGS_REPOSITORY } from '../../data';
import type { Reminder, ReminderInput } from '../../data';
import { REMINDER_REPOSITORY } from '../../data/schedule.tokens';
import { RemindersComponent } from './reminders.component';
import type { RemindersConfig } from './reminders.config';

// 11:00 on Monday 2026-11-16 in Paris (CET).
const NOW = '2026-11-16T10:00:00.000Z';

interface ExpandResult {
  readonly occurrences: readonly Occurrence[];
  readonly truncated: boolean;
}

interface FakeEngine extends RecurrenceEngine {
  validated: RecurrenceSpec[];
  expandCalls: number;
  /** Canonical form the engine answers with (default: the input as is). */
  canonical: (rrule: string | null) => string | null;
  rejectValidate: unknown;
  expandImpl: (spec: RecurrenceSpec) => Promise<ExpandResult>;
}

function occurrence(start: string): Occurrence {
  return {
    kind: 'date-time',
    key: '2026-11-17T09:00:00',
    start,
    nominalLocal: '2026-11-17T09:00:00',
    timeZone: 'Europe/Paris',
  };
}

function fakeEngine(): FakeEngine {
  const engine: FakeEngine = {
    validated: [],
    expandCalls: 0,
    canonical: (rrule) => rrule,
    rejectValidate: undefined,
    expandImpl: async () => ({
      occurrences: [occurrence('2026-11-17T08:00:00.000Z')],
      truncated: false,
    }),
    validate: async (spec) => {
      engine.validated.push(spec);
      if (engine.rejectValidate !== undefined) throw engine.rejectValidate;
      return { rrule: engine.canonical(spec.rrule), exdates: spec.exdates };
    },
    expand: async (spec) => {
      engine.expandCalls++;
      return engine.expandImpl(spec);
    },
  };
  return engine;
}

/** Like the scheduler: an enabled reminder with a future anchor gets a next occurrence. */
class SchedulingRepository extends FakeReminderRepository {
  /** Off while the test prepares its data, on for the actions under test. */
  ringing = false;

  override async create(input: ReminderInput & { readonly id?: string }): Promise<Reminder> {
    const created = await super.create(input);
    return this.ring(created.id, input);
  }

  override async update(id: string, input: ReminderInput): Promise<Reminder> {
    await super.update(id, input);
    return this.ring(id, input);
  }

  private ring(id: string, input: ReminderInput): Reminder {
    if (this.ringing && input.enabled)
      this.schedule(id, '2026-11-17T08:00:00.000Z', input.startLocal);
    return this.items.find((r) => r.id === id) as Reminder;
  }
}

async function seed(
  repo: FakeReminderRepository,
  title: string,
  options: {
    rrule?: string | null;
    at?: string | null;
    key?: string | null;
    enabled?: boolean;
  } = {},
): Promise<Reminder> {
  const input: ReminderInput = {
    title,
    startLocal: '2026-11-17T09:00:00',
    timeZone: 'Europe/Paris',
    rrule: options.rrule ?? null,
    exdates: [],
    enabled: options.enabled ?? true,
  };
  const created = await repo.create(input);
  if (options.at !== undefined) repo.schedule(created.id, options.at, options.key ?? null);
  return repo.items.find((r) => r.id === created.id) ?? created;
}

interface Options {
  /** Instant of the clock when the widget is rendered. */
  now?: string;
  zone?: string;
  /** Plain fake: every saved reminder stays without a next occurrence. */
  plain?: boolean;
  prepare?: (repo: FakeReminderRepository) => Promise<void> | void;
}

async function render(options: Options = {}) {
  const clock = new ManualClock(options.now ?? NOW);
  const repo = options.plain ? new FakeReminderRepository(clock) : new SchedulingRepository(clock);
  await options.prepare?.(repo);
  if (repo instanceof SchedulingRepository) repo.ringing = true;
  const engine = fakeEngine();
  const ctx: WidgetContext<RemindersConfig> = {
    instanceId: 'inst-1',
    type: 'reminders',
    config: signal<RemindersConfig>({}),
    size: signal<GridSize>({ w: 4, h: 5 }),
    permissions: new Set(['notifications']),
    updateConfig: () => Promise.resolve(),
  };
  TestBed.configureTestingModule({
    providers: [
      provideAppI18n(),
      { provide: WIDGET_CONTEXT, useValue: ctx },
      { provide: CLOCK, useValue: clock },
      { provide: REMINDER_REPOSITORY, useValue: repo },
      { provide: RECURRENCE_ENGINE, useValue: engine },
      { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
      { provide: SYSTEM_TIME_ZONE_READER, useValue: () => options.zone ?? 'Europe/Paris' },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(RemindersComponent);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
  const all = (id: string) => Array.from(el.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`));
  const text = (id: string) => q(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const settle = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };
  const click = async (target: HTMLElement | null) => {
    if (!target) throw new Error('element not found');
    target.click();
    await settle();
  };
  const type = async (id: string, value: string, event = 'input') => {
    const input = q<HTMLInputElement | HTMLSelectElement>(id);
    if (!input) throw new Error(`input ${id} not found`);
    input.value = value;
    input.dispatchEvent(new Event(event, { bubbles: true }));
    await settle();
  };
  await settle();
  return {
    fixture,
    el,
    clock,
    repo,
    engine,
    store: TestBed.inject(ReminderStore),
    q,
    all,
    text,
    settle,
    click,
    type,
  };
}

type View = Awaited<ReturnType<typeof render>>;

/** Opens the form of a new reminder and gives it a date and a time still to come. */
async function openDated(view: View): Promise<void> {
  await view.click(view.q('reminders-new'));
  await view.type('reminder-date', '2026-11-17');
  await view.type('reminder-time', '09:00');
}

describe('RemindersComponent', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('shows the empty state', async () => {
    const view = await render();
    expect(view.q('reminders-empty')).not.toBeNull();
    expect(view.q('reminders-status')?.getAttribute('role')).toBe('status');
  });

  it('lists upcoming, paused, invalid and finished reminders', async () => {
    const view = await render({
      prepare: async (repo) => {
        await seed(repo, 'Rent', {
          rrule: 'FREQ=DAILY',
          at: '2026-11-17T08:00:00.000Z',
          key: '2026-11-17T09:00:00',
        });
        await seed(repo, 'Today', { at: '2026-11-16T14:00:00.000Z', key: '2026-11-16T15:00:00' });
        await seed(repo, 'Asleep', { enabled: false });
        await seed(repo, 'Over', { at: null });
        const bad = await seed(repo, 'Broken');
        repo.items = repo.items.map((r) => (r.id === bad.id ? { ...r, status: 'invalid' } : r));
      },
    });
    const upcoming = view.all('reminders-upcoming-item').map((e) => e.textContent ?? '');
    expect(upcoming).toHaveLength(2);
    expect(upcoming[0]).toContain("Aujourd'hui 15:00");
    expect(upcoming[1]).toContain('Demain 09:00');
    expect(upcoming[1]).toContain('Récurrent');
    expect(view.all('reminders-paused-item')).toHaveLength(1);
    expect(view.all('reminders-invalid-item')).toHaveLength(1);
    const toggle = view.q('reminders-finished-toggle');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    await view.click(toggle);
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
  });

  it('shows a title as text, never as markup', async () => {
    const view = await render({
      prepare: async (repo) => {
        await seed(repo, '<b>bold</b>', {
          at: '2026-11-17T08:00:00.000Z',
          key: '2026-11-17T09:00:00',
        });
      },
    });
    expect(view.el.querySelector('b')).toBeNull();
    expect(view.el.textContent).toContain('<b>bold</b>');
  });

  it('lists the rung reminders and marks one as seen', async () => {
    const view = await render({
      prepare: async (repo) => {
        const r = await seed(repo, 'Call', { rrule: 'FREQ=DAILY' });
        repo.addDelivery({
          reminderId: r.id,
          title: 'Call',
          occurrenceKey: '2026-11-16T09:00:00',
          dueAt: '2026-11-16T08:00:00.000Z',
          skippedCount: 2,
        });
      },
    });
    expect(view.all('reminders-rung-item')).toHaveLength(1);
    expect(view.text('reminders-rung')).toContain('09:00');
    expect(view.text('reminders-skipped')).toContain('+2');
    await view.click(view.q('reminders-ok'));
    expect(view.repo.calls.markSeen).toBe(1);
    expect(view.q('reminders-rung')).toBeNull();
    expect(view.text('reminders-status')).toBe('Marqué comme vu.');
  });

  it('marks every delivery as seen', async () => {
    const view = await render({
      prepare: async (repo) => {
        const r = await seed(repo, 'Call');
        repo.addDelivery({ reminderId: r.id, occurrenceKey: '2026-11-15T09:00:00' });
        repo.addDelivery({ reminderId: r.id, occurrenceKey: '2026-11-16T09:00:00' });
      },
    });
    expect(view.all('reminders-rung-item')).toHaveLength(2);
    await view.click(view.q('reminders-mark-all-rung'));
    expect(view.q('reminders-rung')).toBeNull();
  });

  describe('missed and rung', () => {
    const key = (day: number) => `2026-11-${String(day).padStart(2, '0')}T09:00:00`;

    // jsdom has no CSS.escape, used by the fallback of the focus on the title.
    beforeEach(() => vi.stubGlobal('CSS', { escape: (value: string) => value }));
    afterEach(() => vi.unstubAllGlobals());

    function deliver(
      repo: FakeReminderRepository,
      title: string,
      day: number,
      rang: boolean,
    ): void {
      repo.addDelivery({
        reminderId: title,
        title,
        occurrenceKey: key(day),
        dueAt: `${key(day).slice(0, 10)}T08:00:00.000Z`,
        rang,
      });
    }

    const both = () =>
      render({
        prepare: (repo) => {
          deliver(repo, 'Rang', 16, true);
          deliver(repo, 'Older', 14, false);
          deliver(repo, 'Newer', 16, false);
        },
      });

    const names = (items: HTMLElement[]) =>
      items.map((i) => i.querySelector('p')?.textContent?.trim());

    const unseen = (view: Awaited<ReturnType<typeof render>>) =>
      view.repo.deliveries.filter((d) => d.seenAt === null).map((d) => d.title);

    it('lists Manqués first, then Sonnés, then the other sections', async () => {
      const view = await render({
        prepare: async (repo) => {
          await seed(repo, 'Later', { at: '2026-11-17T08:00:00.000Z', key: key(17) });
          deliver(repo, 'Rang', 16, true);
          deliver(repo, 'Older', 14, false);
          deliver(repo, 'Newer', 16, false);
        },
      });
      expect(Array.from(view.el.querySelectorAll('h4'), (h) => h.textContent?.trim())).toEqual([
        'Manqués',
        'Sonnés',
        'À venir',
      ]);
      expect(names(view.all('reminders-missed-item'))).toEqual(['Newer', 'Older']);
      expect(names(view.all('reminders-rung-item'))).toEqual(['Rang']);
      expect(view.all('reminders-missed-item')[0].textContent).toMatch(/Prévu : lun\.? 16 nov/);
      expect(view.text('reminders-rung')).not.toContain('Prévu');
    });

    it('renders no empty section', async () => {
      const view = await render({ prepare: (repo) => deliver(repo, 'Late', 15, false) });
      expect(view.q('reminders-missed')).not.toBeNull();
      expect(view.q('reminders-rung')).toBeNull();
      expect(view.q('reminders-empty')).toBeNull();
      await view.click(view.q('reminders-ok'));
      expect(view.q('reminders-missed')).toBeNull();
      expect(view.q('reminders-empty')).not.toBeNull();
    });

    it('names each mark-all button after its section', async () => {
      const view = await both();
      for (const [id, label] of [
        ['missed', 'Tout marquer comme vu : manqués'],
        ['rung', 'Tout marquer comme vu : sonnés'],
      ]) {
        const button = view.q(`reminders-mark-all-${id}`);
        expect(button?.textContent?.trim()).toBe('Tout marquer comme vu');
        expect(button?.getAttribute('aria-label')).toBe(label);
      }
      expect(view.all('reminders-ok').map((b) => b.getAttribute('aria-label'))).toEqual([
        'Marquer comme vu : Newer',
        'Marquer comme vu : Older',
        'Marquer comme vu : Rang',
      ]);
    });

    it.each([
      ['missed', ['Rang']],
      ['rung', ['Older', 'Newer']],
    ])('marking all of %s leaves the other section unseen', async (id, left) => {
      const view = await both();
      await view.click(view.q(`reminders-mark-all-${id}`));
      expect(unseen(view)).toEqual(left);
      expect(view.q(`reminders-${id}`)).toBeNull();
      expect(view.text('reminders-status')).toBe('Marqué comme vu.');
    });

    it('leaves a delivery that is not on screen yet unseen', async () => {
      const view = await both();
      deliver(view.repo, 'Arrived', 15, false);
      await view.store.refresh();
      // No change detection since the re-read: the button still shows the two former rows.
      expect(view.all('reminders-missed-item')).toHaveLength(2);
      await view.click(view.q('reminders-mark-all-missed'));
      expect(unseen(view)).toEqual(['Rang', 'Arrived']);
      expect(names(view.all('reminders-missed-item'))).toEqual(['Arrived']);
    });

    it('marks 200 rows at most, then shows and marks the following ones', async () => {
      const view = await render({
        prepare: (repo) => {
          for (let i = 0; i < 230; i++) deliver(repo, `R${i}`, 14, false);
        },
      });
      expect(view.all('reminders-missed-item')).toHaveLength(200);
      await view.click(view.q('reminders-mark-all-missed'));
      expect(view.q('reminders-action-error')).toBeNull();
      expect(view.all('reminders-missed-item')).toHaveLength(30);
      await view.click(view.q('reminders-mark-all-missed'));
      expect(unseen(view)).toEqual([]);
    });

    it('moves the focus to the first remaining OK of both sections, else to the title', async () => {
      const view = await both();
      const ok = () => view.all('reminders-ok');
      await view.click(ok()[2]);
      expect(document.activeElement).toBe(ok()[0]);
      expect(ok()[0].getAttribute('aria-label')).toBe('Marquer comme vu : Newer');
      await view.click(ok()[0]);
      expect(document.activeElement).toBe(ok()[0]);
      await view.click(ok()[0]);
      expect(document.activeElement).toBe(view.el.querySelector('h3'));
    });

    it('moves the focus to the OK left in the other section after marking all', async () => {
      const view = await both();
      await view.click(view.q('reminders-mark-all-missed'));
      expect(document.activeElement).toBe(view.q('reminders-ok'));
      await view.click(view.q('reminders-mark-all-rung'));
      expect(document.activeElement).toBe(view.el.querySelector('h3'));
    });

    /** A real click: `detail` counts the clicks of a series. */
    async function press(
      view: Awaited<ReturnType<typeof render>>,
      target: HTMLElement | null,
      detail: number,
    ): Promise<void> {
      if (!target) throw new Error('element not found');
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
      await view.settle();
    }

    const status = (view: Awaited<ReturnType<typeof render>>) => view.text('reminders-status');

    /** Holds the next `markSeen` calls until the returned function is called. */
    function hold(repo: FakeReminderRepository): () => void {
      let release = (): void => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const original = repo.markSeen.bind(repo);
      vi.spyOn(repo, 'markSeen').mockImplementation(async (target) => {
        await gate;
        return original(target);
      });
      return () => release();
    }

    it('ignores the second click of a double click on mark-all', async () => {
      const view = await both();
      const first = () => view.el.querySelector<HTMLElement>('[data-testid^="reminders-mark-all"]');
      await press(view, first(), 1);
      // "Sonnés" took the place of "Manqués" under the pointer.
      await press(view, first(), 2);
      expect(unseen(view)).toEqual(['Rang']);
      await press(view, first(), 1);
      expect(unseen(view)).toEqual([]);
    });

    it('ignores the second click of a double click on OK, not separate clicks', async () => {
      const view = await both();
      await press(view, view.q('reminders-ok'), 1);
      await press(view, view.q('reminders-ok'), 2);
      expect(unseen(view)).toEqual(['Rang', 'Older']);
      await press(view, view.q('reminders-ok'), 1);
      await press(view, view.q('reminders-ok'), 1);
      expect(unseen(view)).toEqual([]);
    });

    it.each(['reminders-mark-all-missed', 'reminders-mark-all-rung', 'reminders-ok'])(
      'does not let a held key repeat on %s',
      async (id) => {
        const view = await both();
        const prevented = (key: string, repeat: boolean) => {
          const event = new KeyboardEvent('keydown', { key, repeat, cancelable: true });
          view.q(id)?.dispatchEvent(event);
          return event.defaultPrevented;
        };
        expect(prevented('Enter', true)).toBe(true);
        expect(prevented(' ', true)).toBe(true);
        expect(prevented('Enter', false)).toBe(false);
        expect(prevented('Tab', true)).toBe(false);
      },
    );

    it('sends one command for three synchronous clicks', async () => {
      const view = await both();
      const button = view.q('reminders-mark-all-missed');
      button?.click();
      button?.click();
      view.q('reminders-mark-all-rung')?.click();
      await view.settle();
      expect(view.repo.calls.markSeen).toBe(1);
      expect(unseen(view)).toEqual(['Rang']);
    });

    it('says the same announcement again, after the region was rendered empty', async () => {
      const view = await both();
      await view.click(view.q('reminders-ok'));
      expect(status(view)).toBe('Marqué comme vu.');
      const release = hold(view.repo);
      await view.click(view.q('reminders-ok'));
      expect(status(view)).toBe('');
      release();
      await view.settle();
      expect(status(view)).toBe('');
      await view.settle(99);
      expect(status(view)).toBe('');
      await view.settle(1);
      expect(status(view)).toBe('Marqué comme vu.');
    });

    it('leaves no stale announcement after a failure', async () => {
      const view = await both();
      await view.click(view.q('reminders-ok'));
      view.repo.failNext(new DataError('busy', 'busy'));
      await view.click(view.q('reminders-ok'));
      await view.settle(200);
      expect(status(view)).toBe('');
    });

    it('drops the delayed announcement when the form opens', async () => {
      const view = await both();
      await view.click(view.q('reminders-ok'));
      await view.click(view.q('reminders-ok'));
      await view.click(view.q('reminders-new'));
      await view.settle(200);
      expect(status(view)).toBe('');
    });

    it('lets the mark-all button wrap under the section title in a narrow card', async () => {
      const view = await both();
      for (const heading of view.el.querySelectorAll('h4')) {
        if (heading.parentElement?.querySelector('button') === null) continue;
        expect(heading.parentElement?.classList).toContain('flex-wrap');
        expect(heading.classList).not.toContain('min-w-0');
      }
    });

    it('cancels the delayed announcement when destroyed', async () => {
      const view = await both();
      await view.click(view.q('reminders-ok'));
      await view.click(view.q('reminders-ok'));
      const component = view.fixture.componentInstance as unknown as { announcement(): string };
      view.fixture.destroy();
      await vi.advanceTimersByTimeAsync(200);
      expect(component.announcement()).toBe('');
    });

    it('labels each list with its own heading', async () => {
      const view = await both();
      for (const [id, title] of [
        ['missed', 'Manqués'],
        ['rung', 'Sonnés'],
      ]) {
        const list = view.q(`reminders-${id}`)?.querySelector('ul');
        const labelledBy = list?.getAttribute('aria-labelledby');
        expect(labelledBy).toBe(`reminders-${id}-inst-1`);
        expect(view.el.querySelector(`[id="${labelledBy}"]`)?.textContent?.trim()).toBe(title);
      }
    });

    it('isolates the titles', async () => {
      const view = await render({
        prepare: async (repo) => {
          const bad = await seed(repo, 'Broken');
          repo.items = repo.items.map((r) => (r.id === bad.id ? { ...r, status: 'invalid' } : r));
          deliver(repo, 'Rang', 16, true);
          deliver(repo, 'Older', 14, false);
        },
      });
      expect(Array.from(view.el.querySelectorAll('bdi'), (b) => b.textContent)).toEqual([
        'Older',
        'Rang',
        'Broken',
      ]);
    });

    it.each(['reminders-mark-all-rung', 'reminders-mark-all-missed'])(
      'gives the focus back to %s when it fails',
      async (id) => {
        const view = await both();
        view.repo.failNext(new DataError('busy', 'busy'));
        await view.click(view.q(id));
        expect(document.activeElement).toBe(view.q(id));
      },
    );

    it('gives the focus back to the OK used when it fails', async () => {
      const view = await both();
      view.repo.failNext(new DataError('busy', 'busy'));
      await view.click(view.all('reminders-ok')[2]);
      expect(document.activeElement).toBe(view.all('reminders-ok')[2]);
    });

    it.each([false, true])(
      'leaves the focus alone when the form opened meanwhile (closed again: %s)',
      async (closed) => {
        const view = await both();
        const release = hold(view.repo);
        await view.click(view.q('reminders-mark-all-missed'));
        await view.click(view.q('reminders-new'));
        if (closed) await view.click(view.q('reminder-back'));
        const owner = closed ? view.q('reminders-new') : view.q('reminder-title');
        owner?.focus();
        release();
        await view.settle();
        expect(document.activeElement).toBe(owner);
      },
    );

    it('keeps both sections and shows a message when marking all fails', async () => {
      const view = await both();
      view.repo.failNext(new DataError('busy', 'busy'));
      await view.click(view.q('reminders-mark-all-missed'));
      expect(view.q('reminders-action-error')).not.toBeNull();
      expect(view.all('reminders-missed-item')).toHaveLength(2);
      expect(view.all('reminders-rung-item')).toHaveLength(1);
      expect(view.text('reminders-status')).toBe('');
      expect(view.q<HTMLButtonElement>('reminders-mark-all-missed')?.disabled).toBe(false);
    });
  });

  it('keeps the rung list and shows a message when marking fails', async () => {
    const view = await render({
      prepare: async (repo) => {
        const r = await seed(repo, 'Call');
        repo.addDelivery({ reminderId: r.id });
      },
    });
    view.repo.failNext(new DataError('busy', 'busy'));
    await view.click(view.q('reminders-ok'));
    expect(view.q('reminders-action-error')).not.toBeNull();
    expect(view.q('reminders-load-error')).toBeNull();
    expect(view.all('reminders-rung-item')).toHaveLength(1);
  });

  it('shows a banner outside Tauri and disables creation', async () => {
    const view = await render({
      prepare: (repo) => repo.failNext(new DataError('unavailable', 'no')),
    });
    expect(view.text('reminders-unavailable')).toContain('Disponible uniquement');
    expect(view.q<HTMLButtonElement>('reminders-new')?.disabled).toBe(true);
    expect(view.q('reminders-empty')).toBeNull();
  });

  it('shows a read error banner', async () => {
    const view = await render({
      prepare: (repo) => repo.failNext(new DataError('unknown', 'boom')),
    });
    expect(view.q('reminders-load-error')).not.toBeNull();
  });

  describe('form', () => {
    it('refuses an empty title on the title field and writes nothing', async () => {
      const view = await render();
      await openDated(view);
      await view.click(view.q('reminder-save'));
      expect(view.text('reminder-error-title')).toContain('titre');
      expect(view.q('reminder-title')?.getAttribute('aria-invalid')).toBe('true');
      expect(view.repo.calls.create).toBe(0);
      expect(document.activeElement).toBe(view.q('reminder-title'));
    });

    it('creates a one-shot reminder on Save, then announces it', async () => {
      const view = await render();
      await openDated(view);
      await view.type('reminder-title', 'Pay rent');
      await view.click(view.q('reminder-save'));
      expect(view.repo.items).toHaveLength(1);
      expect(view.repo.items[0]).toMatchObject({
        title: 'Pay rent',
        startLocal: '2026-11-17T09:00:00',
        timeZone: 'Europe/Paris',
        rrule: null,
      });
      expect(view.q('reminder-form')).toBeNull();
      expect(view.text('reminders-status')).toBe('Rappel enregistré.');
    });

    it('creates a weekly series with the canonical rule', async () => {
      const view = await render();
      await view.click(view.q('reminders-new'));
      await view.type('reminder-title', 'Gym');
      await view.type('reminder-repeat', 'weekly', 'change');
      await view.click(view.q('reminder-weekday-FR'));
      await view.click(view.q('reminder-save'));
      expect(view.repo.items[0].rrule).toBe('FREQ=WEEKLY;BYDAY=MO,FR');
    });

    it('refuses a past date on the date field', async () => {
      const view = await render();
      await view.click(view.q('reminders-new'));
      await view.type('reminder-title', 'Late');
      await view.type('reminder-date', '2026-11-10');
      await view.click(view.q('reminder-save'));
      expect(view.text('reminder-error-date')).toBe(
        'Cette date est déjà passée. Choisissez une date à venir.',
      );
      expect(view.repo.calls.create).toBe(0);
    });

    it('shows a gap warning', async () => {
      const view = await render();
      await view.click(view.q('reminders-new'));
      await view.type('reminder-date', '2027-03-28');
      await view.type('reminder-time', '02:30');
      expect(view.text('reminder-warning')).toContain('03:30');
    });

    it('shows a refusal of the command on the right field', async () => {
      const view = await render();
      await openDated(view);
      await view.type('reminder-title', 'x');
      view.repo.failNext(
        new DataError('invalid_input', 'bad', { cause: { kind: 'invalid_input', field: 'title' } }),
      );
      await view.click(view.q('reminder-save'));
      expect(view.q('reminder-error-title')).not.toBeNull();
      expect(view.q('reminder-form-error')).toBeNull();
    });

    it('shows a refusal without a field on the form', async () => {
      const view = await render();
      await openDated(view);
      await view.type('reminder-title', 'x');
      view.repo.failNext(new DataError('forbidden', 'limit'));
      await view.click(view.q('reminder-save'));
      expect(view.text('reminder-form-error')).toContain('Trop de rappels');
    });

    it('cancels with Escape and gives the focus back to the opener', async () => {
      const view = await render({
        prepare: async (repo) => {
          await seed(repo, 'Rent', { at: '2026-11-17T08:00:00.000Z', key: '2026-11-17T09:00:00' });
        },
      });
      const opener = view.q('reminders-detail');
      await view.click(opener);
      expect(view.q('reminder-form')).not.toBeNull();
      view.q('reminder-form')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await view.settle();
      expect(view.q('reminder-form')).toBeNull();
      expect(view.repo.calls.update).toBe(0);
      expect(document.activeElement).toBe(view.q('reminders-detail'));
    });

    it('skips the next occurrence of a series', async () => {
      const view = await render({
        prepare: async (repo) => {
          await seed(repo, 'Rent', {
            rrule: 'FREQ=DAILY',
            at: '2026-11-17T08:00:00.000Z',
            key: '2026-11-17T09:00:00',
          });
        },
      });
      await view.click(view.q('reminders-detail'));
      await view.click(view.q('reminder-skip'));
      expect(view.repo.items[0].exdates).toEqual(['2026-11-17T09:00:00']);
      expect(view.text('reminders-status')).toBe('Prochaine occurrence ignorée.');
    });

    it('offers no skip for a one-shot reminder', async () => {
      const view = await render({
        prepare: async (repo) => {
          await seed(repo, 'Once', { at: '2026-11-17T08:00:00.000Z', key: '2026-11-17T09:00:00' });
        },
      });
      await view.click(view.q('reminders-detail'));
      expect(view.q('reminder-skip')).toBeNull();
    });

    it('asks for a confirmation before deleting', async () => {
      const view = await render({
        prepare: async (repo) => {
          await seed(repo, 'Once', { at: '2026-11-17T08:00:00.000Z', key: '2026-11-17T09:00:00' });
        },
      });
      await view.click(view.q('reminders-detail'));
      await view.click(view.q('reminder-delete'));
      expect(view.repo.items).toHaveLength(1);
      await view.click(view.q('reminder-delete-confirm'));
      expect(view.repo.items).toHaveLength(0);
      expect(view.text('reminders-status')).toBe('Rappel supprimé.');
    });

    it('keeps a rule outside the choices read-only', async () => {
      const view = await render({
        prepare: async (repo) => {
          await seed(repo, 'Odd', {
            rrule: 'FREQ=MONTHLY;BYMONTHDAY=5',
            at: '2026-12-05T08:00:00.000Z',
            key: '2026-12-05T09:00:00',
          });
        },
      });
      await view.click(view.q('reminders-detail'));
      expect(view.q('reminder-custom')?.textContent).toContain('FREQ=MONTHLY;BYMONTHDAY=5');
      expect(view.q<HTMLSelectElement>('reminder-repeat')?.disabled).toBe(true);
    });
  });
  describe('preview', () => {
    it('shows the preview even with an empty title', async () => {
      const view = await render();
      await openDated(view);
      await view.settle(200);
      expect(view.all('reminder-preview-item')).toHaveLength(1);
    });

    it('does not ask the engine again when only the title changes', async () => {
      const view = await render();
      await openDated(view);
      await view.settle(200);
      const before = view.engine.expandCalls;
      expect(before).toBe(1);
      await view.type('reminder-title', 'Pay rent');
      await view.settle(500);
      expect(view.engine.expandCalls).toBe(before);
      await view.type('reminder-time', '10:00');
      await view.settle(200);
      expect(view.engine.expandCalls).toBe(before + 1);
    });

    it('waits for the typing to pause before asking the engine', async () => {
      const view = await render();
      await openDated(view);
      await view.type('reminder-time', '10:00');
      await view.settle(100);
      await view.type('reminder-time', '11:00');
      await view.settle(100);
      expect(view.engine.expandCalls).toBe(0);
      await view.settle(200);
      expect(view.engine.expandCalls).toBe(1);
    });

    it('lets a late answer lose against the latest one', async () => {
      const view = await render();
      const pending: ((r: ExpandResult) => void)[] = [];
      view.engine.expandImpl = () => new Promise<ExpandResult>((resolve) => pending.push(resolve));
      await openDated(view);
      await view.settle(200);
      await view.type('reminder-time', '10:00');
      await view.settle(200);
      expect(pending).toHaveLength(2);
      const answer = (start: string): ExpandResult => ({
        occurrences: [occurrence(start)],
        truncated: false,
      });
      pending[1](answer('2026-11-17T10:00:00.000Z'));
      await view.settle();
      pending[0](answer('2026-11-17T08:00:00.000Z'));
      await view.settle();
      const text = view.text('reminder-preview') ?? '';
      expect(text).toContain('11:00');
      expect(text).not.toContain('09:00');
    });

    it('has no preview for a disabled reminder', async () => {
      const view = await render();
      await view.click(view.q('reminders-new'));
      await view.settle(200);
      expect(view.q('reminder-preview')).not.toBeNull();
      await view.click(view.q('reminder-enabled'));
      expect(view.q('reminder-preview')).toBeNull();
    });
  });

  describe('save', () => {
    it('stores the canonical form returned by the engine', async () => {
      const view = await render();
      view.engine.canonical = (rrule) =>
        rrule?.replace('FREQ=DAILY', 'FREQ=DAILY;INTERVAL=1') ?? null;
      await view.click(view.q('reminders-new'));
      await view.type('reminder-title', 'Daily');
      await view.type('reminder-repeat', 'daily', 'change');
      await view.click(view.q('reminder-save'));
      expect(view.engine.validated[0].rrule).toBe('FREQ=DAILY');
      expect(view.repo.items[0].rrule).toBe('FREQ=DAILY;INTERVAL=1');
    });

    it('updates an existing reminder and turns it off', async () => {
      const view = await render({
        prepare: async (repo) => {
          await seed(repo, 'Rent', { at: '2026-11-17T08:00:00.000Z', key: '2026-11-17T09:00:00' });
        },
      });
      await view.click(view.q('reminders-detail'));
      await view.type('reminder-title', 'Rent 2');
      await view.click(view.q('reminder-enabled'));
      await view.click(view.q('reminder-save'));
      expect(view.repo.calls.update).toBe(1);
      expect(view.repo.items[0]).toMatchObject({ title: 'Rent 2', enabled: false });
      expect(view.q('reminder-form')).toBeNull();
    });

    it('saves a series that ends on a chosen day', async () => {
      const view = await render();
      await view.click(view.q('reminders-new'));
      await view.type('reminder-title', 'Course');
      await view.type('reminder-repeat', 'daily', 'change');
      expect(view.q('reminder-until')).toBeNull();
      await view.type('reminder-end', 'until', 'change');
      await view.type('reminder-until', '2026-12-31');
      await view.click(view.q('reminder-save'));
      expect(view.repo.items[0].rrule).toBe('FREQ=DAILY;UNTIL=20261231T225959Z');
    });

    it('refuses an end date beyond 10 years on the end date field', async () => {
      const view = await render();
      await view.click(view.q('reminders-new'));
      await view.type('reminder-title', 'Course');
      await view.type('reminder-repeat', 'daily', 'change');
      await view.type('reminder-end', 'until', 'change');
      await view.type('reminder-until', '2199-12-31');
      await view.click(view.q('reminder-save'));
      expect(view.text('reminder-error-until')).toContain('10 ans');
      expect(view.repo.calls.create).toBe(0);
    });

    it('keeps the exceptions added since the panel opened', async () => {
      const view = await render({
        prepare: async (repo) => {
          await seed(repo, 'Rent', {
            rrule: 'FREQ=DAILY',
            at: '2026-11-17T08:00:00.000Z',
            key: '2026-11-17T09:00:00',
          });
        },
      });
      await view.click(view.q('reminders-detail'));
      view.repo.items = view.repo.items.map((r) => ({ ...r, exdates: ['2026-11-18T09:00:00'] }));
      await view.store.refresh();
      await view.type('reminder-title', 'Rent 2');
      await view.click(view.q('reminder-save'));
      expect(view.repo.items[0].exdates).toEqual(['2026-11-18T09:00:00']);
    });

    it('can rename a finished reminder whose date is past', async () => {
      const view = await render({
        prepare: async (repo) => {
          const r = await repo.create({
            title: 'Old',
            startLocal: '2026-11-01T09:00:00',
            timeZone: 'Europe/Paris',
            rrule: null,
            exdates: [],
            enabled: true,
          });
          repo.schedule(r.id, null, null);
        },
      });
      await view.click(view.q('reminders-detail'));
      await view.type('reminder-title', 'Older');
      await view.click(view.q('reminder-save'));
      expect(view.q('reminder-error-date')).toBeNull();
      expect(view.repo.items[0].title).toBe('Older');
    });

    it('warns instead of announcing a success when nothing will ring', async () => {
      const view = await render({ plain: true });
      await openDated(view);
      await view.type('reminder-title', 'Silent');
      await view.click(view.q('reminder-save'));
      expect(view.repo.items).toHaveLength(1);
      expect(view.text('reminders-notice')).toContain('ne sonnera pas');
      expect(view.text('reminders-status')).toContain('ne sonnera pas');
    });
  });

  describe('engine and command refusals', () => {
    it('shows an invalid rule on the repetition field', async () => {
      const view = await render();
      await openDated(view);
      await view.type('reminder-title', 'x');
      view.engine.rejectValidate = new TimeError('invalid_rule', 'x', { rule: 'syntax' });
      await view.click(view.q('reminder-save'));
      expect(view.q('reminder-error-repeat')).not.toBeNull();
      expect(view.repo.calls.create).toBe(0);
    });

    it('shows an unknown time zone on the form', async () => {
      const view = await render();
      await openDated(view);
      await view.type('reminder-title', 'x');
      view.engine.rejectValidate = new TimeError('unknown_time_zone', 'x');
      await view.click(view.q('reminder-save'));
      expect(view.text('reminder-form-error')).toContain('refusées');
    });

    it('puts an error of a custom rule under the rule text, not on a hidden field', async () => {
      const view = await render({
        prepare: async (repo) => {
          await seed(repo, 'Odd', {
            rrule: 'FREQ=MONTHLY;BYMONTHDAY=5',
            at: '2026-12-05T08:00:00.000Z',
            key: '2026-12-05T09:00:00',
          });
        },
      });
      await view.click(view.q('reminders-detail'));
      view.engine.rejectValidate = new TimeError('invalid_rule', 'x', {
        rule: 'until_before_start',
      });
      await view.click(view.q('reminder-save'));
      expect(view.q('reminder-error-custom')).not.toBeNull();
      expect(view.q('reminder-custom')?.getAttribute('aria-describedby')).toBe(
        view.q('reminder-error-custom')?.id,
      );
      expect(view.q('reminder-error-until')).toBeNull();
      expect(view.q('reminder-form-error')).toBeNull();
    });
  });

  describe('default date and time of a new reminder', () => {
    const PAST_TIME = 'Cette heure est déjà passée. Choisissez une heure à venir.';
    const PAST_DATE = 'Cette date est déjà passée. Choisissez une date à venir.';
    const shown = (view: View) => [
      view.q<HTMLInputElement>('reminder-date')?.value,
      view.q<HTMLInputElement>('reminder-time')?.value,
    ];

    async function open(options: Options = {}, title = 'Call'): Promise<View> {
      const view = await render(options);
      await view.click(view.q('reminders-new'));
      await view.type('reminder-title', title);
      return view;
    }

    it.each([
      ['Europe/Paris', '2026-11-16T13:32:40.000Z', '2026-11-16', '14:32'],
      ['Europe/Paris', '2026-11-16T22:59:30.000Z', '2026-11-16', '23:59'],
      ['Europe/Paris', '2026-11-16T23:00:10.000Z', '2026-11-17', '00:00'],
      ['America/New_York', '2026-11-16T13:32:40.000Z', '2026-11-16', '08:32'],
      ['America/New_York', '2026-11-17T04:59:30.000Z', '2026-11-16', '23:59'],
    ])('proposes the current minute of %s at %s', async (zone, now, date, time) => {
      const view = await open({ zone, now });
      expect(shown(view)).toEqual([date, time]);
    });

    it('takes the date and the time from the same instant', async () => {
      const view = await render();
      let reads = 0;
      // Each reading falls on the other side of midnight (Paris).
      vi.spyOn(view.clock, 'nowIso').mockImplementation(() =>
        reads++ % 2 === 0 ? '2026-11-16T22:59:59.999Z' : '2026-11-16T23:00:00.000Z',
      );
      await view.click(view.q('reminders-new'));
      expect(['2026-11-16 23:59', '2026-11-17 00:00']).toContain(shown(view).join(' '));
    });

    it('refuses the proposed time on the time field and keeps what was typed', async () => {
      const view = await open();
      await view.click(view.q('reminder-save'));
      expect(view.text('reminder-error-time')).toBe(PAST_TIME);
      expect(view.q('reminder-error-date')).toBeNull();
      const time = view.q('reminder-time');
      expect(time?.getAttribute('aria-invalid')).toBe('true');
      expect(time?.getAttribute('aria-describedby')).toBe(view.q('reminder-error-time')?.id);
      expect(document.activeElement).toBe(time);
      expect(view.q<HTMLInputElement>('reminder-title')?.value).toBe('Call');
      expect(shown(view)).toEqual(['2026-11-16', '11:00']);
      expect(view.repo.calls.create).toBe(0);

      await view.type('reminder-time', '11:01');
      await view.click(view.q('reminder-save'));
      expect(view.repo.items[0]).toMatchObject({ startLocal: '2026-11-16T11:01:00' });
    });

    it.each([
      ['reminder-date', '2026-11-17', 'input'],
      ['reminder-repeat', 'daily', 'change'],
    ])('drops the message on the time when %s changes', async (id, value, event) => {
      const view = await open();
      await view.click(view.q('reminder-save'));
      expect(view.q('reminder-error-time')).not.toBeNull();
      await view.type(id, value, event);
      expect(view.q('reminder-error-time')).toBeNull();
      expect(view.q('reminder-time')?.getAttribute('aria-invalid')).toBeNull();
      expect(view.repo.calls.create).toBe(0);
    });

    it('refuses on the date when saved after midnight, until a repetition is chosen', async () => {
      const view = await open({ now: '2026-11-16T22:59:50.000Z' });
      view.clock.set('2026-11-16T23:00:10.000Z');
      await view.click(view.q('reminder-save'));
      expect(view.text('reminder-error-date')).toBe(PAST_DATE);
      expect(view.q('reminder-error-time')).toBeNull();
      expect(view.q<HTMLInputElement>('reminder-title')?.value).toBe('Call');
      expect(shown(view)).toEqual(['2026-11-16', '23:59']);
      expect(view.repo.calls.create).toBe(0);

      await view.type('reminder-repeat', 'daily', 'change');
      expect(view.q('reminder-error-date')).toBeNull();
      await view.click(view.q('reminder-save'));
      expect(view.repo.items[0]).toMatchObject({
        startLocal: '2026-11-16T23:59:00',
        rrule: 'FREQ=DAILY',
      });
    });

    it('proposes 02:30 on the day the clocks go back, then asks for a later time', async () => {
      // The second 02:30 in Paris.
      const view = await open({ now: '2026-10-25T01:30:00.000Z' });
      expect(shown(view)).toEqual(['2026-10-25', '02:30']);
      await view.click(view.q('reminder-save'));
      expect(view.text('reminder-error-time')).toBe(PAST_TIME);
      expect(view.repo.calls.create).toBe(0);
      await view.type('reminder-time', '03:00');
      await view.click(view.q('reminder-save'));
      expect(view.repo.items[0]).toMatchObject({ startLocal: '2026-10-25T03:00:00' });
    });

    it('keeps the date and time of an existing reminder', async () => {
      const view = await render({
        prepare: async (repo) => {
          await seed(repo, 'Rent', { at: '2026-11-17T08:00:00.000Z', key: '2026-11-17T09:00:00' });
        },
      });
      await view.click(view.q('reminders-detail'));
      expect(shown(view)).toEqual(['2026-11-17', '09:00']);
    });

    it('drops the message on the date when the time is put back', async () => {
      const view = await render({
        prepare: async (repo) => {
          const r = await repo.create({
            title: 'Old',
            startLocal: '2026-11-01T09:00:00',
            timeZone: 'Europe/Paris',
            rrule: null,
            exdates: [],
            enabled: true,
          });
          repo.schedule(r.id, null, null);
        },
      });
      await view.click(view.q('reminders-finished-toggle'));
      await view.click(view.q('reminders-detail'));
      await view.type('reminder-time', '10:00');
      await view.click(view.q('reminder-save'));
      expect(view.text('reminder-error-date')).toBe(PAST_DATE);
      await view.type('reminder-time', '09:00');
      expect(view.q('reminder-error-date')).toBeNull();
    });

    it('shows both messages of an untouched form, with the focus on the title', async () => {
      const view = await render();
      await view.click(view.q('reminders-new'));
      await view.click(view.q('reminder-save'));
      expect(view.q('reminder-error-title')).not.toBeNull();
      expect(view.text('reminder-error-time')).toBe(PAST_TIME);
      expect(document.activeElement).toBe(view.q('reminder-title'));
    });

    it('checks the proposed time of a reminder that cannot be read', async () => {
      const view = await render({
        prepare: async (repo) => {
          await seed(repo, 'Odd', { at: '2026-12-05T08:00:00.000Z', key: null });
          repo.items = repo.items.map((r) => ({
            ...r,
            startLocal: 'bad' as Reminder['startLocal'],
          }));
        },
      });
      await view.click(view.q('reminders-detail'));
      expect(shown(view)).toEqual(['2026-11-16', '11:00']);
      await view.click(view.q('reminder-save'));
      expect(view.text('reminder-error-time')).toBe(PAST_TIME);
      expect(view.repo.calls.update).toBe(0);
    });
  });

  describe('skip and discard', () => {
    async function series() {
      return render({
        prepare: async (repo) => {
          await seed(repo, 'Rent', {
            rrule: 'FREQ=DAILY',
            at: '2026-11-17T08:00:00.000Z',
            key: '2026-11-17T09:00:00',
          });
        },
      });
    }

    it('names the occurrence on the skip button', async () => {
      const view = await series();
      await view.click(view.q('reminders-detail'));
      expect(view.text('reminder-skip')).toMatch(/Ignorer l'occurrence du mar\.? 17 nov\.?, 09:00/);
    });

    it('asks to click again when the next occurrence moved since opening', async () => {
      const view = await series();
      await view.click(view.q('reminders-detail'));
      view.repo.schedule(view.repo.items[0].id, '2026-11-18T08:00:00.000Z', '2026-11-18T09:00:00');
      await view.store.refresh();
      await view.settle();
      expect(view.text('reminder-skip')).toContain('18 nov');
      await view.click(view.q('reminder-skip'));
      expect(view.repo.calls.update).toBe(0);
      expect(view.q('reminder-skip-note')?.textContent).toContain('a changé');
      await view.click(view.q('reminder-skip'));
      expect(view.repo.items[0].exdates).toEqual(['2026-11-18T09:00:00']);
    });

    it('says so when no occurrence is left', async () => {
      const view = await series();
      await view.click(view.q('reminders-detail'));
      view.repo.schedule(view.repo.items[0].id, null, null);
      await view.store.refresh();
      await view.click(view.q('reminder-skip'));
      expect(view.repo.calls.update).toBe(0);
      expect(view.q('reminder-skip-note')?.textContent).toContain("plus d'occurrence");
    });

    it('asks before dropping typed changes', async () => {
      const view = await render();
      await view.click(view.q('reminders-new'));
      await view.type('reminder-title', 'half');
      await view.click(view.q('reminder-cancel'));
      expect(view.q('reminder-discard')).not.toBeNull();
      expect(view.q('reminder-form')).not.toBeNull();
      await view.click(view.q('reminder-keep'));
      expect(view.q('reminder-discard')).toBeNull();
      view.q('reminder-form')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await view.settle();
      expect(view.q('reminder-discard')).not.toBeNull();
      await view.click(view.q('reminder-discard-confirm'));
      expect(view.q('reminder-form')).toBeNull();
      expect(view.repo.calls.create).toBe(0);
    });

    it('goes back at once when nothing was typed', async () => {
      const view = await render();
      await view.click(view.q('reminders-new'));
      await view.click(view.q('reminder-back'));
      expect(view.q('reminder-form')).toBeNull();
    });
  });

  describe('unreadable reminders', () => {
    function corrupt(repo: FakeReminderRepository, change: Partial<Reminder>): void {
      repo.items = repo.items.map((r) => ({ ...r, ...change }));
    }

    it('deletes an invalid reminder after an inline confirmation, title first', async () => {
      const view = await render({
        prepare: async (repo) => {
          await seed(repo, 'Broken');
          corrupt(repo, {
            status: 'invalid',
            startLocal: 'bad' as Reminder['startLocal'],
            timeZone: 'Nope/Zone',
            rrule: 'garbage',
          });
        },
      });
      const row = view.q('reminders-invalid-item');
      expect(row?.textContent?.trim().startsWith('Broken')).toBe(true);
      expect(view.q('reminders-detail')).toBeNull();
      await view.click(view.q('reminders-invalid-delete'));
      expect(view.repo.items).toHaveLength(1);
      await view.click(view.q('reminders-invalid-confirm'));
      expect(view.repo.items).toHaveLength(0);
      expect(view.text('reminders-status')).toBe('Rappel supprimé.');
    });

    it('opens a reminder with a malformed anchor on a readable fallback', async () => {
      const view = await render({
        prepare: async (repo) => {
          await seed(repo, 'Odd', {
            rrule: 'FREQ=NOPE',
            at: '2026-12-05T08:00:00.000Z',
            key: null,
          });
          corrupt(repo, { startLocal: 'bad' as Reminder['startLocal'] });
        },
      });
      await view.click(view.q('reminders-detail'));
      expect(view.q('reminder-form')).not.toBeNull();
      expect(view.q('reminder-unreadable')).not.toBeNull();
      expect(view.q<HTMLInputElement>('reminder-title')?.value).toBe('Odd');
    });

    it('survives an unknown time zone and reports it on save', async () => {
      const view = await render({
        prepare: async (repo) => {
          await seed(repo, 'Zoned', { at: '2026-12-05T08:00:00.000Z', key: '2026-12-05T09:00:00' });
          corrupt(repo, { timeZone: 'Nope/Zone' });
        },
      });
      await view.click(view.q('reminders-detail'));
      expect(view.q('reminder-form')).not.toBeNull();
      await view.type('reminder-title', 'Zoned 2');
      await view.click(view.q('reminder-save'));
      expect(view.q('reminder-form-error')).not.toBeNull();
      expect(view.repo.calls.update).toBe(0);
    });

    it('shows a rule it cannot read as a custom rule', async () => {
      const view = await render({
        prepare: async (repo) => {
          await seed(repo, 'Garbage', {
            rrule: 'not a rule',
            at: '2026-12-05T08:00:00.000Z',
            key: '2026-12-05T09:00:00',
          });
        },
      });
      await view.click(view.q('reminders-detail'));
      expect(view.q('reminder-custom')?.textContent).toContain('not a rule');
    });

    it('puts a scheduled reminder without a next occurrence last, with a readable label', async () => {
      const view = await render({
        prepare: async (repo) => {
          const r = await seed(repo, 'Nothing');
          await seed(repo, 'Soon', { at: '2026-11-17T08:00:00.000Z', key: '2026-11-17T09:00:00' });
          repo.items = repo.items.map((x) =>
            x.id === r.id ? { ...x, status: 'scheduled', nextFireAt: null } : x,
          );
        },
      });
      const items = view.all('reminders-upcoming-item');
      expect(items[0].textContent).toContain('Soon');
      expect(items[1].textContent).toContain('Aucune occurrence à venir');
    });
  });
});
