import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, Signal, inject, signal } from '@angular/core';
import { CLOCK, DataError, type Goal, type GoalInput } from '../../data';
import { GOAL_REPOSITORY } from '../../data/goals.tokens';
import { CalendarChanges } from '../calendar/calendar-changes';
import { DueRefresher } from '../time/due-refresher';

function asDataError(error: unknown): DataError {
  return error instanceof DataError
    ? error
    : new DataError('unknown', 'Unexpected goal error', { cause: error });
}

/**
 * Goals shared by every goals widget (spec goals-widget GD4, 5.3). Rust is the only writer: the
 * store reads at first use, when the window is visible again or focused, and replaces a row locally
 * with the line Rust returns after each action. There is no optimistic write (GT4).
 */
@Injectable({ providedIn: 'root' })
export class GoalStore {
  private readonly repository = inject(GOAL_REPOSITORY);
  private readonly calendarChanges = inject(CalendarChanges);
  // Visibility and focus: re-read (no deadline to watch, so `arm` is never called).
  private readonly refresher = new DueRefresher(
    inject(DOCUMENT),
    inject(CLOCK),
    inject(DestroyRef),
    () => void this.refresh(),
  );

  private readonly goalsState = signal<readonly Goal[]>([]);
  private readonly loadingState = signal(false);
  private readonly errorState = signal<DataError | null>(null);
  private sequence = 0;
  private activeReads = 0;
  private loaded = false;

  readonly goals: Signal<readonly Goal[]> = this.goalsState.asReadonly();
  /** True during the first load only. */
  readonly loading: Signal<boolean> = this.loadingState.asReadonly();
  /** Failure of the last read; actions never set it. */
  readonly error: Signal<DataError | null> = this.errorState.asReadonly();

  constructor() {
    void this.refresh();
  }

  /** Re-reads the goals. Never rejects: a failure is exposed in `error`. */
  async refresh(): Promise<void> {
    const mine = ++this.sequence;
    if (!this.loaded) this.loadingState.set(true);
    this.activeReads++;
    try {
      const goals = await this.repository.list();
      if (mine !== this.sequence) return;
      this.goalsState.set(goals);
      this.loaded = true;
      this.errorState.set(null);
    } catch (error) {
      if (mine !== this.sequence) return;
      this.errorState.set(asDataError(error));
    } finally {
      this.activeReads--;
      if (mine === this.sequence) this.loadingState.set(false);
    }
  }

  create(input: GoalInput & { readonly id?: string }): Promise<Goal> {
    return this.act(
      () => this.repository.create(input),
      (goal) => this.upsert(goal),
    );
  }

  update(id: string, input: GoalInput): Promise<Goal> {
    return this.act(
      () => this.repository.update(id, input),
      (goal) => this.upsert(goal),
    );
  }

  addProgress(id: string, delta: number): Promise<Goal> {
    return this.act(
      () => this.repository.addProgress(id, delta),
      (goal) => this.upsert(goal),
    );
  }

  setArchived(id: string, archived: boolean): Promise<Goal> {
    return this.act(
      () => this.repository.setArchived(id, archived),
      (goal) => this.upsert(goal),
    );
  }

  async remove(id: string): Promise<boolean> {
    return this.act(
      () => this.repository.remove(id),
      () => this.goalsState.update((all) => all.filter((g) => g.id !== id)),
    );
  }

  /** Answers of two writes can land out of order: an older row never replaces a newer one. */
  private upsert(goal: Goal): void {
    this.goalsState.update((all) => {
      const current = all.find((g) => g.id === goal.id);
      if (current === undefined) return [...all, goal];
      if (goal.updatedAt < current.updatedAt) return all;
      return all.map((g) => (g.id === goal.id ? goal : g));
    });
  }

  /**
   * Runs a write, applies its answer locally and tells the calendar. A failure only rejects (`error`
   * is for reads); `not_found` also re-reads, the row is gone.
   */
  private async act<T>(action: () => Promise<T>, apply: (result: T) => void): Promise<T> {
    try {
      const result = await action();
      apply(result);
      this.calendarChanges.notify('goals');
      // A read still in flight may have been answered before the commit: read again.
      if (this.activeReads > 0) void this.refresh();
      return result;
    } catch (error) {
      const failure = asDataError(error);
      if (failure.kind === 'not_found') void this.refresh();
      throw failure;
    }
  }
}
