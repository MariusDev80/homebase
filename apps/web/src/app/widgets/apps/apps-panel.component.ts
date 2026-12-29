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
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppLauncherIconComponent } from '../../core/apps';
import { injectWidgetContext } from '../../core/widgets';
import type { AppLauncher } from '../../data/app-launchers';
import { APPS_MAX_IDS } from './apps.config';
import type { AppsConfig } from './apps.config';

/**
 * Choice of the programs shown by the widget. It only picks among the programs already allowed in
 * Settings: it never adds, confirms, renames or removes one (spec app-launchers A1).
 */
@Component({
  selector: 'app-apps-panel',
  imports: [TranslocoPipe, RouterLink, AppLauncherIconComponent],
  templateUrl: './apps-panel.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex min-h-0 flex-1 flex-col' },
})
export class AppsPanelComponent {
  private readonly ctx = injectWidgetContext<AppsConfig>();
  private readonly back = viewChild.required<ElementRef<HTMLButtonElement>>('back');
  /** Element ids are unique per widget instance (two widgets can share a page). */
  protected readonly prefix = `apps-${this.ctx.instanceId}`;

  /** Programs read by the widget (null while unknown). */
  readonly apps = input.required<readonly AppLauncher[] | null>();
  readonly closed = output<void>();

  protected readonly max = APPS_MAX_IDS;
  protected readonly status = signal<'idle' | 'saving' | 'saved' | 'error'>('idle');

  private readonly selected = computed(() => this.ctx.config().appIds);

  protected readonly available = computed(() => this.apps() ?? []);
  protected readonly atLimit = computed(() => {
    const known = new Set(this.available().map((app) => app.id));
    return this.selected().filter((id) => known.has(id)).length >= APPS_MAX_IDS;
  });

  constructor() {
    afterNextRender(() => this.back().nativeElement.focus());
  }

  protected isChecked(id: string): boolean {
    return this.selected().includes(id);
  }

  protected onPick(id: string, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    // Ids that Rust no longer lists are dropped at each save.
    const known = new Set(this.available().map((app) => app.id));
    const current = this.selected().filter((other) => known.has(other));
    if (checked) {
      if (current.includes(id) || current.length >= APPS_MAX_IDS) return;
      void this.save([...current, id]);
    } else {
      void this.save(current.filter((other) => other !== id));
    }
  }

  private async save(appIds: string[]): Promise<void> {
    this.status.set('saving');
    try {
      await this.ctx.updateConfig({ ...this.ctx.config(), appIds });
      this.status.set('saved');
    } catch {
      this.status.set('error');
    }
  }
}
