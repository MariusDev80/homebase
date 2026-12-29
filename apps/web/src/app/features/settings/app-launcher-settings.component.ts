import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { map } from 'rxjs';
import {
  AppLauncherIconComponent,
  appLauncherMessage,
  appLauncherMessageSeverity,
} from '../../core/apps';
import { TimeDisplay, TimeError, UserTimeZone } from '../../core/time';
import { HIDDEN_CHARS, hbTrim, isolate } from '../../core/text';
import {
  APP_LAUNCHER_LABEL_MAX,
  APP_LAUNCHER_LIMIT,
  AppLauncherError,
  canReconfirm,
  translateAppLauncherError,
} from '../../data/app-launchers';
import type { AppLauncher, AppLauncherStatus } from '../../data/app-launchers';
import { APP_LAUNCHER_REPOSITORY } from '../../data/app-launchers.tokens';
import { flashClass } from './flash-class';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** State = icon of a distinct shape + text, coloured by a semantic class (never the colour alone). */
const STATUS_ICONS: Readonly<Record<AppLauncherStatus, string>> = {
  ready: 'pi pi-check-circle text-success',
  changed: 'pi pi-exclamation-triangle text-attention',
  unconfirmed: 'pi pi-question-circle text-attention',
  missing: 'pi pi-times-circle text-danger',
  invalid: 'pi pi-ban text-danger',
};

interface AppRow {
  readonly app: AppLauncher;
  readonly consentedOn: string;
  readonly canReconfirm: boolean;
}

/** Settings > Applications: the list of programs Homebase may launch (spec app-launchers §8.3). */
@Component({
  selector: 'app-launcher-settings',
  imports: [TranslocoPipe, AppLauncherIconComponent],
  template: `
    <section id="apps" class="box mt-4" aria-labelledby="apps-heading">
      <header class="box-header">
        <i class="pi pi-desktop" aria-hidden="true"></i>
        <h2 id="apps-heading" tabindex="-1">{{ 'apps.title' | transloco }}</h2>
      </header>
      <div class="box-body flex flex-col items-start gap-3">
        <p class="text-fg-muted">{{ 'apps.description' | transloco }}</p>

        @if (loading()) {
          <p class="text-fg-muted" data-testid="apps-loading">
            <i class="pi pi-spin pi-spinner" aria-hidden="true"></i>
            {{ 'apps.loading' | transloco }}
          </p>
        } @else if (loadError() !== null) {
          <p
            role="alert"
            class="flash"
            [class.flash-danger]="!isUnavailable()"
            [class.flash-attention]="isUnavailable()"
            data-testid="apps-load-error"
          >
            <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
            {{ (isUnavailable() ? 'apps.errors.unavailable' : 'apps.loadError') | transloco }}
            @if (!isUnavailable()) {
              <button type="button" class="btn btn-compact" (click)="reload()">
                {{ 'apps.retry' | transloco }}
              </button>
            }
          </p>
        } @else {
          @if (rows().length === 0) {
            <div class="empty-state w-full" data-testid="apps-empty">
              <i class="pi pi-desktop" aria-hidden="true"></i>
              <p>{{ 'apps.empty' | transloco }}</p>
            </div>
          } @else {
            <ul class="w-full" [attr.aria-label]="'apps.listLabel' | transloco">
              @for (row of rows(); track row.app.id) {
                <li
                  class="box-row flex flex-wrap items-center gap-x-3 gap-y-1"
                  tabindex="-1"
                  data-testid="app-row"
                  [attr.data-app-id]="row.app.id"
                >
                  <app-launcher-icon [item]="row.app" />
                  <span class="min-w-0 flex-1">
                    @if (renamingId() === row.app.id) {
                      <form
                        class="flex flex-wrap items-center gap-2"
                        data-testid="app-rename-form"
                        novalidate
                        (submit)="submitRename($event, row.app)"
                      >
                        <label class="sr-only" [for]="'app-name-' + row.app.id">
                          {{ 'apps.nameField' | transloco }}
                        </label>
                        <input
                          class="field"
                          autocomplete="off"
                          spellcheck="false"
                          data-testid="app-rename-input"
                          data-focus-key="app-rename-input"
                          [id]="'app-name-' + row.app.id"
                          [attr.maxlength]="labelMax"
                          [attr.aria-invalid]="renameEmpty()"
                          [attr.aria-describedby]="renameEmpty() ? 'app-name-error' : null"
                          [value]="renameValue()"
                          (input)="onRenameInput($event)"
                        />
                        <button
                          type="submit"
                          class="btn btn-primary btn-compact"
                          data-testid="app-rename-save"
                          [disabled]="renaming()"
                        >
                          {{ 'apps.save' | transloco }}
                        </button>
                        @if (renameEmpty()) {
                          <p
                            id="app-name-error"
                            role="alert"
                            class="w-full text-xs text-danger"
                            data-testid="app-name-error"
                          >
                            {{
                              (renameHidden() ? 'apps.errors.nameInvalid' : 'apps.errors.nameEmpty')
                                | transloco
                            }}
                          </p>
                        }
                        <button
                          type="button"
                          class="btn btn-compact"
                          data-testid="app-rename-cancel"
                          [disabled]="renaming()"
                          (click)="cancelRename(row.app)"
                        >
                          {{ 'apps.cancel' | transloco }}
                        </button>
                      </form>
                    } @else {
                      <bdi class="font-semibold" data-testid="app-label">{{ row.app.label }}</bdi>
                      <span
                        class="ml-2 inline-flex items-center gap-1 text-xs text-fg-muted"
                        data-testid="app-status"
                        [attr.data-status]="row.app.status"
                      >
                        <i [class]="statusIcon(row.app.status)" aria-hidden="true"></i>
                        {{ 'apps.status.' + row.app.status | transloco }}
                      </span>
                    }
                    <span
                      class="block truncate font-mono text-xs text-fg-muted"
                      data-testid="app-path"
                      [title]="row.app.path"
                      >{{ row.app.path }}</span
                    >
                    <span class="block text-xs text-fg-muted" data-testid="app-consented">
                      {{ 'apps.consentedOn' | transloco: { date: row.consentedOn } }}
                    </span>
                  </span>
                  @if (confirmingId() === row.app.id) {
                    <div
                      class="flash flash-attention flex w-full flex-wrap items-center gap-2"
                      role="group"
                      data-testid="app-remove-confirm"
                      [attr.aria-labelledby]="'app-remove-msg-' + row.app.id"
                    >
                      <p class="min-w-0 flex-1" [id]="'app-remove-msg-' + row.app.id">
                        {{ 'apps.removeConfirm' | transloco: { label: iso(row.app.label) } }}
                      </p>
                      <button
                        type="button"
                        class="btn btn-danger btn-compact"
                        data-testid="app-remove-yes"
                        [disabled]="removing()"
                        (click)="confirmRemove(row.app)"
                      >
                        {{ 'apps.remove' | transloco }}
                      </button>
                      <button
                        type="button"
                        class="btn btn-compact"
                        data-testid="app-remove-no"
                        data-focus-key="app-remove-no"
                        (click)="cancelRemove(row.app)"
                      >
                        {{ 'apps.cancel' | transloco }}
                      </button>
                    </div>
                  } @else if (renamingId() !== row.app.id) {
                    @if (row.canReconfirm) {
                      <button
                        type="button"
                        class="btn btn-compact"
                        data-testid="app-reconfirm"
                        data-focus-key="app-reconfirm"
                        [disabled]="dialogPending()"
                        [attr.aria-label]="
                          'apps.reconfirmLabel' | transloco: { label: iso(row.app.label) }
                        "
                        (click)="reconfirm(row.app)"
                      >
                        {{ 'apps.reconfirm' | transloco }}
                      </button>
                    }
                    <button
                      type="button"
                      class="btn btn-compact"
                      data-testid="app-rename"
                      data-focus-key="app-rename"
                      [disabled]="renaming()"
                      [attr.aria-label]="
                        'apps.renameLabel' | transloco: { label: iso(row.app.label) }
                      "
                      (click)="openRename(row.app)"
                    >
                      {{ 'apps.rename' | transloco }}
                    </button>
                    <button
                      type="button"
                      class="btn btn-compact"
                      data-testid="app-remove"
                      data-focus-key="app-remove"
                      [disabled]="removing()"
                      [attr.aria-label]="
                        'apps.removeLabel' | transloco: { label: iso(row.app.label) }
                      "
                      (click)="askRemove(row.app)"
                    >
                      {{ 'apps.remove' | transloco }}
                    </button>
                  }
                </li>
              }
            </ul>
          }

          @if (failure(); as shown) {
            <p role="alert" [class]="shown.className" data-testid="app-error">
              <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
              {{ shown.message.key | transloco: shown.message.params }}
            </p>
          }
          <div role="status" class="w-full empty:hidden">
            @if (dialogPending()) {
              <p class="flash flash-attention" data-testid="apps-waiting">
                <i class="pi pi-spin pi-spinner" aria-hidden="true"></i>
                {{ (requesting() ? 'apps.waiting' : 'apps.waitingReconfirm') | transloco }}
              </p>
            }
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              class="btn"
              data-testid="app-add"
              data-focus-key="app-add"
              [disabled]="dialogPending() || limitReached()"
              (click)="add()"
            >
              {{ 'apps.add' | transloco }}
            </button>
            @if (limitReached()) {
              <span class="text-xs text-fg-muted" data-testid="apps-limit">
                {{ 'apps.limit' | transloco }}
              </span>
            } @else {
              <span class="text-xs text-fg-muted">{{ 'apps.consentHint' | transloco }}</span>
            }
          </div>
        }
      </div>
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppLauncherSettingsComponent implements OnInit {
  private readonly repo = inject(APP_LAUNCHER_REPOSITORY);
  private readonly display = inject(TimeDisplay);
  private readonly zone = inject(UserTimeZone);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly route = inject(ActivatedRoute);

  protected readonly labelMax = APP_LAUNCHER_LABEL_MAX;

  protected readonly apps = signal<readonly AppLauncher[]>([]);
  protected readonly loading = signal(true);
  protected readonly loadError = signal<AppLauncherError | null>(null);
  /** True while the file picker and the native consent dialog of `request` may be open. */
  protected readonly requesting = signal(false);
  protected readonly reconfirmingId = signal<string | null>(null);
  protected readonly removing = signal(false);
  protected readonly confirmingId = signal<string | null>(null);
  protected readonly renamingId = signal<string | null>(null);
  protected readonly renameValue = signal('');
  protected readonly renaming = signal(false);
  protected readonly renameEmpty = signal(false);
  /** The refused name contains a hidden character (rather than being empty). */
  protected readonly renameHidden = signal(false);
  private readonly errorContext = signal<'request' | 'reconfirm'>('request');
  private readonly error = signal<unknown>(null);

  /** At most one native dialog at a time: Rust refuses the second one anyway. */
  protected readonly dialogPending = computed(
    () => this.requesting() || this.reconfirmingId() !== null,
  );
  protected readonly isUnavailable = computed(() => this.loadError()?.kind === 'unavailable');
  protected readonly limitReached = computed(() => this.apps().length >= APP_LAUNCHER_LIMIT);

  protected readonly rows = computed<readonly AppRow[]>(() =>
    this.apps().map((app) => ({
      app,
      consentedOn: this.formatDate(app.consentedAt),
      canReconfirm: canReconfirm(app.status),
    })),
  );

  protected readonly failure = computed(() => {
    const error = this.error();
    if (error === null) return null;
    const message = appLauncherMessage(error, this.errorContext());
    if (message === null) return null;
    const severity = appLauncherMessageSeverity(error);
    return { message, className: flashClass(severity) };
  });

  /** `?app=<id>` of the link of the widget; only a UUID is kept. */
  private readonly requestedId = toSignal(
    this.route.queryParamMap.pipe(
      map((params) => {
        const value = params.get('app');
        return value !== null && UUID.test(value) ? value : null;
      }),
    ),
    { initialValue: null },
  );
  private focusedParam: string | null = null;

  constructor() {
    // Focus only: the parameter never triggers a `reconfirm`, the user clicks.
    effect(() => {
      const id = this.requestedId();
      const rows = this.rows();
      const loading = this.loading();
      if (id === null || loading || id === this.focusedParam) return;
      if (!rows.some((row) => row.app.id === id)) return;
      untracked(() => {
        this.focusedParam = id;
        this.afterRender(() => {
          const row = this.row(id);
          row?.scrollIntoView?.();
          return row?.querySelector<HTMLElement>('[data-focus-key="app-reconfirm"]') ?? row ?? null;
        });
      });
    });
  }

  ngOnInit(): void {
    void this.reload();
  }

  protected statusIcon(status: AppLauncherStatus): string {
    return STATUS_ICONS[status];
  }

  protected async reload(): Promise<void> {
    this.loading.set(true);
    this.loadError.set(null);
    try {
      this.apps.set(await this.repo.list());
    } catch (cause) {
      this.loadError.set(translateAppLauncherError(cause));
    } finally {
      this.loading.set(false);
    }
  }

  protected async add(): Promise<void> {
    if (this.dialogPending() || this.limitReached()) return;
    this.error.set(null);
    this.errorContext.set('request');
    this.requesting.set(true);
    try {
      const created = await this.repo.request(this.zone.id());
      this.apps.update((list) => [...list, created]);
    } catch (cause) {
      this.fail(cause);
    } finally {
      this.requesting.set(false);
      this.afterRender(() => this.element('app-add'));
    }
  }

  protected async reconfirm(app: AppLauncher): Promise<void> {
    if (this.dialogPending()) return;
    this.error.set(null);
    this.errorContext.set('reconfirm');
    this.reconfirmingId.set(app.id);
    try {
      this.replace(await this.repo.reconfirm(app.id, this.zone.id()));
    } catch (cause) {
      this.fail(cause);
    } finally {
      this.reconfirmingId.set(null);
      this.afterRender(() => this.control('app-reconfirm', app.id) ?? this.row(app.id));
    }
  }

  protected readonly iso = isolate;

  protected openRename(app: AppLauncher): void {
    if (this.renaming()) return;
    this.error.set(null);
    this.renameEmpty.set(false);
    this.renameHidden.set(false);
    this.confirmingId.set(null);
    this.renameValue.set(app.label);
    this.renamingId.set(app.id);
    this.afterRender(() => this.control('app-rename-input', app.id));
  }

  protected onRenameInput(event: Event): void {
    this.renameValue.set((event.target as HTMLInputElement).value);
    this.renameEmpty.set(false);
    this.renameHidden.set(false);
  }

  protected cancelRename(app: AppLauncher): void {
    if (this.renaming()) return;
    this.renamingId.set(null);
    this.afterRender(() => this.control('app-rename', app.id));
  }

  protected async submitRename(event: Event, app: AppLauncher): Promise<void> {
    event.preventDefault();
    if (this.renaming()) return;
    const label = hbTrim(this.renameValue());
    if (label === '' || HIDDEN_CHARS.test(label)) {
      this.renameHidden.set(label !== '');
      this.renameEmpty.set(true);
      return;
    }
    if (label === app.label) {
      this.cancelRename(app);
      return;
    }
    this.error.set(null);
    this.renaming.set(true);
    try {
      this.replace(await this.repo.rename(app.id, label));
      if (this.renamingId() === app.id) {
        this.renamingId.set(null);
        this.afterRender(() => this.control('app-rename', app.id));
      }
    } catch (cause) {
      this.fail(cause);
    } finally {
      this.renaming.set(false);
    }
  }

  protected askRemove(app: AppLauncher): void {
    this.error.set(null);
    this.confirmingId.set(app.id);
    this.afterRender(() => this.control('app-remove-no', app.id));
  }

  protected cancelRemove(app: AppLauncher): void {
    this.confirmingId.set(null);
    this.afterRender(() => this.control('app-remove', app.id));
  }

  protected async confirmRemove(app: AppLauncher): Promise<void> {
    if (this.removing()) return;
    this.error.set(null);
    this.removing.set(true);
    try {
      await this.repo.remove(app.id);
      this.apps.update((list) => list.filter((item) => item.id !== app.id));
      this.afterRender(() => this.element('app-add') ?? this.element('apps-heading'));
    } catch (cause) {
      this.fail(cause);
      this.afterRender(() => this.control('app-remove', app.id));
    } finally {
      this.removing.set(false);
      this.confirmingId.set(null);
    }
  }

  private fail(cause: unknown): void {
    const error = translateAppLauncherError(cause);
    this.error.set(error);
    // The program vanished under us (or an archive was restored): the list is stale.
    if (error.kind === 'not_found') void this.refreshQuietly();
  }

  private replace(updated: AppLauncher): void {
    this.apps.update((list) => list.map((app) => (app.id === updated.id ? updated : app)));
  }

  private async refreshQuietly(): Promise<void> {
    try {
      this.apps.set(await this.repo.list());
    } catch {
      // The error is already shown.
    }
  }

  // ---- Focus ----------------------------------------------------------------------------------

  private afterRender(find: () => HTMLElement | null): void {
    afterNextRender(() => find()?.focus(), { injector: this.injector });
  }

  private element(focusKey: string): HTMLElement | null {
    if (focusKey === 'apps-heading') {
      return this.host.nativeElement.querySelector<HTMLElement>('#apps-heading');
    }
    return this.host.nativeElement.querySelector<HTMLElement>(`[data-focus-key="${focusKey}"]`);
  }

  private row(id: string): HTMLElement | null {
    return (
      Array.from(this.host.nativeElement.querySelectorAll<HTMLElement>('[data-app-id]')).find(
        (li) => li.dataset['appId'] === id,
      ) ?? null
    );
  }

  private control(focusKey: string, id: string): HTMLElement | null {
    return this.row(id)?.querySelector<HTMLElement>(`[data-focus-key="${focusKey}"]`) ?? null;
  }

  private formatDate(iso: string): string {
    try {
      return this.display.formatInstant(iso, 'date');
    } catch (cause) {
      if (cause instanceof TimeError) return iso;
      throw cause;
    }
  }
}
