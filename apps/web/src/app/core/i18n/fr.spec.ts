import { ARCHIVE_PROBLEMS, IMPORT_ISSUE_CODES, IMPORT_PROBLEMS } from '../backup/backup.types';
import { DASHBOARD_ICONS } from '../dashboard/dashboard-icons';
import { CARD_TINTS } from '../dashboard/dashboard-theme';
import fr from './fr.json';

function lookup(path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node !== null && typeof node === 'object'
          ? (node as Record<string, unknown>)[part]
          : undefined,
      fr,
    );
}

const SHELL_KEYS = [
  'app.name',
  'pages.dashboard.title',
  'pages.settings.title',
  'layout.mainNav',
  'layout.dashboardsNav',
  'layout.current',
  'dashboards.add',
  'dashboards.limit',
  'dashboards.bubbleHint',
  'dashboards.form.titleCreate',
  'dashboards.form.titleEdit',
  'dashboards.form.name',
  'dashboards.form.nameInvalid',
  'dashboards.form.icon',
  'dashboards.form.create',
  'dashboards.form.save',
  'dashboards.form.cancel',
  'dashboards.form.error',
  'dashboards.menu.label',
  'dashboards.menu.edit',
  'dashboards.menu.remove',
  'dashboards.menu.removeLast',
  ...[
    'open',
    'unavailable',
    'title',
    'body',
    'header',
    'default',
    'headerDefault',
    'unknownTint',
    'preview',
    'previewText',
    'previewMuted',
    'previewLink',
    'save',
    'cancel',
    'close',
    'error',
    'future',
    'invalid',
  ].map((k) => `dashboardTheme.${k}`),
  'dashboard.moveUnplaced',
  'dashboard.moveUnplacedError',
  'dashboard.overflowName',
  'nav.settings',
  'theme.mode.system',
  'theme.mode.light',
  'theme.mode.dark',
  'settings.heading',
  'settings.theme.label',
];

// ADR-001 section 8.6
const WIDGET_KEYS = [
  'widgets.hello.title',
  'widgets.hello.description',
  'widgets.hello.greeting',
  'widgets.hello.nameLabel',
  'widgets.hello.save',
  'widgets.hello.invalidName',
  'widgets.notes.title',
  'widgets.notes.saved',
  'widgets.notes.missing',
  'widgets.todo.title',
  'widgets.todo.empty',
  ...['details', 'important', 'dueShortOverdue', 'hasDescription', 'gone'].map(
    (k) => `widgets.todo.${k}`,
  ),
  ...['repeating', 'advanced', 'undoAdvance'].map((k) => `widgets.todo.${k}`),
  ...[
    'label',
    'none',
    'daily',
    'weekly',
    'monthly',
    'yearly',
    'other',
    'needsDue',
    'intervalLabel',
    'intervalError',
    'unit.DAILY',
    'unit.WEEKLY',
    'unit.MONTHLY',
    'unit.YEARLY',
    'monthDayGroup',
    'monthDay',
    'lastDay',
    'skipMonths',
    'skipYears',
    'hint',
    'summarySentence',
    'summary.DAILY_one',
    'summary.DAILY_many',
    'summary.WEEKLY_one',
    'summary.WEEKLY_many',
    'summary.MONTHLY_one',
    'summary.MONTHLY_many',
    'summary.MONTHLY_LAST_one',
    'summary.MONTHLY_LAST_many',
    'summary.YEARLY_one',
    'summary.YEARLY_many',
    'summary.other',
  ].map((k) => `widgets.todo.repeat.${k}`),
  ...[
    'group',
    'back',
    'titleLabel',
    'importantLabel',
    'descriptionLabel',
    'descriptionPlaceholder',
    'dueLabel',
    'clearDue',
    'dueAndRepeatCleared',
    'created',
    'completed',
    'saving',
    'saved',
    'saveError',
    'saveErrorChoice',
    'remove',
    'confirmRemove',
  ].map((k) => `widgets.todo.detail.${k}`),
  'widgets.search.title',
  'widgets.search.webSearch',
  'widgets.search.partialError',
  'widgets.weather.title',
  'widgets.weather.description',
  'widgets.weather.errors.network',
  'widgets.weather.conditions.c0',
  'widgets.weather.conditions.unknown',
  'widgets.shortcuts.title',
  'widgets.shortcuts.errors.urlProtocol',
  'widgets.pomodoro.title',
  'widgets.pomodoro.description',
  'widgets.pomodoro.startPhase',
  'widgets.pomodoro.today',
  'widgets.pomodoro.alreadyRunning',
  'widgets.pomodoro.cycle',
  'widgets.pomodoro.fields.longBreakEvery',
  'widgets.pomodoro.errors.range',
  ...[
    'title',
    'description',
    'empty',
    'create',
    'new',
    'details',
    'everyDay',
    'timesPerWeek',
    'weekProgress',
    'streak',
    'streakDaysSr_one',
    'streakDaysSr_other',
    'streakWeeksSr_one',
    'streakWeeksSr_other',
    'historyStreakNone',
    'historyTitle',
    'historyOf',
    'historyStreakDays_one',
    'historyStreakDays_other',
    'historyStreakWeeks_one',
    'historyStreakWeeks_other',
    'rate30',
    'rate4w',
    'noRate',
    'notExpected',
    'reminderAt',
    'reminderOff',
    'reminderZone',
    'join',
    'todayFlag',
    'beforeStart',
    'save',
    'cancel',
    'archive',
    'restore',
    'delete',
    'archived',
    'limit',
    'saved',
    'zone',
    'announce.archived',
    'announce.restored',
    'announce.deleted',
    'fields.frequency',
    'weekdaysAbbr.MO',
    'errors.title',
    'errors.reminderDays',
  ].map((k) => `widgets.habits.${k}`),
  ...[
    'title',
    'description',
    'rung',
    'missedSection',
    'plannedAt',
    'dayAtTime',
    'dateTime',
    'ok',
    'markAllSeen',
    'markAllMissedOf',
    'markAllRungOf',
    'upcoming',
    'paused',
    'finishedSection',
    'invalid',
    'new',
    'save',
    'cancel',
    'skipNext',
    'delete',
    'zone',
    'monthDaySkipped',
    'preview',
    'empty',
    'errors.past',
    'errors.pastTime',
    'errors.tooFar',
    'repeat.monthlyNth',
    'label.weekly',
  ].map((k) => `widgets.reminders.${k}`),
  ...[
    'title',
    'description',
    'view.agenda',
    'view.month',
    'daysLabel',
    'days',
    'prevMonth',
    'nextMonth',
    'prevDays',
    'nextDays',
    'today',
    'tomorrow',
    'allDay',
    'overdue',
    'nothingToday',
    'empty',
    'moreHint',
    'back',
    'allDayLong',
    'overdueLabel',
    'overdueSince',
    'toolbarLabel',
    'eventName',
    'range',
    'rangeInline',
    'eventNameStatus',
    'status.overdue',
    'status.overdueSince',
    'status.projected',
    'status.done',
    'status.planned',
    'projectedLabel',
    'doneLabel',
    'plannedLabel',
    'recurringTodo',
    'atWithZone',
    'at',
    'zoneTime',
    'recurring',
    'source.reminders',
    'source.todo',
    'source.habits',
    'partial',
    'truncated',
    'monthFailed',
    'showAgenda',
    'configNotSaved',
    'loadError',
    'sources',
    'sourcesActive',
    'sourceName.reminders',
    'sourceName.todo',
    'sourceName.habits',
    'allHidden',
  ].map((k) => `widgets.calendar.${k}`),
  'widgets.timers.title',
  'widgets.timers.description',
  'widgets.timers.start',
  'widgets.timers.startStopwatch',
  'widgets.timers.alarmSet',
  'widgets.timers.errors.sessionLimit',
  'widgets.timers.errors.alarmInvalid',
  'duration.short',
  'duration.days',
  'common.desktopOnly',
  'dashboard.defaultName',
  'dashboard.loadError',
  'dashboard.addWidget',
  'dashboard.addWidgetUnavailable',
  'dashboard.finishAdd',
  'dashboard.widgetAdded',
  'dashboard.picker.cancel',
  'dashboard.picker.limitReached',
  'dashboard.picker.noRoom',
  'dashboard.empty',
  'widgetHost.menu.label',
  'widgetHost.menu.remove',
  ...['widget', 'dashboard', 'action', 'hint', 'close', 'homeMissing', 'maxInstances'].map(
    (k) => `trash.undo.${k}`,
  ),
  'trash.undo.limit',
  'trash.undo.gone',
  'trash.undo.failed',
  'widgetHost.unknownType',
  'widgetHost.invalidConfig',
  'widgetHost.futureVersion',
  'widgetHost.resetConfig',
  'widgetHost.loadError',
  'widgetHost.retry',
];

const BACKUP_KEYS = [
  'time.justNow',
  'backup.title',
  'backup.create',
  'backup.restore.confirm',
  'backup.restore.declined',
  'backup.restore.inProgress',
  'backup.alert.dismiss',
  'backup.alert.restore.applied',
  'backup.alert.restore.rolled-back',
  'backup.alert.restore.failed',
  'backup.errors.unknown',
  'backup.errors.busy',
  'backup.errors.restart_pending',
  'backup.errors.bad_extension',
  'backup.errors.destination_in_data_root',
  'backup.errors.token_mismatch',
  'configTransfer.title',
  'configTransfer.removedWidgets',
  'configTransfer.issues.old_version',
  'configTransfer.confirm',
];
const KINDS = ['manual', 'daily', 'pre-migration', 'pre-restore', 'pre-import', 'pre-delete'];
const ERROR_KINDS = [
  'busy',
  'restart_pending',
  'not_found',
  'invalid_id',
  'no_database',
  'too_large',
  'disk_full',
  'invalid_archive',
  'schema_too_new',
  'invalid_import',
  'io',
  'database',
  'declined',
  'dialog_busy',
  'window_hidden',
  'invalid_time_zone',
  'unavailable',
  'unknown',
];

describe('fr.json backup keys', () => {
  it.each([
    ...BACKUP_KEYS,
    ...KINDS.map((k) => `backup.kind.${k}`),
    ...ERROR_KINDS.map((k) => `backup.errors.${k}`),
    ...ARCHIVE_PROBLEMS.map((k) => `backup.archiveProblems.${k}`),
    ...IMPORT_PROBLEMS.map((k) => `backup.importProblems.${k}`),
    ...IMPORT_ISSUE_CODES.map((k) => `configTransfer.issues.${k}`),
  ])('defines %s', (key) => {
    expect(typeof lookup(key)).toBe('string');
    expect((lookup(key) as string).length).toBeGreaterThan(0);
  });
});

describe('fr.json', () => {
  it.each([...SHELL_KEYS, ...WIDGET_KEYS])('defines a non-empty string for %s', (key) => {
    const value = lookup(key);
    expect(typeof value).toBe('string');
    expect((value as string).length).toBeGreaterThan(0);
  });

  it.each(['label', 'option', 'oneMinute', 'hint', 'error'])(
    'defines netAccess.probeInterval.%s',
    (key) => {
      const value = lookup(`netAccess.probeInterval.${key}`);
      expect(typeof value).toBe('string');
      expect((value as string).length).toBeGreaterThan(0);
    },
  );

  it.each([
    ...['title', 'description', 'listLabel', 'empty', 'choose', 'refresh', 'settings'],
    ...['loading', 'loadError', 'retry', 'stale', 'latencySr'],
    ...['online', 'degraded', 'offline', 'unknown', 'checking', 'missing'].map((k) => `level.${k}`),
    ...['http', 'httpProtected', 'httpLimited', 'reachable', 'mcPlayers'].map((k) => `detail.${k}`),
    ...['mcPlayersOnline', 'mcVersion'].map((k) => `detail.${k}`),
    ...['subMs', 'ms', 's'].map((k) => `latency.${k}`),
    'age',
    ...['label', 'notFound', 'wrongKind', 'remove', 'removeLabel'].map((k) => `missing.${k}`),
    ...['change', 'more'].map((k) => `announce.${k}`),
    ...['back', 'title', 'available', 'order', 'none', 'manage', 'hint', 'moveUp'].map(
      (k) => `panel.${k}`,
    ),
    ...['moveDown', 'limit', 'saving', 'saved', 'saveError'].map((k) => `panel.${k}`),
  ])('defines widgets.serviceStatus.%s', (key) => {
    expect(typeof lookup(`widgets.serviceStatus.${key}`)).toBe('string');
  });

  it.each(['edit', 'editLabel', 'save', 'cancel', 'dueLabel', 'clearDue'])(
    'no longer defines widgets.todo.%s',
    (key) => {
      expect(lookup(`widgets.todo.${key}`)).toBeUndefined();
    },
  );

  it.each([...DASHBOARD_ICONS])('has a label for the dashboard icon %s', (icon) => {
    expect(typeof lookup(`dashboards.icons.${icon}`)).toBe('string');
  });

  it.each([...CARD_TINTS])('has a label for the dashboard tint %s', (tint) => {
    expect(typeof lookup(`dashboardTheme.tints.${tint}`)).toBe('string');
  });

  it('uses Transloco interpolation for parameters', () => {
    expect(lookup('widgets.hello.greeting')).toContain('{{ name }}');
    expect(lookup('widgetHost.unknownType')).toContain('{{ type }}');
  });
});

// Spec sound-volume 1.1: the exact words.
describe('fr.json past reminder texts', () => {
  it.each([
    [
      'widgets.reminders.errors.pastTime',
      'Cette heure est déjà passée. Choisissez une heure à venir.',
    ],
    ['widgets.reminders.errors.past', 'Cette date est déjà passée. Choisissez une date à venir.'],
  ])('writes %s', (key, text) => {
    expect(lookup(key)).toBe(text);
  });
});

// Spec reliable-reminders 5.1 and 5.2: the exact words.
describe('fr.json sound texts', () => {
  it.each([
    ['sound.ringing', 'Sonne : '],
    ['sound.stop', 'Arrêter la sonnerie'],
    ['sound.stopTitle', 'Arrête le son et retire la ligne, sans rien valider.'],
    ['sound.close', 'Fermer'],
    ['sound.closeAll', 'Tout fermer'],
    ['sound.closeTitle', 'Retire de la barre sans rien valider.'],
    [
      'sound.stopError',
      "Impossible d'arrêter la sonnerie. Utilisez l'icône de Homebase près de l'horloge.",
    ],
    ['sound.closeAfterStopError', "Son arrêté, mais la ligne n'a pas pu être retirée."],
    ['sound.closeError', 'Impossible de fermer. Réessayez.'],
    ['sound.others_one', 'et {{ count }} autre'],
    ['sound.others_other', 'et {{ count }} autres'],
    ['sound.mutedLink', 'Sourdine active. Ouvrir les réglages du son.'],
    ['sound.missed.one', '1 rappel manqué'],
    ['sound.missed.many', '{{ count }} rappels manqués'],
    ['sound.announce.stopButton', 'Bouton « Arrêter la sonnerie » en haut de la page.'],
    ['sound.announce.muted', 'Sourdine active'],
    ['sound.announce.unmuted', 'Sourdine désactivée'],
    ['sound.list.show', 'Voir la liste ({{ total }})'],
    ['sound.list.title', 'Rappels et minuteurs'],
    ['sound.list.hide', 'Masquer la liste'],
    ['sound.list.ringing', 'sonne'],
    ['sound.list.missed', 'Manqués pendant que Homebase était fermé ou en veille'],
    ['sound.list.planned', 'Prévu : {{ date }}, {{ time }}'],
    ['sound.list.skipped', '+{{ count }}'],
    ['sound.list.skippedTextOne', '{{ count }} occurrence précédente sautée'],
    ['sound.list.skippedTextMany', '{{ count }} occurrences précédentes sautées'],
    ['sound.list.newest', 'Les 200 plus récents sur {{ total }}'],
    ['sound.list.closeOf', 'Fermer : '],
    ['sound.list.closeMissed', 'Fermer : rappels manqués'],
    ['settings.sound.muted', 'Sourdine'],
    [
      'settings.sound.help',
      "Coupe la sonnerie des rappels, des habitudes, du Pomodoro, des minuteurs et des alarmes. Ce qui tombe en sourdine s'affiche toujours en haut de la page, et les rappels vont dans « Manqués ».",
    ],
    ['settings.sound.volume', 'Volume des sonneries'],
    ['settings.sound.volumeValue', '{{ value }} %'],
    [
      'settings.sound.windowsVolume',
      "Ce volume s'ajoute à celui de Windows. Homebase ne peut pas savoir si celui de Windows est à zéro.",
    ],
    ['settings.sound.test', 'Tester'],
    ['settings.sound.testRinging', 'Une sonnerie est déjà en cours, à ce volume.'],
    ['settings.sound.testMuted', 'La sourdine reste active : les rappels ne sonneront pas.'],
    ['settings.sound.testError', 'Impossible de jouer le son.'],
    ['settings.sound.volumeError', 'Impossible de changer le volume.'],
    ['settings.sound.error', 'Impossible de changer la sourdine.'],
  ])('writes %s', (key, text) => {
    expect(lookup(key)).toBe(text);
  });
});
