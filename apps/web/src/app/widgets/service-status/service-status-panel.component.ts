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
import { injectWidgetContext } from '../../core/widgets';
import type { NetTarget, NetTargetKind } from '../../data/net-access';
import { STATUS_MAX_TARGETS } from './service-status.config';
import type { ServiceStatusConfig } from './service-status.config';

const KIND_KEYS: Readonly<Record<NetTargetKind, string>> = {
  feed: 'netAccess.kind.feed',
  http_probe: 'netAccess.kind.httpProbe',
  tcp_probe: 'netAccess.kind.tcpProbe',
  minecraft_probe: 'netAccess.kind.minecraftProbe',
};

interface OrderedRow {
  readonly id: string;
  readonly label: string | null;
  readonly missing: boolean;
}

/**
 * Choice and order of the watched targets. It only picks among the targets already consented in
 * Settings: it never creates, changes or removes one (spec service-status S2).
 */
@Component({
  selector: 'app-service-status-panel',
  imports: [TranslocoPipe, RouterLink],
  templateUrl: './service-status-panel.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex min-h-0 flex-1 flex-col' },
})
export class ServiceStatusPanelComponent {
  private readonly ctx = injectWidgetContext<ServiceStatusConfig>();
  private readonly back = viewChild.required<ElementRef<HTMLButtonElement>>('back');
  /** Element ids are unique per widget instance (two widgets can share a page). */
  protected readonly prefix = `ss-${this.ctx.instanceId}`;

  /** Targets read by the widget (null while unknown). */
  readonly targets = input.required<readonly NetTarget[] | null>();
  readonly closed = output<void>();

  protected readonly max = STATUS_MAX_TARGETS;
  protected readonly status = signal<'idle' | 'saving' | 'saved' | 'error'>('idle');

  private readonly selected = computed(() => this.ctx.config().targetIds);

  constructor() {
    afterNextRender(() => this.back().nativeElement.focus());
  }

  protected readonly available = computed(() =>
    (this.targets() ?? [])
      .filter((target) => target.kind !== 'feed')
      .slice()
      .sort((a, b) => a.label.localeCompare(b.label, 'fr')),
  );

  protected readonly ordered = computed<readonly OrderedRow[]>(() => {
    const byId = new Map((this.targets() ?? []).map((target) => [target.id, target]));
    return this.selected().map((id) => {
      const target = byId.get(id);
      const usable = target !== undefined && target.kind !== 'feed';
      return { id, label: usable ? target.label : null, missing: !usable };
    });
  });

  protected readonly atLimit = computed(() => this.selected().length >= STATUS_MAX_TARGETS);

  protected isChecked(id: string): boolean {
    return this.selected().includes(id);
  }

  protected kindKey(target: NetTarget): string {
    return KIND_KEYS[target.kind];
  }

  protected onPick(id: string, event: Event): void {
    this.toggle(id, (event.target as HTMLInputElement).checked);
  }

  private toggle(id: string, checked: boolean): void {
    const current = this.selected();
    if (checked) {
      if (current.includes(id) || current.length >= STATUS_MAX_TARGETS) return;
      void this.save([...current, id]);
    } else {
      void this.save(current.filter((other) => other !== id));
    }
  }

  protected move(id: string, offset: -1 | 1): void {
    const next = [...this.selected()];
    const from = next.indexOf(id);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= next.length) return;
    [next[from], next[to]] = [next[to], next[from]];
    void this.save(next);
  }

  protected remove(id: string): void {
    void this.save(this.selected().filter((other) => other !== id));
  }

  private async save(targetIds: string[]): Promise<void> {
    this.status.set('saving');
    try {
      await this.ctx.updateConfig({ ...this.ctx.config(), targetIds });
      this.status.set('saved');
    } catch {
      this.status.set('error');
    }
  }
}
