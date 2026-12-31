import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  Type,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { DataError, type WidgetInstanceRecord } from '../../data';
import { DashboardStore } from '../dashboard/dashboard.store';
import { DRAG_HANDLE_CLASS } from '../dashboard/grid-adapter';
import { WidgetAddFlow } from '../dashboard/widget-add-flow';
import { WidgetFocus } from '../dashboard/widget-focus';
import { TrashService } from '../trash/trash.service';
import { clampGrid } from './grid';
import { PendingWrites } from './pending-writes';
import { resolveConfig } from './widget-config';
import type { ConfigErrorReason } from './widget-config';
import { WIDGET_CONTEXT, createWidgetContext } from './widget-context';
import { WidgetMenuComponent, type WidgetMenuItem } from './widget-menu.component';
import { WidgetRegistry } from './widget-registry';

type WidgetHostState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly component: Type<unknown>; readonly injector: Injector }
  | { readonly kind: 'unknown-type'; readonly type: string }
  | {
      readonly kind: 'invalid-config';
      readonly reason: ConfigErrorReason;
      readonly issues: readonly string[];
    }
  | { readonly kind: 'load-error' };

@Component({
  selector: 'app-widget-host',
  imports: [NgComponentOutlet, TranslocoPipe, WidgetMenuComponent],
  templateUrl: './widget-host.component.html',
  host: { class: 'block h-full min-h-0' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WidgetHostComponent {
  readonly instance = input.required<WidgetInstanceRecord>();
  protected readonly dragHandleClass = DRAG_HANDLE_CLASS;

  private readonly registry = inject(WidgetRegistry);
  private readonly store = inject(DashboardStore);
  private readonly parentInjector = inject(Injector);
  private readonly menuButton = viewChild<ElementRef<HTMLButtonElement>>('menuButton');
  private readonly trash = inject(TrashService);
  private readonly pendingWrites = inject(PendingWrites);
  private readonly transloco = inject(TranslocoService);
  private readonly widgetFocus = inject(WidgetFocus);
  private readonly addFlow = inject(WidgetAddFlow);
  private readonly section = viewChild<ElementRef<HTMLElement>>('section');

  /** Brief highlight after a focus request (see WidgetFocus). */
  protected readonly highlighted = signal(false);
  /** The widget just added, while the blue V is shown. */
  protected readonly isNew = computed(() => this.addFlow.newInstanceId() === this.instance().id);
  private highlightTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly state = signal<WidgetHostState>({ kind: 'loading' });
  private readonly attempt = signal(0);
  private buildToken = 0;

  protected readonly definition = computed(() => this.registry.get(this.instance().widgetType));
  /** Name of the widget (title bar, menu label, undo banner). */
  protected readonly name = computed(() => {
    const key = this.definition()?.titleKey;
    return key ? this.transloco.translate(key) : this.instance().widgetType;
  });
  protected readonly menuLabel = computed(() =>
    this.transloco.translate('widgetHost.menu.label', { name: this.name() }),
  );
  protected readonly menuItems = computed<readonly WidgetMenuItem[]>(() => [
    {
      id: 'remove',
      label: this.transloco.translate('widgetHost.menu.remove'),
      icon: 'pi pi-trash',
      role: 'menuitem',
    },
  ]);
  /** Rectangle of the menu button while the menu is open, else null. */
  protected readonly menuAnchor = signal<DOMRect | null>(null);
  /** The card is frozen while it is being deleted, so that no keystroke is lost. */
  protected readonly deleting = signal(false);

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      if (this.highlightTimer !== null) clearTimeout(this.highlightTimer);
    });
    effect(() => {
      const request = this.widgetFocus.request();
      if (!request) return;
      untracked(() => {
        // A request made before this host existed is still pending: it is claimed once, and only
        // while its session is the current one.
        if (request.instanceId === this.instance().id && this.widgetFocus.claim(request)) {
          afterNextRender(() => this.reveal(), { injector: this.parentInjector });
        }
      });
    });
    effect(() => {
      const instance = this.instance();
      this.attempt();
      untracked(() => {
        // A ready context is kept as long as the instance id is the same (saves return new records).
        const current = this.state();
        if (current.kind === 'ready' && this.builtFor === instance.id) return;
        void this.build(instance);
      });
    });
  }

  private builtFor: string | null = null;

  /** Moves the focus to the card and highlights it for a moment (the page does not scroll). */
  private reveal(): void {
    this.section()?.nativeElement.focus({ preventScroll: true });
    this.highlighted.set(true);
    if (this.highlightTimer !== null) clearTimeout(this.highlightTimer);
    this.highlightTimer = setTimeout(() => {
      this.highlightTimer = null;
      this.highlighted.set(false);
    }, HIGHLIGHT_MS);
  }

  private async build(instance: WidgetInstanceRecord): Promise<void> {
    const token = ++this.buildToken;
    const definition = this.registry.get(instance.widgetType);
    if (!definition) {
      this.state.set({ kind: 'unknown-type', type: instance.widgetType });
      return;
    }
    const resolved = resolveConfig(definition.config, instance.configVersion, instance.config);
    if (resolved.status === 'invalid') {
      this.state.set({ kind: 'invalid-config', reason: resolved.reason, issues: resolved.issues });
      return;
    }
    this.state.set({ kind: 'loading' });
    let component: Type<unknown>;
    try {
      component = await definition.loadComponent();
    } catch {
      if (token === this.buildToken) this.state.set({ kind: 'load-error' });
      return;
    }
    if (token !== this.buildToken) return;

    const size = computed(() => {
      const { w, h } = clampGrid(this.instance().grid, definition.size);
      return { w, h };
    });
    const context = createWidgetContext({
      record: instance,
      definition,
      initialConfig: resolved.config,
      size,
      writer: this.store,
      pendingWrites: this.pendingWrites,
    });
    const injector = Injector.create({
      providers: [{ provide: WIDGET_CONTEXT, useValue: context }],
      parent: this.parentInjector,
    });
    this.builtFor = instance.id;
    this.state.set({ kind: 'ready', component, injector });
  }

  protected retry(): void {
    this.builtFor = null;
    this.attempt.update((n) => n + 1);
  }

  /** i18n key of the failure of the last action of the card. */
  protected readonly actionError = signal<string | null>(null);
  /** Polite live-region text after a keyboard move/resize. */
  protected readonly announcement = signal('');

  /** Arrows move by one cell, Shift + arrows resize; same bounds and persistence as a drag. */
  protected onHandleKeydown(event: KeyboardEvent): void {
    const step = ARROW_STEPS[event.key];
    if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const rect = this.store.nudge(
      this.instance().id,
      event.shiftKey ? { dw: step.dx, dh: step.dy } : { dx: step.dx, dy: step.dy },
    );
    this.announcement.set(
      rect
        ? this.transloco.translate(
            event.shiftKey ? 'widgetHost.layout.resized' : 'widgetHost.layout.moved',
            { x: rect.x + 1, y: rect.y + 1, w: rect.w, h: rect.h },
          )
        : this.transloco.translate('widgetHost.layout.blocked'),
    );
  }

  protected toggleMenu(): void {
    const button = this.menuButton()?.nativeElement;
    this.menuAnchor.set(this.menuAnchor() || !button ? null : button.getBoundingClientRect());
  }

  protected onMenuChoice(id: string): void {
    if (id === 'remove') void this.deleteWidget();
  }

  protected async reset(): Promise<void> {
    await this.runAction(() => this.store.resetConfig(this.instance().id));
  }

  /** Moves the widget to the trash, then hands the focus to the add-widget button. */
  private async deleteWidget(): Promise<void> {
    if (this.deleting()) return;
    this.deleting.set(true);
    const deleted = await this.runAction(() =>
      this.trash.trashWidget(this.instance(), this.name()),
    );
    this.deleting.set(false);
    if (deleted) {
      this.addFlow.focusTrigger();
    } else {
      // Once the card is no longer inert.
      afterNextRender(() => this.menuButton()?.nativeElement.focus(), {
        injector: this.parentInjector,
      });
    }
  }

  private async runAction(action: () => Promise<void>): Promise<boolean> {
    this.actionError.set(null);
    try {
      await action();
      return true;
    } catch (error: unknown) {
      console.error('Widget action failed', error);
      const full = error instanceof DataError && error.kind === 'trash_full';
      this.actionError.set(full ? 'widgetHost.trashFull' : 'widgetHost.actionError');
      return false;
    }
  }
}

/** Duration of the highlight (a static outline, no animation). */
const HIGHLIGHT_MS = 2000;

const ARROW_STEPS: Record<string, { dx: number; dy: number } | undefined> = {
  ArrowLeft: { dx: -1, dy: 0 },
  ArrowRight: { dx: 1, dy: 0 },
  ArrowUp: { dx: 0, dy: -1 },
  ArrowDown: { dx: 0, dy: 1 },
};
