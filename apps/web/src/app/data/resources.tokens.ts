import { InjectionToken } from '@angular/core';
import { randomUuid } from './clock';
import type { ResourceLinkRepository, ResourceRepository } from './resources';
import { TauriResourceLinkRepository } from './tauri/tauri-resource-link.repository';
import { TauriResourceRepository } from './tauri/tauri-resource.repository';

// Kept out of provideDataLayer() and of the data barrel on purpose: only the lazy Resources page,
// its services and the search use them, so the tokens and the Tauri adapters stay out of the
// initial bundle. Backed by the resource Rust commands. Specs override them with
// `{ provide, useValue: fake }`.
export const RESOURCE_REPOSITORY = new InjectionToken<ResourceRepository>('RESOURCE_REPOSITORY', {
  providedIn: 'root',
  factory: () => new TauriResourceRepository(randomUuid),
});

export const RESOURCE_LINK_REPOSITORY = new InjectionToken<ResourceLinkRepository>(
  'RESOURCE_LINK_REPOSITORY',
  {
    providedIn: 'root',
    factory: () => new TauriResourceLinkRepository(randomUuid),
  },
);
