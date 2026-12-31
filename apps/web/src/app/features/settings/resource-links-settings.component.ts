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
import { LinkTrust } from '../../core/resources/link-trust';
import { parseWebUrl } from '../../core/system/web-url';
import { TimeDisplay, TimeError } from '../../core/time';
import type { ResourceLinkChoice } from '../../data/resources';

interface LinkRow {
  readonly item: ResourceLinkChoice;
  readonly host: string;
  readonly date: string;
}

/**
 * Settings > links of the resources (spec resources 5.7): the remembered choices, which can only
 * be forgotten. Nothing here is clickable as a link.
 */
@Component({
  selector: 'app-resource-links-settings',
  imports: [TranslocoPipe],
  template: `
    <section id="resource-links" class="box mt-4" aria-labelledby="resource-links-heading">
      <header class="box-header">
        <i class="pi pi-link" aria-hidden="true"></i>
        <h2 id="resource-links-heading" tabindex="-1">
          {{ 'settings.resourceLinks.title' | transloco }}
        </h2>
      </header>
      <div class="box-body flex flex-col items-start gap-3">
        <p class="text-xs text-fg-muted">{{ 'settings.resourceLinks.note' | transloco }}</p>
        @if (loadFailed()) {
          <p
            role="alert"
            class="flash flash-danger flex-wrap items-center"
            data-testid="resource-links-load-error"
          >
            <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
            {{ 'settings.resourceLinks.loadError' | transloco }}
            <button type="button" class="btn btn-compact" (click)="reload()">
              {{ 'settings.resourceLinks.retry' | transloco }}
            </button>
          </p>
        } @else if (rows(); as list) {
          @if (list.length === 0) {
            <div class="empty-state w-full" data-testid="resource-links-empty">
              <i class="pi pi-link" aria-hidden="true"></i>
              <p>{{ 'settings.resourceLinks.empty' | transloco }}</p>
            </div>
          } @else {
            <ul
              class="max-h-96 w-full overflow-y-auto"
              [attr.aria-label]="'settings.resourceLinks.listLabel' | transloco"
            >
              @for (row of list; track row.item.id) {
                <li class="box-row flex items-center gap-3" data-testid="resource-link-row">
                  <span class="min-w-0 flex-1">
                    <bdi
                      dir="ltr"
                      class="block truncate font-semibold"
                      data-testid="link-row-host"
                      >{{ row.host }}</bdi
                    >
                    <span
                      class="block font-mono text-xs break-all text-fg-muted"
                      data-testid="link-row-address"
                      [id]="'resource-link-' + row.item.id"
                    >
                      <bdi dir="ltr">{{ row.item.url }}</bdi>
                    </span>
                    <span class="flex items-center gap-1 text-xs text-fg-muted">
                      <i
                        aria-hidden="true"
                        [class]="
                          row.item.choice === 'trusted'
                            ? 'pi pi-check-circle text-success'
                            : 'pi pi-ban text-danger'
                        "
                      ></i>
                      <span data-testid="link-row-choice">
                        {{ 'settings.resourceLinks.' + row.item.choice | transloco }}
                      </span>
                      · {{ row.date }}
                    </span>
                  </span>
                  <button
                    type="button"
                    class="btn btn-compact"
                    data-testid="resource-link-forget"
                    [attr.aria-describedby]="'resource-link-' + row.item.id"
                    [disabled]="forgetting()"
                    (click)="forget(row.item.id)"
                  >
                    {{ 'settings.resourceLinks.forget' | transloco }}
                  </button>
                </li>
              }
            </ul>
          }
        }
        @if (forgetFailed()) {
          <p role="alert" class="flash flash-danger" data-testid="resource-links-forget-error">
            <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
            {{ 'settings.resourceLinks.forgetError' | transloco }}
          </p>
        }
      </div>
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ResourceLinksSettingsComponent implements OnInit {
  private readonly trust = inject(LinkTrust);
  private readonly display = inject(TimeDisplay);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected readonly loadFailed = signal(false);
  protected readonly forgetFailed = signal(false);
  protected readonly forgetting = signal(false);

  protected readonly rows = computed<readonly LinkRow[] | null>(
    () =>
      this.trust.choices()?.map((item) => {
        const parsed = parseWebUrl(item.url);
        return {
          item,
          host: parsed.ok ? new URL(parsed.url).host : '',
          date: this.formatDate(item.updatedAt),
        };
      }) ?? null,
  );

  ngOnInit(): void {
    void this.reload();
  }

  protected async reload(): Promise<void> {
    this.loadFailed.set(false);
    try {
      await this.trust.load();
    } catch (error: unknown) {
      console.error('Could not read the remembered links', error);
      this.loadFailed.set(true);
    }
  }

  protected async forget(id: string): Promise<void> {
    if (this.forgetting()) return;
    const index = this.rows()?.findIndex((row) => row.item.id === id) ?? 0;
    this.forgetFailed.set(false);
    this.forgetting.set(true);
    try {
      await this.trust.forget(id);
    } catch (error: unknown) {
      console.error('Could not forget the link', error);
      this.forgetFailed.set(true);
    } finally {
      this.forgetting.set(false);
      // The focused button was disabled or removed: go to the row now at its place.
      afterNextRender(() => this.focusAt(index), { injector: this.injector });
    }
  }

  private focusAt(index: number): void {
    const element = this.host.nativeElement;
    const buttons = element.querySelectorAll<HTMLElement>('[data-testid="resource-link-forget"]');
    const target =
      buttons[Math.min(index, buttons.length - 1)] ??
      element.querySelector<HTMLElement>('#resource-links-heading');
    target?.focus();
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
