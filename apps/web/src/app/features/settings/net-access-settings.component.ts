import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { PROBE_INTERVAL_MINUTES, ProbeIntervalSetting } from '../../core/probes';
import type { ProbeIntervalMinutes } from '../../core/probes';
import { TimeDisplay, TimeError } from '../../core/time';
import { FEED_INTERVAL_MINUTES, NET_TARGET_LABEL_MAX, NetAccessError } from '../../data/net-access';
import type { FeedIntervalMinutes, NetTarget, NetTargetKind } from '../../data/net-access';
import { NET_ACCESS_REPOSITORY } from '../../data/net.tokens';
import { flashClass } from './flash-class';
import {
  DEFAULT_LAN_PORT,
  DEFAULT_MINECRAFT_PORT,
  buildInput,
  emptyForm,
  formFieldFor,
  formFromTarget,
  identityOf,
  netAccessErrorKey,
  netAccessErrorSeverity,
  targetAddress,
  withRefreshedDefaultLabel,
} from './net-target-form';
import type {
  NetFormField,
  NetFormKind,
  NetFormMode,
  NetLanProtocol,
  NetTargetForm,
} from './net-target-form';

type TextField = 'url' | 'host' | 'ip' | 'port' | 'path' | 'label';
type ReturnControl = 'net-add' | 'net-target-edit' | 'net-target-remove';

const KIND_KEYS: Readonly<Record<NetTargetKind, string>> = {
  feed: 'netAccess.kind.feed',
  http_probe: 'netAccess.kind.httpProbe',
  tcp_probe: 'netAccess.kind.tcpProbe',
  minecraft_probe: 'netAccess.kind.minecraftProbe',
};

/** Kinds offered by the form. */
const FORM_KINDS = [
  'feed',
  'http_probe',
  'tcp_probe',
  'minecraft_probe',
] as const satisfies readonly NetFormKind[];
const LAN_PROTOCOLS = [
  'http',
  'https',
  'tcp',
  'minecraft',
] as const satisfies readonly NetLanProtocol[];

/** i18n key and parameters of each probe interval option (spec service-status §5.1). */
const PROBE_INTERVAL_OPTIONS: readonly {
  readonly minutes: ProbeIntervalMinutes;
  readonly key: string;
  readonly params: Readonly<Record<string, number>>;
}[] = PROBE_INTERVAL_MINUTES.map((minutes) => ({
  minutes,
  key: minutes === 1 ? 'netAccess.probeInterval.oneMinute' : 'netAccess.probeInterval.option',
  params: { minutes },
}));

/** i18n key and parameters of each refresh interval option (spec §15.6). */
const INTERVAL_OPTIONS: readonly {
  readonly minutes: FeedIntervalMinutes;
  readonly key: string;
  readonly params: Readonly<Record<string, number>>;
}[] = FEED_INTERVAL_MINUTES.map((minutes) => ({
  minutes,
  key:
    minutes === 60
      ? 'netAccess.interval.hour'
      : minutes === 120
        ? 'netAccess.interval.twoHours'
        : 'netAccess.interval.option',
  params: { minutes },
}));

interface TargetRow {
  readonly target: NetTarget;
  readonly kindKey: string;
  readonly address: string;
  readonly protocol: NetLanProtocol | null;
  readonly consentedOn: string;
}

@Component({
  selector: 'app-net-access-settings',
  imports: [TranslocoPipe, NgTemplateOutlet],
  template: `
    <section id="network-access" class="box mt-4" aria-labelledby="net-access-heading">
      <header class="box-header">
        <i class="pi pi-globe" aria-hidden="true"></i>
        <h2 id="net-access-heading" tabindex="-1">{{ 'netAccess.title' | transloco }}</h2>
      </header>
      <div class="box-body flex flex-col items-start gap-3">
        <p class="text-fg-muted">{{ 'netAccess.description' | transloco }}</p>

        @if (loading()) {
          <p class="text-fg-muted" data-testid="net-loading">
            <i class="pi pi-spin pi-spinner" aria-hidden="true"></i>
            {{ 'netAccess.loading' | transloco }}
          </p>
        } @else if (loadError() !== null) {
          <p
            role="alert"
            class="flash"
            [class.flash-danger]="!isUnavailable()"
            [class.flash-attention]="isUnavailable()"
            data-testid="net-load-error"
          >
            <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
            {{
              (isUnavailable() ? 'netAccess.errors.unavailable' : 'netAccess.loadError') | transloco
            }}
            @if (!isUnavailable()) {
              <button type="button" class="btn btn-compact" (click)="reload()">
                {{ 'netAccess.retry' | transloco }}
              </button>
            }
          </p>
        } @else {
          @if (rows().length === 0) {
            <div class="empty-state w-full" data-testid="net-empty">
              <i class="pi pi-globe" aria-hidden="true"></i>
              <p>{{ 'netAccess.empty' | transloco }}</p>
            </div>
          } @else {
            <ul class="w-full" [attr.aria-label]="'netAccess.listLabel' | transloco">
              @for (row of rows(); track row.target.id) {
                <li
                  class="box-row flex flex-wrap items-center gap-x-3 gap-y-1"
                  data-testid="net-target-row"
                  [attr.data-target-id]="row.target.id"
                >
                  <span class="min-w-0 flex-1">
                    <span class="font-semibold" data-testid="net-target-label">{{
                      row.target.label
                    }}</span>
                    @if (row.target.scope === 'lan') {
                      <span
                        class="ml-2 rounded-pill border border-default px-2 text-xs text-fg-muted"
                        data-testid="net-target-lan"
                        >{{ 'netAccess.scope.lan' | transloco }}</span
                      >
                    }
                    <span class="block break-all text-xs text-fg-muted">
                      {{ row.kindKey | transloco }} ·
                      <span class="font-mono" data-testid="net-target-address">{{
                        row.address
                      }}</span>
                      @if (row.protocol; as protocol) {
                        · {{ 'netAccess.protocol.' + protocol | transloco }}
                      }
                    </span>
                    <span class="block text-xs text-fg-muted" data-testid="net-target-consented">
                      {{ 'netAccess.consentedOn' | transloco: { date: row.consentedOn } }}
                    </span>
                  </span>
                  @if (confirmingId() !== row.target.id) {
                    <button
                      type="button"
                      class="btn btn-compact"
                      data-testid="net-target-edit"
                      data-focus-key="net-target-edit"
                      [disabled]="saving()"
                      [attr.aria-label]="
                        'netAccess.editLabel' | transloco: { label: row.target.label }
                      "
                      (click)="openEdit(row.target)"
                    >
                      {{ 'netAccess.edit' | transloco }}
                    </button>
                    <button
                      type="button"
                      class="btn btn-compact"
                      data-testid="net-target-remove"
                      data-focus-key="net-target-remove"
                      [disabled]="removing()"
                      [attr.aria-label]="
                        'netAccess.removeLabel' | transloco: { label: row.target.label }
                      "
                      (click)="askRemove(row.target)"
                    >
                      {{ 'netAccess.remove' | transloco }}
                    </button>
                  } @else {
                    <div
                      class="flash flash-attention flex w-full flex-wrap items-center gap-2"
                      role="group"
                      data-testid="net-remove-confirm"
                    >
                      <p class="min-w-0 flex-1">
                        {{ 'netAccess.removeConfirm' | transloco: { label: row.target.label } }}
                      </p>
                      <button
                        type="button"
                        class="btn btn-danger btn-compact"
                        data-testid="net-remove-yes"
                        [disabled]="removing()"
                        (click)="confirmRemove(row.target)"
                      >
                        {{ 'netAccess.remove' | transloco }}
                      </button>
                      <button
                        type="button"
                        class="btn btn-compact"
                        data-testid="net-remove-no"
                        data-focus-key="net-remove-no"
                        (click)="cancelRemove()"
                      >
                        {{ 'netAccess.cancel' | transloco }}
                      </button>
                    </div>
                  }
                </li>
              }
            </ul>
          }

          @if (removeError(); as failure) {
            <p role="alert" [class]="flashClass(failure)" data-testid="net-remove-error">
              <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
              {{ errorKey(failure) | transloco }}
            </p>
          }

          <div class="flex w-full flex-col items-start gap-1 border-t border-muted pt-3">
            @if (interval(); as current) {
              <label class="flex flex-col items-start gap-1" for="net-interval">
                {{ 'netAccess.interval.label' | transloco }}
              </label>
              <select
                id="net-interval"
                class="field"
                data-testid="net-interval"
                data-focus-key="net-interval"
                [disabled]="intervalSaving()"
                [attr.aria-invalid]="intervalError() !== null"
                [attr.aria-describedby]="
                  intervalError() !== null
                    ? 'net-interval-hint net-interval-error'
                    : 'net-interval-hint'
                "
                (change)="onInterval($event)"
              >
                @for (option of intervalOptions; track option.minutes) {
                  <option [value]="option.minutes" [selected]="current === option.minutes">
                    {{ option.key | transloco: option.params }}
                  </option>
                }
              </select>
            } @else {
              <span class="font-semibold" data-testid="net-interval-title">
                {{ 'netAccess.interval.label' | transloco }}
              </span>
            }
            <p id="net-interval-hint" class="text-xs text-fg-muted">
              {{ 'netAccess.interval.hint' | transloco }}
            </p>
            @if (intervalError(); as failure) {
              <p
                id="net-interval-error"
                role="alert"
                [class]="flashClass(failure)"
                data-testid="net-interval-error"
              >
                <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
                {{ errorKey(failure) | transloco }}
                @if (interval() === null) {
                  <button
                    type="button"
                    class="btn btn-compact"
                    data-testid="net-interval-retry"
                    (click)="loadInterval()"
                  >
                    {{ 'netAccess.retry' | transloco }}
                  </button>
                }
              </p>
            }
          </div>

          <div class="flex w-full flex-col items-start gap-1 border-t border-muted pt-3">
            <label class="flex flex-col items-start gap-1" for="net-probe-interval">
              {{ 'netAccess.probeInterval.label' | transloco }}
            </label>
            <select
              id="net-probe-interval"
              class="field"
              data-testid="net-probe-interval"
              data-focus-key="net-probe-interval"
              [disabled]="probeIntervalSaving()"
              [attr.aria-invalid]="probeIntervalFailed()"
              [attr.aria-describedby]="
                probeIntervalFailed()
                  ? 'net-probe-interval-hint net-probe-interval-error'
                  : 'net-probe-interval-hint'
              "
              (change)="onProbeInterval($event)"
            >
              @for (option of probeIntervalOptions; track option.minutes) {
                <option
                  [value]="option.minutes"
                  [selected]="probeIntervalSetting.minutes() === option.minutes"
                >
                  {{ option.key | transloco: option.params }}
                </option>
              }
            </select>
            <p id="net-probe-interval-hint" class="text-xs text-fg-muted">
              {{ 'netAccess.probeInterval.hint' | transloco }}
            </p>
            @if (probeIntervalFailed()) {
              <p
                id="net-probe-interval-error"
                role="alert"
                class="flash flash-danger"
                data-testid="net-probe-interval-error"
              >
                <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
                {{ 'netAccess.probeInterval.error' | transloco }}
              </p>
            }
          </div>

          @if (form(); as current) {
            <form
              class="flex w-full flex-col items-start gap-3 border-t border-muted pt-3"
              data-testid="net-form"
              data-focus-key="net-form"
              novalidate
              (submit)="submit($event)"
            >
              <ng-template
                #textField
                let-field
                let-labelKey="labelKey"
                let-testid="testid"
                let-numeric="numeric"
                let-wide="wide"
              >
                <label class="flex flex-col items-start gap-1" [class.w-full]="wide">
                  {{ labelKey | transloco }}
                  <input
                    class="field"
                    [class.w-full]="wide"
                    [attr.data-testid]="testid"
                    [attr.inputmode]="numeric ? 'numeric' : null"
                    [attr.maxlength]="field === 'label' ? labelMax : null"
                    autocomplete="off"
                    spellcheck="false"
                    [class.field-error]="fieldError() === field"
                    [attr.aria-invalid]="fieldError() === field"
                    [attr.aria-describedby]="fieldError() === field ? 'net-err-' + field : null"
                    [value]="formValue(field)"
                    (input)="onText(field, $event)"
                  />
                </label>
                @if (fieldError() === field) {
                  <p
                    role="alert"
                    class="text-xs text-danger"
                    [id]="'net-err-' + field"
                    [attr.data-testid]="'net-field-error-' + field"
                  >
                    {{ 'netAccess.errors.field.' + field | transloco }}
                  </p>
                }
              </ng-template>

              <h3 class="font-semibold">
                {{ (editing() === null ? 'netAccess.add' : 'netAccess.editTitle') | transloco }}
              </h3>
              <div
                role="group"
                class="flex gap-2"
                [attr.aria-label]="
                  (editing() === null ? 'netAccess.add' : 'netAccess.edit') | transloco
                "
              >
                @for (mode of modes; track mode) {
                  <button
                    type="button"
                    class="btn btn-compact"
                    [attr.data-testid]="'net-mode-' + mode"
                    [attr.aria-pressed]="current.mode === mode"
                    [disabled]="modeLocked()"
                    (click)="setMode(mode)"
                  >
                    {{ 'netAccess.mode.' + mode | transloco }}
                  </button>
                }
              </div>

              @if (current.mode === 'internet') {
                <label class="flex flex-col items-start gap-1">
                  {{ 'netAccess.field.kind' | transloco }}
                  <select class="field" data-testid="net-kind" (change)="onKind($event)">
                    @for (kind of formKinds; track kind) {
                      <option
                        [value]="kind"
                        [selected]="current.kind === kind"
                        [disabled]="kindDisabled(kind)"
                      >
                        {{ kindKeys[kind] | transloco }}
                      </option>
                    }
                  </select>
                </label>
                @if (current.kind === 'tcp_probe' || current.kind === 'minecraft_probe') {
                  <ng-container
                    *ngTemplateOutlet="
                      textField;
                      context: {
                        $implicit: 'host',
                        labelKey: 'netAccess.field.host',
                        testid: 'net-host',
                      }
                    "
                  />
                  <ng-container
                    *ngTemplateOutlet="
                      textField;
                      context: {
                        $implicit: 'port',
                        labelKey: 'netAccess.field.port',
                        testid: 'net-port',
                        numeric: true,
                      }
                    "
                  />
                } @else {
                  <ng-container
                    *ngTemplateOutlet="
                      textField;
                      context: {
                        $implicit: 'url',
                        labelKey: 'netAccess.field.url',
                        testid: 'net-url',
                        wide: true,
                      }
                    "
                  />
                  @if (editing()?.kind === 'feed' && current.kind === 'feed') {
                    <p class="text-xs text-fg-muted" data-testid="net-feed-url-hint">
                      {{ 'netAccess.feedUrlHint' | transloco }}
                    </p>
                  }
                }
              } @else {
                <ng-container
                  *ngTemplateOutlet="
                    textField;
                    context: { $implicit: 'ip', labelKey: 'netAccess.field.ip', testid: 'net-ip' }
                  "
                />
                <ng-container
                  *ngTemplateOutlet="
                    textField;
                    context: {
                      $implicit: 'port',
                      labelKey: 'netAccess.field.port',
                      testid: 'net-port',
                      numeric: true,
                    }
                  "
                />
                <label class="flex flex-col items-start gap-1">
                  {{ 'netAccess.field.protocol' | transloco }}
                  <select class="field" data-testid="net-protocol" (change)="onProtocol($event)">
                    @for (protocol of lanProtocols; track protocol) {
                      <option [value]="protocol" [selected]="current.protocol === protocol">
                        {{ 'netAccess.protocol.' + protocol | transloco }}
                      </option>
                    }
                  </select>
                </label>
                @if (current.protocol === 'http' || current.protocol === 'https') {
                  <ng-container
                    *ngTemplateOutlet="
                      textField;
                      context: {
                        $implicit: 'path',
                        labelKey: 'netAccess.field.path',
                        testid: 'net-path',
                      }
                    "
                  />
                }
                <p class="text-xs text-fg-muted">{{ 'netAccess.lanHint' | transloco }}</p>
              }

              <ng-container
                *ngTemplateOutlet="
                  textField;
                  context: {
                    $implicit: 'label',
                    labelKey: 'netAccess.field.label',
                    testid: 'net-label',
                  }
                "
              />

              @if (formError(); as failure) {
                <p role="alert" [class]="flashClass(failure)" data-testid="net-form-error">
                  <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
                  {{ errorKey(failure) | transloco }}
                </p>
              }
              <div role="status" class="w-full empty:hidden">
                @if (awaitingDialog()) {
                  <p class="flash flash-attention" data-testid="net-waiting">
                    <i class="pi pi-spin pi-spinner" aria-hidden="true"></i>
                    {{ 'netAccess.waiting' | transloco }}
                  </p>
                }
              </div>

              <div class="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  class="btn btn-primary"
                  data-testid="net-save"
                  [disabled]="saving()"
                >
                  {{ 'netAccess.save' | transloco }}
                </button>
                <button
                  type="button"
                  class="btn"
                  data-testid="net-cancel"
                  [disabled]="saving()"
                  (click)="closeForm()"
                >
                  {{ 'netAccess.cancel' | transloco }}
                </button>
                <span class="text-xs text-fg-muted">{{ 'netAccess.consentHint' | transloco }}</span>
              </div>
            </form>
          } @else {
            <button
              type="button"
              class="btn"
              data-testid="net-add"
              data-focus-key="net-add"
              (click)="openAdd()"
            >
              {{ 'netAccess.add' | transloco }}
            </button>
          }
        }
      </div>
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NetAccessSettingsComponent implements OnInit {
  private readonly repo = inject(NET_ACCESS_REPOSITORY);
  private readonly display = inject(TimeDisplay);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected readonly modes: readonly NetFormMode[] = ['internet', 'lan'];
  protected readonly formKinds = FORM_KINDS;
  protected readonly lanProtocols = LAN_PROTOCOLS;
  protected readonly kindKeys = KIND_KEYS;
  protected readonly labelMax = NET_TARGET_LABEL_MAX;

  protected readonly targets = signal<readonly NetTarget[]>([]);
  protected readonly loading = signal(true);
  protected readonly loadError = signal<NetAccessError | null>(null);
  protected readonly form = signal<NetTargetForm | null>(null);
  protected readonly editing = signal<NetTarget | null>(null);
  protected readonly saving = signal(false);
  protected readonly removing = signal(false);
  /** True while a native Windows consent dialog may be open (request, or update of the identity). */
  protected readonly awaitingDialog = signal(false);
  protected readonly fieldError = signal<NetFormField | null>(null);
  protected readonly formError = signal<unknown>(null);
  protected readonly confirmingId = signal<string | null>(null);
  protected readonly removeError = signal<unknown>(null);
  protected readonly intervalOptions = INTERVAL_OPTIONS;
  /** Interval held by Rust (settings commands); null until read. */
  protected readonly interval = signal<FeedIntervalMinutes | null>(null);
  protected readonly intervalSaving = signal(false);
  protected readonly intervalError = signal<unknown>(null);
  protected readonly probeIntervalSetting = inject(ProbeIntervalSetting);
  protected readonly probeIntervalOptions = PROBE_INTERVAL_OPTIONS;
  protected readonly probeIntervalSaving = signal(false);
  protected readonly probeIntervalFailed = signal(false);

  protected readonly isUnavailable = computed(() => this.loadError()?.kind === 'unavailable');
  /** A feed stays a feed: no switch to the local-network form while editing one. */
  protected readonly modeLocked = computed(() => this.editing()?.kind === 'feed');

  protected readonly rows = computed<readonly TargetRow[]>(() =>
    this.targets().map((target) => {
      const address = targetAddress(target);
      return {
        target,
        kindKey: KIND_KEYS[target.kind],
        address: address.text,
        protocol: address.protocol,
        consentedOn: this.formatDate(target.consentedAt),
      };
    }),
  );

  /** Where the focus goes back to when the form or the confirmation closes. */
  private returnTo: { readonly control: ReturnControl; readonly id: string | null } = {
    control: 'net-add',
    id: null,
  };

  ngOnInit(): void {
    void this.reload();
  }

  protected async reload(): Promise<void> {
    this.loading.set(true);
    this.loadError.set(null);
    try {
      this.targets.set(await this.repo.list());
    } catch (cause) {
      this.loadError.set(
        cause instanceof NetAccessError ? cause : new NetAccessError('unknown', ''),
      );
      return;
    } finally {
      this.loading.set(false);
    }
    await this.loadInterval();
    await this.probeIntervalSetting.load();
  }

  protected async onProbeInterval(event: Event): Promise<void> {
    const select = event.target as HTMLSelectElement;
    const minutes = Number(select.value);
    const next = PROBE_INTERVAL_MINUTES.find((allowed) => allowed === minutes);
    if (next === undefined || this.probeIntervalSaving()) {
      select.value = String(this.probeIntervalSetting.minutes());
      return;
    }
    this.probeIntervalFailed.set(false);
    this.probeIntervalSaving.set(true);
    try {
      await this.probeIntervalSetting.set(next);
    } catch {
      this.probeIntervalFailed.set(true);
    } finally {
      select.value = String(this.probeIntervalSetting.minutes());
      this.probeIntervalSaving.set(false);
      // A disabled select loses the focus: give it back, unless the user moved on to another control.
      this.afterRender(() => {
        const control = this.element('net-probe-interval');
        const active = this.host.nativeElement.ownerDocument.activeElement;
        const ownerBody = this.host.nativeElement.ownerDocument.body;
        return active === null || active === ownerBody || active === control ? control : null;
      });
    }
  }

  protected async loadInterval(): Promise<void> {
    this.intervalError.set(null);
    try {
      this.interval.set((await this.repo.getSettings()).feedIntervalMinutes);
    } catch (cause) {
      this.interval.set(null);
      this.intervalError.set(cause);
    }
  }

  protected async onInterval(event: Event): Promise<void> {
    const select = event.target as HTMLSelectElement;
    const previous = this.interval();
    const minutes = Number(select.value);
    const next = FEED_INTERVAL_MINUTES.find((allowed) => allowed === minutes);
    if (next === undefined || previous === null || this.intervalSaving()) {
      if (previous !== null) select.value = String(previous);
      return;
    }
    this.intervalError.set(null);
    this.intervalSaving.set(true);
    try {
      const stored = await this.repo.setSettings({ feedIntervalMinutes: next });
      this.interval.set(stored.feedIntervalMinutes);
      select.value = String(stored.feedIntervalMinutes);
    } catch (cause) {
      // The displayed value stays the one Rust holds.
      select.value = String(previous);
      this.intervalError.set(cause);
    } finally {
      this.intervalSaving.set(false);
      // A disabled select loses the focus: give it back, unless the user moved on to another control.
      this.afterRender(() => {
        const control = this.element('net-interval');
        const active = this.host.nativeElement.ownerDocument.activeElement;
        const ownerBody = this.host.nativeElement.ownerDocument.body;
        return active === null || active === ownerBody || active === control ? control : null;
      });
    }
  }

  protected errorKey(error: unknown): string {
    return netAccessErrorKey(error);
  }

  protected flashClass(error: unknown): string {
    return flashClass(netAccessErrorSeverity(error));
  }

  protected formValue(field: TextField): string {
    return this.form()?.[field] ?? '';
  }

  protected openAdd(): void {
    this.returnTo = { control: 'net-add', id: null };
    this.editing.set(null);
    this.resetMessages();
    this.form.set(emptyForm());
    this.focusFirstField();
  }

  protected openEdit(target: NetTarget): void {
    this.returnTo = { control: 'net-target-edit', id: target.id };
    this.editing.set(target);
    this.resetMessages();
    this.form.set(formFromTarget(target));
    this.focusFirstField();
  }

  protected closeForm(): void {
    if (this.saving()) return;
    this.endForm();
  }

  private endForm(): void {
    this.form.set(null);
    this.editing.set(null);
    this.resetMessages();
    this.restoreFocus();
  }

  protected setMode(mode: NetFormMode): void {
    this.form.update((f) => {
      if (f === null || f.mode === mode) return f;
      // Never leave a disabled choice selected (a feed cannot become a probe: wrong_kind).
      const kind = this.kindDisabled(f.kind)
        ? (FORM_KINDS.find((k) => !this.kindDisabled(k)) ?? f.kind)
        : f.kind;
      // The Minecraft choice follows the mode change (kind <-> protocol).
      const protocol: NetLanProtocol =
        mode === 'lan' && kind === 'minecraft_probe' ? 'minecraft' : f.protocol;
      const nextKind: NetFormKind =
        mode === 'internet' && f.protocol === 'minecraft' && !this.kindDisabled('minecraft_probe')
          ? 'minecraft_probe'
          : kind;
      return {
        ...f,
        mode,
        kind: nextKind,
        protocol,
        port:
          mode === 'lan' && f.port === ''
            ? protocol === 'minecraft'
              ? DEFAULT_MINECRAFT_PORT
              : DEFAULT_LAN_PORT
            : f.port,
      };
    });
  }

  protected kindDisabled(kind: NetFormKind): boolean {
    const editing = this.editing();
    if (editing === null) return false;
    return (editing.kind === 'feed') !== (kind === 'feed');
  }

  protected onText(field: TextField, event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.form.update((f) => (f === null ? f : { ...f, [field]: value }));
  }

  protected onKind(event: Event): void {
    const kind = (event.target as HTMLSelectElement).value as NetFormKind;
    this.form.update((f) =>
      f === null
        ? f
        : {
            ...f,
            kind,
            port: kind === 'minecraft_probe' && f.port === '' ? DEFAULT_MINECRAFT_PORT : f.port,
          },
    );
  }

  protected onProtocol(event: Event): void {
    const protocol = (event.target as HTMLSelectElement).value as NetLanProtocol;
    this.form.update((f) => {
      if (f === null) return f;
      // Follows the usual default port, but never overwrites a port the user changed.
      const port =
        protocol === 'minecraft' && (f.port === '80' || f.port === '443' || f.port === '')
          ? DEFAULT_MINECRAFT_PORT
          : protocol === 'https' && (f.port === '80' || f.port === DEFAULT_MINECRAFT_PORT)
            ? '443'
            : protocol === 'http' && (f.port === '443' || f.port === DEFAULT_MINECRAFT_PORT)
              ? '80'
              : f.port;
      return { ...f, protocol, port };
    });
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    const form = this.form();
    if (form === null || this.saving()) return;
    const editing = this.editing();
    const built = buildInput(form, { requireLabel: editing !== null });
    this.formError.set(null);
    if (!built.ok) {
      this.fieldError.set(built.field);
      return;
    }
    this.fieldError.set(null);
    this.saving.set(true);
    try {
      if (editing === null) {
        this.awaitingDialog.set(true);
        const created = await this.repo.request(built.input);
        this.targets.update((list) => [...list, created]);
      } else {
        const original = buildInput(formFromTarget(editing));
        const sameIdentity = original.ok && identityOf(original.input) === identityOf(built.input);
        if (!sameIdentity) {
          // The identity changes: Rust asks for consent again (native dialog).
          this.awaitingDialog.set(true);
          const input = withRefreshedDefaultLabel(editing, built.input);
          this.replace(await this.repo.update(editing.id, input));
        } else if (built.input.label !== undefined && built.input.label !== editing.label) {
          // Label only: no dialog.
          this.replace(await this.repo.rename(editing.id, built.input.label));
        }
      }
      this.endForm();
    } catch (cause) {
      const field =
        cause instanceof NetAccessError && cause.kind === 'invalid_input'
          ? formFieldFor(form, cause.field)
          : null;
      if (field !== null) this.fieldError.set(field);
      else this.formError.set(cause);
      // The target vanished under us: the list is stale.
      if (cause instanceof NetAccessError && cause.kind === 'not_found') void this.refreshQuietly();
    } finally {
      this.awaitingDialog.set(false);
      this.saving.set(false);
    }
  }

  protected askRemove(target: NetTarget): void {
    this.returnTo = { control: 'net-target-remove', id: target.id };
    this.removeError.set(null);
    this.confirmingId.set(target.id);
    this.afterRender(() => this.control('net-remove-no', target.id));
  }

  protected cancelRemove(): void {
    this.confirmingId.set(null);
    this.restoreFocus();
  }

  protected async confirmRemove(target: NetTarget): Promise<void> {
    if (this.removing()) return;
    this.removeError.set(null);
    this.removing.set(true);
    try {
      await this.repo.remove(target.id);
      this.targets.update((list) => list.filter((t) => t.id !== target.id));
      if (this.editing()?.id === target.id) {
        this.form.set(null);
        this.editing.set(null);
      }
    } catch (cause) {
      this.removeError.set(cause);
    } finally {
      this.removing.set(false);
      this.confirmingId.set(null);
      this.restoreFocus();
    }
  }

  private replace(updated: NetTarget): void {
    this.targets.update((list) => list.map((t) => (t.id === updated.id ? updated : t)));
  }

  private async refreshQuietly(): Promise<void> {
    try {
      this.targets.set(await this.repo.list());
    } catch {
      // The form error is already shown.
    }
  }

  private resetMessages(): void {
    this.fieldError.set(null);
    this.formError.set(null);
    this.removeError.set(null);
    this.confirmingId.set(null);
  }

  // ---- Focus ----------------------------------------------------------------------------------

  private afterRender(find: () => HTMLElement | null): void {
    afterNextRender(() => find()?.focus(), { injector: this.injector });
  }

  private element(focusKey: string): HTMLElement | null {
    return this.host.nativeElement.querySelector<HTMLElement>(`[data-focus-key="${focusKey}"]`);
  }

  /** A control of the row of target `id`. */
  private control(focusKey: string, id: string | null): HTMLElement | null {
    if (id === null) return this.element(focusKey);
    const row = Array.from(
      this.host.nativeElement.querySelectorAll<HTMLElement>('[data-target-id]'),
    ).find((li) => li.dataset['targetId'] === id);
    return row?.querySelector<HTMLElement>(`[data-focus-key="${focusKey}"]`) ?? null;
  }

  private focusFirstField(): void {
    this.afterRender(
      () => this.element('net-form')?.querySelector<HTMLElement>('select, input') ?? null,
    );
  }

  /** The control that opened the form or the confirmation, else a stable element. */
  private restoreFocus(): void {
    const { control, id } = this.returnTo;
    this.afterRender(
      () =>
        this.control(control, id) ??
        this.element('net-add') ??
        this.host.nativeElement.querySelector<HTMLElement>('#net-access-heading'),
    );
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
