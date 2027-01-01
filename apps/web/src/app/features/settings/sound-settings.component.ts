import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { SoundStore } from '../../core/sound/sound.store';

/** Settings › Son (spec reliable-reminders 5.2): the general mute. */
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
        <p class="text-xs text-fg-muted">{{ 'settings.sound.volume' | transloco }}</p>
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

  protected async toggle(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const muted = input.checked;
    this.error.set(false);
    this.busy.set(true);
    if (!(await this.store.setMuted(muted))) {
      input.checked = !muted;
      this.error.set(true);
    }
    this.busy.set(false);
  }
}
