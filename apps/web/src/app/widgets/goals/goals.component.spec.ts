import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideAppI18n } from '../../core/i18n';
import { GoalStore } from '../../core/goals';
import { FakeGoalRepository } from '../../core/testing/fake-goal.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { SYSTEM_TIME_ZONE_READER } from '../../core/time';
import { ManualClock } from '../../core/time/testing/manual-clock';
import { WIDGET_CONTEXT } from '../../core/widgets';
import type { GridSize, WidgetContext } from '../../core/widgets';
import { CLOCK, DataError, SETTINGS_REPOSITORY } from '../../data';
import type { Goal, GoalInput } from '../../data';
import { GOAL_REPOSITORY } from '../../data/goals.tokens';
import { GoalsComponent } from './goals.component';
import { goalsDefaults } from './goals.config';
import type { GoalsConfig } from './goals.config';

// 11:00 on Tuesday 2026-11-17 in Paris (CET).
const NOW = '2026-11-17T10:00:00.000Z';

function goal(title: string, change: Partial<GoalInput> = {}): GoalInput {
  return {
    title,
    tag: null,
    unit: null,
    currentValue: 1,
    targetValue: 10,
    dueOn: null,
    ...change,
  };
}

/** Writes then answers conflict (a lost response), and records the ids of every create. */
class ProbeRepository extends FakeGoalRepository {
  readonly createdIds: (string | undefined)[] = [];
  conflictAfterWrite = false;

  override async create(input: GoalInput & { readonly id?: string }): Promise<Goal> {
    this.createdIds.push(input.id);
    const created = await super.create(input);
    if (this.conflictAfterWrite) {
      this.conflictAfterWrite = false;
      throw new DataError('conflict', 'exists', { cause: { kind: 'conflict' } });
    }
    return created;
  }
}

/** An addProgress that waits for the test to let it through. */
class GatedRepository extends FakeGoalRepository {
  gate: Promise<void> | null = null;

  override async addProgress(id: string, delta: number): Promise<Goal> {
    if (this.gate !== null) await this.gate;
    return super.addProgress(id, delta);
  }
}

interface Options {
  make?: (clock: ManualClock) => FakeGoalRepository;
  prepare?: (repo: FakeGoalRepository) => Promise<void> | void;
  config?: Partial<GoalsConfig>;
  failList?: DataError;
}

async function render(options: Options = {}) {
  const clock = new ManualClock(NOW);
  const repo = options.make?.(clock) ?? new FakeGoalRepository(clock);
  await options.prepare?.(repo);
  if (options.failList) repo.failNext(options.failList);
  const config = signal<GoalsConfig>({ ...goalsDefaults(), ...options.config });
  const saved: GoalsConfig[] = [];
  const ctx: WidgetContext<GoalsConfig> = {
    instanceId: 'inst-1',
    type: 'goals',
    config,
    size: signal<GridSize>({ w: 4, h: 4 }),
    permissions: new Set(),
    updateConfig: (next) => {
      saved.push(next);
      config.set(next);
      return Promise.resolve();
    },
  };
  TestBed.configureTestingModule({
    providers: [
      provideAppI18n(),
      { provide: WIDGET_CONTEXT, useValue: ctx },
      { provide: CLOCK, useValue: clock },
      { provide: GOAL_REPOSITORY, useValue: repo },
      { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
      { provide: SYSTEM_TIME_ZONE_READER, useValue: () => 'Europe/Paris' },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(GoalsComponent);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
  const all = (id: string) => Array.from(el.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`));
  const text = (id: string) => q(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const settle = async () => {
    await vi.advanceTimersByTimeAsync(0);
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
    const input = q<HTMLInputElement>(id);
    if (!input) throw new Error(`input ${id} not found`);
    input.value = value;
    input.dispatchEvent(new Event(event, { bubbles: true }));
    await settle();
  };
  const key = async (target: HTMLElement | null, name: string) => {
    if (!target) throw new Error('element not found');
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
    await settle();
  };
  await settle();
  return {
    fixture,
    el,
    clock,
    repo,
    saved,
    config,
    store: TestBed.inject(GoalStore),
    q,
    all,
    text,
    settle,
    click,
    type,
    key,
  };
}

describe('GoalsComponent', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  describe('states', () => {
    it('shows loading, then the empty state', async () => {
      const clock = new ManualClock(NOW);
      const repo = new FakeGoalRepository(clock);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const original = repo.list.bind(repo);
      repo.list = async () => {
        await gate;
        return original();
      };
      const view = await render({ make: () => repo });
      expect(view.text('goals-loading')).toContain('Chargement');
      expect(view.q('goals-loading')?.getAttribute('role')).toBe('status');
      release();
      await view.settle();
      expect(view.text('goals-empty')).toContain('Aucun objectif.');
      expect(view.text('goals-empty')).toContain('Créer un objectif');
      expect(view.q('goals-status')?.getAttribute('role')).toBe('status');
    });

    it('shows the desktop-only banner outside Tauri', async () => {
      const view = await render({ failList: new DataError('unavailable', 'no tauri') });
      expect(view.text('goals-unavailable')).toContain('application Windows');
      expect(view.q('goals-list')).toBeNull();
    });

    it('inside Tauri, unavailable is not worded as outside Homebase and offers a retry', async () => {
      vi.stubGlobal('__TAURI_INTERNALS__', {});
      try {
        const view = await render({ failList: new DataError('unavailable', 'restore pending') });
        expect(view.text('goals-unavailable')).toContain('restauration en attente');
        expect(view.text('goals-unavailable')).not.toContain('application Windows');
        await view.click(view.q('goals-retry'));
        expect(view.q('goals-empty')).not.toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('shows a load error and retries', async () => {
      const view = await render({ failList: new DataError('unknown', 'boom') });
      expect(view.text('goals-load-error')).toContain('Impossible de lire les objectifs.');
      await view.click(view.q('goals-retry'));
      expect(view.q('goals-load-error')).toBeNull();
      expect(view.q('goals-empty')).not.toBeNull();
    });

    it('shows filtered-empty when no goal carries the tag, with a way to the display panel', async () => {
      const view = await render({
        prepare: async (repo) => void (await repo.create(goal('A', { tag: 'Other' }))),
        config: { tag: 'SkyBlock' },
      });
      expect(view.text('goals-filtered-empty')).toContain('Aucun objectif avec l');
      expect(view.text('goals-filtered-empty')).toContain('SkyBlock');
      await view.click(view.q('goals-show-display'));
      expect(view.q('goals-display-panel')).not.toBeNull();
    });

    it('shows all-done-hidden when only reached goals are hidden', async () => {
      const view = await render({
        prepare: async (repo) =>
          void (await repo.create(goal('Done', { currentValue: 10, targetValue: 10 }))),
        config: { showCompleted: false },
      });
      expect(view.text('goals-all-done-hidden')).toContain('Tous les objectifs affichés');
    });

    it('lists goals with a summary', async () => {
      const view = await render({
        prepare: async (repo) => {
          await repo.create(goal('A'));
          await repo.create(goal('B'));
        },
      });
      expect(view.all('goals-row')).toHaveLength(2);
      expect(view.text('goals-summary')).toBe('2 objectifs');
      expect(view.q('goals-list')?.getAttribute('aria-label')).toBe('Objectifs');
    });

    it('uses the singular for one goal and shows the tag of a filtered widget', async () => {
      const view = await render({
        prepare: async (repo) => {
          await repo.create(goal('A', { tag: 'SkyBlock' }));
          await repo.create(goal('B', { tag: 'Other' }));
        },
        config: { tag: 'skyblock' },
      });
      expect(view.all('goals-row')).toHaveLength(1);
      expect(view.text('goals-summary')).toContain('1 objectif');
      expect(view.q('goals-filter')?.querySelector('bdi')?.textContent).toBe('skyblock');
      // The pill is redundant under a filter.
      expect(view.q('goals-row-tag')).toBeNull();
    });
  });

  describe('row', () => {
    it('shows progress with its unit, a bar and the percentage', async () => {
      const view = await render({
        prepare: async (repo) =>
          void (await repo.create(
            goal('Farming', {
              currentValue: 23,
              targetValue: 30,
              unit: 'niveaux',
              tag: 'SkyBlock',
            }),
          )),
      });
      expect(view.text('goals-row-progress')).toContain('23 / 30');
      expect(view.text('goals-row-progress')).toContain('niveaux');
      expect(view.text('goals-row-progress')).toContain('76 %');
      expect(view.text('goals-row-tag')).toBe('SkyBlock');
      const bar = view.q('goals-bar-progress');
      expect(bar?.getAttribute('role')).toBe('progressbar');
      expect(bar?.getAttribute('aria-valuemin')).toBe('0');
      expect(bar?.getAttribute('aria-valuemax')).toBe('30');
      expect(bar?.getAttribute('aria-valuenow')).toBe('23');
      expect(bar?.getAttribute('aria-valuetext')).toContain('23 sur 30');
      expect(bar?.getAttribute('aria-valuetext')).toContain('niveaux');
      expect(bar?.getAttribute('aria-valuetext')).toContain('76 %');
      const title = view.q('goals-row-title');
      expect(bar?.getAttribute('aria-labelledby')).toBe(title?.id);
      const fill = bar?.firstElementChild as HTMLElement;
      expect(fill.style.width).toBe('76%');
      expect(fill.className).toContain('bg-accent-emphasis');
    });

    it('has no double space without a unit', async () => {
      const view = await render({
        prepare: async (repo) =>
          void (await repo.create(goal('Plain', { currentValue: 3, targetValue: 7 }))),
      });
      const progress = view.q('goals-row-progress')?.textContent ?? '';
      expect(progress).toContain('3 / 7');
      expect(progress).not.toMatch(/ {2}/);
      expect(view.q('goals-bar-progress')?.getAttribute('aria-valuetext')).toBe('3 sur 7, 42 %');
    });

    it('bounds aria-valuenow and fills the bar when the target is exceeded', async () => {
      const view = await render({
        prepare: async (repo) =>
          void (await repo.create(goal('Over', { currentValue: 32, targetValue: 30 }))),
      });
      const bar = view.q('goals-bar-progress');
      expect(bar?.getAttribute('aria-valuenow')).toBe('30');
      const fill = bar?.firstElementChild as HTMLElement;
      expect(fill.style.width).toBe('100%');
      expect(fill.className).toContain('bg-success-emphasis');
      expect(view.text('goals-row-status')).toContain('Atteint le');
      expect(view.q('goals-row-status')?.className).toContain('text-success');
    });

    it('formats large numbers in groups', async () => {
      const view = await render({
        prepare: async (repo) =>
          void (await repo.create(
            goal('Coins', { currentValue: 1_000_000, targetValue: 1_000_000_000, unit: 'coins' }),
          )),
      });
      const text = view.q('goals-row-progress')?.textContent ?? '';
      expect(text.replace(/[\s\u202f\u00a0]/g, '')).toContain('1000000/1000000000');
      expect(text).toMatch(/1[\s\u202f\u00a0]000[\s\u202f\u00a0]000/);
    });

    it('says when a goal is overdue, due today, soon, later', async () => {
      const view = await render({
        prepare: async (repo) => {
          await repo.create(goal('Late', { dueOn: '2026-11-15' }));
          await repo.create(goal('Late1', { dueOn: '2026-11-16' }));
          await repo.create(goal('Today', { dueOn: '2026-11-17' }));
          await repo.create(goal('Tomorrow', { dueOn: '2026-11-18' }));
          await repo.create(goal('Soon', { dueOn: '2026-11-24' }));
          await repo.create(goal('Later', { dueOn: '2026-12-05' }));
        },
      });
      const statuses = view
        .all('goals-row-status')
        .map((e) => e.textContent?.replace(/\s+/g, ' ').trim());
      expect(statuses).toEqual([
        'En retard de 2 jours',
        "En retard d'un jour",
        "Échéance aujourd'hui",
        'Échéance demain',
        'Échéance dans 7 jours',
        'Échéance : 5 déc.',
      ]);
      const classes = view.all('goals-row-status').map((e) => e.className);
      expect(classes[0]).toContain('text-danger');
      expect(
        view.all('goals-row-status')[0].querySelector('.pi-exclamation-circle'),
      ).not.toBeNull();
      expect(classes[2]).toContain('text-attention');
      expect(classes[4]).toContain('text-attention');
      expect(classes[5]).not.toMatch(/text-(danger|attention)/);
    });

    it('puts reached goals last', async () => {
      const view = await render({
        prepare: async (repo) => {
          await repo.create(goal('Done', { currentValue: 10, targetValue: 10 }));
          await repo.create(goal('Open'));
        },
      });
      const titles = view.all('goals-row-title').map((e) => e.textContent?.trim());
      expect(titles).toEqual(['Open', 'Done']);
    });

    it('renders hostile text as text, isolated', async () => {
      const hostile = '<img src=x onerror=alert(1)>';
      const view = await render({
        prepare: async (repo) =>
          void (await repo.create(goal(hostile, { tag: '<b>t</b>', unit: '<i>u</i>' }))),
      });
      expect(view.el.querySelector('img')).toBeNull();
      expect(view.el.querySelector('b')).toBeNull();
      const title = view.q('goals-row-title');
      expect(title?.querySelector('bdi')?.textContent).toBe(hostile);
      expect(title?.getAttribute('title')).toBe(`\u2068${hostile}\u2069`);
      expect(view.q('goals-row-tag')?.querySelector('bdi')?.textContent).toBe('<b>t</b>');
      expect(view.q('goals-increment')?.getAttribute('aria-label')).toBe(
        `Ajouter 1 à \u2068${hostile}\u2069`,
      );
      expect(view.q('goals-detail')?.getAttribute('aria-label')).toBe(
        `Détails de \u2068${hostile}\u2069`,
      );
      expect(view.q('goals-row-progress')?.textContent).toContain('\u2068<i>u</i>\u2069');
    });

    it('shows no raw translation key', async () => {
      const view = await render({
        prepare: async (repo) => {
          await repo.create(goal('A', { dueOn: '2026-11-20', unit: 'x' }));
          await repo.create(goal('B', { currentValue: 10 }));
        },
      });
      expect(view.el.textContent).not.toContain('widgets.goals');
      expect(view.el.textContent).not.toContain('common.');
    });
  });

  describe('plus and minus', () => {
    it('adds and removes one, then announces nothing but updates the row', async () => {
      const view = await render({
        prepare: async (repo) => void (await repo.create(goal('A', { currentValue: 5 }))),
      });
      await view.click(view.q('goals-increment'));
      expect(view.text('goals-row-progress')).toContain('6 / 10');
      await view.click(view.q('goals-decrement'));
      await view.click(view.q('goals-decrement'));
      expect(view.text('goals-row-progress')).toContain('4 / 10');
      expect(view.repo.calls.addProgress).toBe(3);
    });

    it('disables the minus at 0 and the plus at 10^12', async () => {
      const view = await render({
        prepare: async (repo) => {
          await repo.create(goal('Zero', { currentValue: 0 }));
          await repo.create(
            goal('Max', { currentValue: 1_000_000_000_000, targetValue: 1_000_000_000_000 }),
          );
        },
      });
      const minus = view.all('goals-decrement');
      const plus = view.all('goals-increment');
      expect((minus[0] as HTMLButtonElement).disabled).toBe(true);
      expect((plus[0] as HTMLButtonElement).disabled).toBe(false);
      // Open goals come first: "Zero" is row 0, "Max" (reached) row 1.
      expect((plus[1] as HTMLButtonElement).disabled).toBe(true);
      expect((minus[1] as HTMLButtonElement).disabled).toBe(false);
    });

    it('moves a goal among the reached ones when it reaches its target (GL1)', async () => {
      const view = await render({
        prepare: async (repo) => {
          await repo.create(goal('First', { currentValue: 9 }));
          await repo.create(goal('Second', { currentValue: 1 }));
        },
      });
      await view.click(view.q('goals-increment'));
      const titles = view.all('goals-row-title').map((e) => e.textContent?.trim());
      expect(titles).toEqual(['Second', 'First']);
      expect(view.all('goals-row-status')[0].textContent).toContain('Atteint le');
    });

    it('disables both buttons while the call runs', async () => {
      let release: () => void = () => undefined;
      const view = await render({
        make: (clock) => {
          const repo = new GatedRepository(clock);
          return repo;
        },
        prepare: async (repo) => {
          await repo.create(goal('A'));
          (repo as GatedRepository).gate = new Promise<void>((resolve) => (release = resolve));
        },
      });
      view.q('goals-increment')?.click();
      await view.settle();
      expect((view.q('goals-increment') as HTMLButtonElement).disabled).toBe(true);
      expect((view.q('goals-decrement') as HTMLButtonElement).disabled).toBe(true);
      release();
      await view.settle();
      expect((view.q('goals-increment') as HTMLButtonElement).disabled).toBe(false);
      expect(view.text('goals-row-progress')).toContain('2 / 10');
    });

    it('shows an error when the call fails, with the list untouched', async () => {
      const view = await render({
        prepare: async (repo) => void (await repo.create(goal('A'))),
      });
      view.repo.failNext(new DataError('unknown', 'boom'));
      await view.click(view.q('goals-increment'));
      expect(view.text('goals-action-error')).toContain('pas pu être enregistrée');
      expect(view.text('goals-row-progress')).toContain('1 / 10');
    });
  });

  describe('detail sheet', () => {
    it('creates a goal and gives the focus back to the opener', async () => {
      const view = await render();
      await view.click(view.q('goals-create'));
      expect(view.q('goal-form')).not.toBeNull();
      await view.type('goal-title', 'Level 30');
      await view.type('goal-tag', ' SkyBlock ');
      await view.type('goal-current', '23');
      await view.type('goal-target', '30');
      await view.type('goal-unit', 'niveaux');
      await view.click(view.q('goal-due-month'));
      expect((view.q('goal-due') as HTMLInputElement).value).toBe('2026-12-17');
      await view.click(view.q('goal-save'));
      expect(view.q('goal-form')).toBeNull();
      expect(view.text('goals-row-progress')).toContain('23 / 30');
      expect(view.text('goals-status')).toBe('Objectif enregistré.');
      expect(view.repo.items[0].tag).toBe('SkyBlock');
      expect(view.repo.items[0].dueOn).toBe('2026-12-17');
      expect(document.activeElement).toBe(view.q('goals-new'));
    });

    it('presets the tag of the filter on a new goal', async () => {
      const view = await render({
        prepare: async (repo) => void (await repo.create(goal('A', { tag: 'SkyBlock' }))),
        config: { tag: 'SkyBlock' },
      });
      await view.click(view.q('goals-new'));
      expect((view.q('goal-tag') as HTMLInputElement).value).toBe('SkyBlock');
    });

    it('does not create a duplicate on a double click or after a lost answer (GT6)', async () => {
      const view = await render({ make: (clock) => new ProbeRepository(clock) });
      const repo = view.repo as ProbeRepository;
      await view.click(view.q('goals-create'));
      await view.type('goal-title', 'Once');
      await view.type('goal-target', '5');
      repo.conflictAfterWrite = true;
      await view.click(view.q('goal-save'));
      expect(repo.items).toHaveLength(1);
      expect(repo.createdIds).toHaveLength(1);
      expect(view.q('goal-form')).toBeNull();
    });

    it('creates a single goal on two clicks in a row (GT6)', async () => {
      const view = await render({ make: (clock) => new ProbeRepository(clock) });
      const repo = view.repo as ProbeRepository;
      await view.click(view.q('goals-create'));
      await view.type('goal-title', 'Twice');
      await view.type('goal-target', '5');
      view.q('goal-save')?.click();
      view.q('goal-save')?.click();
      await view.settle();
      expect(repo.createdIds.length).toBe(1);
      expect(repo.items).toHaveLength(1);
    });

    it('reuses the same id when a save is retried after a failure', async () => {
      const view = await render({ make: (clock) => new ProbeRepository(clock) });
      const repo = view.repo as ProbeRepository;
      await view.click(view.q('goals-create'));
      await view.type('goal-title', 'Retry');
      await view.type('goal-target', '5');
      repo.failNext(new DataError('unknown', 'boom'));
      await view.click(view.q('goal-save'));
      expect(view.q('goal-form-error')).not.toBeNull();
      await view.click(view.q('goal-save'));
      expect(repo.createdIds[0]).toBeDefined();
      expect(repo.createdIds[0]).toBe(repo.createdIds[1]);
      expect(repo.items).toHaveLength(1);
    });

    it('shows validation errors under their fields, with aria wiring', async () => {
      const view = await render();
      await view.click(view.q('goals-create'));
      await view.click(view.q('goal-save'));
      expect(view.text('goal-error-title')).toContain('obligatoire');
      expect(view.text('goal-error-target')).toContain('nombre entier positif');
      const title = view.q<HTMLInputElement>('goal-title');
      expect(title?.getAttribute('aria-invalid')).toBe('true');
      expect(title?.getAttribute('aria-describedby')).toBe(view.q('goal-error-title')?.id);
      expect(document.activeElement).toBe(title);
      expect(view.repo.calls.create).toBe(0);
      await view.type('goal-title', 'x');
      expect(view.q('goal-error-title')).toBeNull();
    });

    it('shows a Rust invalid_input under the field it names', async () => {
      const view = await render();
      await view.click(view.q('goals-create'));
      await view.type('goal-title', 'Valid');
      await view.type('goal-target', '5');
      view.repo.failNext(
        new DataError('invalid_input', 'x', { cause: { kind: 'invalid_input', field: 'dueOn' } }),
      );
      await view.click(view.q('goal-save'));
      expect(view.text('goal-error-dueOn')).toContain('invalide');
    });

    it('shows the limit message', async () => {
      const view = await render();
      await view.click(view.q('goals-create'));
      await view.type('goal-title', 'Valid');
      await view.type('goal-target', '5');
      view.repo.failNext(new DataError('forbidden', 'x', { cause: { kind: 'limit_reached' } }));
      await view.click(view.q('goal-save'));
      expect(view.text('goal-form-error')).toContain('200 objectifs au plus.');
    });

    it('sets the due date from the shortcuts and clears it', async () => {
      const view = await render();
      await view.click(view.q('goals-create'));
      const due = view.q<HTMLInputElement>('goal-due');
      await view.click(view.q('goal-due-week'));
      expect(due?.value).toBe('2026-11-24');
      await view.click(view.q('goal-due-quarter'));
      expect(due?.value).toBe('2027-02-17');
      await view.click(view.q('goal-due-none'));
      expect(due?.value).toBe('');
    });

    it('copies the target into the current value', async () => {
      const view = await render();
      await view.click(view.q('goals-create'));
      await view.type('goal-target', '30');
      await view.click(view.q('goal-reached'));
      expect((view.q('goal-current') as HTMLInputElement).value).toBe('30');
    });

    it('suggests the existing tags', async () => {
      const view = await render({
        prepare: async (repo) => {
          await repo.create(goal('A', { tag: 'SkyBlock' }));
          await repo.create(goal('B', { tag: 'skyblock' }));
          await repo.create(goal('C', { tag: 'Maison' }));
        },
      });
      await view.click(view.q('goals-new'));
      const options = Array.from(view.q('goal-tag-options')?.querySelectorAll('option') ?? []).map(
        (o) => o.value,
      );
      expect(options).toEqual(['Maison', 'SkyBlock']);
    });

    it('takes the spelling of another goal for an equal tag (GL9)', async () => {
      const view = await render({
        prepare: async (repo) => void (await repo.create(goal('A', { tag: 'SkyBlock' }))),
      });
      await view.click(view.q('goals-new'));
      await view.type('goal-title', 'B');
      await view.type('goal-tag', 'skyblock');
      await view.type('goal-target', '5');
      await view.click(view.q('goal-save'));
      expect(view.repo.items.map((g) => g.tag)).toEqual(['SkyBlock', 'SkyBlock']);
    });

    it('lets the only goal with a tag correct its case (GL9b)', async () => {
      const view = await render({
        prepare: async (repo) => void (await repo.create(goal('A', { tag: 'Skyblock' }))),
      });
      await view.click(view.q('goals-detail'));
      await view.type('goal-tag', 'SkyBlock');
      await view.click(view.q('goal-save'));
      expect(view.repo.items[0].tag).toBe('SkyBlock');
    });

    it('edits an existing goal and returns the focus to its details button', async () => {
      const view = await render({
        prepare: async (repo) => void (await repo.create(goal('Old'))),
      });
      await view.click(view.q('goals-detail'));
      expect((view.q('goal-title') as HTMLInputElement).value).toBe('Old');
      await view.type('goal-title', 'New');
      await view.click(view.q('goal-save'));
      expect(view.text('goals-row-title')).toBe('New');
      expect(document.activeElement).toBe(view.q('goals-detail'));
    });

    it('cancels with Escape without writing, focus back on the opener', async () => {
      const view = await render({
        prepare: async (repo) => void (await repo.create(goal('Keep'))),
      });
      await view.click(view.q('goals-detail'));
      await view.type('goal-title', 'Changed');
      await view.key(view.q('goal-title'), 'Escape');
      await view.click(view.q('goal-discard-confirm'));
      expect(view.q('goal-form')).toBeNull();
      expect(view.repo.calls.update).toBe(0);
      expect(view.text('goals-row-title')).toBe('Keep');
      expect(document.activeElement).toBe(view.q('goals-detail'));
    });

    it('asks before discarding typed changes, and closes at once when nothing changed', async () => {
      const view = await render({
        prepare: async (repo) => void (await repo.create(goal('Keep'))),
      });
      await view.click(view.q('goals-detail'));
      await view.key(view.q('goal-title'), 'Escape');
      expect(view.q('goal-form')).toBeNull();

      await view.click(view.q('goals-detail'));
      await view.type('goal-title', 'Changed');
      await view.key(view.q('goal-title'), 'Escape');
      expect(view.q('goal-form')).not.toBeNull();
      expect(view.text('goal-discard')).toContain('Abandonner');
      expect(document.activeElement).toBe(view.q('goal-discard-keep'));
      await view.click(view.q('goal-discard-keep'));
      expect(view.q('goal-discard')).toBeNull();
      expect((view.q('goal-title') as HTMLInputElement).value).toBe('Changed');

      await view.click(view.q('goal-back'));
      await view.click(view.q('goal-discard-confirm'));
      expect(view.q('goal-form')).toBeNull();
      expect(view.repo.calls.update).toBe(0);
      expect(view.text('goals-row-title')).toBe('Keep');
    });

    it('asks before discarding a new goal that was typed into', async () => {
      const view = await render();
      await view.click(view.q('goals-create'));
      await view.type('goal-title', 'Draft');
      await view.click(view.q('goal-cancel'));
      expect(view.q('goal-discard')).not.toBeNull();
    });

    it('Escape during the delete confirmation goes back without deleting', async () => {
      const view = await render({
        prepare: async (repo) => void (await repo.create(goal('Stay'))),
      });
      await view.click(view.q('goals-detail'));
      await view.click(view.q('goal-delete'));
      expect(document.activeElement).toBe(view.q('goal-delete-cancel'));
      await view.key(view.q('goal-form'), 'Escape');
      expect(view.q('goal-form')).not.toBeNull();
      expect(view.q('goal-delete-ask')).toBeNull();
      expect(document.activeElement).toBe(view.q('goal-delete'));
      expect(view.repo.items).toHaveLength(1);
    });

    it('archives a goal from its sheet', async () => {
      const view = await render({
        prepare: async (repo) => void (await repo.create(goal('Gone'))),
      });
      await view.click(view.q('goals-detail'));
      await view.click(view.q('goal-archive'));
      expect(view.q('goal-form')).toBeNull();
      expect(view.all('goals-row')).toHaveLength(0);
      expect(view.text('goals-status')).toBe('Objectif archivé.');
      expect(view.text('goals-archived-toggle')).toContain('Archivés (1)');
    });

    it('deletes a goal from its sheet after an inline confirmation', async () => {
      const view = await render({
        prepare: async (repo) => void (await repo.create(goal('Bye'))),
      });
      await view.click(view.q('goals-detail'));
      await view.click(view.q('goal-delete'));
      expect(view.text('goal-delete-ask')).toContain('Supprimer définitivement');
      expect(view.repo.items).toHaveLength(1);
      await view.click(view.q('goal-delete-confirm'));
      expect(view.repo.items).toHaveLength(0);
      expect(view.text('goals-status')).toBe('Objectif supprimé.');
    });
  });

  describe('archived section', () => {
    it('restores and deletes with a confirmation', async () => {
      const view = await render({
        prepare: async (repo) => {
          const a = await repo.create(goal('Arch A'));
          const b = await repo.create(goal('Arch B'));
          await repo.setArchived(a.id, true);
          await repo.setArchived(b.id, true);
        },
      });
      expect(view.q('goals-empty')).not.toBeNull();
      const list = view.q<HTMLElement>('goals-archived-toggle');
      expect(list?.getAttribute('aria-expanded')).toBe('false');
      await view.click(list);
      expect(list?.getAttribute('aria-expanded')).toBe('true');
      expect(view.all('goals-archived-item')).toHaveLength(2);

      await view.click(view.q('goals-restore'));
      expect(view.text('goals-status')).toBe('Objectif restauré.');
      expect(view.all('goals-row')).toHaveLength(1);

      await view.click(view.q('goals-delete'));
      expect(view.text('goals-archived-item')).toContain('Supprimer définitivement');
      await view.click(view.q('goals-delete-cancel'));
      expect(view.repo.items).toHaveLength(2);
      await view.click(view.q('goals-delete'));
      await view.click(view.q('goals-delete-confirm'));
      expect(view.repo.items).toHaveLength(1);
      expect(view.q('goals-archived')).toBeNull();
    });

    it('isolates the titles of archived goals', async () => {
      const view = await render({
        prepare: async (repo) => {
          // Rust refuses such a title; a forged row can still reach the screen (GL15).
          const a = await repo.create(goal('Evil'));
          repo.items = repo.items.map((g) =>
            g.id === a.id ? { ...g, title: 'Evil\u202E', archivedAt: NOW } : g,
          );
        },
      });
      expect(view.q('goals-archived-title')?.querySelector('bdi')?.textContent).toBe('Evil\u202E');
      expect(view.q('goals-restore')?.getAttribute('aria-label')).toBe(
        'Restaurer \u2068Evil\u202E\u2069',
      );
      expect(view.q('goals-delete')?.getAttribute('aria-label')).toBe(
        'Supprimer \u2068Evil\u202E\u2069',
      );
    });
  });

  describe('archived section and tag filter', () => {
    it('counts and lists only the archived goals of the filtered tag', async () => {
      const view = await render({
        prepare: async (repo) => {
          for (const [title, tag] of [
            ['Sky', 'SkyBlock'],
            ['Home', 'Maison'],
            ['Plain', null],
          ] as const) {
            const g = await repo.create(goal(title, { tag }));
            await repo.setArchived(g.id, true);
          }
        },
        config: { tag: 'skyblock' },
      });
      expect(view.text('goals-archived-toggle')).toContain('Archivés (1)');
      await view.click(view.q('goals-archived-toggle'));
      expect(view.all('goals-archived-item')).toHaveLength(1);
      expect(view.text('goals-archived-title')).toBe('Sky');
    });

    it('shows every archived goal without a filter', async () => {
      const view = await render({
        prepare: async (repo) => {
          for (const tag of ['SkyBlock', null]) {
            const g = await repo.create(goal('G', { tag }));
            await repo.setArchived(g.id, true);
          }
        },
      });
      expect(view.text('goals-archived-toggle')).toContain('Archivés (2)');
    });

    it('moves the focus with the delete confirmation and after a restore', async () => {
      const view = await render({
        prepare: async (repo) => {
          for (const title of ['A', 'B']) {
            const g = await repo.create(goal(title));
            await repo.setArchived(g.id, true);
          }
        },
      });
      await view.click(view.q('goals-archived-toggle'));
      await view.click(view.q('goals-delete'));
      expect(document.activeElement).toBe(view.q('goals-delete-cancel'));
      await view.click(view.q('goals-delete-cancel'));
      expect(document.activeElement).toBe(view.q('goals-delete'));
      await view.click(view.q('goals-restore'));
      expect(document.activeElement).toBe(view.q('goals-archived-toggle'));
    });

    it('titles the truncated archived title', async () => {
      const view = await render({
        prepare: async (repo) => {
          const g = await repo.create(goal('Long'));
          await repo.setArchived(g.id, true);
        },
      });
      expect(view.q('goals-archived-title')?.getAttribute('title')).toBe('\u2068Long\u2069');
    });
  });

  describe('display panel', () => {
    it('opens from the bar and gives the focus back on close', async () => {
      const view = await render({
        prepare: async (repo) => void (await repo.create(goal('A'))),
      });
      const opener = view.q<HTMLButtonElement>('goals-display');
      await view.click(opener);
      expect(view.q('goals-display-panel')).not.toBeNull();
      expect(view.q('goals-list')).toBeNull();
      await view.key(view.q('goals-display-back'), 'Escape');
      expect(view.q('goals-display-panel')).toBeNull();
      expect(document.activeElement).toBe(view.q('goals-display'));
    });

    it('applies a config change at once to the list', async () => {
      const view = await render({
        prepare: async (repo) => {
          await repo.create(goal('Sky', { tag: 'SkyBlock' }));
          await repo.create(goal('Home', { tag: 'Maison' }));
        },
      });
      await view.click(view.q('goals-display'));
      const select = view.q<HTMLSelectElement>('goals-display-tag');
      select!.value = 'SkyBlock';
      select!.dispatchEvent(new Event('change', { bubbles: true }));
      await view.settle();
      expect(view.saved.at(-1)?.tag).toBe('SkyBlock');
      await view.click(view.q('goals-display-back'));
      expect(view.all('goals-row')).toHaveLength(1);
    });
  });
});
