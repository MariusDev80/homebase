import { InjectionToken } from '@angular/core';
import { randomUuid } from './clock';
import type { GoalRepository } from './repositories';
import { TauriGoalRepository } from './tauri/tauri-goal.repository';

// Kept out of provideDataLayer() and of the data barrel on purpose: only the lazy goals widget
// (store, calendar source) uses it, so the token and the Tauri adapter stay out of the initial
// bundle. Backed by the goal Rust commands, never by SQL in the front. Specs override it with
// `{ provide, useValue: fake }`.
export const GOAL_REPOSITORY = new InjectionToken<GoalRepository>('GOAL_REPOSITORY', {
  providedIn: 'root',
  factory: () => new TauriGoalRepository(randomUuid),
});
