import {
  APP_ICON_BASE64_MAX,
  APP_ICON_SRC_PREFIX,
  APP_LAUNCHER_ERROR_KINDS,
  AppLauncherError,
  appIconSrc,
  parseAppLauncher,
  parseAppLauncherList,
  translateAppLauncherError,
  UNSUPPORTED_FILE_REASONS,
} from './app-launchers';

/** PNG 1 x 1, the reference icon. */
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const DTO = {
  id: '11111111-1111-4111-8111-111111111111',
  label: 'Bloc-notes',
  path: 'C:\\Windows\\notepad.exe',
  fileName: 'notepad.exe',
  status: 'ready',
  iconPng: null,
  consentedAt: '2026-12-10T10:00:00.000Z',
  createdAt: '2026-12-10T10:00:00.000Z',
  updatedAt: '2026-12-10T10:00:00.000Z',
};

function kindOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof AppLauncherError ? error.kind : 'other';
  }
  return 'none';
}

describe('translateAppLauncherError', () => {
  it.each(APP_LAUNCHER_ERROR_KINDS.filter((k) => k !== 'corrupt_data' && k !== 'unknown'))(
    'keeps the known kind %s',
    (kind) => {
      expect(translateAppLauncherError({ kind }).kind).toBe(kind);
    },
  );

  it('reads reason, field, id and retryAfterMs', () => {
    expect(
      translateAppLauncherError({ kind: 'unsupported_file', reason: 'network' }),
    ).toMatchObject({ kind: 'unsupported_file', reason: 'network' });
    expect(translateAppLauncherError({ kind: 'invalid_input', field: 'timeZone' }).field).toBe(
      'timeZone',
    );
    expect(translateAppLauncherError({ kind: 'already_exists', id: 'x' }).existingId).toBe('x');
    expect(translateAppLauncherError({ kind: 'throttled', retryAfterMs: 1000 }).retryAfterMs).toBe(
      1000,
    );
  });

  it.each(UNSUPPORTED_FILE_REASONS)('keeps the reason %s', (reason) => {
    expect(translateAppLauncherError({ kind: 'unsupported_file', reason }).reason).toBe(reason);
  });

  it('maps an unknown reason to path and an unknown kind to unknown', () => {
    expect(translateAppLauncherError({ kind: 'unsupported_file', reason: 'zzz' }).reason).toBe(
      'path',
    );
    expect(translateAppLauncherError({ kind: 'unsupported_file' }).reason).toBe('path');
    expect(translateAppLauncherError({ kind: 'nope' }).kind).toBe('unknown');
    expect(translateAppLauncherError({ kind: 'corrupt_data' }).kind).toBe('unknown');
    expect(translateAppLauncherError('boom').kind).toBe('unknown');
    expect(translateAppLauncherError(null).kind).toBe('unknown');
  });

  it('maps rejected arguments to invalid_input and keeps an AppLauncherError as is', () => {
    expect(translateAppLauncherError('invalid args `id` for command `x`: bad').kind).toBe(
      'invalid_input',
    );
    const original = new AppLauncherError('storage', 'x');
    expect(translateAppLauncherError(original)).toBe(original);
  });
});

describe('parseAppLauncher', () => {
  it('accepts a valid DTO, with or without an icon', () => {
    expect(parseAppLauncher(DTO)).toEqual(DTO);
    expect(parseAppLauncher({ ...DTO, iconPng: PNG }).iconPng).toBe(PNG);
  });

  it.each([
    ['status', { status: 'ok' }],
    ['id', { id: 'not-a-uuid' }],
    ['uppercase id', { id: '11111111-1111-4111-8111-11111111111A' }],
    ['empty label', { label: '' }],
    ['long label', { label: 'x'.repeat(81) }],
    ['81 code points', { label: '\u{1F600}'.repeat(81) }],
    ['long path', { path: 'C'.repeat(1025) }],
    ['empty file name', { fileName: '' }],
    ['instant', { createdAt: 'yesterday' }],
    ['unknown key', { consentMac: 'a'.repeat(64) }],
    ['missing icon key', { iconPng: undefined }],
  ])('refuses a bad %s (corrupt_data)', (_name, patch) => {
    expect(kindOf(() => parseAppLauncher({ ...DTO, ...patch }))).toBe('corrupt_data');
  });

  it('accepts 80 astral characters (the bound is code points, V10)', () => {
    const label = '\u{1F600}'.repeat(80);
    expect(parseAppLauncher({ ...DTO, label }).label).toBe(label);
  });

  it('refuses a payload that is not an object or a list', () => {
    expect(kindOf(() => parseAppLauncher(null))).toBe('corrupt_data');
    expect(kindOf(() => parseAppLauncherList({}))).toBe('corrupt_data');
    expect(kindOf(() => parseAppLauncherList([DTO, { ...DTO, status: 'x' }]))).toBe('corrupt_data');
    expect(parseAppLauncherList([DTO])).toEqual([DTO]);
  });

  it.each([
    ['javascript url', 'javascript:alert(1)'],
    ['prefix already present', `data:image/png;base64,${PNG}`],
    ['gif', 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'],
    ['svg', 'PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4='],
    ['space', `${PNG.slice(0, 20)} ${PNG.slice(20)}`],
    ['quote', `${PNG.slice(0, 20)}"${PNG.slice(21)}`],
    ['angle bracket', `${PNG.slice(0, 20)}<${PNG.slice(21)}`],
    ['colon', `${PNG.slice(0, 20)}:${PNG.slice(21)}`],
    ['newline', `${PNG.slice(0, 20)}\n${PNG.slice(21)}`],
    ['length not a multiple of 4', PNG.slice(0, -1)],
    ['too long', 'iVBORw0KGgo' + 'A'.repeat(APP_ICON_BASE64_MAX + 4 - 11)],
    ['empty', ''],
    ['too short', 'iVBORw0KGgoA'],
  ])('refuses an icon that is a %s', (_name, iconPng) => {
    expect(kindOf(() => parseAppLauncher({ ...DTO, iconPng }))).toBe('corrupt_data');
  });

  it('accepts an icon of the largest size', () => {
    const iconPng = 'iVBORw0KGgo' + 'A'.repeat(APP_ICON_BASE64_MAX - 11);
    expect(iconPng).toHaveLength(APP_ICON_BASE64_MAX);
    expect(parseAppLauncher({ ...DTO, iconPng }).iconPng).toBe(iconPng);
  });
});

describe('appIconSrc', () => {
  it('is the constant prefix followed by the value, or null', () => {
    expect(APP_ICON_SRC_PREFIX).toBe('data:image/png;base64,');
    expect(appIconSrc({ iconPng: PNG })).toBe('data:image/png;base64,' + PNG);
    expect(appIconSrc({ iconPng: null })).toBeNull();
  });
});
