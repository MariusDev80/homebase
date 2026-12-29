import type { IdGenerator } from '../clock';
import type { Goal, GoalInput } from '../models';
import type { GoalRepository } from '../repositories';
import { parseGoal, parseGoalList } from './goal-wire';
import { invokeCommand } from './invoke-command';

/** Exact wire shape of GoalInputDto (deny_unknown_fields on the Rust side). */
function wireInput(input: GoalInput): Record<string, unknown> {
  return {
    title: input.title,
    tag: input.tag,
    unit: input.unit,
    currentValue: input.currentValue,
    targetValue: input.targetValue,
    dueOn: input.dueOn,
  };
}

/** GoalRepository over the `goal_*` Rust commands; every response is revalidated. */
export class TauriGoalRepository implements GoalRepository {
  constructor(private readonly newId: IdGenerator) {}

  async list(): Promise<Goal[]> {
    return parseGoalList(await invokeCommand<unknown>('goal_list', {}));
  }

  async create(input: GoalInput & { readonly id?: string }): Promise<Goal> {
    return parseGoal(
      await invokeCommand<unknown>('goal_create', {
        input: { id: input.id ?? this.newId(), ...wireInput(input) },
      }),
    );
  }

  async update(id: string, input: GoalInput): Promise<Goal> {
    return parseGoal(await invokeCommand<unknown>('goal_update', { id, input: wireInput(input) }));
  }

  async addProgress(id: string, delta: number): Promise<Goal> {
    return parseGoal(await invokeCommand<unknown>('goal_add_progress', { id, delta }));
  }

  async setArchived(id: string, archived: boolean): Promise<Goal> {
    return parseGoal(await invokeCommand<unknown>('goal_set_archived', { id, archived }));
  }

  remove(id: string): Promise<boolean> {
    return invokeCommand<boolean>('goal_delete', { id });
  }
}
