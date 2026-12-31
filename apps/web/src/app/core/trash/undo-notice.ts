import { Injectable, signal } from '@angular/core';
import type { GridRect } from '../../data';

/** What the undo banner offers to undo. */
export type Notice =
  | {
      readonly kind: 'widget';
      readonly groupId: string;
      readonly name: string;
      readonly widgetId: string;
      readonly widgetType: string;
      readonly dashboardId: string;
      /** Where the widget was shown when it was deleted. */
      readonly grid: GridRect;
    }
  | {
      readonly kind: 'dashboard';
      readonly groupId: string;
      readonly name: string;
      readonly dashboardId: string;
    };

/**
 * What the banner shows: the single undo of the application (spec trash T-D5), which only a new
 * deletion replaces, and a failed deletion beside it. Kept apart from TrashService: the layout
 * reads it to load the banner on demand.
 */
@Injectable({ providedIn: 'root' })
export class UndoNotice {
  readonly current = signal<Notice | null>(null);
  /** i18n key of the last failed deletion, kept until closed or a deletion succeeds. */
  readonly failure = signal<string | null>(null);
}
