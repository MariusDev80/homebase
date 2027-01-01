import type { SoundAlert, TimeSessionKind } from '../../data';

// Lines of the sound bar for the specs. Default due time: 10:00 in Paris on 1 January 2027.
export const SOUND_NOW = '2027-01-01T09:00:00.000Z';

type ReminderAlert = Extract<SoundAlert, { kind: 'reminder' }>;
type SessionAlert = Extract<SoundAlert, { kind: 'session' }>;

export function reminderAlert(id: string, over: Partial<ReminderAlert> = {}): ReminderAlert {
  return {
    kind: 'reminder',
    reminderId: id,
    occurrenceKey: '2027-01-01T10:00:00',
    habit: false,
    name: id,
    timeZone: 'Europe/Paris',
    dueAt: SOUND_NOW,
    outcome: 'on_time',
    rang: true,
    skippedCount: 0,
    leftMs: null,
    ...over,
  };
}

export function sessionAlert(
  id: string,
  sessionKind: TimeSessionKind,
  over: Partial<SessionAlert> = {},
): SessionAlert {
  return {
    kind: 'session',
    id,
    sessionKind,
    name: '',
    dueAt: SOUND_NOW,
    leftMs: null,
    ...over,
  };
}
