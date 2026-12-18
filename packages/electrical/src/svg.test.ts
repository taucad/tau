import { describe, expect, it } from 'vitest';
import { electricalSvgAttributes, electricalSvgMajorVersion, electricalSvgMetadataType } from '#svg.js';

describe('electricalSvgAttributes', () => {
  it('names only data attributes, each once', () => {
    const names = Object.values(electricalSvgAttributes);

    expect(names.every((name) => name.startsWith('data-tau-'))).toBe(true);
    expect(new Set(names).size).toBe(names.length);
  });

  it('keeps the wire names and values the charter and the tscircuit drawing use', () => {
    expect(electricalSvgAttributes).toEqual({
      electrical: 'data-tau-electrical',
      board: 'data-tau-board',
      side: 'data-tau-side',
      boardExtent: 'data-tau-board-extent',
      layer: 'data-tau-layer',
      id: 'data-tau-id',
    });
    expect(electricalSvgMajorVersion).toBe('1');
    expect(electricalSvgMetadataType).toBe('application/json');
  });
});
