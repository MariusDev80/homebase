import { InjectionToken } from '@angular/core';
import { randomUuid } from './clock';
import type {
  HabitRepository,
  ReminderRepository,
  SoundRepository,
  TimeSessionRepository,
} from './repositories';
import { TauriHabitRepository } from './tauri/tauri-habit.repository';
import { TauriReminderRepository } from './tauri/tauri-reminder.repository';
import { TauriSoundRepository } from './tauri/tauri-sound.repository';
import { TauriTimeSessionRepository } from './tauri/tauri-time-session.repository';

// Kept out of provideDataLayer() and of the data barrel on purpose: the stores that use them are
// lazy, so these tokens (and the Tauri repositories) stay out of the initial bundle. Backed by
// Rust commands, never by SQL in the front (spec timers-reminders D2). Specs override them with
// `{ provide, useValue: fake }`.
export const REMINDER_REPOSITORY = new InjectionToken<ReminderRepository>('REMINDER_REPOSITORY', {
  providedIn: 'root',
  factory: () => new TauriReminderRepository(randomUuid),
});

export const TIME_SESSION_REPOSITORY = new InjectionToken<TimeSessionRepository>(
  'TIME_SESSION_REPOSITORY',
  { providedIn: 'root', factory: () => new TauriTimeSessionRepository(randomUuid) },
);

export const HABIT_REPOSITORY = new InjectionToken<HabitRepository>('HABIT_REPOSITORY', {
  providedIn: 'root',
  factory: () => new TauriHabitRepository(randomUuid),
});

export const SOUND_REPOSITORY = new InjectionToken<SoundRepository>('SOUND_REPOSITORY', {
  providedIn: 'root',
  factory: () => new TauriSoundRepository(),
});
