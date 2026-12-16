import { describe, expect, it } from 'vitest';
import { lineAlphabet } from '#engine/alphabet.js';
import { glyphSegments } from '#engine/stroke-font.js';

const pointsOf = (segments: ReadonlyArray<{ x1: number; y1: number; x2: number; y2: number }>): string[] =>
  segments.flatMap(({ x1, y1, x2, y2 }) => [`${x1.toFixed(5)},${y1.toFixed(5)}`, `${x2.toFixed(5)},${y2.toFixed(5)}`]);

describe('glyphSegments', () => {
  it('refines a curved glyph through the font’s own points', () => {
    const source = lineAlphabet['O'] ?? [];
    const refined = glyphSegments('O');
    expect(refined.length).toBeGreaterThanOrEqual(source.length * 3);
    const refinedPoints = new Set(pointsOf(refined));
    for (const point of pointsOf(source)) {
      expect(refinedPoints).toContain(point);
    }
  });

  it('keeps a glyph of straight strokes and sharp corners as the font draws it', () => {
    for (const char of ['H', 'L', 'E', 'M', 'Z', '1', '4']) {
      expect(glyphSegments(char)).toHaveLength((lineAlphabet[char] ?? []).length);
    }
  });

  it('stays connected: every refined segment starts where another ends or at a font point', () => {
    const refined = glyphSegments('S');
    const ends = new Set(refined.map(({ x2, y2 }) => `${x2.toFixed(5)},${y2.toFixed(5)}`));
    const fontPoints = new Set(pointsOf(lineAlphabet['S'] ?? []));
    for (const { x1, y1 } of refined) {
      const start = `${x1.toFixed(5)},${y1.toFixed(5)}`;
      expect(ends.has(start) || fontPoints.has(start)).toBe(true);
    }
  });

  it('falls back to upper case and draws nothing for a character the font lacks', () => {
    expect(glyphSegments('☃')).toEqual([]);
    expect(glyphSegments('o').length).toBeGreaterThan(0);
  });
});
