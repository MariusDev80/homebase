import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { type InstantIso, type SoundAlert, type SoundAlertKey, type SoundState } from '../../data';
import { AppLock } from '../lock/app-lock';
import { durationBetween } from '../time/zoned';
import { ignoreKeyRepeat } from './gesture-guard';
import {
  fullLabel,
  isMissed,
  labelText,
  ringingLabel,
  shortLabel,
  type SoundLabel,
} from './sound-label';
import { SoundListComponent, injectSoundFormat, type CloseLines } from './sound-list.component';
import { SoundStore, alertKey, keyId } from './sound.store';

/** Names written after "Sonne : " (spec 5.1). */
const NAMED_MAX = 3;
/** Time the live region stays empty before an identical announcement. */
const ANNOUNCE_GAP_MS = 100;
const HELD_KEYS: ReadonlySet<string> = new Set(['Enter', ' ', 'Escape']);

interface Segment {
  readonly id: string;
  readonly label: SoundLabel;
  /** Hidden in a narrow bar. */
  readonly wideOnly: boolean;
}

interface Others {
  readonly wide: number;
  readonly narrow: number;
}

interface RingingView {
  readonly segments: readonly Segment[];
  readonly others: number;
  readonly named: readonly SoundAlertKey[];
}

interface SilentView {
  readonly segments: readonly Segment[];
  readonly others: Others;
  readonly keys: readonly SoundAlertKey[];
  readonly closeAll: boolean;
}

type ErrorKey = 'stopError' | 'closeAfterStopError' | 'closeError';

/**
 * The sound bar (spec reliable-reminders 5.1), loaded on demand by the layout above the page: one
 * row of 32 px at most. While something rings its content sits in the top layer (manual popover),
 * in front of the dialogs. It never takes the focus by itself.
 */
@Component({
  selector: 'app-sound-bar',
  imports: [NgTemplateOutlet, RouterLink, SoundListComponent, TranslocoPipe],
  host: {
    class: 'block flex-none',
    '[attr.data-sound-bar]': 'visible() ? "" : null',
    '(focusin)': 'onFocusIn($event)',
    '(focusout)': 'onFocusOut($event)',
  },
  template: `
    <div role="status" class="sr-only" data-testid="sound-announce">{{ announcement() }}</div>

    @if (ringing()) {
      <!-- Keeps the room of the row in the flow. -->
      <div class="h-8" aria-hidden="true" data-testid="sound-slot"></div>
    }
    <div
      #ring
      popover="manual"
      class="fixed inset-auto top-0 right-4 m-0 flex h-8 max-w-[calc(100vw-88px)] items-center gap-2 rounded-box border border-default bg-canvas py-0 pr-0.5 pl-2 text-fg"
      [class.hidden]="!ringing()"
      data-testid="sound-ringing"
    >
      @if (ringing(); as view) {
        <i class="pi pi-bell flex-none" aria-hidden="true"></i>
        @if (error(); as key) {
          <p role="alert" class="min-w-0 truncate" data-testid="sound-error">
            {{ 'sound.' + key | transloco }}
          </p>
        } @else {
          <p class="flex min-w-0 items-baseline overflow-hidden" data-testid="sound-text">
            <span class="flex-none whitespace-pre">{{ 'sound.ringing' | transloco }}</span>
            @for (segment of view.segments; track segment.id; let first = $first) {
              <span class="contents">
                @if (!first) {
                  <span class="flex-none whitespace-pre">, </span>
                }
                <span class="flex-none whitespace-pre">{{ segment.label.prefix }}</span>
                @if (segment.label.name !== null) {
                  <bdi
                    class="max-w-max min-w-0 flex-1 truncate"
                    [attr.title]="segment.label.name"
                    >{{ segment.label.name }}</bdi
                  >
                }
                <span class="flex-none whitespace-pre">{{ segment.label.suffix }}</span>
              </span>
            }
            @if (view.others > 0) {
              <span class="flex-none whitespace-pre" data-testid="sound-others">{{
                ' ' + others(view.others)
              }}</span>
            }
          </p>
        }
        <button
          type="button"
          class="btn btn-compact flex-none"
          data-testid="sound-stop"
          [attr.title]="'sound.stopTitle' | transloco"
          (keydown)="ignoreKeyRepeat($event)"
          (click)="stop($event)"
        >
          {{ 'sound.stop' | transloco }}
        </button>
        <ng-container [ngTemplateOutlet]="listToggle" />
      }
    </div>

    @if (silent(); as view) {
      <div
        class="@container mr-4 ml-2 flex h-8 items-center gap-2 rounded-box border border-default bg-canvas pr-0.5 pl-2"
        data-testid="sound-lines"
      >
        <i class="pi pi-bell flex-none" aria-hidden="true"></i>
        @if (error(); as key) {
          <p role="alert" class="min-w-0 flex-1 truncate" data-testid="sound-error">
            {{ 'sound.' + key | transloco }}
          </p>
        } @else {
          <p class="flex min-w-0 flex-1 items-baseline overflow-hidden" data-testid="sound-text">
            @for (segment of view.segments; track segment.id; let first = $first) {
              <span
                class="contents"
                [class.@max-[60rem]:hidden]="segment.wideOnly"
                data-testid="sound-segment"
              >
                @if (!first) {
                  <span class="flex-none whitespace-pre">, </span>
                }
                <span class="flex-none whitespace-pre">{{ segment.label.prefix }}</span>
                @if (segment.label.name !== null) {
                  <bdi
                    class="max-w-max min-w-0 flex-1 truncate"
                    [attr.title]="segment.label.name"
                    >{{ segment.label.name }}</bdi
                  >
                }
                <span class="flex-none whitespace-pre">{{ segment.label.suffix }}</span>
              </span>
            }
            @if (view.others.wide > 0) {
              <span
                class="flex-none whitespace-pre @max-[60rem]:hidden"
                data-testid="sound-others-wide"
                >{{ ' ' + others(view.others.wide) }}</span
              >
            }
            @if (view.others.narrow > 0) {
              <span
                class="hidden flex-none whitespace-pre @max-[60rem]:inline"
                data-testid="sound-others-narrow"
                >{{ ' ' + others(view.others.narrow) }}</span
              >
            }
          </p>
        }
        <ng-container [ngTemplateOutlet]="listToggle" />
        @if (view.keys.length > 0) {
          <button
            type="button"
            class="btn btn-compact flex-none"
            [attr.data-testid]="view.closeAll ? 'sound-close-all' : 'sound-close'"
            [attr.title]="'sound.closeTitle' | transloco"
            [disabled]="lock.isLocked()"
            (keydown)="ignoreKeyRepeat($event)"
            (click)="close($event, view.keys)"
          >
            {{ (view.closeAll ? 'sound.closeAll' : 'sound.close') | transloco }}
          </button>
        }
        @if (muted()) {
          <a
            class="btn btn-invisible btn-icon btn-compact flex-none"
            data-testid="sound-muted-link"
            [routerLink]="lock.isLocked() ? null : '/settings'"
            fragment="sound"
            [attr.aria-disabled]="lock.isLocked() ? 'true' : null"
            [attr.aria-label]="'sound.mutedLink' | transloco"
            [attr.title]="'sound.mutedLink' | transloco"
          >
            <i class="pi pi-volume-off" aria-hidden="true"></i>
          </a>
        }
      </div>
    } @else if (muted() && !ringing()) {
      <div class="flex h-6 justify-end pr-4" data-testid="sound-muted-row">
        <a
          class="flex min-h-6 items-center gap-1 text-xs text-fg-muted"
          data-testid="sound-muted-link"
          [routerLink]="lock.isLocked() ? null : '/settings'"
          fragment="sound"
          [attr.aria-disabled]="lock.isLocked() ? 'true' : null"
          [attr.aria-label]="'sound.mutedLink' | transloco"
          [attr.title]="'sound.mutedLink' | transloco"
        >
          <i class="pi pi-volume-off" aria-hidden="true"></i>
          {{ 'sound.muted' | transloco }}
        </a>
      </div>
    }

    <ng-template #listToggle>
      @if (total() >= 2) {
        <button
          type="button"
          class="btn btn-compact flex-none"
          data-testid="sound-list-toggle"
          [attr.aria-expanded]="listOpen()"
          [attr.aria-controls]="listOpen() ? 'sound-list' : null"
          [disabled]="lock.isLocked()"
          (keydown)="ignoreKeyRepeat($event)"
          (click)="toggleList($event)"
        >
          {{ 'sound.list.show' | transloco: { total: total() } }}
        </button>
      }
    </ng-template>

    <!-- After the rows: the tab order is bar, list, page. -->
    @if (listOpen()) {
      <app-sound-list [closeLines]="closeLines" (dismissed)="hideList($event)" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SoundBarComponent {
  private readonly store = inject(SoundStore);
  private readonly transloco = inject(TranslocoService);
  private readonly format = injectSoundFormat();
  private readonly document = inject(DOCUMENT);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly lock = inject(AppLock);
  protected readonly ignoreKeyRepeat = ignoreKeyRepeat;

  private readonly ring = viewChild.required<ElementRef<HTMLElement>>('ring');

  protected readonly muted = computed(() => this.store.state()?.muted === true);
  protected readonly ringing = computed<RingingView | null>(() => {
    const state = this.store.state();
    return state === null ? null : this.ringingView(state);
  });
  protected readonly silent = computed<SilentView | null>(() => {
    const state = this.store.state();
    return state === null || this.ringing() !== null ? null : this.silentView(state);
  });
  protected readonly visible = computed(
    () => this.ringing() !== null || this.silent() !== null || this.muted(),
  );
  /** Open lines and which of them ring: an error stays until this changes or the next gesture. */
  private readonly lines = computed(() =>
    (this.store.state()?.alerts ?? []).map((a) => `${keyId(a)}:${a.leftMs !== null}`).join(),
  );
  protected readonly error = linkedSignal<string, ErrorKey | null>({
    source: this.lines,
    computation: () => null,
  });
  protected readonly announcement = signal('');

  protected readonly total = computed(() => this.store.state()?.total ?? 0);
  /** Opened by the user only; hidden with nothing to show or while the application is locked. */
  private readonly canList = computed(() => this.total() > 0 && !this.lock.isLocked());
  protected readonly listOpen = linkedSignal<boolean, boolean>({
    source: this.canList,
    computation: (can, previous) => can && (previous?.value ?? false),
  });
  protected readonly closeLines: CloseLines = (event, keys) => this.close(event, keys);

  /** Keys already announced: a line coming back after a failure is not new. */
  private readonly known = new Set<string>();
  /** Due time of the oldest line of a read cut at 200: what is older was open already. */
  private horizon: InstantIso | null = null;
  private announcedMuted: boolean | null = null;
  private speaking: ReturnType<typeof setTimeout> | undefined;

  /** The element of the bar holding the focus, and the one that had it before the bar. */
  private held: HTMLElement | null = null;
  private before: HTMLElement | null = null;

  constructor() {
    effect(() => {
      const state = this.store.state();
      if (state !== null) untracked(() => this.announce(state));
    });
    afterRenderEffect(() => {
      syncPopover(this.ring().nativeElement, this.ringing() !== null);
    });
    afterRenderEffect(() => {
      this.ringing();
      this.silent();
      this.muted();
      this.listOpen();
      untracked(() => this.giveFocusBack());
    });
    // A press elsewhere takes the focus away, even on something that cannot be focused, and hides
    // the list. The rows of the bar and the list are inside the host.
    const onPress = (event: Event): void => {
      if (this.host.nativeElement.contains(event.target as Node)) return;
      this.held = null;
      this.listOpen.set(false);
    };
    this.document.addEventListener('pointerdown', onPress, true);
    inject(DestroyRef).onDestroy(() => {
      this.document.removeEventListener('pointerdown', onPress, true);
      this.stopDroppingRepeats();
      clearTimeout(this.speaking);
    });
  }

  protected others(count: number): string {
    return this.transloco.translate(count === 1 ? 'sound.others_one' : 'sound.others_other', {
      count,
    });
  }

  protected async stop(event: MouseEvent): Promise<void> {
    // The second click of a double click silences again but closes nothing.
    const named = event.detail > 1 ? [] : (this.ringing()?.named ?? []);
    this.error.set(null);
    const result = await this.store.stop(named);
    if (result === 'stop-failed') this.error.set('stopError');
    else if (result === 'close-failed') this.error.set('closeAfterStopError');
  }

  /** false when the gesture was ignored or Rust refused. */
  protected async close(event: MouseEvent, keys: readonly SoundAlertKey[]): Promise<boolean> {
    if (this.lock.isLocked() || !this.store.guard.accepts(event)) return false;
    this.error.set(null);
    const closed = await this.store.close(keys);
    if (!closed) this.error.set('closeError');
    return closed;
  }

  protected toggleList(event: MouseEvent): void {
    // The second click of a double click would hide what the first one opened.
    if (event.detail <= 1) this.listOpen.update((open) => !open);
  }

  protected hideList(restoreFocus: boolean): void {
    if (restoreFocus) {
      this.dropKeyRepeats();
      this.focusAfterList();
    }
    this.listOpen.set(false);
  }

  /**
   * Back to "Voir la liste" or, inside an open dialog, to what had the focus there. A focus that
   * is elsewhere on the page stays there.
   */
  private focusAfterList(): void {
    const host = this.host.nativeElement;
    const active = this.document.activeElement;
    if (active !== null && active !== this.document.body && !host.contains(active)) return;
    const before = this.usableBefore();
    const target = before?.closest('[role="dialog"], [role="alertdialog"]')
      ? before
      : (this.toggle() ?? before ?? this.document.querySelector<HTMLElement>('main'));
    if (!target) return;
    target.focus();
  }

  /** The "Voir la liste" button of the row shown, if it can take the focus. */
  private toggle(): HTMLElement | null {
    return this.host.nativeElement.querySelector<HTMLElement>(
      '[data-testid="sound-list-toggle"]:not(:disabled)',
    );
  }

  private usableBefore(): HTMLElement | null {
    const before = this.before;
    return before?.isConnected && before.closest('[inert]') === null ? before : null;
  }

  protected onFocusIn(event: FocusEvent): void {
    const from = event.relatedTarget;
    // `body` is "nowhere": nothing to give the focus back to.
    if (
      from instanceof HTMLElement &&
      from !== this.document.body &&
      !this.host.nativeElement.contains(from)
    )
      this.before = from;
    else if (this.held === null) this.before = null;
    this.held = event.target as HTMLElement;
  }

  protected onFocusOut(event: FocusEvent): void {
    const to = event.relatedTarget;
    // Without a target, the element may just be disappearing: `giveFocusBack` decides.
    if (to instanceof Node && !this.host.nativeElement.contains(to)) this.held = null;
  }

  private giveFocusBack(): void {
    const held = this.held;
    if (held === null || (held.isConnected && held.closest('.hidden') === null)) return;
    const active = this.document.activeElement;
    const taken = active !== null && active !== this.document.body && active !== held;
    // "Voir la liste" moved to the other row (the sound ended or started): it keeps the focus.
    // `held` is still set here, so that `before` survives this focusin.
    const toggle = held.dataset['testid'] === 'sound-list-toggle' ? this.toggle() : null;
    if (!taken && toggle) {
      toggle.focus();
      return;
    }
    this.held = null;
    if (taken) return;
    const target = this.usableBefore() ?? this.document.querySelector<HTMLElement>('main');
    if (!target) return;
    this.dropKeyRepeats();
    target.focus();
  }

  /**
   * A key still held must not act on what just received the focus ("OK", "Terminer"): its
   * repetitions are dropped until it is released.
   */
  private dropKeyRepeats(): void {
    this.document.addEventListener('keydown', this.onRepeat, true);
    this.document.addEventListener('keyup', this.onRelease, true);
  }

  private readonly onRepeat = (event: KeyboardEvent): void => {
    // A first press: nothing was held when the focus moved (a mouse closing).
    if (!HELD_KEYS.has(event.key)) return;
    if (!event.repeat) {
      this.stopDroppingRepeats();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  private readonly onRelease = (event: KeyboardEvent): void => {
    if (HELD_KEYS.has(event.key)) this.stopDroppingRepeats();
  };

  private stopDroppingRepeats(): void {
    this.document.removeEventListener('keydown', this.onRepeat, true);
    this.document.removeEventListener('keyup', this.onRelease, true);
  }

  private ringingView(state: SoundState): RingingView | null {
    const ringing = state.alerts.filter((a) => a.leftMs !== null);
    if (ringing.length === 0) return null;
    const format = this.format();
    const named = ringing.slice(0, NAMED_MAX);
    return {
      segments: named.map((a) => segment(a, ringingLabel(a, format))),
      others: ringing.length - named.length,
      named: named.map(alertKey),
    };
  }

  private silentView(state: SoundState): SilentView | null {
    const { alerts, total } = state;
    if (total <= 0) return null;
    // Everything read was closed and the next read is not there yet: the others stay counted.
    if (alerts.length === 0) {
      return { segments: [], others: { wide: total, narrow: total }, keys: [], closeAll: true };
    }
    const format = this.format();
    const missed = alerts.filter(isMissed);
    const lines = alerts.filter((a) => !isMissed(a));
    const none: Others = { wide: 0, narrow: 0 };
    if (total === 1) {
      const only = alerts[0];
      return {
        segments: [segment(only, fullLabel(only, format))],
        others: none,
        keys: [alertKey(only)],
        closeAll: false,
      };
    }
    const summary: Segment[] = [];
    if (missed.length > 0) {
      summary.push({
        id: 'summary',
        label: { prefix: this.summaryText(state, missed.length), name: null, suffix: '' },
        wideOnly: false,
      });
    }
    if (lines.length === 0) {
      return { segments: summary, others: none, keys: missed.map(alertKey), closeAll: false };
    }
    const recent = lines.slice(0, 2);
    const unwritten = total - missed.length;
    return {
      segments: [
        ...summary,
        ...recent.map((a, index) => ({
          ...segment(a, shortLabel(a, format)),
          wideOnly: index > 0,
        })),
      ],
      others: { wide: unwritten - recent.length, narrow: unwritten - 1 },
      keys: alerts.map(alertKey),
      closeAll: true,
    };
  }

  /** "3 rappels manqués"; "200+" when the read was cut. */
  private summaryText(state: SoundState, count: number): string {
    const cut = state.total > state.alerts.length;
    if (count === 1 && !cut) return this.transloco.translate('sound.missed.one');
    return this.transloco.translate('sound.missed.many', { count: `${count}${cut ? '+' : ''}` });
  }

  /** Speaks for what the bar shows first, then for new lines, and for the mute changing. */
  private announce(state: SoundState): void {
    const first = this.announcedMuted === null;
    const parts: string[] = [];
    if (state.muted !== (this.announcedMuted ?? false)) {
      parts.push(
        this.transloco.translate(state.muted ? 'sound.announce.muted' : 'sound.announce.unmuted'),
      );
    }
    this.announcedMuted = state.muted;
    const unknown = state.alerts.filter((a) => !this.known.has(keyId(a)));
    for (const alert of unknown) this.known.add(keyId(alert));
    const horizon = this.horizon;
    const fresh = unknown.filter((a) => horizon === null || durationBetween(horizon, a.dueAt) > 0);
    const last = state.alerts.at(-1);
    if (state.total <= state.alerts.length) this.horizon = null;
    else if (last) this.horizon = last.dueAt;
    if (first) {
      parts.push(...this.shownTexts(state));
    } else if (fresh.length > 0) {
      const format = this.format();
      const missed = fresh.filter(isMissed);
      // The missed reminders are spoken as the row writes them: one line for all.
      if (missed.length === 1 && state.total === 1) {
        parts.push(labelText(fullLabel(missed[0], format)));
      } else if (missed.length > 0) {
        parts.push(this.summaryText(state, state.alerts.filter(isMissed).length));
      }
      for (const alert of fresh) {
        if (!isMissed(alert)) parts.push(labelText(fullLabel(alert, format)));
      }
      if (fresh.some((a) => a.leftMs !== null)) {
        parts.push(this.transloco.translate('sound.announce.stopButton'));
      }
    }
    if (parts.length > 0) this.speak(parts.join('. '));
  }

  /** What the row writes (wide bar), each line in full. */
  private shownTexts(state: SoundState): string[] {
    const format = this.format();
    const full = (a: SoundAlert): string => labelText(fullLabel(a, format));
    const ringing = state.alerts.filter((a) => a.leftMs !== null);
    const parts: string[] = [];
    let others = 0;
    if (ringing.length > 0) {
      parts.push(...ringing.slice(0, NAMED_MAX).map(full));
      others = ringing.length - parts.length;
    } else if (state.total === 1) {
      return state.alerts.map(full);
    } else {
      const missed = state.alerts.filter(isMissed);
      const recent = state.alerts.filter((a) => !isMissed(a)).slice(0, 2);
      if (missed.length > 0) parts.push(this.summaryText(state, missed.length));
      parts.push(...recent.map(full));
      if (recent.length > 0) others = state.total - missed.length - recent.length;
    }
    if (others > 0) parts.push(this.others(others));
    if (ringing.length > 0) parts.push(this.transloco.translate('sound.announce.stopButton'));
    return parts;
  }

  /** A live region says nothing when its text does not change: emptied first in that case. */
  private speak(text: string): void {
    clearTimeout(this.speaking);
    if (this.announcement() !== text) {
      this.announcement.set(text);
      return;
    }
    this.announcement.set('');
    this.speaking = setTimeout(() => this.announcement.set(text), ANNOUNCE_GAP_MS);
  }
}

function segment(alert: SoundAlert, label: SoundLabel): Segment {
  return { id: keyId(alert), label, wideOnly: false };
}

/** Same as the search widget: without the Popover API the classes alone place and hide it. */
function syncPopover(element: HTMLElement, open: boolean): void {
  try {
    const shown = element.matches(':popover-open');
    if (open && !shown) element.showPopover();
    else if (!open && shown) element.hidePopover();
  } catch {
    // No Popover API.
  }
}
