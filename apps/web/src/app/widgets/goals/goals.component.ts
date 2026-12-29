import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { GoalStore } from '../../core/goals';
import {
  TimeDisplay,
  Today,
  UserTimeZone,
  daysBetween,
  parseLocalDate,
  toLocalDate,
} from '../../core/time';
import { injectWidgetContext } from '../../core/widgets';
import { unavailableTextKey } from '../../tauri-runtime';
import { DataError, GOAL_LIMITS } from '../../data';
import type { Goal, LocalDateIso } from '../../data';
import { GoalDetailComponent } from './goal-detail.component';
import type { GoalDetailResult } from './goal-detail.component';
import {
  distinctTags,
  goalState,
  isolate,
  progressPercent,
  sameTag,
  sortGoals,
  visibleGoals,
} from './goal-progress';
import { GoalsDisplayPanelComponent } from './goals-display-panel.component';
import type { GoalsConfig } from './goals.config';

type Pane = 'main' | 'detail' | 'display';
type View =
  'loading' | 'unavailable' | 'error' | 'empty' | 'filtered-empty' | 'all-done-hidden' | 'list';

const ANNOUNCE: Record<Exclude<GoalDetailResult, 'cancelled'>, string> = {
  saved: 'widgets.goals.saved',
  archived: 'widgets.goals.archivedDone',
  deleted: 'widgets.goals.deleted',
};

export interface RowView {
  readonly goal: Goal;
  readonly titleId: string;
  /** Title wrapped in bidi isolates, for attributes and translated messages. */
  readonly isolatedTitle: string;
  readonly percent: number;
  readonly done: boolean;
  readonly valueNow: number;
  readonly valueText: string;
  readonly progress: string;
  readonly atMin: boolean;
  readonly atMax: boolean;
  /** State of the goal as text (never colour alone); null when open without a due date. */
  readonly status: {
    readonly text: string;
    readonly icon: string | null;
    readonly tone: string;
  } | null;
}

@Component({
  selector: 'app-goals-widget',
  imports: [TranslocoPipe, GoalDetailComponent, GoalsDisplayPanelComponent],
  templateUrl: './goals.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex h-full min-h-0 flex-col gap-2 focus:outline-none', tabindex: '-1' },
})
export class GoalsComponent {
  protected readonly ctx = injectWidgetContext<GoalsConfig>();
  protected readonly store = inject(GoalStore);
  private readonly today = inject(Today);
  private readonly userZone = inject(UserTimeZone);
  private readonly display = inject(TimeDisplay);
  private readonly transloco = inject(TranslocoService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly archivedId = `goals-archived-${this.ctx.instanceId}`;
  protected readonly pane = signal<Pane>('main');
  protected readonly editing = signal<Goal | null>(null);
  protected readonly archivedOpen = signal(false);
  protected readonly busy = signal(false);
  protected readonly actionError = signal<string | null>(null);
  protected readonly announcement = signal('');
  protected readonly confirmingDelete = signal<string | null>(null);
  /** Ids of the goals whose +1 / -1 waits for Rust's answer. */
  protected readonly pending = signal<ReadonlySet<string>>(new Set());

  protected readonly config = this.ctx.config;
  private readonly open = computed(() => this.store.goals().filter((g) => g.archivedAt === null));
  /** Archived goals; a widget with a tag filter only sees the archived goals of that tag. */
  protected readonly archived = computed(() => {
    const wanted = this.config().tag;
    return this.store
      .goals()
      .filter(
        (g) =>
          g.archivedAt !== null && (wanted === null || (g.tag !== null && sameTag(g.tag, wanted))),
      );
  });
  protected readonly tags = computed(() => distinctTags(this.open()));
  protected readonly visible = computed(() =>
    sortGoals(visibleGoals(this.store.goals(), this.config()), this.config().sort),
  );

  protected readonly unavailableKey = unavailableTextKey;

  protected readonly view = computed<View>(() => {
    const error = this.store.error();
    if (error?.kind === 'unavailable') return 'unavailable';
    if (error !== null && this.store.goals().length === 0) return 'error';
    if (this.store.loading()) return 'loading';
    if (this.open().length === 0) return 'empty';
    if (this.visible().length > 0) return 'list';
    // Nothing shown while goals exist: the tag matches nothing, or only reached goals are hidden.
    const tag = this.config().tag;
    const matching = visibleGoals(this.store.goals(), { ...this.config(), showCompleted: true });
    return tag !== null && matching.length === 0 ? 'filtered-empty' : 'all-done-hidden';
  });

  protected readonly summary = computed(() =>
    this.t(this.plural('widgets.goals.summary', this.visible().length), {
      count: this.visible().length,
    }),
  );

  protected readonly rows = computed<readonly RowView[]>(() => {
    const today = this.today.date();
    return this.visible().map((goal) => this.buildRow(goal, today));
  });

  private openerKey = 'new';

  protected isPending(id: string): boolean {
    return this.pending().has(id);
  }

  private buildRow(goal: Goal, today: LocalDateIso): RowView {
    const numbers = {
      current: this.count(goal.currentValue),
      target: this.count(goal.targetValue),
      percent: progressPercent(goal),
    };
    const unit = goal.unit === null ? null : isolate(goal.unit);
    return {
      goal,
      titleId: `goals-title-${this.ctx.instanceId}-${goal.id}`,
      isolatedTitle: isolate(goal.title),
      percent: numbers.percent,
      done: goal.currentValue >= goal.targetValue,
      valueNow: Math.min(goal.currentValue, goal.targetValue),
      valueText:
        unit === null
          ? this.t('widgets.goals.valueTextNoUnit', numbers)
          : this.t('widgets.goals.valueText', { ...numbers, unit }),
      progress:
        unit === null
          ? this.t('widgets.goals.progressNoUnit', numbers)
          : this.t('widgets.goals.progress', { ...numbers, unit }),
      atMin: goal.currentValue <= 0,
      atMax: goal.currentValue >= GOAL_LIMITS.maxValue,
      status: this.statusOf(goal, today),
    };
  }

  private statusOf(goal: Goal, today: LocalDateIso): RowView['status'] {
    const state = goalState(goal, today);
    if (state === 'done') {
      const date =
        goal.completedAt === null
          ? ''
          : this.display.formatLocalDate(
              toLocalDate(goal.completedAt, this.userZone.id()),
              this.dateStyle(toLocalDate(goal.completedAt, this.userZone.id()), today),
            );
      return {
        text: this.t('widgets.goals.doneOn', { date }),
        icon: 'pi pi-check-circle',
        tone: 'text-success',
      };
    }
    if (goal.dueOn === null || state === 'open') return null;
    const days = daysBetween(today, goal.dueOn);
    switch (state) {
      case 'overdue':
        return {
          text: this.t(days === -1 ? 'widgets.goals.overdueOne' : 'widgets.goals.overdueMany', {
            count: -days,
          }),
          icon: 'pi pi-exclamation-circle',
          tone: 'text-danger',
        };
      case 'today':
        return { text: this.t('widgets.goals.dueToday'), icon: null, tone: 'text-attention' };
      case 'soon':
        return {
          text: this.t(this.plural('widgets.goals.dueIn', days), { count: days }),
          icon: null,
          tone: 'text-attention',
        };
      default:
        return {
          text: this.t('widgets.goals.dueOn', {
            date: this.display.formatLocalDate(goal.dueOn, this.dateStyle(goal.dueOn, today)),
          }),
          icon: null,
          tone: '',
        };
    }
  }

  /** Day and month within the current year, else with the year (as the todo widget). */
  private dateStyle(date: LocalDateIso, today: LocalDateIso): 'day-month' | 'short' {
    return parseLocalDate(date).year === parseLocalDate(today).year ? 'day-month' : 'short';
  }

  private count(value: number): string {
    return new Intl.NumberFormat(this.transloco.getActiveLang()).format(value);
  }

  /** Key of the plural form of a count: `<base>_one` (0 and 1 in French) or `<base>_other`. */
  private plural(base: string, count: number): string {
    const form = new Intl.PluralRules(this.transloco.getActiveLang()).select(count);
    return `${base}_${form === 'one' ? 'one' : 'other'}`;
  }

  protected async step(row: RowView, delta: 1 | -1): Promise<void> {
    const id = row.goal.id;
    if (this.pending().has(id)) return;
    this.pending.update((p) => new Set(p).add(id));
    this.actionError.set(null);
    try {
      await this.store.addProgress(id, delta);
    } catch (error) {
      this.actionError.set(this.actionKey(error));
    } finally {
      this.pending.update((p) => {
        const next = new Set(p);
        next.delete(id);
        return next;
      });
    }
    // A disabled button loses the focus: give it back once enabled again.
    this.focus(`${delta === 1 ? 'inc' : 'dec'}-${id}`, `detail-${id}`);
  }

  protected retry(): void {
    void this.store.refresh();
  }

  protected openNew(): void {
    this.openDetail(null, 'new');
  }

  protected openGoal(goal: Goal): void {
    this.openDetail(goal, `detail-${goal.id}`);
  }

  private openDetail(goal: Goal | null, key: string): void {
    this.openerKey = key;
    this.announcement.set('');
    this.actionError.set(null);
    this.editing.set(goal);
    this.pane.set('detail');
  }

  protected closeDetail(result: GoalDetailResult): void {
    this.pane.set('main');
    this.editing.set(null);
    this.announcement.set(result === 'cancelled' ? '' : this.t(ANNOUNCE[result]));
    this.focus(result === 'saved' || result === 'cancelled' ? this.openerKey : null);
  }

  protected openDisplay(key: string): void {
    this.openerKey = key;
    this.announcement.set('');
    this.pane.set('display');
  }

  protected closeDisplay(): void {
    this.pane.set('main');
    this.focus(this.openerKey);
  }

  protected toggleArchived(): void {
    this.archivedOpen.update((open) => !open);
  }

  protected askDelete(id: string): void {
    this.confirmingDelete.set(id);
    this.focus(`delete-cancel-${id}`);
  }

  protected cancelDelete(id: string): void {
    this.confirmingDelete.set(null);
    this.focus(`delete-${id}`);
  }

  protected async restore(goal: Goal): Promise<void> {
    await this.run(() => this.store.setArchived(goal.id, false), 'widgets.goals.restored');
    this.focus('archived-toggle');
  }

  protected async remove(goal: Goal): Promise<void> {
    await this.run(() => this.store.remove(goal.id), 'widgets.goals.deleted');
    this.confirmingDelete.set(null);
    this.focus('archived-toggle');
  }

  private async run(action: () => Promise<unknown>, announceKey: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.actionError.set(null);
    try {
      await action();
      this.announcement.set(this.t(announceKey));
    } catch (error) {
      this.actionError.set(this.actionKey(error));
    } finally {
      this.busy.set(false);
    }
    this.focus(null);
  }

  private actionKey(error: unknown): string {
    if (error instanceof DataError) {
      if (error.kind === 'forbidden') return 'widgets.goals.limit';
      if (error.kind === 'unavailable') return unavailableTextKey();
    }
    return 'widgets.goals.actionError';
  }

  /** Focuses the control with this key (else `fallback`, else the widget itself). */
  private focus(key: string | null, fallback: string | null = null): void {
    afterNextRender(
      () => {
        const host = this.host.nativeElement;
        const find = (k: string | null): HTMLElement | null => {
          const el = k === null ? null : host.querySelector<HTMLElement>(`[data-focus-key="${k}"]`);
          return el === null || (el as HTMLButtonElement).disabled ? null : el;
        };
        (find(key) ?? find(fallback) ?? host).focus();
      },
      { injector: this.injector },
    );
  }

  protected isolate(text: string): string {
    return isolate(text);
  }

  protected t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}
