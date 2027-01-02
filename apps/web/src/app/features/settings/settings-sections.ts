export type SettingsSectionId =
  'appearance' | 'sound' | 'data' | 'network-access' | 'apps' | 'resource-links' | 'system';

/** block: id of the target card, null for the top of the page. */
export interface SettingsTarget {
  readonly section: SettingsSectionId;
  readonly block: string | null;
}

export const SETTINGS_SECTIONS: readonly {
  readonly id: SettingsSectionId;
  readonly icon: string;
}[] = [
  { id: 'appearance', icon: 'pi-palette' },
  { id: 'sound', icon: 'pi-volume-up' },
  { id: 'data', icon: 'pi-database' },
  { id: 'network-access', icon: 'pi-globe' },
  { id: 'apps', icon: 'pi-desktop' },
  { id: 'resource-links', icon: 'pi-link' },
  { id: 'system', icon: 'pi-cog' },
];

const DEFAULT_TARGET: SettingsTarget = { section: 'appearance', block: null };

// A Map: an unknown fragment ("constructor" included) never reaches the DOM.
const TARGETS = new Map<string, SettingsTarget>([
  ['appearance', DEFAULT_TARGET],
  ['data', { section: 'data', block: null }],
  ['system', { section: 'system', block: null }],
  ['backups', { section: 'data', block: 'backups' }],
  ['configuration', { section: 'data', block: 'configuration' }],
  ['trash', { section: 'data', block: 'trash' }],
  ['sound', { section: 'sound', block: 'sound' }],
  ['network-access', { section: 'network-access', block: 'network-access' }],
  ['apps', { section: 'apps', block: 'apps' }],
  ['resource-links', { section: 'resource-links', block: 'resource-links' }],
]);

export function resolveSettingsTarget(fragment: string | null): SettingsTarget {
  return (fragment === null ? undefined : TARGETS.get(fragment)) ?? DEFAULT_TARGET;
}
