import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { appIconSrc } from '../../data/app-launchers';
import type { AppLauncher } from '../../data/app-launchers';

/**
 * Icon of a program (spec app-launchers §8.2), shared by Settings and the `apps` widget: the PNG
 * Rust produced, or the initial-letter badge of the Shortcuts widget when there is none or when the
 * image fails to load. Decorative: the label always follows as text. The source is built by
 * `appIconSrc` only (constant prefix + validated base64): never bypass the sanitizer.
 */
@Component({
  selector: 'app-launcher-icon',
  template: `
    @if (src(); as source) {
      <img
        [src]="source"
        alt=""
        aria-hidden="true"
        width="24"
        height="24"
        draggable="false"
        class="h-6 w-6 flex-none rounded-box object-contain"
        data-testid="app-icon"
        (error)="iconFailed()"
      />
    } @else {
      <span
        class="inline-flex h-6 w-6 flex-none items-center justify-center rounded-box border border-default bg-canvas-subtle text-xs font-semibold text-fg-muted"
        aria-hidden="true"
        data-testid="app-initial"
        >{{ initial() }}</span
      >
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppLauncherIconComponent {
  readonly item = input.required<Pick<AppLauncher, 'label' | 'iconPng'>>();

  /** Source that failed to load: a new icon (reconfirmation) gets its own chance. */
  private readonly failed = signal<string | null>(null);

  protected readonly src = computed(() => {
    const source = appIconSrc(this.item());
    return source !== null && source !== this.failed() ? source : null;
  });

  protected readonly initial = computed(
    () => Array.from(this.item().label)[0]?.toUpperCase() ?? '?',
  );

  protected iconFailed(): void {
    this.failed.set(appIconSrc(this.item()));
  }
}
