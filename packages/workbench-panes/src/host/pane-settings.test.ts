import { describe, expect, it } from 'vitest';
import { definePaneSetting } from '#host/pane-settings.js';

const parse = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

describe('definePaneSetting', () => {
  it('should return a frozen setting with its pane id, key and parser', () => {
    const setting = definePaneSetting({ pane: 'plugin.slicer', key: 'layerHeight', parse });
    expect(setting).toEqual({ pane: 'plugin.slicer', key: 'layerHeight', parse });
    expect(Object.isFrozen(setting)).toBe(true);
  });

  it('should throw a TypeError naming the rule when the pane id is malformed', () => {
    for (const pane of ['Export', 'plugin.slicer_v2', 'plugin..slicer', '', '__proto__']) {
      expect(() => definePaneSetting({ pane, key: 'layerHeight', parse }), pane).toThrow(
        new TypeError(
          `definePaneSetting: pane id "${pane}" is not valid. Use lowercase words joined by hyphens, namespaced with dots, such as "plugin.slicer".`,
        ),
      );
    }
  });

  it('should throw a TypeError naming the rule when the key is malformed', () => {
    for (const key of ['layer-height', 'layer_height', '1st', '']) {
      expect(() => definePaneSetting({ pane: 'export', key, parse }), key).toThrow(
        new TypeError(
          `definePaneSetting: key "${key}" of pane "export" is not valid. Use camel case, such as "preferredFormat".`,
        ),
      );
    }
  });
});
