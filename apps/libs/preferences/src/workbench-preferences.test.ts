import { describe, expect, it } from 'vitest';
import {
  emptyWorkbenchPreferences,
  paneSettingPatch,
  prepareSectionWrite,
  readPaneSetting,
  readSection,
  workbenchPreferencesSection,
} from '@taucad/preferences';
import type { PaneSettingAddress } from '@taucad/preferences';

const preferredFormat: PaneSettingAddress<string> = {
  pane: 'export',
  key: 'preferredFormat',
  parse: (value) => (typeof value === 'string' ? value : undefined),
};

const write = (raw: string | undefined, value: string | undefined): string => {
  const prepared = prepareSectionWrite(workbenchPreferencesSection, raw, paneSettingPatch(preferredFormat, value));
  if (prepared.status !== 'write') {
    throw new Error('expected a write');
  }
  return prepared.raw;
};

describe('workbench-preferences', () => {
  it('reads an absent section as empty, with no pane setting set', () => {
    const read = readSection(workbenchPreferencesSection, undefined);
    expect(read).toEqual({ status: 'empty', value: emptyWorkbenchPreferences });
    expect(readPaneSetting(read.value, preferredFormat)).toBeUndefined();
  });

  it('sets a pane setting and reads it back', () => {
    const raw = write(undefined, 'stl');
    expect(readPaneSetting(readSection(workbenchPreferencesSection, raw).value, preferredFormat)).toBe('stl');
  });

  it('resets a pane setting when written undefined, dropping the pane record it leaves empty', () => {
    const raw = write(write(undefined, 'stl'), undefined);
    expect(readSection(workbenchPreferencesSection, raw).value).toEqual({ version: 1, panes: {} });
  });

  it('keeps settings of panes and keys this build does not know', () => {
    const plugin = JSON.stringify({
      value: { version: 1, panes: { 'plugin.slicer': { profile: { layer: 0.2 } }, export: { later: [1] } } },
    });
    const raw = write(plugin, 'step');
    expect(readSection(workbenchPreferencesSection, raw).value).toEqual({
      version: 1,
      panes: { 'plugin.slicer': { profile: { layer: 0.2 } }, export: { later: [1], preferredFormat: 'step' } },
    });
  });

  it('reads a stored value the setting does not understand as unset', () => {
    const raw = JSON.stringify({ value: { version: 1, panes: { export: { preferredFormat: 42 } } } });
    expect(readPaneSetting(readSection(workbenchPreferencesSection, raw).value, preferredFormat)).toBeUndefined();
  });

  it('keeps a stored pane id or key this build would not accept through an unrelated write', () => {
    const stored = JSON.stringify({
      value: {
        version: 1,
        panes: { 'plugin.slicer_v2': { layer: 0.2 }, export: { 'last-format': 'stl', lastFormat: 'step' } },
      },
    });
    expect(readSection(workbenchPreferencesSection, stored).status).toBe('current');
    const raw = write(stored, '3mf');
    expect(readSection(workbenchPreferencesSection, raw).value).toEqual({
      version: 1,
      panes: {
        'plugin.slicer_v2': { layer: 0.2 },
        export: { 'last-format': 'stl', lastFormat: 'step', preferredFormat: '3mf' },
      },
    });
  });

  it('refuses to write or read through an address that breaks the id rules', () => {
    const badPane: PaneSettingAddress<string> = { ...preferredFormat, pane: 'Export' };
    const badKey: PaneSettingAddress<string> = { ...preferredFormat, key: 'preferred-format' };
    expect(() => paneSettingPatch(badPane, 'stl')).toThrow(TypeError);
    expect(() => paneSettingPatch(badKey, 'stl')).toThrow(/camel case/u);
    expect(() => readPaneSetting(emptyWorkbenchPreferences, badPane)).toThrow(/lowercase words/u);
  });

  it('reads only stored settings, never inherited properties', () => {
    const inherited: PaneSettingAddress<unknown> = { pane: 'export', key: 'constructor', parse: (value) => value };
    const raw = write(undefined, 'stl');
    expect(readPaneSetting(readSection(workbenchPreferencesSection, raw).value, inherited)).toBeUndefined();
    expect(readPaneSetting(emptyWorkbenchPreferences, { ...inherited, pane: 'constructor' })).toBeUndefined();
  });

  it('leaves a section a later build wrote alone', () => {
    const raw = JSON.stringify({ value: { version: 2, panes: {} } });
    expect(prepareSectionWrite(workbenchPreferencesSection, raw, paneSettingPatch(preferredFormat, 'stl')).status).toBe(
      'newer',
    );
  });
});

describe('mergeWorkbenchPreferences', () => {
  const profile: PaneSettingAddress<unknown> = { pane: 'plugin.slicer', key: 'profile', parse: (value) => value };

  it('replaces an object-valued setting whole rather than merging into it', () => {
    const stored = JSON.stringify({
      value: { version: 1, panes: { 'plugin.slicer': { profile: { layer: 0.2, support: true } } } },
    });
    const prepared = prepareSectionWrite(
      workbenchPreferencesSection,
      stored,
      paneSettingPatch(profile, { layer: 0.1 }),
    );
    expect(prepared.value.panes['plugin.slicer']).toEqual({ profile: { layer: 0.1 } });
  });

  it('keeps a pane or setting named version, and version keys inside a value', () => {
    const named: PaneSettingAddress<unknown> = { pane: 'version', key: 'version', parse: (value) => value };
    const prepared = prepareSectionWrite(
      workbenchPreferencesSection,
      undefined,
      paneSettingPatch(named, { version: 2 }),
    );
    expect(prepared.value).toEqual({ version: 1, panes: { version: { version: { version: 2 } } } });
  });
});
