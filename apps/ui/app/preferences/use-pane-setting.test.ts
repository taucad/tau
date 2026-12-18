import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  paneIdPattern as storedPaneIdPattern,
  settingKeyPattern as storedSettingKeyPattern,
} from '@taucad/preferences';
import { cookieName } from '@taucad/ui-core/constants/cookie.constants';
import { definePaneSetting, paneIdPattern, settingKeyPattern } from '@taucad/workbench-panes/host/pane-settings';
import { exportPaneSettings } from '@taucad/workbench-panes/export/export-settings';
import { usePaneSetting } from '#preferences/use-pane-setting.js';

const key = `tau-${cookieName.workbenchPreferences}`;

const storedValue = (): unknown => {
  const raw = globalThis.localStorage.getItem(key);
  return raw === null ? undefined : (JSON.parse(raw) as { value: unknown }).value;
};

beforeEach(() => {
  globalThis.localStorage.clear();
});

afterEach(() => {
  globalThis.localStorage.clear();
});

describe('usePaneSetting', () => {
  it('stores a pane setting in the workbench section and reads it back', () => {
    const { result } = renderHook(() => usePaneSetting(exportPaneSettings.lastFormat));
    expect(result.current[0]).toBeUndefined();

    act(() => {
      result.current[1]('stl');
    });
    expect(result.current[0]).toBe('stl');
    expect(storedValue()).toEqual({ version: 1, panes: { export: { lastFormat: 'stl' } } });
  });

  it("keeps each pane's settings apart, so a plugin pane needs no change to the store", () => {
    const layerHeight = definePaneSetting({
      pane: 'plugin.slicer',
      key: 'layerHeight',
      parse: (value) => (typeof value === 'number' ? value : undefined),
    });
    const slicer = renderHook(() => usePaneSetting(layerHeight));
    const exporter = renderHook(() => usePaneSetting(exportPaneSettings.preferredFormat));

    act(() => {
      slicer.result.current[1](0.2);
      exporter.result.current[1]('step');
    });
    expect(storedValue()).toEqual({
      version: 1,
      panes: { 'plugin.slicer': { layerHeight: 0.2 }, export: { preferredFormat: 'step' } },
    });

    act(() => {
      exporter.result.current[1](undefined);
    });
    expect(exporter.result.current[0]).toBeUndefined();
    expect(slicer.result.current[0]).toBe(0.2);
  });

  it('should declare pane settings under the same id rules the person record stores them by', () => {
    expect(paneIdPattern.source).toBe(storedPaneIdPattern.source);
    expect(paneIdPattern.flags).toBe(storedPaneIdPattern.flags);
    expect(settingKeyPattern.source).toBe(storedSettingKeyPattern.source);
    expect(settingKeyPattern.flags).toBe(storedSettingKeyPattern.flags);
  });
});
