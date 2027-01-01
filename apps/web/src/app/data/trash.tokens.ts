import { InjectionToken } from '@angular/core';
import { randomUuid } from './clock';
import { TauriTrashRepository } from './tauri/tauri-trash.repository';
import type { TrashRepository } from './trash';

// Out of the data barrel and of provideDataLayer(), like content.tokens.ts: its consumers are lazy.
export const TRASH_REPOSITORY = new InjectionToken<TrashRepository>('TRASH_REPOSITORY', {
  providedIn: 'root',
  factory: () => new TauriTrashRepository(randomUuid),
});
