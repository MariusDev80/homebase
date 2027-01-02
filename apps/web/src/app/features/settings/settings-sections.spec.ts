import { SETTINGS_SECTIONS, resolveSettingsTarget } from './settings-sections';

describe('settings sections', () => {
  it('lists the seven sections in order, with their icons', () => {
    expect(SETTINGS_SECTIONS.map((s) => [s.id, s.icon])).toEqual([
      ['appearance', 'pi-palette'],
      ['sound', 'pi-volume-up'],
      ['data', 'pi-database'],
      ['network-access', 'pi-globe'],
      ['apps', 'pi-desktop'],
      ['resource-links', 'pi-link'],
      ['system', 'pi-cog'],
    ]);
  });

  it.each([
    ['backups', 'data', 'backups'],
    ['configuration', 'data', 'configuration'],
    ['trash', 'data', 'trash'],
    ['sound', 'sound', 'sound'],
    ['network-access', 'network-access', 'network-access'],
    ['apps', 'apps', 'apps'],
    ['resource-links', 'resource-links', 'resource-links'],
    ['appearance', 'appearance', null],
    ['data', 'data', null],
    ['system', 'system', null],
  ])('resolves #%s', (fragment, section, block) => {
    expect(resolveSettingsTarget(fragment)).toEqual({ section, block });
  });

  it.each([null, '', 'unknown', 'constructor', '__proto__', 'toString'])(
    'opens Appearance for %s',
    (fragment) => {
      expect(resolveSettingsTarget(fragment)).toEqual({ section: 'appearance', block: null });
    },
  );
});
