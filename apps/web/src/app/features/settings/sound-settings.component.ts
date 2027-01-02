import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { ignoreKeyRepeat } from '../../core/sound/gesture-guard';
import { SoundStore } from '../../core/sound/sound.store';

type TestMessage = 'testRinging' | 'testMuted';

/**
 * Settings › Son (spec reliable-reminders 5.2, sound-volume 2.4 and 2.5): the general mute, the
 * ring volume and its test. The slider writes on release only; SoundStore queues the writes.
 */
@Component({
  selector: 'app-sound-settings',
  imports: [TranslocoPipe],
  template: `
    <section id="sound" class="box mt-4" aria-labelledby="sound-heading">
      <header class="box-header">
        <i class="pi pi-volume-up" aria-hidden="true"></i>
        <h2 id="sound-heading">{{ 'settings.sound.title' | transloco }}</h2>
      </header>
      <div class="box-body flex flex-col items-start gap-3">
        <label class="flex items-center gap-2">
          <input
            type="checkbox"
            role="switch"
            class="switch"
            data-testid="sound-muted"
            [checked]="store.state()?.muted === true"
            [disabled]="store.state() === null || busy()"
            (change)="toggle($event)"
          />
          {{ 'settings.sound.muted' | transloco }}
        </label>
        <p class="text-xs text-fg-muted">{{ 'settings.sound.help' | transloco }}</p>
        <div class="flex flex-wrap items-center gap-2">
          <label for="sound-volume">{{ 'settings.sound.volume' | transloco }}</label>
          <!-- Never disabled during a write: the slider would lose the focus. -->
          <input
            id="sound-volume"
            type="range"
            min="10"
            max="100"
            step="10"
            class="range"
            data-testid="sound-volume"
            [value]="shown() ?? 100"
            [disabled]="shown() === null"
            [attr.aria-valuetext]="
              shown() === null
                ? null
                : ('settings.sound.volumeValue' | transloco: { value: shown() })
            "
            (input)="slide($event)"
            (change)="commit($event)"
            (lostpointercapture)="release($event)"
          />
          <span class="min-w-12 tabular-nums" data-testid="sound-volume-value">
            @if (shown() !== null) {
              {{ 'settings.sound.volumeValue' | transloco: { value: shown() } }}
            }
          </span>
          <button
            type="button"
            class="btn"
            data-testid="sound-test"
            [disabled]="shown() === null"
            (click)="test($event)"
            (keydown)="ignoreKeyRepeat($event)"
          >
            {{ 'settings.sound.test' | transloco }}
          </button>
        </div>
        <p class="text-xs text-fg-muted">{{ 'settings.sound.windowsVolume' | transloco }}</p>
        <p
          role="status"
          class="text-xs text-fg-muted empty:sr-only"
          data-testid="sound-test-message"
        >
          @if (testMessage(); as message) {
            {{ 'settings.sound.' + message | transloco }}
          }
        </p>
        @if (testFailed()) {
          <p role="alert" class="flash flash-danger" data-testid="sound-test-error">
            <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
            {{ 'settings.sound.testError' | transloco }}
          </p>
        }
        @if (volumeError()) {
          <p role="alert" class="flash flash-danger" data-testid="sound-volume-error">
            <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
            {{ 'settings.sound.volumeError' | transloco }}
          </p>
        }
        @if (error()) {
          <p role="alert" class="flash flash-danger" data-testid="sound-muted-error">
            <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
            {{ 'settings.sound.error' | transloco }}
          </p>
        }
      </div>
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SoundSettingsComponent {
  protected readonly store = inject(SoundStore);
  protected readonly busy = signal(false);
  protected readonly error = signal(false);
  protected readonly volumeError = signal(false);
  protected readonly testMessage = signal<TestMessage | null>(null);
  protected readonly testFailed = signal(false);
  /** Value under the user's hand, until it is released. */
  private readonly draft = signal<number | null>(null);
  /** null before the first read: no percentage is shown. */
  protected readonly shown = computed(
    () => this.draft() ?? this.store.pendingVolume() ?? this.store.state()?.volume ?? null,
  );

  protected readonly ignoreKeyRepeat = ignoreKeyRepeat;
  /** Counts the gestures in the card, to drop the answer of an outdated test. */
  private gesture = 0;

  constructor() {
    const running = this.store.volumeWrites();
    if (running !== null) void this.report(running);
  }

  protected async toggle(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const muted = input.checked;
    this.clearMessages();
    this.busy.set(true);
    if (!(await this.store.setMuted(muted))) {
      input.checked = !muted;
      this.error.set(true);
    }
    this.busy.set(false);
  }

  protected slide(event: Event): void {
    this.clearMessages();
    this.draft.set(Number((event.target as HTMLInputElement).value));
  }

  protected commit(event: Event): void {
    this.slide(event);
    this.release(event);
  }

  /**
   * Also called when the pointer lets go: a drag that ends on the value of the previous `change`
   * (or is cancelled) emits no `change`.
   */
  protected release(event: Event): void {
    const volume = this.draft();
    // Nothing moved, or already handed over by the other event.
    if (volume === null) return;
    this.draft.set(null);
    // Already saved, or on its way.
    if (volume === (this.store.pendingVolume() ?? this.store.state()?.volume)) return;
    void this.report(this.store.setVolume(volume), event.target as HTMLInputElement);
  }

  private async report(writes: Promise<boolean>, input?: HTMLInputElement): Promise<void> {
    if (await writes) return;
    this.volumeError.set(true);
    // The binding may not have seen the refused value: put the slider back by hand.
    if (input) input.value = String(this.shown() ?? 100);
  }

  protected async test(event: MouseEvent): Promise<void> {
    const volume = this.shown();
    // The second click of a double click.
    if (event.detail > 1 || volume === null) return;
    this.clearMessages();
    const gesture = this.gesture;
    const outcome = await this.store.test(volume);
    if (gesture !== this.gesture) return;
    if (outcome === 'failed') this.testFailed.set(true);
    else if (outcome === 'ringing') this.testMessage.set('testRinging');
    else if (this.store.state()?.muted) this.testMessage.set('testMuted');
  }

  private clearMessages(): void {
    this.gesture++;
    this.error.set(false);
    this.volumeError.set(false);
    this.testMessage.set(null);
    this.testFailed.set(false);
  }
}
