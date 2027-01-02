import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationStart, Router } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { CLOCK, type SoundAlert, type SoundAlertKey } from '../../data';
import { AppLock } from '../lock/app-lock';
import { TimeDisplay } from '../time/time-display';
import { UserTimeZone } from '../time/time-zone';
import { toLocalDate } from '../time/zoned';
import { ignoreKeyRepeat } from './gesture-guard';
import {
  fullLabel,
  isMissed,
  labelText,
  ringingLabel,
  type SoundFormat,
  type SoundLabel,
  zoneSuffix,
} from './sound-label';
import { SoundStore, alertKey, keyId } from './sound.store';

/** Most lines one read returns (spec reliable-reminders 4.4). */
const READ_MAX = 200;
/** Closer of the group of missed reminders. */
const MISSED_ID = 'missed';

/** Closes lines from a click, as the bar does; false when nothing was closed. */
export type CloseLines = (event: MouseEvent, keys: readonly SoundAlertKey[]) => Promise<boolean>;

interface Line {
  readonly id: string;
  readonly label: SoundLabel;
  /** What "Fermer : …" names. */
  readonly closeName: string;
  readonly ringing: boolean;
  readonly skipped: number;
  readonly keys: readonly SoundAlertKey[];
}

interface MissedLine {
  readonly id: string;
  readonly label: SoundLabel;
  readonly planned: string;
  readonly skipped: number;
}

interface ListView {
  readonly lines: readonly Line[];
  readonly missed: readonly MissedLine[];
  readonly missedKeys: readonly SoundAlertKey[];
  readonly keys: readonly SoundAlertKey[];
  readonly total: number;
}

/**
 * What the texts of the bar and of the list need (`sound-label.ts`). Call it in an injection
 * context, then call the result on every computation: "today" moves at midnight.
 */
export function injectSoundFormat(): () => SoundFormat {
  const transloco = inject(TranslocoService);
  const display = inject(TimeDisplay);
  const userZone = inject(UserTimeZone);
  const clock = inject(CLOCK);
  return () => {
    const zone = userZone.id();
    return {
      t: (key, params) => transloco.translate(key, params),
      time: (instant) => display.formatInstant(instant, 'time'),
      day: (instant) => toLocalDate(instant, zone),
      date: (date, style) => display.formatLocalDate(date, style),
      today: toLocalDate(clock.nowIso(), zone),
      userZone: zone,
    };
  };
}

/**
 * The list of the open lines (spec reliable-reminders 5.1), a panel under the sound bar. It exists
 * only while open: its global listeners live and die with it. It is hidden by its bar.
 */
@Component({
  selector: 'app-sound-list',
  imports: [TranslocoPipe],
  host: { class: 'contents' },
  template: `
    <section
      #panel
      id="sound-list"
      popover="manual"
      class="fixed inset-auto top-9 right-4 m-0 flex max-h-[min(320px,60dvh)] w-[min(480px,calc(100vw-88px))] flex-col overflow-hidden rounded-box border border-default bg-canvas p-0 text-fg shadow-floating"
      aria-labelledby="sound-list-title"
      data-testid="sound-list"
    >
      <div class="flex flex-none items-center gap-2 border-b border-default py-1 pr-1 pl-3">
        <h2
          #title
          id="sound-list-title"
          tabindex="-1"
          class="min-w-0 flex-1 truncate font-semibold"
        >
          {{ 'sound.list.title' | transloco }}
        </h2>
        <button
          type="button"
          class="btn btn-invisible btn-icon btn-compact flex-none"
          data-testid="sound-list-hide"
          [attr.aria-label]="'sound.list.hide' | transloco"
          [attr.title]="'sound.list.hide' | transloco"
          (keydown)="ignoreKeyRepeat($event)"
          (click)="dismissed.emit(true)"
        >
          <i class="pi pi-times" aria-hidden="true"></i>
        </button>
      </div>

      @if (view(); as view) {
        <div class="min-h-0 overflow-y-auto" data-testid="sound-list-scroll">
          @if (view.total > readMax) {
            <p class="px-3 py-1 text-xs text-fg-muted" data-testid="sound-list-newest">
              {{ 'sound.list.newest' | transloco: { total: view.total } }}
            </p>
          }
          @if (view.lines.length > 0) {
            <ul class="divide-y divide-muted">
              @for (line of view.lines; track line.id) {
                <li class="flex items-start gap-2 py-1 pr-1 pl-3" data-testid="sound-list-line">
                  <p class="min-w-0 flex-1 py-1 break-words" data-testid="sound-list-text">
                    {{ line.label.prefix }}<bdi>{{ line.label.name }}</bdi
                    >{{ line.label.suffix }}
                  </p>
                  @if (line.skipped > 0) {
                    <span
                      class="flex-none py-1 text-xs text-fg-muted tabular-nums"
                      data-testid="sound-list-skipped"
                    >
                      <span aria-hidden="true">{{
                        'sound.list.skipped' | transloco: { count: line.skipped }
                      }}</span>
                      <span class="sr-only">{{ skippedText(line.skipped) }}</span>
                    </span>
                  }
                  @if (line.ringing) {
                    <span
                      class="flex-none py-1 text-xs text-fg-muted"
                      data-testid="sound-list-ringing"
                      >{{ 'sound.list.ringing' | transloco }}</span
                    >
                  }
                  <button
                    type="button"
                    class="btn btn-compact flex-none"
                    data-testid="sound-list-close"
                    [attr.data-closer]="line.id"
                    [attr.aria-label]="('sound.list.closeOf' | transloco) + line.closeName"
                    [attr.title]="'sound.closeTitle' | transloco"
                    [disabled]="lock.isLocked()"
                    (keydown)="ignoreKeyRepeat($event)"
                    (click)="close($event, line.id, line.keys)"
                  >
                    {{ 'sound.close' | transloco }}
                  </button>
                </li>
              }
            </ul>
          }
          @if (view.missed.length > 0) {
            <div data-testid="sound-list-missed">
              <div
                class="flex items-center gap-2 border-y border-default bg-canvas-subtle py-1 pr-1 pl-3"
                data-testid="sound-list-missed-head"
              >
                <h3 class="min-w-0 flex-1 text-xs font-semibold">
                  {{ 'sound.list.missed' | transloco }}
                </h3>
                <button
                  type="button"
                  class="btn btn-compact flex-none"
                  data-testid="sound-list-close-missed"
                  [attr.data-closer]="missedId"
                  [attr.aria-label]="'sound.list.closeMissed' | transloco"
                  [attr.title]="'sound.closeTitle' | transloco"
                  [disabled]="lock.isLocked()"
                  (keydown)="ignoreKeyRepeat($event)"
                  (click)="close($event, missedId, view.missedKeys)"
                >
                  {{ 'sound.close' | transloco }}
                </button>
              </div>
              <ul class="divide-y divide-muted">
                @for (line of view.missed; track line.id) {
                  <li class="px-3 py-1" data-testid="sound-list-missed-line">
                    <p class="break-words">
                      {{ line.label.prefix }}<bdi>{{ line.label.name }}</bdi
                      >{{ line.label.suffix }}
                    </p>
                    <p class="text-xs text-fg-muted tabular-nums">
                      <span>{{ line.planned }}</span>
                      @if (line.skipped > 0) {
                        <span class="ml-2" data-testid="sound-list-skipped">
                          <span aria-hidden="true">{{
                            'sound.list.skipped' | transloco: { count: line.skipped }
                          }}</span>
                          <span class="sr-only">{{ skippedText(line.skipped) }}</span>
                        </span>
                      }
                    </p>
                  </li>
                }
              </ul>
            </div>
          }
        </div>
        @if (view.keys.length > 0) {
          <div class="flex flex-none justify-end border-t border-default py-1 pr-1">
            <button
              type="button"
              class="btn btn-compact"
              data-testid="sound-list-close-all"
              [attr.title]="'sound.closeTitle' | transloco"
              [disabled]="lock.isLocked()"
              (keydown)="ignoreKeyRepeat($event)"
              (click)="close($event, null, view.keys)"
            >
              {{ 'sound.closeAll' | transloco }}
            </button>
          </div>
        }
      }
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SoundListComponent {
  /** The bar closes: one guard, one error message. */
  readonly closeLines = input.required<CloseLines>();
  /** Asks the bar to hide the list; true when the focus has to be given back. */
  readonly dismissed = output<boolean>();

  private readonly store = inject(SoundStore);
  private readonly transloco = inject(TranslocoService);
  private readonly format = injectSoundFormat();
  private readonly document = inject(DOCUMENT);
  protected readonly lock = inject(AppLock);
  protected readonly ignoreKeyRepeat = ignoreKeyRepeat;
  protected readonly readMax = READ_MAX;
  protected readonly missedId = MISSED_ID;

  private readonly panel = viewChild.required<ElementRef<HTMLElement>>('panel');
  private readonly title = viewChild.required<ElementRef<HTMLElement>>('title');

  protected readonly view = computed<ListView | null>(() => {
    const state = this.store.state();
    if (state === null) return null;
    const format = this.format();
    const missed = state.alerts.filter(isMissed);
    return {
      lines: state.alerts.filter((a) => !isMissed(a)).map((a) => line(a, format)),
      missed: missed.map((a) => this.missedLine(a, format)),
      missedKeys: missed.map(alertKey),
      keys: state.alerts.map(alertKey),
      total: state.total,
    };
  });

  constructor() {
    const listeners = new AbortController();
    // Capture on the document: Escape must not reach the dialog under the list, wherever the
    // focus is (the dialogs of Homebase listen on the document themselves).
    this.document.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.dismissed.emit(true);
      },
      { capture: true, signal: listeners.signal },
    );
    inject(DestroyRef).onDestroy(() => listeners.abort());
    inject(Router)
      .events.pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (event instanceof NavigationStart) this.dismissed.emit(false);
      });
    afterNextRender(() => {
      try {
        this.panel().nativeElement.showPopover();
      } catch {
        // No Popover API: the classes alone place it.
      }
      this.title().nativeElement.focus();
    });
  }

  protected skippedText(count: number): string {
    const key = count === 1 ? 'sound.list.skippedTextOne' : 'sound.list.skippedTextMany';
    return this.transloco.translate(key, { count });
  }

  /** `closer` is the clicked "Fermer", null for "Tout fermer". */
  protected async close(
    event: MouseEvent,
    closer: string | null,
    keys: readonly SoundAlertKey[],
  ): Promise<void> {
    const button = event.currentTarget as HTMLElement;
    const order = this.closers().map((b) => b.dataset['closer'] ?? '');
    if (!(await this.closeLines()(event, keys))) return;
    if (this.document.activeElement !== button) return;
    this.focusAfter(closer, order);
  }

  /**
   * The next "Fermer", else the previous one, else the title. Called before the closed line leaves
   * the page; with nothing left the bar hides the list and places the focus.
   */
  private focusAfter(closer: string | null, order: readonly string[]): void {
    const state = this.store.state();
    if (state === null || state.total <= 0) return;
    const left = new Set<string>(state.alerts.filter((a) => !isMissed(a)).map(keyId));
    if (state.alerts.some(isMissed)) left.add(MISSED_ID);
    let next: string | undefined;
    if (closer !== null) {
      const at = order.indexOf(closer);
      next = [...order.slice(at + 1), ...order.slice(0, at).reverse()].find((id) => left.has(id));
    }
    const target = this.closers().find((b) => b.dataset['closer'] === next);
    (target ?? this.title().nativeElement).focus();
  }

  private closers(): HTMLElement[] {
    return Array.from(this.panel().nativeElement.querySelectorAll<HTMLElement>('[data-closer]'));
  }

  private missedLine(alert: SoundAlert, f: SoundFormat): MissedLine {
    const date = f.date(f.day(alert.dueAt), 'weekday-day-month');
    let planned = this.transloco.translate('sound.list.planned', {
      date,
      time: f.time(alert.dueAt),
    });
    planned += zoneSuffix(alert, f);
    return {
      id: keyId(alert),
      label: ringingLabel(alert, f),
      planned,
      skipped: skipped(alert),
    };
  }
}

function line(alert: SoundAlert, f: SoundFormat): Line {
  return {
    id: keyId(alert),
    label: fullLabel(alert, f),
    closeName: labelText(ringingLabel(alert, f)),
    ringing: alert.leftMs !== null,
    skipped: skipped(alert),
    keys: [alertKey(alert)],
  };
}

/** A habit never counts its skipped occurrences. */
function skipped(alert: SoundAlert): number {
  return alert.kind === 'reminder' && !alert.habit ? alert.skippedCount : 0;
}
