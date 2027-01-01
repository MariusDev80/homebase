import fr from '../i18n/fr.json';
import { reminderAlert, sessionAlert } from '../testing/sound-alerts';
import {
  fullLabel,
  isMissed,
  labelText,
  ringingLabel,
  shortLabel,
  type SoundFormat,
} from './sound-label';

const format: SoundFormat = {
  t: (key, params = {}) => {
    const text = key
      .split('.')
      .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], fr) as string;
    return text.replace(/\{\{ (\w+) \}\}/g, (_, name: string) => String(params[name]));
  },
  time: (instant) => instant.slice(11, 16),
  day: (instant) => instant.slice(0, 10),
  date: (date, style) =>
    date === '2026-12-31' ? (style === 'day-month' ? '31 déc.' : 'jeu. 31 déc.') : date,
  today: '2027-01-01',
  userZone: 'Europe/Paris',
};

const TODAY = '2027-01-01T10:00:00.000Z';
const YESTERDAY = '2026-12-31T20:00:00.000Z';
const full = (a: Parameters<typeof fullLabel>[0]) => labelText(fullLabel(a, format));
const short = (a: Parameters<typeof shortLabel>[0]) => labelText(shortLabel(a, format));
const rings = (a: Parameters<typeof ringingLabel>[0]) => labelText(ringingLabel(a, format));

describe('sound labels (spec reliable-reminders 5.1)', () => {
  const reminder = reminderAlert('Dentiste', { dueAt: TODAY });
  const habit = reminderAlert('Méditer', { habit: true, dueAt: '2027-01-01T20:00:00.000Z' });

  it('writes a reminder, rung or silent, today or another day', () => {
    expect(full(reminder)).toBe('« Dentiste » a sonné, prévu à 10:00');
    expect(full({ ...reminder, rang: false })).toBe('« Dentiste », prévu à 10:00, sans son');
    expect(full({ ...reminder, dueAt: YESTERDAY })).toBe(
      '« Dentiste » a sonné, prévu le jeu. 31 déc. à 20:00',
    );
    expect(short(reminder)).toBe('« Dentiste » 10:00');
    expect(short({ ...reminder, dueAt: YESTERDAY })).toBe('« Dentiste » 31 déc. 20:00');
    expect(rings(reminder)).toBe('« Dentiste »');
  });

  it('writes a habit', () => {
    expect(full(habit)).toBe('Habitude « Méditer » : rappel de 20:00');
    expect(full({ ...habit, rang: false })).toBe(
      'Habitude « Méditer » : rappel de 20:00, sans son',
    );
    expect(full({ ...habit, dueAt: YESTERDAY })).toBe(
      'Habitude « Méditer » : rappel du jeu. 31 déc. à 20:00',
    );
    expect(short(habit)).toBe('habitude « Méditer » 20:00');
    expect(rings(habit)).toBe('habitude « Méditer »');
  });

  it('writes a timer, with and without a name', () => {
    const timer = sessionAlert('t', 'countdown', {
      name: 'Pâtes',
      dueAt: '2027-01-01T10:05:00.000Z',
    });
    expect(full(timer)).toBe('Minuteur « Pâtes » terminé à 10:05');
    expect(short(timer)).toBe('minuteur « Pâtes » 10:05');
    expect(rings(timer)).toBe('minuteur « Pâtes »');
    const unnamed = { ...timer, name: '' };
    expect(full(unnamed)).toBe('Minuteur terminé à 10:05');
    expect(short(unnamed)).toBe('minuteur 10:05');
    expect(rings(unnamed)).toBe('minuteur');
  });

  it.each([
    ['pomodoro_work', 'travail terminé', 'travail'],
    ['pomodoro_short_break', 'pause courte terminée', 'pause courte'],
    ['pomodoro_long_break', 'pause longue terminée', 'pause longue'],
  ] as const)('writes the phase %s, with and without a label', (kind, done, phase) => {
    const session = sessionAlert('p', kind, { dueAt: '2027-01-01T10:25:00.000Z' });
    expect(full(session)).toBe(`Pomodoro : ${done} à 10:25`);
    expect(short(session)).toBe(`Pomodoro, ${phase} 10:25`);
    expect(rings(session)).toBe(`Pomodoro, ${done}`);
    const named = { ...session, name: 'Rédaction' };
    expect(full(named)).toBe(`Pomodoro « Rédaction » : ${done} à 10:25`);
    expect(short(named)).toBe(`Pomodoro « Rédaction », ${phase} 10:25`);
    expect(rings(named)).toBe(`Pomodoro « Rédaction », ${done}`);
  });

  it('counts only late or missed reminders in the summary, and writes one alone', () => {
    const missed = { ...reminder, outcome: 'missed' as const, rang: false };
    expect(isMissed(missed)).toBe(true);
    expect(isMissed({ ...missed, outcome: 'late' })).toBe(true);
    expect(isMissed(reminder)).toBe(false);
    expect(isMissed({ ...habit, outcome: 'late' })).toBe(false);
    expect(isMissed(sessionAlert('t', 'countdown'))).toBe(false);
    expect(full(missed)).toBe('Rappel manqué : « Dentiste », prévu à 10:00');
  });

  it('writes "rappel" for an untitled reminder', () => {
    const untitled = { ...reminder, name: '' };
    expect(full(untitled)).toBe('Rappel a sonné, prévu à 10:00');
    expect(short(untitled)).toBe('rappel 10:00');
    expect(rings(untitled)).toBe('rappel');
  });

  it('adds the other zone to the full text only', () => {
    const away = {
      ...reminder,
      timeZone: 'America/New_York',
      occurrenceKey: '2027-01-01T04:00:00',
    };
    expect(full(away)).toBe('« Dentiste » a sonné, prévu à 10:00 (04:00 New York)');
    expect(full({ ...away, rang: false })).toBe(
      '« Dentiste », prévu à 10:00 (04:00 New York), sans son',
    );
    expect(short(away)).toBe('« Dentiste » 10:00');
  });

  it('keeps the name apart, as it is', () => {
    const odd = reminderAlert('{{ when }} <b>$&</b>', { dueAt: TODAY });
    expect(fullLabel(odd, format)).toEqual({
      prefix: '« ',
      name: '{{ when }} <b>$&</b>',
      suffix: ' » a sonné, prévu à 10:00',
    });
  });
});
