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
import { GestureGuard, ignoreKeyRepeat } from '../../core/sound/gesture-guard';
import { TimeDisplay, UserTimeZone, createNowSignal } from '../../core/time';
import { injectWidgetContext } from '../../core/widgets';
import { CLOCK, type Reminder, type ReminderDelivery } from '../../data';
import { ReminderDetailComponent } from './reminder-detail.component';
import type { ReminderDetailResult } from './reminder-detail.component';
import { problemOf } from './reminder-form';
import { createLabelFormat } from './reminder-format';
import { deliveryLabel, upcomingLabel, zoneSuffix } from './reminder-label';
import type { RemindersConfig } from './reminders.config';

const ANNOUNCE: Record<Exclude<ReminderDetailResult, 'cancelled'>, string> = {
  saved: 'widgets.reminders.announce.saved',
  deleted: 'widgets.reminders.announce.deleted',
  skipped: 'widgets.reminders.announce.skipped',
  'not-ringing': 'widgets.reminders.notRinging',
};

/** Time the live region stays empty before an identical announcement. */
const ANNOUNCE_GAP_MS = 100;

interface Row {
  readonly reminder: Reminder;
  readonly when: string;
  readonly recurring: boolean;
}

interface DeliveryRow {
  readonly delivery: ReminderDelivery;
  readonly when: string;
  readonly skippedKey: string;
}

interface DeliverySection {
  readonly id: 'missed' | 'rung';
  readonly headingId: string;
  readonly titleKey: string;
  readonly markAllLabelKey: string;
  readonly rows: readonly DeliveryRow[];
}

@Component({
  selector: 'app-reminders-widget',
  imports: [TranslocoPipe, ReminderDetailComponent],
  templateUrl: './reminders.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex h-full min-h-0 flex-col gap-2 focus:outline-none', tabindex: '-1' },
})
export class RemindersComponent {
  protected readonly ctx = injectWidgetContext<RemindersConfig>();
  protected readonly store = inject(ReminderStore);
  private readonly userZone = inject(UserTimeZone);
  private readonly display = inject(TimeDisplay);
  private readonly transloco = inject(TranslocoService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly now = createNowSignal(60_000, inject(DestroyRef));
  private readonly fmt = createLabelFormat(this.transloco, this.display);

  protected readonly headingId = `reminders-heading-${this.ctx.instanceId}`;
  protected readonly finishedId = `reminders-finished-${this.ctx.instanceId}`;
  protected readonly view = signal<'main' | 'form'>('main');
  protected readonly editing = signal<Reminder | null>(null);
  protected readonly finishedOpen = signal(false);
  protected readonly busy = signal(false);
  /** i18n key of the last failed action (mark as seen, delete). */
  protected readonly actionError = signal<string | null>(null);
  protected readonly announcement = signal('');
  private speaking: ReturnType<typeof setTimeout> | undefined;
  /** Warning shown after a save the scheduler will never ring. */
  protected readonly notice = signal<string | null>(null);
  /** Id of the unreadable reminder whose deletion is awaiting confirmation. */
  protected readonly confirmingInvalid = signal<string | null>(null);

  protected readonly unavailable = computed(() => this.store.error()?.kind === 'unavailable');
  protected readonly loadError = computed(() => this.store.error() !== null && !this.unavailable());
  protected readonly actionMessage = computed(() =>
    this.unavailable() ? null : this.actionError(),
  );

  private failedAt: readonly Reminder[] | null = null;
  private openerKey = 'new';
  private formOpenings = 0;
  private readonly gestures = new GestureGuard(inject(CLOCK));
  protected readonly ignoreKeyRepeat = ignoreKeyRepeat;

  private safe(build: () => string): string {
    try {
      return build();
    } catch {
      return '';
    }
  }

  private row(r: Reminder): Row {
    const zone = this.userZone.id();
    const at = r.nextFireAt;
    const when =
      at === null
        ? this.t('widgets.reminders.noNext')
        : this.safe(() => upcomingLabel(at, r.nextFireKey, r.timeZone, this.now(), zone, this.fmt));
    return { reminder: r, when, recurring: r.rrule !== null };
  }

  private deliveryRow(delivery: ReminderDelivery): DeliveryRow {
    return {
      delivery,
      when: this.safe(() => deliveryLabel(delivery, this.now(), this.userZone.id(), this.fmt)),
      skippedKey:
        delivery.skippedCount === 1
          ? 'widgets.reminders.skippedTextOne'
          : 'widgets.reminders.skippedTextMany',
    };
  }

  protected readonly upcoming = computed<readonly Row[]>(() =>
    this.store
      .reminders()
      .filter((r) => r.status === 'scheduled')
      // A scheduled reminder without a next occurrence goes last.
      .sort(
        (a, b) =>
          Number(a.nextFireAt === null) - Number(b.nextFireAt === null) ||
          (a.nextFireAt ?? '').localeCompare(b.nextFireAt ?? ''),
      )
      .map((r) => this.row(r)),
  );
  protected readonly paused = computed<readonly Row[]>(() =>
    this.store
      .reminders()
      .filter((r) => r.status === 'disabled')
      .map((r) => this.row(r)),
  );
  protected readonly finished = computed<readonly Row[]>(() =>
    this.store
      .reminders()
      .filter((r) => r.status === 'finished')
      .map((r) => this.row(r)),
  );
  protected readonly invalid = computed(() =>
    this.store.reminders().filter((r) => r.status === 'invalid'),
  );
  /** "Manqués" then "Sonnés"; an empty section is not rendered. */
  protected readonly deliverySections = computed<readonly DeliverySection[]>(() => {
    const sections: readonly DeliverySection[] = [
      {
        id: 'missed',
        headingId: `reminders-missed-${this.ctx.instanceId}`,
        titleKey: 'widgets.reminders.missedSection',
        markAllLabelKey: 'widgets.reminders.markAllMissedOf',
        rows: this.store.missed().map((d) => this.deliveryRow(d)),
      },
      {
        id: 'rung',
        headingId: `reminders-rung-${this.ctx.instanceId}`,
        titleKey: 'widgets.reminders.rung',
        markAllLabelKey: 'widgets.reminders.markAllRungOf',
        rows: this.store.rung().map((d) => this.deliveryRow(d)),
      },
    ];
    return sections.filter((section) => section.rows.length > 0);
  });
  protected readonly isEmpty = computed(
    () => this.store.reminders().length === 0 && this.store.unseen().length === 0,
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.speaking));
    // A successful re-read after a failed action clears its message.
    effect(() => {
      const list = this.store.reminders();
      untracked(() => {
        if (list !== this.failedAt) this.actionError.set(null);
      });
    });
  }

  /** "17 nov. 2026 09:00", with "(09:00 Paris)" when the reminder zone is not the user's. */
  protected finishedTime(row: Row): string {
    const r = row.reminder;
    return this.safe(() => {
      const date = this.display.formatLocalDate(r.startLocal.slice(0, 10), 'short');
      const suffix = zoneSuffix(r.startLocal, r.timeZone, this.userZone.id());
      const text = this.t('widgets.reminders.dateTime', {
        date,
        time: r.startLocal.slice(11, 16),
      });
      return suffix === '' ? text : `${text} ${suffix}`;
    });
  }

  protected openNew(): void {
    this.openForm(null, 'new');
  }

  protected openDetail(reminder: Reminder): void {
    this.openForm(reminder, `detail-${reminder.id}`);
  }

  private openForm(reminder: Reminder | null, key: string): void {
    this.openerKey = key;
    this.formOpenings++;
    this.announce('');
    this.notice.set(null);
    this.confirmingInvalid.set(null);
    this.editing.set(reminder);
    this.view.set('form');
  }

  protected closeForm(result: ReminderDetailResult): void {
    this.view.set('main');
    this.editing.set(null);
    if (result === 'cancelled') {
      this.announce('');
    } else {
      this.announce(this.t(ANNOUNCE[result]));
      if (result === 'not-ringing') this.notice.set(ANNOUNCE[result]);
    }
    this.focus(result === 'saved' || result === 'cancelled' ? this.openerKey : null);
  }

  protected toggleFinished(): void {
    this.finishedOpen.update((open) => !open);
  }

  protected askRemoveInvalid(id: string): void {
    this.confirmingInvalid.set(id);
  }

  protected cancelRemoveInvalid(): void {
    this.confirmingInvalid.set(null);
  }

  protected async removeInvalid(id: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.actionError.set(null);
    try {
      await this.store.remove(id);
      this.confirmingInvalid.set(null);
      this.announce(this.t('widgets.reminders.announce.deleted'));
    } catch (error) {
      this.failedAt = this.store.reminders();
      this.actionError.set(problemOf(error).key);
    } finally {
      this.busy.set(false);
    }
    this.focus(null);
  }

  protected async markSeen(delivery: ReminderDelivery, event: MouseEvent): Promise<void> {
    await this.seen(
      { kind: 'one', reminderId: delivery.reminderId, occurrenceKey: delivery.occurrenceKey },
      event,
    );
  }

  /** Only the rows on screen: a delivery arrived since then, or the other section, stays unseen. */
  protected async markAllSeen(rows: readonly DeliveryRow[], event: MouseEvent): Promise<void> {
    const items = rows.map(({ delivery }) => ({
      reminderId: delivery.reminderId,
      occurrenceKey: delivery.occurrenceKey,
    }));
    await this.seen({ kind: 'many', items }, event);
  }

  private async seen(
    target: Parameters<ReminderStore['markSeen']>[0],
    event: MouseEvent,
  ): Promise<void> {
    // A double click must not reach the button that took the place of the first one.
    if (this.busy() || !this.gestures.accepts(event)) return;
    const button = event.currentTarget as HTMLElement;
    const openings = this.formOpenings;
    const previous = this.announcement();
    this.announce('');
    this.busy.set(true);
    this.actionError.set(null);
    let failed = false;
    try {
      await this.store.markSeen(target);
      this.announce(this.t('widgets.reminders.announce.seen'), previous);
    } catch (error) {
      failed = true;
      this.failedAt = this.store.reminders();
      this.actionError.set(problemOf(error).key);
    } finally {
      this.busy.set(false);
    }
    // The form opened meanwhile owns the focus.
    if (openings === this.formOpenings) this.focus(failed ? button : null);
  }

  /**
   * Writes the live region. A text equal to `previous` waits, so that the emptied region is
   * rendered first and a screen reader says it again.
   */
  private announce(text: string, previous = ''): void {
    clearTimeout(this.speaking);
    if (text === '' || text !== previous) {
      this.announcement.set(text);
      return;
    }
    this.speaking = setTimeout(() => this.announcement.set(text), ANNOUNCE_GAP_MS);
  }

  /**
   * Returns the focus to the given control (an element, or the key of the one that opened the
   * form), else to the first useful control.
   */
  private focus(wanted: HTMLElement | string | null): void {
    afterNextRender(
      () => {
        const host = this.host.nativeElement;
        const target =
          (typeof wanted === 'string'
            ? host.querySelector<HTMLElement>(`[data-focus-key="${wanted}"]`)
            : wanted?.isConnected
              ? wanted
              : null) ??
          host.querySelector<HTMLElement>('[data-focus-key="rung"]') ??
          host.querySelector<HTMLElement>(`#${CSS.escape(this.headingId)}`) ??
          host;
        target.focus();
      },
      { injector: this.injector },
    );
  }

  protected t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}
