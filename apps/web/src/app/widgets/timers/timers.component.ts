import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { ReminderStore } from '../../core/reminders';
import { TimeSessionStore } from '../../core/timers';
import {
  CLOCK,
  TimeDisplay,
  UserTimeZone,
  createNowSignal,
  addDays,
  formatClock,
  toLocalDate,
} from '../../core/time';
import { HIDDEN_CHARS } from '../../core/text';
import { injectWidgetContext } from '../../core/widgets';
import { SCHEDULE_LIMITS } from '../../data';
import type { Reminder, ReminderDelivery, ReminderInput, TimeSession } from '../../data';
import { dayAfterAlarm, nextAlarm } from './alarm-time';
import { elapsedMs, plannedMs, progressRatio, remainingMs } from './session-time';
import { StopwatchDetailComponent } from './stopwatch-detail.component';
import {
  MAX_MINUTES,
  PRESET_MINUTES,
  commandErrorKey,
  parseTimerDuration,
  plannedLabel,
  sessionNameKey,
} from './timer-format';
import { TimerHistoryComponent } from './timer-history.component';
import type { TimersConfig } from './timers.config';

type View = 'main' | 'history' | 'detail';
type Tab = 'timer' | 'stopwatch' | 'alarm';

interface TabSpec {
  readonly id: Tab;
  readonly icon: string;
  readonly labelKey: string;
}

const TABS: readonly TabSpec[] = [
  { id: 'timer', icon: 'pi pi-hourglass', labelKey: 'widgets.timers.tabs.timer' },
  { id: 'stopwatch', icon: 'pi pi-stopwatch', labelKey: 'widgets.timers.tabs.stopwatch' },
  { id: 'alarm', icon: 'pi pi-bell', labelKey: 'widgets.timers.tabs.alarm' },
];

interface SessionCard {
  readonly id: string;
  readonly name: string;
  readonly clock: string;
  readonly paused: boolean;
  /** A countdown at 0 that the scheduler has not completed yet. */
  readonly finished: boolean;
  /** Planned duration and end time (timer) or start time (stopwatch). */
  readonly detail: string;
  /** Elapsed share in percent (timer). */
  readonly progress: number;
}

/** Something that waits for "Terminer": a countdown, or the delivery of an alarm. */
interface RingRow {
  readonly key: string;
  readonly name: string;
  readonly sessionId: string | null;
  readonly delivery: ReminderDelivery | null;
}

interface AlarmRow {
  readonly id: string;
  readonly time: string;
  readonly day: string;
  readonly name: string;
}

@Component({
  selector: 'app-timers-widget',
  imports: [TranslocoPipe, StopwatchDetailComponent, TimerHistoryComponent],
  templateUrl: './timers.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: '@container flex h-full min-h-0 flex-col gap-3 overflow-y-auto focus:outline-none',
    tabindex: '-1',
  },
})
export class TimersComponent {
  protected readonly ctx = injectWidgetContext<TimersConfig>();
  protected readonly store = inject(TimeSessionStore);
  private readonly reminders = inject(ReminderStore);
  private readonly clock = inject(CLOCK);
  private readonly display = inject(TimeDisplay);
  private readonly userZone = inject(UserTimeZone);
  private readonly transloco = inject(TranslocoService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly tick = createNowSignal(1000, inject(DestroyRef));
  /** The instant of the last re-read: an action happens between two ticks. */
  private readonly readAt = computed(() => {
    this.store.running();
    return this.clock.nowIso();
  });
  private readonly now = computed(() => {
    const tick = this.tick();
    const read = this.readAt();
    return tick > read ? tick : read;
  });

  protected readonly view = signal<View>('main');
  protected readonly tab = signal<Tab>('timer');
  protected readonly detailId = signal<string | null>(null);
  protected readonly minutes = signal('5');
  protected readonly seconds = signal('0');
  protected readonly timerName = signal('');
  protected readonly stopwatchName = signal('');
  protected readonly alarmTime = signal('');
  protected readonly alarmLabel = signal('');
  /** i18n key of the last failed action. */
  protected readonly actionError = signal<string | null>(null);
  protected readonly durationError = signal<string | null>(null);
  protected readonly alarmError = signal<string | null>(null);
  protected readonly alarmMessage = signal('');
  /** Gap or fold remark, in its own element (the message stays short for screen readers). */
  protected readonly alarmNote = signal('');
  /** A number field holds text the browser cannot read (validity.badInput). */
  private readonly minutesBad = signal(false);
  private readonly secondsBad = signal(false);
  protected readonly busy = signal(false);
  protected readonly alarmBusy = signal(false);
  /** Alarm whose deletion is being confirmed. */
  protected readonly confirmingAlarm = signal<string | null>(null);

  protected readonly tabs = TABS;
  protected readonly presets = PRESET_MINUTES;
  protected readonly maxMinutes = MAX_MINUTES;
  protected readonly labelMax = SCHEDULE_LIMITS.labelMaxChars;
  protected readonly sessionMax = SCHEDULE_LIMITS.maxRunningSessions;
  protected readonly ids = this.elementIds(this.ctx.instanceId);

  protected readonly unavailable = computed(
    () =>
      this.store.error()?.kind === 'unavailable' || this.reminders.error()?.kind === 'unavailable',
  );
  /** A failed read (a failed action only rejects, and has its own message). */
  protected readonly loadError = computed(() => this.store.error() !== null && !this.unavailable());
  protected readonly alarmLoadError = computed(
    () => this.reminders.error() !== null && !this.unavailable(),
  );
  protected readonly actionMessage = computed(() =>
    this.unavailable() ? null : this.actionError(),
  );

  protected readonly timers = computed<readonly SessionCard[]>(() => this.cardsOf('countdown'));
  protected readonly stopwatches = computed<readonly SessionCard[]>(() =>
    this.cardsOf('stopwatch'),
  );

  protected readonly ringing = computed<readonly RingRow[]>(() => [
    ...this.store.ringing().map((s) => ({
      key: s.id,
      name: this.nameOf(s),
      sessionId: s.id,
      delivery: null,
    })),
    ...this.reminders
      .unseen()
      .filter((d) => d.alarm && d.outcome !== 'missed')
      .map((d) => ({
        key: `${d.reminderId}|${d.occurrenceKey}`,
        name: d.title,
        sessionId: null,
        delivery: d,
      })),
  ]);

  /** Scheduled alarms, soonest first. */
  protected readonly alarms = computed<readonly AlarmRow[]>(() => {
    const zone = this.userZone.id();
    const today = toLocalDate(this.now(), zone);
    return this.reminders
      .reminders()
      .flatMap((r) =>
        r.alarm && r.status === 'scheduled' && r.nextFireAt !== null
          ? [{ reminder: r, at: r.nextFireAt }]
          : [],
      )
      .sort((a, b) => a.at.localeCompare(b.at) || a.reminder.id.localeCompare(b.reminder.id))
      .map(({ reminder, at }) => {
        const date = toLocalDate(at, zone);
        return {
          id: reminder.id,
          time: this.display.formatInstant(at, 'time', zone),
          day:
            date === today
              ? this.t('widgets.timers.today')
              : date === addDays(today, 1)
                ? this.t('widgets.timers.tomorrow')
                : this.display.formatLocalDate(date, 'weekday-short'),
          name: reminder.title,
        };
      });
  });

  protected readonly counts = computed<Readonly<Record<Tab, number>>>(() => ({
    timer: this.timers().length,
    stopwatch: this.stopwatches().length,
    alarm: this.alarms().length,
  }));

  /** Announced by the permanent status region; only its text changes. */
  protected readonly finishedAnnouncement = computed(() =>
    [...this.ringing(), ...this.timers().filter((c) => c.finished)]
      .map((r) => this.t('widgets.timers.finishedOf', { name: r.name }))
      .join(' · '),
  );

  private opener = 'history-timer';
  /** Timer that ended with the focus in its card: its "Terminer" is to receive it. */
  private endedWithFocus: string | null = null;
  /** Keys of the rows with an action in progress (no double restart). */
  private readonly pending = new Set<string>();
  /** The lists when the last action failed: a later successful re-read clears the message. */
  private failedAt: {
    readonly sessions: readonly TimeSession[];
    readonly reminders: readonly Reminder[];
  } | null = null;

  constructor() {
    effect(() => {
      const sessions = this.store.running();
      const reminders = this.reminders.reminders();
      untracked(() => {
        if (sessions !== this.failedAt?.sessions || reminders !== this.failedAt.reminders) {
          this.actionError.set(null);
        }
      });
    });
    // Runs before the view is updated: the card that is about to lose its buttons is still there.
    effect(() => {
      const atZero = this.timers()
        .filter((c) => c.finished)
        .map((c) => c.id);
      const ringing = this.store.ringing().map((s) => s.id);
      untracked(() => this.followFocus(atZero, ringing));
    });
  }

  /** Moves the focus of a timer that ended by itself to its "Terminer", and only then. */
  private followFocus(atZero: readonly string[], ringing: readonly string[]): void {
    const root = this.host.nativeElement;
    const active = root.ownerDocument.activeElement;
    const card = active?.closest('[data-testid="timers-row"]');
    const inCard = card && root.contains(card) ? card.getAttribute('data-row-id') : null;
    if (inCard !== null && (atZero.includes(inCard) || ringing.includes(inCard))) {
      this.endedWithFocus = inCard;
    }
    const id = this.endedWithFocus;
    if (id === null) return;
    // The focus went elsewhere in the meantime: leave it there.
    const lost = active === null || active === root.ownerDocument.body || inCard === id;
    if (!lost) this.endedWithFocus = null;
    else if (ringing.includes(id)) {
      this.endedWithFocus = null;
      this.focusFirst(`[data-ring-id="${id}"] [data-action="done"]`);
    } else if (!atZero.includes(id)) this.endedWithFocus = null;
  }

  private elementIds(instance: string) {
    const id = (name: string) => `timers-${name}-${instance}`;
    return {
      minutes: id('minutes'),
      seconds: id('seconds'),
      name: id('name'),
      stopwatchName: id('stopwatch-name'),
      alarmTime: id('alarm-time'),
      alarmLabel: id('alarm-label'),
      running: id('running'),
      create: id('start'),
      custom: id('custom'),
      stopwatches: id('stopwatches'),
      alarms: id('alarms'),
      tab: (tab: Tab) => id(`tab-${tab}`),
      panel: (tab: Tab) => id(`panel-${tab}`),
    };
  }

  private failAction(error: unknown, context: 'session' | 'alarm' = 'session'): void {
    this.failedAt = { sessions: this.store.running(), reminders: this.reminders.reminders() };
    this.actionError.set(commandErrorKey(error, context));
  }

  private nameOf(session: TimeSession): string {
    return session.label === '' ? this.t(sessionNameKey(session.kind)) : session.label;
  }

  private cardsOf(kind: 'countdown' | 'stopwatch'): SessionCard[] {
    const now = this.now();
    return this.store
      .running()
      .filter((s) => s.kind === kind)
      .map((s) => this.cardOf(s, now));
  }

  private cardOf(session: TimeSession, now: string): SessionCard {
    const paused = session.pausedAt !== null;
    const base = { id: session.id, name: this.nameOf(session), paused };
    const remaining = remainingMs(session, now);
    const planned = plannedMs(session);
    if (remaining === null || planned === null || session.endsAt === null) {
      return {
        ...base,
        clock: formatClock(elapsedMs(session, now), 'floor'),
        finished: false,
        detail: this.t('widgets.timers.sinceTime', {
          time: this.display.formatInstant(session.startedAt, 'time'),
        }),
        progress: 0,
      };
    }
    const duration = plannedLabel(planned, (k, p) => this.t(k, p));
    return {
      ...base,
      clock: formatClock(remaining, 'ceil'),
      finished: !paused && remaining <= 0,
      // A paused timer has no end time yet.
      detail: paused
        ? duration
        : `${duration} · ${this.t('widgets.timers.endsAt', {
            time: this.display.formatInstant(session.endsAt, 'time'),
          })}`,
      progress: Math.round(progressRatio(session, now) * 100),
    };
  }

  protected selectTab(tab: Tab): void {
    if (tab === this.tab()) return;
    this.resetFields();
    this.confirmingAlarm.set(null);
    this.tab.set(tab);
  }

  /** The number fields are recreated empty of unreadable text. */
  private resetFields(): void {
    this.minutesBad.set(false);
    this.secondsBad.set(false);
  }

  protected onTabKey(event: KeyboardEvent): void {
    const index = TABS.findIndex((t) => t.id === this.tab());
    const target =
      event.key === 'ArrowRight'
        ? (index + 1) % TABS.length
        : event.key === 'ArrowLeft'
          ? (index + TABS.length - 1) % TABS.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? TABS.length - 1
              : null;
    if (target === null) return;
    event.preventDefault();
    const next = TABS[target].id;
    this.selectTab(next);
    this.host.nativeElement.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  }

  protected onMinutes(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.minutes.set(input.value);
    this.minutesBad.set(input.value === '' && input.validity.badInput);
    this.durationError.set(null);
  }

  protected onSeconds(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.seconds.set(input.value);
    this.secondsBad.set(input.value === '' && input.validity.badInput);
    this.durationError.set(null);
  }

  protected onTimerName(event: Event): void {
    this.timerName.set((event.target as HTMLInputElement).value);
  }

  protected onStopwatchName(event: Event): void {
    this.stopwatchName.set((event.target as HTMLInputElement).value);
  }

  protected usePreset(minutes: number): void {
    this.minutes.set(String(minutes));
    this.seconds.set('0');
    this.minutesBad.set(false);
    this.secondsBad.set(false);
    this.durationError.set(null);
  }

  protected async startTimer(): Promise<void> {
    // Unreadable text in a number field is an error, not zero.
    const parsed = this.minutesBad()
      ? ({ kind: 'error', field: 'minutes' } as const)
      : this.secondsBad()
        ? ({ kind: 'error', field: 'seconds' } as const)
        : parseTimerDuration(this.minutes(), this.seconds());
    if (parsed.kind === 'error') {
      this.durationError.set(`widgets.timers.errors.${parsed.field}`);
      return;
    }
    await this.start('countdown', parsed.ms);
  }

  protected async startStopwatch(): Promise<void> {
    await this.start('stopwatch', null);
  }

  private async start(kind: 'countdown' | 'stopwatch', durationMs: number | null): Promise<void> {
    if (this.busy()) return;
    const name = kind === 'countdown' ? this.timerName : this.stopwatchName;
    const typed = name();
    const label = typed.trim();
    if (HIDDEN_CHARS.test(label)) {
      this.actionError.set('widgets.timers.errors.label');
      return;
    }
    this.busy.set(true);
    this.actionError.set(null);
    try {
      await this.store.start({ kind, label, durationMs });
      // The name is for one session; the duration stays.
      name.update((value) => (value === typed ? '' : value));
    } catch (error) {
      this.failAction(error);
    } finally {
      this.busy.set(false);
    }
  }

  /** Runs one action per row at a time; false when it did not happen. */
  private async act(
    key: string,
    action: () => Promise<unknown>,
    context: 'session' | 'alarm' = 'session',
  ): Promise<boolean> {
    if (this.pending.has(key)) return false;
    this.pending.add(key);
    this.actionError.set(null);
    try {
      await action();
      return true;
    } catch (error) {
      this.failAction(error, context);
      return false;
    } finally {
      this.pending.delete(key);
    }
  }

  protected async pause(id: string): Promise<void> {
    await this.act(id, () => this.store.pause(id));
  }

  protected async resume(id: string): Promise<void> {
    await this.act(id, () => this.store.resume(id));
  }

  protected async restart(id: string): Promise<void> {
    let created = '';
    const done = await this.act(id, async () => (created = (await this.store.restart(id)).id));
    // The card is replaced by the new one.
    if (done) this.focusFirst(`[data-row-id="${created}"] [data-action="restart"]`);
  }

  /** The second click of a double click: the list has moved, it may aim at another row. */
  private repeated(event: MouseEvent): boolean {
    return event.detail > 1;
  }

  protected async stop(
    event: MouseEvent,
    id: string,
    kind: 'countdown' | 'stopwatch',
  ): Promise<void> {
    if (this.repeated(event)) return;
    const list = kind === 'countdown' ? this.timers : this.stopwatches;
    const before = list();
    if (!(await this.act(id, () => this.store.stop(id)))) return;
    // The stopped card is gone: the focus goes to the one after it, else to the heading.
    const next = this.following(before, list(), (c) => c.id, id);
    this.focusFirst(
      next === undefined ? '' : `[data-row-id="${next.id}"] button`,
      `[data-focus-key="${kind}-heading"]`,
    );
  }

  protected async acknowledge(event: MouseEvent, row: RingRow): Promise<void> {
    if (this.repeated(event)) return;
    const before = this.ringing();
    const { delivery, sessionId } = row;
    const done =
      delivery === null
        ? await this.act(row.key, () => this.store.acknowledge(sessionId ?? ''))
        : await this.act(
            row.key,
            () =>
              this.reminders.markSeen({
                kind: 'one',
                reminderId: delivery.reminderId,
                occurrenceKey: delivery.occurrenceKey,
              }),
            'alarm',
          );
    if (done) this.focusAfterRing(before, row.key);
  }

  protected async restartRinging(row: RingRow): Promise<void> {
    const before = this.ringing();
    const { sessionId } = row;
    if (sessionId === null) return;
    if (await this.act(row.key, () => this.store.restart(sessionId))) {
      this.focusAfterRing(before, row.key);
    }
  }

  protected askRemoveAlarm(id: string): void {
    this.actionError.set(null);
    this.confirmingAlarm.set(id);
    this.focusFirst('[data-testid="timers-alarm-confirm-no"]');
  }

  protected cancelRemoveAlarm(): void {
    const id = this.confirmingAlarm();
    if (id === null) return;
    this.confirmingAlarm.set(null);
    this.focusFirst(`[data-row-id="${id}"] [data-testid="timers-alarm-remove"]`);
  }

  protected async removeAlarm(event: MouseEvent, id: string): Promise<void> {
    if (this.repeated(event)) return;
    const before = this.alarms();
    const done = await this.act(id, () => this.reminders.remove(id), 'alarm');
    this.confirmingAlarm.set(null);
    if (!done) {
      this.focusFirst(
        `[data-row-id="${id}"] [data-testid="timers-alarm-remove"]`,
        '[data-focus-key="alarm-heading"]',
      );
      return;
    }
    const next = this.following(before, this.alarms(), (a) => a.id, id);
    this.focusFirst(
      next === undefined ? '' : `[data-row-id="${next.id}"] button`,
      '[data-focus-key="alarm-heading"]',
    );
  }

  /** The first row that was after `removed` and is still there. */
  private following<T>(
    before: readonly T[],
    after: readonly T[],
    key: (row: T) => string,
    removed: string,
  ): T | undefined {
    const kept = new Set(after.map(key));
    return before
      .slice(before.findIndex((r) => key(r) === removed) + 1)
      .find((r) => kept.has(key(r)));
  }

  private focusAfterRing(before: readonly RingRow[], removed: string): void {
    const after = this.ringing();
    const next = this.following(before, after, (r) => r.key, removed) ?? after[0];
    this.focusFirst(
      next === undefined ? '' : `[data-ring-id="${next.key}"] [data-action="done"]`,
      '[role="tab"][aria-selected="true"]',
      '[data-testid="timer-history-back"], [data-testid="stopwatch-detail-back"]',
    );
  }

  /** After the next render, focuses the first selector that matches (empty ones are skipped). */
  private focusFirst(...selectors: readonly string[]): void {
    afterNextRender(
      () => {
        for (const selector of selectors) {
          const target = selector && this.host.nativeElement.querySelector<HTMLElement>(selector);
          if (target) {
            target.focus();
            return;
          }
        }
      },
      { injector: this.injector },
    );
  }

  protected onAlarmTime(event: Event): void {
    this.alarmTime.set((event.target as HTMLInputElement).value);
    this.alarmError.set(null);
  }

  protected onAlarmLabel(event: Event): void {
    this.alarmLabel.set((event.target as HTMLInputElement).value);
  }

  /** M1: an alarm is a one-shot reminder at the next HH:MM in the user's time zone. */
  protected async setAlarm(): Promise<void> {
    if (this.alarmBusy()) return;
    const zone = this.userZone.id();
    const time = this.alarmTime();
    let plan = nextAlarm(time, this.clock.nowIso(), zone);
    this.alarmMessage.set('');
    this.alarmNote.set('');
    if (plan === null) {
      this.alarmError.set('widgets.timers.errors.alarmTime');
      return;
    }
    const reminders = this.reminders;
    this.alarmBusy.set(true);
    this.alarmError.set(null);
    let orphan: string | null = null;
    try {
      const input: ReminderInput = {
        title: this.alarmLabel().trim() || this.t('widgets.timers.alarm'),
        startLocal: plan.startLocal,
        timeZone: zone,
        rrule: null,
        exdates: [],
        enabled: true,
      };
      let saved = await reminders.create({ ...input, alarm: true });
      orphan = saved.id;
      if (!this.rings(saved)) {
        // Rust has the last word: nothing ahead for that choice, so try the next day, once.
        const later = dayAfterAlarm(plan, time, zone);
        if (later === null) {
          await this.discard(reminders, orphan);
          this.alarmError.set('widgets.timers.errors.alarmNotScheduled');
          return;
        }
        plan = later;
        saved = await reminders.update(saved.id, { ...input, startLocal: later.startLocal });
        if (!this.rings(saved)) {
          await this.discard(reminders, orphan);
          this.alarmError.set('widgets.timers.errors.alarmNotScheduled');
          return;
        }
      }
      orphan = null;
      this.alarmMessage.set(
        this.t('widgets.timers.alarmSet', { when: this.whenText(saved, zone) }),
      );
      this.alarmNote.set(
        plan.kind === 'gap'
          ? this.t('time.nonexistent', { time: plan.time })
          : plan.kind === 'fold'
            ? this.t('time.ambiguous')
            : '',
      );
    } catch (error) {
      if (orphan !== null) await this.discard(reminders, orphan);
      this.alarmError.set(commandErrorKey(error, 'alarm'));
    } finally {
      this.alarmBusy.set(false);
    }
  }

  /** Best effort: an alarm that is not scheduled must not stay in the Reminders widget. */
  private async discard(reminders: ReminderStore, id: string): Promise<void> {
    try {
      await reminders.remove(id);
    } catch {
      // Ignored: the user sees the alarm error either way.
    }
  }

  private rings(reminder: Reminder): boolean {
    return reminder.status === 'scheduled' && reminder.nextFireAt !== null;
  }

  /** "aujourd'hui à 07:00", "demain à 07:00" or "mar. 17 à 07:00", from the instant Rust computed. */
  private whenText(reminder: Reminder, zone: string): string {
    const at = reminder.nextFireAt ?? this.clock.nowIso();
    const date = toLocalDate(at, zone);
    const today = toLocalDate(this.clock.nowIso(), zone);
    const time = this.display.formatInstant(at, 'time', zone);
    if (date === today) return this.t('widgets.timers.alarmToday', { time });
    if (date === addDays(today, 1)) return this.t('widgets.timers.alarmTomorrow', { time });
    return this.t('widgets.timers.alarmOther', {
      date: this.display.formatLocalDate(date, 'weekday-short'),
      time,
    });
  }

  protected openHistory(): void {
    this.open('history', `history-${this.tab()}`);
  }

  protected openDetail(id: string): void {
    this.detailId.set(id);
    this.open('detail', `detail-${id}`);
  }

  protected closePanel(): void {
    if (this.view() === 'main') return;
    const opener = this.opener;
    this.resetFields();
    this.view.set('main');
    this.detailId.set(null);
    afterNextRender(
      () => {
        const host = this.host.nativeElement;
        const target = host.querySelector<HTMLElement>(`[data-focus-key="${opener}"]`) ?? host;
        target.focus();
      },
      { injector: this.injector },
    );
  }

  private open(view: View, opener: string): void {
    this.opener = opener;
    this.view.set(view);
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}
