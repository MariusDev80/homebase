import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  OnDestroy,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { Dialog } from 'primeng/dialog';
import { LinkTrust, LinkVerdict, RESOURCES_CONTEXT } from '../../../core/resources/link-trust';
import { UrlOpener } from '../../../core/system/url-opener';
import { parseWebUrl } from '../../../core/system/web-url';
import { REMOVED_TEXT_CHARS } from '../../../core/text';
import { DataError } from '../../../data/data-error';
import type { LinkChoice } from '../../../data/resources';

/** Delay during which "open" stays disabled: the second click of a double click must not count. */
export const OPEN_ARM_DELAY_MS = 500;

const LINK_TEXT_MAX_CHARS = 200;
const HIDDEN = new RegExp(REMOVED_TEXT_CHARS.source, 'gu');

/**
 * Warning before an external link of an article (spec resources 5.7). It opens and remembers by
 * itself; the parent only creates it and removes it on `closed`. The address shown, opened and
 * remembered is one and the same normalised string. Everything is rendered by interpolation.
 */
@Component({
  selector: 'app-external-link-dialog',
  imports: [TranslocoPipe, Dialog],
  host: { '(document:keydown.escape)': 'onEscape()' },
  template: `
    <p-dialog
      [visible]="true"
      [modal]="true"
      [closable]="false"
      [closeOnEscape]="false"
      [focusOnShow]="false"
      appendTo="body"
      [header]="(blockedView() ? 'resources.links.blocked' : 'resources.links.header') | transloco"
      [style]="{ width: '32rem', maxWidth: '92vw' }"
      data-testid="external-link-dialog"
    >
      <div class="flex flex-col gap-3" [attr.aria-busy]="busy()">
        @if (verdict() === 'unreadable') {
          <p role="status" class="flash flash-attention" data-testid="link-unreadable">
            <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
            {{ 'resources.links.unreadable' | transloco }}
          </p>
        }
        <div>
          <p class="text-xs font-semibold text-fg-muted">
            {{ 'resources.links.site' | transloco }}
          </p>
          <p class="text-base font-semibold break-all select-text" data-testid="link-host">
            <bdi dir="ltr">{{ host() }}</bdi>
          </p>
        </div>
        @if (unusualHost()) {
          <p class="flash flash-attention" data-testid="link-unusual-host">
            <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
            {{ 'resources.links.unusualHost' | transloco }}
          </p>
        }
        <div>
          <p id="external-link-address-label" class="text-xs font-semibold text-fg-muted">
            {{ 'resources.links.address' | transloco }}
          </p>
          <div
            class="max-h-32 overflow-y-auto"
            tabindex="0"
            role="group"
            aria-labelledby="external-link-address-label"
          >
            <p class="font-mono text-xs break-all select-text" data-testid="link-address">
              <bdi dir="ltr">{{ address() }}</bdi>
            </p>
          </div>
        </div>
        @if (linkText(); as shownText) {
          <div>
            <p class="text-xs font-semibold text-fg-muted">
              {{ 'resources.links.linkText' | transloco }}
            </p>
            <p class="break-all" data-testid="link-text">
              <bdi>{{ shownText }}</bdi>
            </p>
          </div>
        }
        @for (key of problems(); track key) {
          <p role="alert" class="flash flash-danger" data-testid="link-error">
            <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
            {{ key | transloco }}
          </p>
        }
        @if (!blockedView() && problems().length === 0) {
          <label class="flex items-start gap-2">
            <input
              #rememberBox
              type="checkbox"
              data-testid="link-remember"
              [checked]="rememberChoice()"
              [disabled]="busy()"
              (change)="rememberChoice.set(rememberBox.checked)"
            />
            <span>{{ 'resources.links.remember' | transloco }}</span>
          </label>
        }
        <div class="flex flex-wrap justify-end gap-2">
          @if (problems().length > 0) {
            <button
              #firstButton
              type="button"
              class="btn"
              data-testid="link-close"
              (click)="close()"
            >
              {{ 'resources.links.close' | transloco }}
            </button>
          } @else if (blockedView()) {
            <button
              #firstButton
              type="button"
              class="btn"
              data-testid="link-close"
              (click)="close()"
            >
              {{ 'resources.links.close' | transloco }}
            </button>
            <button type="button" class="btn" data-testid="link-change-mind" (click)="changeMind()">
              {{ 'resources.links.changeMind' | transloco }}
            </button>
          } @else {
            <button
              #firstButton
              type="button"
              data-testid="link-cancel"
              [class]="rememberChoice() ? 'btn btn-danger' : 'btn'"
              [disabled]="busy()"
              (click)="refuse()"
            >
              {{
                (rememberChoice() ? 'resources.links.block' : 'resources.links.cancel') | transloco
              }}
            </button>
            <button
              type="button"
              class="btn btn-primary"
              data-testid="link-open"
              [disabled]="busy() || !armed()"
              (click)="open()"
            >
              {{
                (rememberChoice() ? 'resources.links.openAndTrust' : 'resources.links.open')
                  | transloco
              }}
            </button>
          }
        </div>
      </div>
    </p-dialog>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ExternalLinkDialogComponent implements OnDestroy {
  private readonly trust = inject(LinkTrust);
  private readonly opener = inject(UrlOpener);
  private readonly injector = inject(Injector);

  /** Address of the link, as accepted by `parseWebUrl`. */
  readonly url = input.required<string>();
  /** Visible text of the link; empty when the link only holds an image. */
  readonly text = input('');
  readonly verdict = input.required<Exclude<LinkVerdict, 'trusted'>>();
  /** The dialog is done; the parent removes it. */
  readonly closed = output<void>();

  protected readonly rememberChoice = signal(false);
  protected readonly armed = signal(false);
  protected readonly busy = signal(false);
  /** Keys of the failures, shown once the requested actions are over. */
  protected readonly problems = signal<readonly string[]>([]);
  private readonly changedMind = signal(false);
  private readonly firstButton = viewChild<ElementRef<HTMLButtonElement>>('firstButton');
  private readonly previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  private armTimer: ReturnType<typeof setTimeout> | undefined;

  protected readonly blockedView = computed(
    () => this.verdict() === 'blocked' && !this.changedMind(),
  );
  protected readonly address = computed(() => {
    const parsed = parseWebUrl(this.url());
    return parsed.ok ? parsed.url : '';
  });
  protected readonly host = computed(() => {
    const address = this.address();
    return address === '' ? '' : new URL(address).host;
  });
  protected readonly unusualHost = computed(() => this.host().includes('xn--'));
  protected readonly linkText = computed(() => {
    const clean = this.text()
      .replace(/[\t\n\f\r ]+/g, ' ')
      .replace(HIDDEN, '')
      .trim();
    const short = Array.from(clean).slice(0, LINK_TEXT_MAX_CHARS).join('');
    return clean === this.address() ? '' : short;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.armTimer));
    this.focusAndArm();
  }

  /** The focus goes back to the link. */
  ngOnDestroy(): void {
    if (this.previousFocus?.isConnected) this.previousFocus.focus();
  }

  /** Escape never remembers anything; ignored while an action is running. */
  protected onEscape(): void {
    this.close();
  }

  protected close(): void {
    if (!this.busy()) this.closed.emit();
  }

  protected changeMind(): void {
    this.changedMind.set(true);
    this.rememberChoice.set(false);
    this.focusAndArm();
  }

  /** "Cancel", or "do not open and block" when the box is checked. */
  protected async refuse(): Promise<void> {
    if (this.busy()) return;
    if (!this.rememberChoice()) {
      this.close();
      return;
    }
    this.busy.set(true);
    const failure = await this.save('blocked');
    this.finish(failure === null ? [] : ['resources.links.notRemembered', ...failure]);
  }

  /** Opening and remembering are independent: one failing does not stop the other. */
  protected async open(): Promise<void> {
    const address = this.address();
    if (this.busy() || !this.armed() || address === '') return;
    this.busy.set(true);
    const opening = this.opener.open(RESOURCES_CONTEXT, address).then(
      () => true,
      () => false,
    );
    const saving = this.rememberChoice() ? this.save('trusted') : Promise.resolve(null);
    const [opened, failure] = await Promise.all([opening, saving]);
    const problems = opened ? [] : ['resources.links.openFailed'];
    if (failure !== null) {
      problems.push(
        opened ? 'resources.links.openedNotRemembered' : 'resources.links.notRemembered',
        ...failure,
      );
    }
    this.finish(problems);
  }

  /** null when saved; otherwise the extra messages of the failure. */
  private async save(choice: LinkChoice): Promise<string[] | null> {
    try {
      await this.trust.remember(this.address(), choice);
      return null;
    } catch (error: unknown) {
      // `limit_reached` of Rust: the only reason for `forbidden` here.
      return error instanceof DataError && error.kind === 'forbidden'
        ? ['resources.links.limitReached']
        : [];
    }
  }

  private finish(problems: readonly string[]): void {
    this.busy.set(false);
    if (problems.length === 0) {
      this.closed.emit();
      return;
    }
    this.problems.set(problems);
    this.focusFirst();
  }

  private focusFirst(): void {
    afterNextRender(() => this.firstButton()?.nativeElement.focus(), { injector: this.injector });
  }

  private focusAndArm(): void {
    this.armed.set(false);
    clearTimeout(this.armTimer);
    this.focusFirst();
    afterNextRender(
      () => {
        this.armTimer = setTimeout(() => this.armed.set(true), OPEN_ARM_DELAY_MS);
      },
      { injector: this.injector },
    );
  }
}
