import type * as DeploymentModeModule from '#cloud/deployment-mode.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { availableSettingsSections, searchSettings, settingsSections } from '#components/settings/settings-registry.js';
import { experimentalFeatureFlagNames } from '#flags/flag.constants.js';
import { offlineAvailabilityDescription, offlineAvailabilityTitle } from '#lib/offline-copy.js';

vi.mock('#cloud/deployment-mode.js', async () => ({
  ...(await vi.importActual<typeof DeploymentModeModule>('#cloud/deployment-mode.js')),
  initialDeploymentMode: { state: 'funded', basis: 'confirmed', environment: 'development' },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock('#environment.config.js');
  vi.resetModules();
});

describe('searchSettings', () => {
  it('should include every setting when its section matches', () => {
    const result = searchSettings('agents');

    expect(result).toHaveLength(1);
    expect(result[0]?.section.id).toBe('agents');
    expect(result[0]?.entries.map(({ id }) => id)).toEqual([
      'show-credits',
      'queue-follow-ups',
      'filesystem-context',
      'active-file',
      'open-tabs',
      'testing-tools',
    ]);
  });

  it('should register every feature flag with globally unique setting ids', () => {
    const entries = settingsSections.flatMap(({ entries }) => entries);
    const featureFlagIds = settingsSections.find(({ id }) => id === 'experimental')?.entries.map(({ id }) => id);

    expect(featureFlagIds).toEqual(experimentalFeatureFlagNames.map((flag) => `flag-${flag}`));
    expect(new Set(entries.map(({ id }) => id)).size).toBe(entries.length);
  });

  it('offers Machines in Experimental on desktop, and its section only while the setting is on', async () => {
    vi.stubEnv('TAU_TARGET', 'desktop');
    vi.resetModules();
    const desktop = await import('#components/settings/settings-registry.js');
    const desktopFlags = await import('#flags/flag.constants.js');
    expect(desktopFlags.experimentalFeatureFlagNames).toContain('machines');
    expect(
      desktop
        .searchSettings(
          'machines',
          desktop.availableSettingsSections(() => false),
        )
        .flatMap(({ entries }) => entries.map(({ id }) => id)),
    ).toContain('flag-machines');
    const sectionIds = (isOn: (flag: string) => boolean): string[] =>
      desktop.availableSettingsSections(isOn).map(({ id }) => id);
    expect(sectionIds(() => false)).not.toContain('machines');
    expect(desktop.searchSettings('firmware').map(({ section }) => section.id)).not.toContain('machines');
    expect(sectionIds((flag) => flag === 'machines')).toContain('machines');
  });

  it('offers Faster drags in BRep view in Experimental and in search, on the web and on desktop, off until chosen', async () => {
    const entry = {
      id: 'flag-parameterLane',
      label: 'Faster drags in BRep view',
      description: 'Redraw the model at once as you drag, where the BRep view can follow',
    };
    const offered = async (): Promise<void> => {
      const { searchSettings: search } = await import('#components/settings/settings-registry.js');
      const flags = await import('#flags/flag.constants.js');
      expect(search('faster drags').flatMap(({ entries }) => entries)).toEqual([expect.objectContaining(entry)]);
      expect(flags.featureFlagDefaults.parameterLane).toBe(false);
      // A flag PostHog decides is never in Experimental, and a stored choice would not hold.
      expect(flags.isRemoteFeatureFlag('parameterLane')).toBe(false);
      // The estimates between two kernel answers stay hidden and off.
      expect(flags.experimentalFeatureFlagNames).not.toContain('parameterAnchors');
      expect(flags.featureFlagDefaults.parameterAnchors).toBe(false);
    };
    await offered();
    vi.stubEnv('TAU_TARGET', 'desktop');
    vi.resetModules();
    await offered();
  });

  it('never offers Machines on the web, which has no machine host: no section and no Experimental toggle', () => {
    expect(experimentalFeatureFlagNames).not.toContain('machines');
    expect(availableSettingsSections((flag) => flag === 'machines').some(({ id }) => id === 'machines')).toBe(false);
    expect(searchSettings('machines').flatMap(({ entries }) => entries.map(({ id }) => id))).not.toContain(
      'flag-machines',
    );
  });

  it('should find Machines by the parts and print options its machine details show on desktop', async () => {
    vi.stubEnv('TAU_TARGET', 'desktop');
    vi.resetModules();
    const desktop = await import('#components/settings/settings-registry.js');
    const withMachines = desktop.availableSettingsSections((flag) => flag === 'machines');

    for (const query of [
      'firmware',
      'nozzle',
      'build volume',
      'demo speed',
      'enclosure',
      'kinematics',
      'bed plate',
      'chamber fan',
      'ams filament',
      'camera',
      'lan mode',
      'speed profile',
      'slicing',
      'bed leveling',
      'flow calibration',
      'timelapse',
      'router',
      'cnc mill',
      'grbl',
      'carvera',
      'spindle',
    ]) {
      expect(
        desktop.searchSettings(query, withMachines).flatMap(({ entries }) => entries.map(({ id }) => id)),
      ).toContain('machines');
    }
  });

  it('should offer no browser storage setting in the desktop app, where Home is a folder on disk', async () => {
    vi.stubEnv('TAU_TARGET', 'desktop');
    vi.resetModules();
    const desktop = await import('#components/settings/settings-registry.js');

    expect(desktop.settingsSections.flatMap(({ entries }) => entries.map(({ id }) => id))).not.toContain(
      'browser-storage',
    );
    expect(settingsSections.flatMap(({ entries }) => entries.map(({ id }) => id))).toContain('browser-storage');
  });

  it('should offer Make Tau available offline in Filesystem beside browser storage on the web only, worded as its row (OW4)', async () => {
    const filesystem = (sections: typeof settingsSections) =>
      sections.find(({ id }) => id === 'filesystem')?.entries ?? [];
    const entry = filesystem(settingsSections).find(({ id }) => id === 'offline-availability');
    expect(filesystem(settingsSections).map(({ id }) => id)).toStrictEqual([
      'workspaces',
      'browser-storage',
      'offline-availability',
    ]);
    expect(entry?.label).toBe(offlineAvailabilityTitle);
    expect(entry?.description).toBe(offlineAvailabilityDescription);
    for (const query of ['offline', 'save data', 'data saver']) {
      expect(searchSettings(query).flatMap(({ entries }) => entries.map(({ id }) => id))).toContain(
        'offline-availability',
      );
    }

    vi.stubEnv('TAU_TARGET', 'desktop');
    vi.resetModules();
    const desktop = await import('#components/settings/settings-registry.js');
    expect(filesystem(desktop.settingsSections).map(({ id }) => id)).not.toContain('offline-availability');
  });

  it('should offer the analytics switch in Data controls on desktop only, where cookie preferences do not apply', async () => {
    const dataControls = (sections: typeof settingsSections): string[] =>
      sections.find(({ id }) => id === 'data-controls')?.entries.map(({ id }) => id) ?? [];
    expect(dataControls(settingsSections)).not.toContain('desktop-analytics');
    expect(dataControls(settingsSections)).toContain('cookie-preferences');

    vi.stubEnv('TAU_TARGET', 'desktop');
    vi.resetModules();
    const desktop = await import('#components/settings/settings-registry.js');

    expect(dataControls(desktop.settingsSections)).toContain('desktop-analytics');
    expect(dataControls(desktop.settingsSections)).not.toContain('cookie-preferences');
    expect(desktop.searchSettings('analytics').flatMap(({ entries }) => entries.map(({ id }) => id))).toEqual([
      'desktop-analytics',
    ]);
  });

  it('should hide automatic reload from search and Experimental', () => {
    expect(searchSettings('automatic reload')).toEqual([]);
    expect(experimentalFeatureFlagNames).not.toContain('automaticReload');
  });

  it('should keep API keys out of navigation and search', () => {
    expect(settingsSections.map(({ id }) => String(id))).not.toContain('api-keys');
    expect(searchSettings('API keys')).toEqual([]);
  });

  it('should offer Workspaces in navigation and search only where folders can be connected', () => {
    const ids = (sections: ReturnType<typeof availableSettingsSections>): string[] =>
      sections.flatMap(({ entries }) => entries.map(({ id }) => id));
    const withoutFolders = availableSettingsSections(() => false, true, false);

    expect(ids(availableSettingsSections(() => false, true, true))).toContain('workspaces');
    expect(ids(withoutFolders)).not.toContain('workspaces');
    expect(ids(withoutFolders)).toContain('browser-storage');
    expect(
      searchSettings('directory', withoutFolders).flatMap(({ entries }) => entries.map(({ id }) => id)),
    ).not.toContain('workspaces');
  });
});
