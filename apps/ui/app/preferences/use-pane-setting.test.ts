import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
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
  vi.restoreAllMocks();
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

  it('should show a change another tab stored without a reload', () => {
    const { result } = renderHook(() => usePaneSetting(exportPaneSettings.preferredFormat));
    act(() => {
      result.current[1]('stl');
    });

    const raw = JSON.stringify({ value: { version: 1, panes: { export: { preferredFormat: 'step' } } } });
    act(() => {
      globalThis.localStorage.setItem(key, raw);
      globalThis.dispatchEvent(new StorageEvent('storage', { key, newValue: raw }));
    });
    expect(result.current[0]).toBe('step');
  });

  it('should not write a value equal to the one stored', () => {
    const { result } = renderHook(() => usePaneSetting(exportPaneSettings.lastFormat));
    act(() => {
      result.current[1]('stl');
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    act(() => {
      result.current[1]('stl');
    });
    expect(setItem).not.toHaveBeenCalled();
  });

  it('should keep a write the device refused applied in this tab', () => {
    const { result } = renderHook(() => usePaneSetting(exportPaneSettings.lastFormat));
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    // The module's store holds a refused write until a later write saves it, so drain it for the tests after this one.
    onTestFinished(() => {
      setItem.mockRestore();
      act(() => {
        result.current[1](undefined);
      });
    });

    act(() => {
      result.current[1]('3mf');
    });
    expect(result.current[0]).toBe('3mf');
    expect(storedValue()).toBeUndefined();
  });

  it('should keep the parsed value of an object-valued setting stable across renders', () => {
    const profile = definePaneSetting({
      pane: 'plugin.slicer',
      key: 'profile',
      parse: (value) =>
        typeof value === 'object' && value !== null && 'layer' in value && typeof value.layer === 'number'
          ? { layer: value.layer }
          : undefined,
    });
    const { result, rerender } = renderHook(() => usePaneSetting(profile));
    act(() => {
      result.current[1]({ layer: 0.2 });
    });
    const first = result.current[0];
    rerender();
    expect(first).toEqual({ layer: 0.2 });
    expect(result.current[0]).toBe(first);
  });

  it('should refuse an address with a malformed pane id rather than store it', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const malformed = { pane: 'Export', key: 'lastFormat', parse: exportPaneSettings.lastFormat.parse };
    expect(() => renderHook(() => usePaneSetting(malformed))).toThrow(
      new TypeError(
        'Pane setting pane id "Export" is not valid: use lowercase words joined by hyphens, namespaced with dots, such as "plugin.slicer".',
      ),
    );
    expect(storedValue()).toBeUndefined();
  });

  it('should store an equal value again once the device accepts writes after refusing one', () => {
    const { result } = renderHook(() => usePaneSetting(exportPaneSettings.lastFormat));
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    act(() => {
      result.current[1]('3mf');
    });
    expect(storedValue()).toBeUndefined();

    setItem.mockRestore();
    act(() => {
      result.current[1]('3mf');
    });
    expect(storedValue()).toEqual({ version: 1, panes: { export: { lastFormat: '3mf' } } });
  });
});
