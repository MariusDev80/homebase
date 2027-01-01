import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { Dialog } from 'primeng/dialog';
import { dashboardIconClass } from '../dashboard/dashboard-icons';
import type { AskDashboard, DashboardAnswer, DashboardChoice } from './trash-restore-flow';

/**
 * Initial focus of a modal dialog, on the next task: the dialog is moved to the body after it is
 * created, which drops the focus. Cancelled when the dialog goes first. Injection context.
 */
export function focusWhenShown(target: () => HTMLElement | undefined): void {
  effect((onCleanup) => {
    const element = target();
    if (!element) return;
    const timer = setTimeout(() => element.focus());
    onCleanup(() => clearTimeout(timer));
  });
}

/**
 * Gives the focus back once the render that removes the dialog is done: before it, the focus trap
 * of the modal still holds the page.
 */
export function focusAfterDialog(
  injector: Injector,
  target: () => HTMLElement | null | undefined,
): void {
  afterNextRender(() => target()?.focus(), { injector });
}

/** Holds the question of a restoration while its dialog is shown. */
export class DashboardAsker {
  private readonly state = signal<DashboardChoice | null>(null);
  private resolve: ((answer: DashboardAnswer | null) => void) | null = null;

  readonly choice = this.state.asReadonly();

  readonly ask: AskDashboard = (choice) =>
    new Promise((resolve) => {
      this.resolve = resolve;
      this.state.set(choice);
    });

  answer(answer: DashboardAnswer | null): void {
    this.state.set(null);
    this.resolve?.(answer);
    this.resolve = null;
  }
}

/** Where the widgets without room go (spec trash 6.3). The focus starts on "Annuler". */
@Component({
  selector: 'app-trash-chooser-dialog',
  imports: [TranslocoPipe, Dialog],
  host: { '(document:keydown.escape)': 'answered.emit(null)' },
  template: `
    <p-dialog
      [visible]="true"
      [modal]="true"
      [closable]="false"
      [closeOnEscape]="false"
      [focusOnShow]="false"
      appendTo="body"
      [header]="'trash.chooser.header' | transloco"
      [style]="{ width: '32rem', maxWidth: '92vw' }"
      data-testid="trash-chooser"
    >
      <div class="flex flex-col items-start gap-3">
        <p>
          {{
            (choice().count > 1 ? 'trash.chooser.many' : 'trash.chooser.single')
              | transloco: { count: choice().count }
          }}
        </p>
        <ul class="flex w-full flex-col gap-2">
          @for (option of choice().options; track option.id) {
            <li>
              <button
                type="button"
                class="btn w-full"
                data-testid="trash-chooser-option"
                (click)="answered.emit({ dashboardId: option.id })"
              >
                <i [class]="iconClass(option.icon)" aria-hidden="true"></i>
                <span class="min-w-0 break-words">{{ option.name }}</span>
              </button>
            </li>
          }
          @if (choice().canCreate) {
            <li>
              <button
                type="button"
                class="btn w-full"
                data-testid="trash-chooser-new"
                (click)="answered.emit('new')"
              >
                <i class="pi pi-plus" aria-hidden="true"></i>
                {{ 'trash.chooser.newDashboard' | transloco }}
              </button>
            </li>
          }
        </ul>
        <button
          #cancelButton
          type="button"
          class="btn self-end"
          data-testid="trash-chooser-cancel"
          (click)="answered.emit(null)"
        >
          {{ 'trash.chooser.cancel' | transloco }}
        </button>
      </div>
    </p-dialog>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TrashChooserDialogComponent {
  readonly choice = input.required<DashboardChoice>();
  readonly answered = output<DashboardAnswer | null>();
  protected readonly iconClass = dashboardIconClass;
  private readonly cancelButton = viewChild<ElementRef<HTMLButtonElement>>('cancelButton');

  constructor() {
    focusWhenShown(() => this.cancelButton()?.nativeElement);
  }
}
