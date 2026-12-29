import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  computed,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { injectWidgetContext } from '../../core/widgets';
import { isolate, sameTag } from './goal-progress';
import type { GoalSort } from './goal-progress';
import type { GoalsConfig } from './goals.config';

const SORTS: readonly GoalSort[] = ['due', 'progress', 'created'];
const SORT_KEYS: Readonly<Record<GoalSort, string>> = {
  due: 'widgets.goals.display.sortDue',
  progress: 'widgets.goals.display.sortProgress',
  created: 'widgets.goals.display.sortCreated',
};

interface TagOption {
  readonly value: string;
  /** Shown text; user text goes through `isolate` (a `<bdi>` cannot sit inside an `<option>`). */
  readonly label: string;
  readonly unused: boolean;
}

/** Display panel of a goals widget (spec goals-widget 6.5): every change is saved at once. */
@Component({
  selector: 'app-goals-display-panel',
  imports: [TranslocoPipe],
  templateUrl: './goals-display-panel.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex min-h-0 flex-1 flex-col' },
})
export class GoalsDisplayPanelComponent {
  private readonly ctx = injectWidgetContext<GoalsConfig>();
  private readonly back = viewChild.required<ElementRef<HTMLButtonElement>>('back');
  private readonly host = viewChild.required<ElementRef<HTMLElement>>('panel');
  /** Element ids are unique per widget instance (two widgets can share a page). */
  protected readonly prefix = `goals-display-${this.ctx.instanceId}`;

  /** Distinct tags of the open goals, already sorted. */
  readonly tags = input.required<readonly string[]>();
  readonly closed = output<void>();

  protected readonly sorts = SORTS;
  protected readonly sortKey = (sort: GoalSort): string => SORT_KEYS[sort];
  protected readonly status = signal<'idle' | 'saving' | 'saved' | 'error'>('idle');
  protected readonly config = this.ctx.config;

  /**
   * The option that matches the configured tag without case ("skyblock" selects "SkyBlock"); the
   * configured tag is added, flagged unused, only when no option matches (GL16).
   */
  protected readonly options = computed<readonly TagOption[]>(() => {
    const wanted = this.ctx.config().tag;
    const options = this.tags().map((tag) => ({ value: tag, label: isolate(tag), unused: false }));
    if (wanted !== null && !options.some((option) => sameTag(option.value, wanted))) {
      options.push({ value: wanted, label: isolate(wanted), unused: true });
    }
    return options;
  });

  protected readonly selected = computed(() => {
    const wanted = this.ctx.config().tag;
    if (wanted === null) return '';
    return this.options().find((option) => sameTag(option.value, wanted))?.value ?? '';
  });

  constructor() {
    afterNextRender(() => this.back().nativeElement.focus());
  }

  protected onTag(event: Event): void {
    const select = event.target as HTMLSelectElement;
    void this.save({ ...this.ctx.config(), tag: select.value === '' ? null : select.value }, () => {
      select.value = this.selected();
    });
  }

  protected onShowCompleted(event: Event): void {
    const box = event.target as HTMLInputElement;
    void this.save({ ...this.ctx.config(), showCompleted: box.checked }, () => {
      box.checked = this.ctx.config().showCompleted;
    });
  }

  protected onSort(sort: GoalSort): void {
    void this.save({ ...this.ctx.config(), sort }, () => {
      const radios =
        this.host().nativeElement.querySelectorAll<HTMLInputElement>('input[type="radio"]');
      const current = this.ctx.config().sort;
      radios.forEach((radio) => (radio.checked = radio.value === current));
    });
  }

  private async save(next: GoalsConfig, revert: () => void): Promise<void> {
    this.status.set('saving');
    try {
      await this.ctx.updateConfig(next);
      this.status.set('saved');
    } catch {
      revert();
      this.status.set('error');
    }
  }
}
