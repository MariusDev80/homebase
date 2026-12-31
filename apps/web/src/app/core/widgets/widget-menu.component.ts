import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  inject,
  input,
  output,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationStart, Router } from '@angular/router';

export interface WidgetMenuItem {
  readonly id: string;
  readonly label: string;
  /** Primeicons classes. */
  readonly icon: string;
  readonly role: 'menuitem' | 'menuitemradio';
  readonly disabled?: boolean;
  /** `menuitemradio` only. */
  readonly checked?: boolean;
}

/** Where the menu opens: under a rectangle (right edges aligned) or at a point. */
export type WidgetMenuAnchor =
  | { readonly top: number; readonly bottom: number; readonly right: number }
  | { readonly x: number; readonly y: number };

const MARGIN = 8;

/**
 * Menu of a widget card (spec widget-cards 12.1). Closed while `anchor` is null; it asks to be
 * closed with `closed`, giving the focus back to `opener` when it had it.
 */
@Component({
  selector: 'app-widget-menu',
  template: `
    <ul
      #menu
      popover="manual"
      role="menu"
      tabindex="-1"
      class="menu widget-menu"
      data-testid="widget-menu-list"
      [class.hidden]="anchor() === null"
      [attr.aria-label]="label()"
      (keydown)="onKeydown($event)"
      (contextmenu)="$event.preventDefault()"
    >
      @for (item of items(); track item.id) {
        <li role="none">
          <button
            type="button"
            tabindex="-1"
            class="menu-item"
            [attr.role]="item.role"
            [attr.aria-checked]="item.role === 'menuitemradio' ? !!item.checked : null"
            [attr.data-testid]="'widget-menu-' + item.id"
            [disabled]="item.disabled"
            (click)="choose(item.id)"
          >
            <i [class]="item.icon" aria-hidden="true"></i>
            {{ item.label }}
            @if (item.checked) {
              <i class="pi pi-check ml-auto" aria-hidden="true"></i>
            }
          </button>
        </li>
      }
    </ul>
  `,
  styles: `
    .widget-menu {
      position: fixed;
      inset: auto;
      margin: 0;
      max-height: calc(100dvh - 16px);
      overflow-y: auto;
    }
  `,
  host: { class: 'contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WidgetMenuComponent {
  readonly items = input.required<readonly WidgetMenuItem[]>();
  readonly anchor = input<WidgetMenuAnchor | null>(null);
  /** The button that opens the menu: clicks on it are not "outside", it gets the focus back. */
  readonly opener = input<HTMLElement | null>(null);
  readonly label = input.required<string>();

  readonly chosen = output<string>();
  readonly closed = output<void>();

  private readonly menu = viewChild.required<ElementRef<HTMLElement>>('menu');
  private listeners: AbortController | null = null;

  constructor() {
    afterRenderEffect(() => {
      const anchor = this.anchor();
      const menu = this.menu().nativeElement;
      untracked(() => (anchor ? this.show(menu, anchor) : this.hide(menu)));
    });
    inject(Router)
      .events.pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (event instanceof NavigationStart) this.requestClose();
      });
    inject(DestroyRef).onDestroy(() => this.listeners?.abort());
  }

  protected choose(id: string): void {
    this.requestClose(true);
    this.chosen.emit(id);
  }

  protected onKeydown(event: KeyboardEvent): void {
    // A key held on "⋯" must not go on to activate the entry that received the focus.
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      return;
    }
    const items = this.enabledItems();
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    switch (event.key) {
      case 'ArrowDown':
        next = items[(current + 1) % items.length];
        break;
      case 'ArrowUp':
        next = items.at(current <= 0 ? -1 : current - 1);
        break;
      case 'Home':
        next = items[0];
        break;
      case 'End':
        next = items.at(-1);
        break;
      case 'Tab':
        // Not prevented: the focus moves on from the opener.
        this.requestClose(true);
        return;
      default:
        return;
    }
    event.preventDefault();
    next?.focus();
  }

  private enabledItems(): HTMLElement[] {
    return Array.from(
      this.menu().nativeElement.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)'),
    );
  }

  private show(menu: HTMLElement, anchor: WidgetMenuAnchor): void {
    syncPopover(menu, true);
    const [left, top] =
      'bottom' in anchor
        ? [anchor.right - menu.offsetWidth, anchor.bottom + 4]
        : [anchor.x, anchor.y];
    menu.style.left = `${within(left, window.innerWidth - menu.offsetWidth)}px`;
    menu.style.top = `${within(top, window.innerHeight - menu.offsetHeight)}px`;
    this.enabledItems()[0]?.focus();
    this.listen(menu);
  }

  private hide(menu: HTMLElement): void {
    this.listeners?.abort();
    this.listeners = null;
    syncPopover(menu, false);
  }

  /** Escape, a press outside, a scroll of the page or a resize close the open menu. */
  private listen(menu: HTMLElement): void {
    this.listeners?.abort();
    this.listeners = new AbortController();
    const options = { capture: true, signal: this.listeners.signal };
    document.addEventListener(
      'pointerdown',
      (event) => {
        const target = event.target as Node;
        if (!menu.contains(target) && !this.opener()?.contains(target)) this.closed.emit();
      },
      options,
    );
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        this.requestClose(true);
      },
      options,
    );
    document.addEventListener(
      'scroll',
      (event) => {
        // Only what moves the card: not the menu, nor a list inside another widget.
        const opener = this.opener();
        if (opener && (event.target as Node).contains(opener)) this.requestClose();
      },
      options,
    );
    window.addEventListener('resize', () => this.requestClose(), options);
  }

  private requestClose(restoreFocus = false): void {
    if (this.anchor() === null) return;
    if (restoreFocus || this.menu().nativeElement.contains(document.activeElement)) {
      this.opener()?.focus();
    }
    this.closed.emit();
  }
}

function within(value: number, max: number): number {
  return Math.max(MARGIN, Math.min(value, max - MARGIN));
}

function syncPopover(menu: HTMLElement, open: boolean): void {
  try {
    const shown = menu.matches(':popover-open');
    if (open && !shown) menu.showPopover();
    else if (!open && shown) menu.hidePopover();
  } catch {
    // No Popover API: the menu is positioned and hidden by its CSS classes only.
  }
}
