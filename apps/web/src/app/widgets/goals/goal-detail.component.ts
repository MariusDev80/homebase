import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { GoalStore } from '../../core/goals';
import { Today } from '../../core/time';
import { injectWidgetContext } from '../../core/widgets';
import { DataError, GOAL_LIMITS, randomUuid } from '../../data';
import type { Goal, GoalInput } from '../../data';
import {
  DUE_MAX,
  DUE_MIN,
  dueShortcut,
  formToInput,
  goalToForm,
  newGoalForm,
  problemOf,
} from './goal-form';
import type { GoalField, GoalFormErrors, GoalFormState } from './goal-form';
import { distinctTags, isolate } from './goal-progress';
import type { GoalsConfig } from './goals.config';

/** What happened when the panel closed (the parent announces it). */
export type GoalDetailResult = 'saved' | 'archived' | 'deleted' | 'cancelled';

const FIELD_ORDER: readonly GoalField[] = ['title', 'tag', 'current', 'target', 'unit', 'dueOn'];

/** Form panel of a goal (spec goals-widget 6.4): explicit Save, nothing is written before (GT5). */
@Component({
  selector: 'app-goal-detail',
  imports: [TranslocoPipe],
  templateUrl: './goal-detail.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex min-h-0 flex-1 flex-col' },
})
export class GoalDetailComponent {
  /** The goal as it was when the panel opened; null = new goal. */
  readonly goal = input<Goal | null>(null);
  /** Tag preset on a new goal (the filter of the widget). */
  readonly initialTag = input<string | null>(null);
  readonly closed = output<GoalDetailResult>();

  private readonly ctx = injectWidgetContext<GoalsConfig>();
  private readonly store = inject(GoalStore);
  private readonly today = inject(Today);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /**
   * Generated once, when the panel opens: every Save reuses it, so a retry after a failure or a
   * double click cannot create a duplicate (GT6).
   */
  private readonly newId = randomUuid();

  protected readonly instanceId = this.ctx.instanceId;
  protected readonly titleMax = GOAL_LIMITS.titleMaxChars;
  protected readonly tagMax = GOAL_LIMITS.tagMaxChars;
  protected readonly unitMax = GOAL_LIMITS.unitMaxChars;
  protected readonly dueMin = DUE_MIN;
  protected readonly dueMax = DUE_MAX;

  protected readonly state = signal<GoalFormState>(newGoalForm(null));
  protected readonly errors = signal<GoalFormErrors>({});
  /** i18n key of an error that belongs to no field. */
  protected readonly formError = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly confirmingDelete = signal(false);
  protected readonly confirmingDiscard = signal(false);
  private readonly initial = signal<GoalFormState | null>(null);
  protected readonly dirty = computed(() => {
    const initial = this.initial();
    return initial !== null && JSON.stringify(initial) !== JSON.stringify(this.state());
  });

  protected readonly isNew = computed(() => this.goal() === null);
  protected readonly isolatedTitle = computed(() => isolate(this.goal()?.title ?? ''));
  /** Tags of the other goals: the spelling of an equal tag wins (GL9, GL9b). */
  private readonly otherTags = computed(() => {
    const own = this.goal()?.id;
    return distinctTags(this.store.goals().filter((g) => g.id !== own));
  });
  protected readonly suggestions = this.otherTags;

  constructor() {
    // The state is read once: later re-reads of the store must not overwrite what is typed.
    effect(() => {
      const goal = this.goal();
      const tag = this.initialTag();
      untracked(() => {
        const state = goal === null ? newGoalForm(tag) : goalToForm(goal);
        this.state.set(state);
        this.initial.set(state);
        this.confirmingDiscard.set(false);
        this.errors.set({});
        this.formError.set(null);
        this.confirmingDelete.set(false);
      });
    });
    afterNextRender(() => this.focusField('title'), { injector: this.injector });
  }

  protected id(name: string): string {
    return `goal-${name}-${this.instanceId}`;
  }

  private patch(change: Partial<GoalFormState>, field: GoalField): void {
    this.state.update((s) => ({ ...s, ...change }));
    this.errors.update((e) => {
      const next = { ...e };
      delete next[field];
      return next;
    });
    this.formError.set(null);
    this.confirmingDelete.set(false);
    this.confirmingDiscard.set(false);
  }

  private text(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected onTitle(event: Event): void {
    this.patch({ title: this.text(event) }, 'title');
  }

  protected onTag(event: Event): void {
    this.patch({ tag: this.text(event) }, 'tag');
  }

  protected onUnit(event: Event): void {
    this.patch({ unit: this.text(event) }, 'unit');
  }

  protected onCurrent(event: Event): void {
    this.patch({ current: this.text(event) }, 'current');
  }

  protected onTarget(event: Event): void {
    this.patch({ target: this.text(event) }, 'target');
  }

  protected onDue(event: Event): void {
    this.patch({ dueOn: this.text(event) }, 'dueOn');
  }

  /** Copies the target into the current value. */
  protected reached(): void {
    this.patch({ current: this.state().target }, 'current');
  }

  protected setDue(span: 'week' | 'month' | 'quarter' | null): void {
    this.patch({ dueOn: span === null ? '' : dueShortcut(this.today.date(), span) }, 'dueOn');
  }

  protected async save(): Promise<void> {
    if (this.busy()) return;
    this.formError.set(null);
    const result = formToInput(this.state(), this.otherTags());
    if ('errors' in result) {
      this.showErrors(result.errors);
      return;
    }
    this.errors.set({});
    this.busy.set(true);
    try {
      const existing = this.goal();
      if (existing === null) await this.store.create({ ...result.input, id: this.newId });
      else await this.store.update(existing.id, result.input);
      this.closed.emit('saved');
    } catch (error) {
      if (error instanceof DataError && error.kind === 'conflict' && this.goal() === null) {
        await this.saveOverExisting(result.input);
      } else {
        this.showProblem(error);
      }
    } finally {
      this.busy.set(false);
    }
  }

  /**
   * `conflict` on create = an earlier attempt with this id went through. Update that goal with
   * what is typed now, so that a correction made since is not lost (GT6).
   */
  private async saveOverExisting(input: GoalInput): Promise<void> {
    try {
      await this.store.update(this.newId, input);
      this.closed.emit('saved');
    } catch (error) {
      this.showProblem(error);
    }
  }

  /** Cancel / Escape / Back. Escape first backs out of a pending deletion. */
  protected cancel(): void {
    if (this.busy()) return;
    if (this.confirmingDelete()) {
      this.cancelDelete();
      return;
    }
    if (this.dirty() && !this.confirmingDiscard()) {
      this.confirmingDiscard.set(true);
      this.focusTestId('goal-discard-keep');
      return;
    }
    this.closed.emit('cancelled');
  }

  protected keepEditing(): void {
    this.confirmingDiscard.set(false);
    this.focusField('title');
  }

  protected discard(): void {
    this.closed.emit('cancelled');
  }

  protected async archive(): Promise<void> {
    const goal = this.goal();
    if (goal === null || this.busy()) return;
    await this.run(() => this.store.setArchived(goal.id, true), 'archived');
  }

  protected askDelete(): void {
    this.confirmingDelete.set(true);
    this.focusTestId('goal-delete-cancel');
  }

  protected cancelDelete(): void {
    this.confirmingDelete.set(false);
    this.focusTestId('goal-delete');
  }

  private focusTestId(id: string): void {
    afterNextRender(
      () => {
        this.host.nativeElement.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.focus();
      },
      { injector: this.injector },
    );
  }

  protected async remove(): Promise<void> {
    const goal = this.goal();
    if (goal === null || this.busy()) return;
    await this.run(() => this.store.remove(goal.id), 'deleted');
  }

  private async run(action: () => Promise<unknown>, result: GoalDetailResult): Promise<void> {
    this.formError.set(null);
    this.busy.set(true);
    try {
      await action();
      this.closed.emit(result);
    } catch (error) {
      this.confirmingDelete.set(false);
      this.showProblem(error);
    } finally {
      this.busy.set(false);
    }
  }

  private showErrors(errors: GoalFormErrors): void {
    this.errors.set(errors);
    const first = FIELD_ORDER.find((f) => errors[f] !== undefined);
    if (first !== undefined) this.focusField(first);
  }

  private showProblem(error: unknown): void {
    const problem = problemOf(error);
    if (problem.field === 'form') {
      this.formError.set(problem.key);
      return;
    }
    const { field, key } = problem;
    this.errors.update((e) => ({ ...e, [field]: key }));
    this.focusField(field);
  }

  private focusField(field: GoalField): void {
    afterNextRender(
      () => {
        this.host.nativeElement.querySelector<HTMLElement>(`[data-field="${field}"]`)?.focus();
      },
      { injector: this.injector },
    );
  }
}
