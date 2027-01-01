import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  effect,
  inject,
  linkedSignal,
  untracked,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { WidgetAddFlow } from '../dashboard/widget-add-flow';
import { AppLock } from '../lock/app-lock';
import {
  DashboardAsker,
  TrashChooserDialogComponent,
  focusAfterDialog,
} from './trash-chooser-dialog.component';
import {
  TooManyOfTypeError,
  tooManyText,
  TrashRestoreFlow,
  restoreFailure,
  type RestoreFailure,
} from './trash-restore-flow';
import { TrashService, type UndoFailure } from './trash.service';
import { UndoNotice, type Notice } from './undo-notice';

/** Time the banner stays when it has neither the focus nor the pointer. */
export const UNDO_BANNER_MS = 10_000;

interface ErrorText {
  readonly key: string;
  readonly params?: Record<string, string>;
}

const FAILURE_KEYS: Record<UndoFailure | RestoreFailure, string> = {
  'home-missing': 'trash.undo.homeMissing',
  'max-instances': 'trash.undo.maxInstances',
  'no-dashboard': 'trash.undo.noDashboard',
  'too-many': 'trash.undo.tooMany',
  limit: 'trash.undo.limit',
  gone: 'trash.undo.gone',
  failed: 'trash.undo.failed',
};

/** Input types where Ctrl+Z has no text to undo. */
const NON_TEXT_INPUTS = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

/**
 * The undo banner (spec trash 6.2), loaded on demand by the layout, which holds the `status` live
 * region around it. It never takes the focus. A failure stays until it is closed.
 */
@Component({
  selector: 'app-undo-banner',
  imports: [TranslocoPipe, RouterLink, TrashChooserDialogComponent],
  template: `
    @if (notices.current() || notices.failure() || notices.moved()) {
      <div
        #box
        class="pointer-events-auto flex max-w-full flex-wrap items-center gap-3 rounded-box border border-default bg-canvas px-4 py-2 text-fg shadow-floating"
        data-testid="undo-banner"
        (mouseenter)="setHovered(true)"
        (mouseleave)="setHovered(false)"
        (focusin)="setFocused(true)"
        (focusout)="onFocusOut($event, box)"
      >
        @if (notices.current(); as n) {
          <!-- A new paragraph for each deletion: the same words are announced again. -->
          @for (groupId of [n.groupId]; track groupId) {
            <p class="min-w-0 break-words" data-testid="undo-message">
              @if (n.kind === 'import') {
                {{ 'trash.import.message' | transloco }}
              } @else {
                {{ 'trash.undo.' + n.kind | transloco: { name: n.name } }}
              }
            </p>
          }
          <button
            #actionButton
            type="button"
            class="btn btn-compact"
            data-testid="undo-action"
            (click)="undo()"
          >
            {{ (n.kind === 'import' ? 'trash.import.action' : 'trash.undo.action') | transloco }}
          </button>
          @if (n.kind !== 'import') {
            <span class="text-xs text-fg-muted">{{ 'trash.undo.hint' | transloco }}</span>
          }
          @if (error(); as e) {
            <p class="flash flash-danger basis-full" data-testid="undo-error">
              <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
              {{ e.key | transloco: e.params }}
              <a
                routerLink="/settings"
                fragment="trash"
                class="font-semibold underline"
                data-testid="undo-trash-link"
                >{{ 'trash.undo.openTrash' | transloco }}</a
              >
            </p>
          }
        }
        @if (notices.moved(); as moved) {
          <p class="min-w-0 break-words" data-testid="undo-moved">
            {{ moved.key | transloco: { name: moved.name } }}
          </p>
        }
        @if (notices.failure(); as key) {
          <p
            class="flash flash-danger min-w-0"
            [class.basis-full]="notices.current() !== null"
            data-testid="undo-failure"
          >
            <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
            {{ key | transloco }}
          </p>
        }
        <button
          #closeButton
          type="button"
          class="btn btn-invisible btn-icon btn-compact"
          data-testid="undo-close"
          [attr.aria-label]="'trash.undo.close' | transloco"
          [attr.title]="'trash.undo.close' | transloco"
          (click)="close()"
        >
          <i class="pi pi-times" aria-hidden="true"></i>
        </button>
      </div>
    }
    @if (asker.choice(); as choice) {
      <app-trash-chooser-dialog [choice]="choice" (answered)="asker.answer($event)" />
    }
  `,
  host: { class: 'contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UndoBannerComponent {
  protected readonly notices = inject(UndoNotice);
  private readonly trash = inject(TrashService);
  private readonly flow = inject(TrashRestoreFlow);
  protected readonly asker = new DashboardAsker();
  private readonly actionButton = viewChild<ElementRef<HTMLButtonElement>>('actionButton');
  private readonly lock = inject(AppLock);
  private readonly addFlow = inject(WidgetAddFlow);
  private readonly closeButton = viewChild<ElementRef<HTMLButtonElement>>('closeButton');

  /** Reset by every new notice. */
  protected readonly error = linkedSignal<unknown, ErrorText | null>({
    source: () => this.notices.current(),
    computation: () => null,
  });

  private readonly injector = inject(Injector);
  private readonly transloco = inject(TranslocoService);
  private tooMany: ErrorText | null = null;
  private hovered = false;
  private focused = false;
  private restoring = false;
  private remaining = UNDO_BANNER_MS;
  private startedAt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    effect(() => {
      const notice = this.notices.current();
      untracked(() => {
        this.pause();
        this.remaining = UNDO_BANNER_MS;
        // A removed element reports neither mouseleave nor focusout: only "Fermer" survives
        // the notice, beside a failure.
        if (notice === null) {
          this.focused = this.closeButton()?.nativeElement === document.activeElement;
          if (this.notices.failure() === null) this.hovered = this.focused = false;
        }
        this.resume();
      });
    });
    // The place of a restored widget is said, then leaves like the undo does.
    effect((onCleanup) => {
      if (!this.notices.moved()) return;
      const timer = setTimeout(() => this.notices.moved.set(null), UNDO_BANNER_MS);
      onCleanup(() => clearTimeout(timer));
    });
    const onKeydown = (event: KeyboardEvent): void => this.onKeydown(event);
    document.addEventListener('keydown', onKeydown);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('keydown', onKeydown);
      this.asker.answer(null);
      this.pause();
    });
  }

  protected setHovered(hovered: boolean): void {
    this.hovered = hovered;
    this.update();
  }

  protected setFocused(focused: boolean): void {
    this.focused = focused;
    this.update();
  }

  protected onFocusOut(event: FocusEvent, box: HTMLElement): void {
    if (!(event.relatedTarget instanceof Node && box.contains(event.relatedTarget))) {
      this.setFocused(false);
    }
  }

  protected close(): void {
    this.hovered = this.focused = false;
    this.notices.current.set(null);
    this.notices.failure.set(null);
    this.notices.moved.set(null);
    this.addFlow.focusTrigger();
  }

  protected async undo(): Promise<void> {
    const notice = this.notices.current();
    if (!notice || this.restoring) return;
    await this.runUndo(notice);
  }

  private async runUndo(notice: Notice): Promise<void> {
    this.restoring = true;
    this.pause();
    this.error.set(null);
    let failure =
      notice.kind === 'import' ? await this.choose(notice) : await this.trash.undo(notice);
    let chosen = notice.kind === 'import';
    // No dashboard can take it back by itself: the user chooses one.
    if (failure === 'home-missing' || failure === 'max-instances') {
      chosen = true;
      failure = await this.choose(notice);
    }
    this.restoring = false;
    // Replaced by another deletion meanwhile: that one keeps the banner.
    if (this.notices.current() !== notice) {
      this.resume();
      return;
    }
    if (failure === 'cancelled') {
      this.resume();
      focusAfterDialog(this.injector, () => this.actionButton()?.nativeElement);
      return;
    }
    if (failure === null) this.notices.current.set(null);
    else {
      const text = failure === 'too-many' ? this.tooMany : null;
      this.error.set(text ?? { key: FAILURE_KEYS[failure] });
      // The choice of a dashboard took the focus with it.
      if (chosen) focusAfterDialog(this.injector, () => this.actionButton()?.nativeElement);
    }
  }

  /** Restores through the choice of a dashboard; 'cancelled' leaves the group in the trash. */
  private async choose(notice: Notice): Promise<RestoreFailure | 'cancelled' | null> {
    try {
      const result = await this.flow.restore(notice.groupId, this.asker.ask);
      if (!result) return 'cancelled';
      const [first] = result.widgets;
      if (notice.kind === 'widget' && first) {
        await this.trash.followRestored(first, notice.dashboardId);
      } else {
        this.addFlow.focusTrigger();
      }
      return null;
    } catch (error: unknown) {
      console.error('Could not restore from the trash', error);
      if (error instanceof TooManyOfTypeError) {
        this.tooMany = tooManyText(error, this.transloco);
      }
      return restoreFailure(error);
    }
  }

  private update(): void {
    if (this.hovered || this.focused) this.pause();
    else this.resume();
  }

  private pause(): void {
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.remaining = Math.max(0, this.remaining - (performance.now() - this.startedAt));
  }

  /** Counts down only a notice that can still be undone, left alone. */
  private resume(): void {
    const notice = this.notices.current();
    if (this.timer !== undefined || this.hovered || this.focused || this.restoring) return;
    if (!notice || this.error() !== null) return;
    this.startedAt = performance.now();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.notices.current.set(null);
    }, this.remaining);
  }

  /** Ctrl+Z undoes the deletion, except where it already has a meaning. */
  private onKeydown(event: KeyboardEvent): void {
    if (event.key.toLowerCase() !== 'z' || !(event.ctrlKey || event.metaKey)) return;
    if (event.shiftKey || event.altKey || event.repeat || event.defaultPrevented) return;
    const notice = this.notices.current();
    // Recovering what an import replaced is no undo: the button only.
    if (!notice || notice.kind === 'import') return;
    if (this.lock.isLocked() || isTextEntry(event.target) || isInModal(event.target)) return;
    event.preventDefault();
    void this.undo();
  }
}

/** A text field keeps its own undo. */
function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(target.type);
  return (
    target instanceof HTMLTextAreaElement ||
    target.closest('[contenteditable]:not([contenteditable="false"])') !== null
  );
}

function isInModal(target: EventTarget | null): boolean {
  if (target instanceof Element && target.closest('[role="dialog"], [role="alertdialog"]')) {
    return true;
  }
  return document.querySelector('.p-dialog-mask.p-overlay-mask') !== null;
}
