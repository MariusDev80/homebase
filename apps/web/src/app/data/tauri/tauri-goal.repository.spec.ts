import { invoke, isTauri } from '@tauri-apps/api/core';
import { DataError } from '../data-error';
import type { GoalInput } from '../models';
import { TauriGoalRepository } from './tauri-goal.repository';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

const ID = '00000000-0000-4000-8000-000000000001';
const ROW = {
  id: ID,
  title: 'Reach level 30',
  tag: 'SkyBlock',
  unit: null,
  currentValue: 1,
  targetValue: 30,
  dueOn: null,
  completedAt: null,
  archivedAt: null,
  createdAt: '2026-12-29T10:00:00.000Z',
  updatedAt: '2026-12-29T10:00:00.000Z',
};
const INPUT: GoalInput = {
  title: 'Reach level 30',
  tag: 'SkyBlock',
  unit: null,
  currentValue: 1,
  targetValue: 30,
  dueOn: null,
};

describe('TauriGoalRepository (CA-G2-2)', () => {
  let repo: TauriGoalRepository;

  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue(ROW);
    vi.mocked(isTauri).mockReturnValue(true);
    repo = new TauriGoalRepository(() => ID);
  });

  it('list', async () => {
    vi.mocked(invoke).mockResolvedValue([ROW]);
    expect(await repo.list()).toEqual([ROW]);
    expect(invoke).toHaveBeenCalledWith('goal_list', {});
  });

  it('create generates the id', async () => {
    await repo.create(INPUT);
    expect(invoke).toHaveBeenCalledWith('goal_create', { input: { id: ID, ...INPUT } });
  });

  it('create keeps a given id and sends no extra field', async () => {
    const extra = { ...INPUT, id: 'mine', archivedAt: 'x' } as unknown as GoalInput & {
      id: string;
    };
    await repo.create(extra);
    expect(invoke).toHaveBeenCalledWith('goal_create', { input: { id: 'mine', ...INPUT } });
  });

  it('update, addProgress, setArchived and remove send exact arguments', async () => {
    await repo.update(ID, { ...INPUT, extra: 1 } as GoalInput);
    expect(invoke).toHaveBeenLastCalledWith('goal_update', { id: ID, input: INPUT });
    await repo.addProgress(ID, -1);
    expect(invoke).toHaveBeenLastCalledWith('goal_add_progress', { id: ID, delta: -1 });
    await repo.setArchived(ID, true);
    expect(invoke).toHaveBeenLastCalledWith('goal_set_archived', { id: ID, archived: true });
    vi.mocked(invoke).mockResolvedValue(true);
    expect(await repo.remove(ID)).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith('goal_delete', { id: ID });
  });

  it('revalidates responses', async () => {
    vi.mocked(invoke).mockResolvedValue({ ...ROW, extra: 1 });
    await expect(repo.addProgress(ID, 1)).rejects.toMatchObject({ kind: 'corrupt_data' });
  });

  it('is unavailable outside Tauri', async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    await expect(repo.list()).rejects.toMatchObject({ kind: 'unavailable' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('translates limit_reached to forbidden and argument errors to invalid_input', async () => {
    vi.mocked(invoke).mockRejectedValueOnce({ kind: 'limit_reached' });
    const failure = await repo.create(INPUT).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(DataError);
    expect((failure as DataError).kind).toBe('forbidden');
    vi.mocked(invoke).mockRejectedValueOnce('invalid args `delta` for command `goal_add_progress`');
    await expect(repo.addProgress(ID, 1.5)).rejects.toMatchObject({ kind: 'invalid_input' });
  });
});
