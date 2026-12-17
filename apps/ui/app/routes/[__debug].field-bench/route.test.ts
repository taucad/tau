import { describe, expect, it } from 'vitest';
import { readFieldBenchMatrix } from '#routes/[__debug].field-bench/route.js';

describe('field render bench route', () => {
  it('should load the three fixture fields and run the whole plan by default', () => {
    const matrix = readFieldBenchMatrix(new URLSearchParams());
    expect(matrix.fields.map((field) => field.name)).toEqual(['bracket', 'lampshade', 'textured-clock']);
    expect(matrix.fields.every((field) => field.program.module.code.includes('fn m_field'))).toBe(true);
    expect(matrix.scenarios).toBeUndefined();
    expect(matrix.variants).toBeUndefined();
    expect(matrix.dragFrames).toBeUndefined();
  });

  it('should narrow the matrix from the query', () => {
    const matrix = readFieldBenchMatrix(
      new URLSearchParams('fields=lampshade&scenarios=orbit,hover&variants=cone&quick=1'),
    );
    expect(matrix.fields.map((field) => field.name)).toEqual(['lampshade']);
    expect(matrix.scenarios).toEqual(['orbit', 'hover']);
    expect(matrix.variants).toEqual(['cone']);
    expect(matrix).toMatchObject({ dragFrames: 20, hoverToggles: 20, playbackMilliseconds: 2000 });
  });

  it('should refuse an unknown or empty variant before the bench runs', () => {
    expect(() => readFieldBenchMatrix(new URLSearchParams('variants=cone,bogus'))).toThrow(/"bogus"/);
    expect(() => readFieldBenchMatrix(new URLSearchParams('variants='))).toThrow(/""/);
  });
});
