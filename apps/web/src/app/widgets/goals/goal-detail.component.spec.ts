import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { GoalStore } from '../../core/goals';
import { provideAppI18n } from '../../core/i18n';
import { FakeGoalRepository } from '../../core/testing/fake-goal.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { SYSTEM_TIME_ZONE_READER } from '../../core/time';
import { ManualClock } from '../../core/time/testing/manual-clock';
import { WIDGET_CONTEXT } from '../../core/widgets';
import type { GridSize, WidgetContext } from '../../core/widgets';
import { CLOCK, SETTINGS_REPOSITORY } from '../../data';
import { GOAL_REPOSITORY } from '../../data/goals.tokens';
import { GoalDetailComponent } from './goal-detail.component';
import type { GoalDetailResult } from './goal-detail.component';
import { goalsDefaults } from './goals.config';
import type { GoalsConfig } from './goals.config';

async function render(tag: string | null = null) {
  const clock = new ManualClock('2026-11-17T10:00:00.000Z');
  const repo = new FakeGoalRepository(clock);
  const ctx: WidgetContext<GoalsConfig> = {
    instanceId: 'inst-1',
    type: 'goals',
    config: signal(goalsDefaults()),
    size: signal<GridSize>({ w: 4, h: 4 }),
    permissions: new Set(),
    updateConfig: () => Promise.resolve(),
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
  const fixture = TestBed.createComponent(GoalDetailComponent);
  fixture.componentRef.setInput('initialTag', tag);
  const results: GoalDetailResult[] = [];
  fixture.componentInstance.closed.subscribe((r) => results.push(r));
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`)!;
  return { fixture, el, q, repo, results, store: TestBed.inject(GoalStore) };
}

describe('GoalDetailComponent', () => {
  afterEach(() => (document.body.innerHTML = ''));

  it('opens empty with the preset tag and focuses the title', async () => {
    const view = await render('SkyBlock');
    expect(view.q<HTMLInputElement>('goal-tag').value).toBe('SkyBlock');
    expect(view.q<HTMLInputElement>('goal-current').value).toBe('0');
    expect(document.activeElement).toBe(view.q('goal-title'));
    expect(view.q('goal-archive')).toBeNull();
  });

  it('closes as cancelled on Escape and on Back, without writing', async () => {
    const view = await render();
    view
      .q('goal-form')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    view.q('goal-back').click();
    expect(view.results).toEqual(['cancelled', 'cancelled']);
    expect(view.repo.calls.create).toBe(0);
  });
});
