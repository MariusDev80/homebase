import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideAppI18n } from '../../core/i18n';
import { WIDGET_CONTEXT } from '../../core/widgets';
import type { GridSize, WidgetContext } from '../../core/widgets';
import { GoalsDisplayPanelComponent } from './goals-display-panel.component';
import { goalsDefaults } from './goals.config';
import type { GoalsConfig } from './goals.config';

async function render(
  config: Partial<GoalsConfig> = {},
  tags: string[] = ['Maison', 'SkyBlock'],
  fail = false,
) {
  const state = signal<GoalsConfig>({ ...goalsDefaults(), ...config });
  const saved: GoalsConfig[] = [];
  const ctx: WidgetContext<GoalsConfig> = {
    instanceId: 'inst-1',
    type: 'goals',
    config: state,
    size: signal<GridSize>({ w: 4, h: 4 }),
    permissions: new Set(),
    updateConfig: (next) => {
      if (fail) return Promise.reject(new Error('boom'));
      saved.push(next);
      state.set(next);
      return Promise.resolve();
    },
  };
  TestBed.configureTestingModule({
    providers: [provideAppI18n(), { provide: WIDGET_CONTEXT, useValue: ctx }],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(GoalsDisplayPanelComponent);
  fixture.componentRef.setInput('tags', tags);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  return { fixture, el, q, saved, state, settle };
}

function selectedLabel(select: HTMLSelectElement | null): string {
  const option = select?.selectedOptions[0];
  return option?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

describe('GoalsDisplayPanelComponent', () => {
  afterEach(() => (document.body.innerHTML = ''));

  it('lists "Toutes" then the tags, with "Toutes" selected for no filter', async () => {
    const view = await render();
    const select = view.q<HTMLSelectElement>('goals-display-tag');
    const labels = Array.from(select?.options ?? []).map((o) => o.textContent?.trim());
    expect(labels).toEqual(['Toutes', '\u2068Maison\u2069', '\u2068SkyBlock\u2069']);
    expect(selectedLabel(select)).toBe('Toutes');
  });

  it('selects "SkyBlock" for the config "skyblock" without an unused option (GL16)', async () => {
    const view = await render({ tag: 'skyblock' });
    const select = view.q<HTMLSelectElement>('goals-display-tag');
    expect(select?.options).toHaveLength(3);
    expect(selectedLabel(select)).toBe('\u2068SkyBlock\u2069');
    expect(view.el.textContent).not.toContain('aucun objectif');
  });

  it('adds the configured tag when no goal carries it', async () => {
    const view = await render({ tag: 'Ghost' });
    const select = view.q<HTMLSelectElement>('goals-display-tag');
    expect(select?.options).toHaveLength(4);
    expect(selectedLabel(select)).toBe('\u2068Ghost\u2069 (aucun objectif)');
  });

  it('saves each change at once, keeping the other values', async () => {
    const view = await render();
    const select = view.q<HTMLSelectElement>('goals-display-tag')!;
    select.value = 'Maison';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await view.settle();
    expect(view.saved.at(-1)).toEqual({ tag: 'Maison', showCompleted: true, sort: 'due' });

    view.q('goals-display-completed')!.click();
    await view.settle();
    expect(view.saved.at(-1)).toEqual({ tag: 'Maison', showCompleted: false, sort: 'due' });

    view.q('goals-display-sort-progress')!.click();
    await view.settle();
    expect(view.saved.at(-1)).toEqual({ tag: 'Maison', showCompleted: false, sort: 'progress' });
    expect(view.q('goals-display-status')?.textContent).toContain('Enregistré');

    select.value = '';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await view.settle();
    expect(view.saved.at(-1)?.tag).toBeNull();
  });

  it('puts the controls back and says so when the save fails', async () => {
    const view = await render({}, ['Maison'], true);
    const select = view.q<HTMLSelectElement>('goals-display-tag')!;
    select.value = 'Maison';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await view.settle();
    expect(select.value).toBe('');

    const box = view.q<HTMLInputElement>('goals-display-completed')!;
    box.click();
    await view.settle();
    expect(box.checked).toBe(true);

    view.q('goals-display-sort-created')!.click();
    await view.settle();
    expect(view.q<HTMLInputElement>('goals-display-sort-due')!.checked).toBe(true);
    expect(view.q<HTMLInputElement>('goals-display-sort-created')!.checked).toBe(false);
    expect(view.q('goals-display-error')?.textContent).toContain('pas pu être enregistré');
  });

  it('closes with Back and Escape, and focuses Back on open', async () => {
    const view = await render();
    let closed = 0;
    view.fixture.componentInstance.closed.subscribe(() => closed++);
    expect(document.activeElement).toBe(view.q('goals-display-back'));
    view.q('goals-display-back')!.click();
    view
      .q('goals-display-panel')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(closed).toBe(2);
  });
});
