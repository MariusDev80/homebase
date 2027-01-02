import { Injectable, signal, type Signal } from '@angular/core';

/**
 * Tells the sound bar that an action may have opened, closed or silenced a line (spec
 * reliable-reminders 5.3). The stores notify it as soon as their command ends, before their own
 * re-read. It imports nothing but `@angular/core`.
 */
@Injectable({ providedIn: 'root' })
export class SoundChanges {
  private readonly state = signal(0);

  /** +1 on every notification. */
  readonly version: Signal<number> = this.state.asReadonly();

  notify(): void {
    this.state.update((value) => value + 1);
  }
}
