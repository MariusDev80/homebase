import { Injectable, signal } from '@angular/core';
import type { GridRect, LayoutItem } from '../../data';

/** A deletion the banner offers to undo. */
export type DeletionNotice =
  | {
      readonly kind: 'widget';
      readonly groupId: string;
      readonly name: string;
      readonly widgetId: string;
      readonly widgetType: string;
      readonly dashboardId: string;
      /** Where the widget was shown when it was deleted. */
      readonly grid: GridRect;
      /**
       * The widgets that had no room then, each with the rect the automatic layout gives it once
       * this one is gone: an undo takes that rect back from those still there.
       */
      readonly borrowers: readonly LayoutItem[];
    }
  | {
      readonly kind: 'dashboard';
      readonly groupId: string;
      readonly name: string;
      readonly dashboardId: string;
    };

/** What the banner offers: an undo, or what an import replaced (never "undo the import", T-Q1). */
export type Notice = DeletionNotice | { readonly kind: 'import'; readonly groupId: string };

/** sessionStorage key: the group of an import, carried over the reload of the page. */
export const IMPORT_TRASH_KEY = 'homebase.import.trashGroupId';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Read once then removed; anything but a uuid is ignored. */
function takeImportNotice(): Notice | null {
  const groupId = sessionStorage.getItem(IMPORT_TRASH_KEY);
  sessionStorage.removeItem(IMPORT_TRASH_KEY);
  return groupId !== null && UUID.test(groupId) ? { kind: 'import', groupId } : null;
}

/**
 * What the banner shows: the single undo of the application (spec trash T-D5), which only a new
 * deletion replaces, and a failed deletion beside it. Kept apart from TrashService: the layout
 * reads it to load the banner on demand.
 */
@Injectable({ providedIn: 'root' })
export class UndoNotice {
  readonly current = signal<Notice | null>(takeImportNotice());
  /** i18n key of the last failed deletion, kept until closed or a deletion succeeds. */
  readonly failure = signal<string | null>(null);
  /** Where a restored widget went when the focus cannot follow it: announced by the banner. */
  readonly moved = signal<{ readonly key: string; readonly name: string } | null>(null);
}
