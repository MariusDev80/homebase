import { InjectionToken } from '@angular/core';
import { randomUuid } from './clock';
import type { AppLauncherRepository } from './repositories';
import { TauriAppLauncherRepository } from './tauri/tauri-app-launcher.repository';

// Kept out of provideDataLayer() and of the data barrel on purpose: only the lazy settings section
// and the lazy `core/apps` service use it, so the token and the Tauri adapter stay out of the initial
// bundle. Backed by the app launcher Rust commands, never by SQL in the front. The widget never
// injects it (spec §8.1). Specs override it with `{ provide, useValue: fake }`.
export const APP_LAUNCHER_REPOSITORY = new InjectionToken<AppLauncherRepository>(
  'APP_LAUNCHER_REPOSITORY',
  { providedIn: 'root', factory: () => new TauriAppLauncherRepository(randomUuid) },
);
