import { InjectionToken } from '@angular/core';
import { randomUuid } from './clock';
import type { NetAccessRepository } from './repositories';
import { TauriNetAccessRepository } from './tauri/tauri-net-access.repository';

// Kept out of provideDataLayer() and of the data barrel on purpose: only the lazy settings section
// (and later the lazy RSS / status widgets) use it, so the token and the Tauri adapter stay out of
// the initial bundle. Backed by the network access Rust commands, never by SQL in the front.
// Specs override it with `{ provide, useValue: fake }`.
export const NET_ACCESS_REPOSITORY = new InjectionToken<NetAccessRepository>(
  'NET_ACCESS_REPOSITORY',
  { providedIn: 'root', factory: () => new TauriNetAccessRepository(randomUuid) },
);
