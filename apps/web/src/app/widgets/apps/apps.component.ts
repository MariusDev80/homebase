import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import {
  AppLauncherIconComponent,
  AppLauncherService,
  appLauncherMessage,
  appLauncherMessageSeverity,
} from '../../core/apps';
import type { AppLauncherMessage, AppLauncherMessageSeverity } from '../../core/apps';
import { injectWidgetContext } from '../../core/widgets';
import { AppLauncherError } from '../../data/app-launchers';
import type { AppLauncher, AppLauncherStatus } from '../../data/app-launchers';
import { AppsPanelComponent } from './apps-panel.component';
import type { AppsConfig } from './apps.config';

type LoadState = 'loading' | 'ready' | 'error' | 'desktop-only';
type OpenerKey = 'settings' | 'choose';

const LAUNCHED_NOTICE_MS = 2000;
const FAILURE_NOTICE_MS = 6000;
/** Errors that mean the displayed state is out of date: the list is read again. */
const STALE_KINDS: ReadonlySet<string> = new Set([
  'missing',
  'changed',
  'unconfirmed',
  'not_found',
  'unsupported_file',
]);

interface Failure {
  readonly message: AppLauncherMessage;
  readonly severity: AppLauncherMessageSeverity;
}

@Component({
  selector: 'app-apps-widget',
  imports: [TranslocoPipe, RouterLink, AppLauncherIconComponent, AppsPanelComponent],
  templateUrl: './apps.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'flex h-full min-h-0 flex-col gap-2 focus:outline-none',
    tabindex: '-1',
    '(window:focus)': 'onFocus()',
  },
})
export class AppsComponent {
  protected readonly ctx = injectWidgetContext<AppsConfig>();
  private readonly launcher = inject(AppLauncherService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly apps = signal<readonly AppLauncher[] | null>(null);
  protected readonly loadState = signal<LoadState>('loading');
  protected readonly panelOpen = signal(false);
  protected readonly launchingId = signal<string | null>(null);
  /** Label of the program just launched, shown for two seconds. */
  protected readonly launched = signal<string | null>(null);
  protected readonly failure = signal<Failure | null>(null);
  /** Bumped at each notice so a repeated message is announced again. */
  protected readonly noticeSeq = signal(0);

  /** Chosen programs in the order of the config; ids Rust no longer lists are ignored. */
  protected readonly rows = computed<readonly AppLauncher[]>(() => {
    const byId = new Map((this.apps() ?? []).map((app) => [app.id, app]));
    return this.ctx.config().appIds.flatMap((id) => {
      const app = byId.get(id);
      return app === undefined ? [] : [app];
    });
  });

  private opener: OpenerKey = 'settings';
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;
  private loadGeneration = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      clearTimeout(this.noticeTimer);
    });
    void this.load(true);
  }

  protected isolate(label: string): string {
    // First-strong isolate ... pop directional isolate: a label cannot reorder the text around it.
    return `\u2068${label}\u2069`;
  }

  /** The program is a link to Settings (changed / unconfirmed) or plain text (missing / invalid). */
  protected confirmable(status: AppLauncherStatus): boolean {
    return status === 'changed' || status === 'unconfirmed';
  }

  protected statusIcon(status: AppLauncherStatus): string {
    return status === 'changed' || status === 'unconfirmed'
      ? 'pi pi-exclamation-triangle'
      : 'pi pi-ban';
  }

  protected openPanel(opener: OpenerKey): void {
    this.opener = opener;
    this.panelOpen.set(true);
  }

  protected closePanel(): void {
    if (!this.panelOpen()) return;
    this.panelOpen.set(false);
    afterNextRender(
      () => {
        const host = this.host.nativeElement;
        const target =
          host.querySelector<HTMLElement>(`[data-focus-key="${this.opener}"]`) ??
          host.querySelector<HTMLElement>('[data-focus-key="settings"]') ??
          host;
        target.focus();
      },
      { injector: this.injector },
    );
  }

  protected retry(): void {
    void this.load(true);
  }

  protected onFocus(): void {
    // A program may have been updated while Homebase was in the background.
    if (this.loadState() === 'ready') void this.load(false);
  }

  protected async launch(app: AppLauncher): Promise<void> {
    if (this.launchingId() !== null) return;
    this.launchingId.set(app.id);
    this.setNotice(null, null, 0);
    try {
      await this.launcher.launch(this.ctx, app.id);
      this.setNotice(app.label, null, LAUNCHED_NOTICE_MS);
    } catch (error) {
      const message = appLauncherMessage(error);
      if (message !== null) {
        this.setNotice(
          null,
          { message, severity: appLauncherMessageSeverity(error) },
          FAILURE_NOTICE_MS,
        );
      }
      if (error instanceof AppLauncherError && STALE_KINDS.has(error.kind)) {
        void this.load(false);
      }
    } finally {
      this.launchingId.set(null);
    }
  }

  private setNotice(launched: string | null, failure: Failure | null, ms: number): void {
    if (this.destroyed) return;
    clearTimeout(this.noticeTimer);
    this.noticeSeq.update((n) => n + 1);
    this.launched.set(launched);
    this.failure.set(failure);
    if (ms > 0) {
      this.noticeTimer = setTimeout(() => {
        this.launched.set(null);
        this.failure.set(null);
      }, ms);
    }
  }

  private async load(showLoading: boolean): Promise<void> {
    if (showLoading && this.apps() === null) this.loadState.set('loading');
    const generation = ++this.loadGeneration;
    try {
      const list = await this.launcher.list(this.ctx);
      if (generation !== this.loadGeneration) return;
      this.apps.set(list);
      this.loadState.set('ready');
    } catch (cause) {
      if (generation !== this.loadGeneration) return;
      // A failed background re-read keeps what is displayed.
      if (this.apps() !== null) return;
      this.loadState.set(
        cause instanceof AppLauncherError && cause.kind === 'unavailable'
          ? 'desktop-only'
          : 'error',
      );
    }
  }
}
