import { describe, expect, it } from 'vitest';

import { solidcraftDetectPattern, solidcraftDialect } from '#solidcraft.dialect.js';
import { resolveMaterial } from '#solidcraft.materials.js';

describe('solidcraftDialect', () => {
  it('should describe a model module by its exported params', () => {
    const { defaults, schema } = solidcraftDialect.parameters({
      params: { size: { type: 'number', default: 40, min: 10, unit: 'mm' }, holes: { type: 'int', default: 4 } },
    });

    expect(defaults).toEqual({ size: 40, holes: 4 });
    expect(schema).toMatchObject({
      properties: { size: { type: 'number', minimum: 10, 'x-tau-unit': 'mm' }, holes: { type: 'integer' } },
    });
  });

  it('should claim files that import solidcraft or name it as the JSX import source', () => {
    expect(solidcraftDetectPattern.test("import { model } from 'solidcraft';")).toBe(true);
    expect(solidcraftDetectPattern.test('/** @jsxImportSource solidcraft */')).toBe(true);
    expect(solidcraftDetectPattern.test("import { Board } from '@tscircuit/core';")).toBe(false);
  });

  it('should wrap the default component as a Replicad main that takes the library first', () => {
    const module = solidcraftDialect.toReplicadModule({ default: () => null, params: {} });

    expect(module['defaultParams']).toEqual({});
    expect(typeof module['default']).toBe('function');
    expect((module['default'] as (...arguments_: unknown[]) => unknown).length).toBe(2);
  });
});

describe('resolveMaterial', () => {
  it('should map a SolidCraft material name to a glTF PBR material, case-insensitively', () => {
    expect(resolveMaterial('petg')).toEqual({
      name: 'PETG',
      pbrMetallicRoughness: { baseColorFactor: [0.2, 0.45, 0.75, 1], metallicFactor: 0, roughnessFactor: 0.3 },
    });
    expect(resolveMaterial('Glass')).toMatchObject({ alphaMode: 'BLEND' });
  });

  it('should pass a glTF material through and refuse an unknown name', () => {
    const material = { pbrMetallicRoughness: { metallicFactor: 1 } };

    expect(resolveMaterial(material)).toBe(material);
    expect(() => resolveMaterial('unobtainium')).toThrow(/Unknown material "unobtainium"/u);
  });
});
