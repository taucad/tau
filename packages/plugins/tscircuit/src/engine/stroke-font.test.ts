import { describe, expect, it } from 'vitest';
import { glyphWidthRatio, lineAlphabet } from '#engine/alphabet.js';
import { glyphSegments, layoutStrokeText, strokeAlphabetText } from '#engine/stroke-font.js';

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

describe('layoutStrokeText', () => {
  it('lays text out as the Gerber exporter plots it', () => {
    // The Gerber exporter (circuit-json-to-gerber): glyphs × 0.7·font_size from the bottom-left of an advance box 0.692·font_size per
    // character and 0.7·font_size high, centred on the anchor; stroke 0.09·font_size.
    const fontSize = 2;
    const { segments, strokeWidth } = layoutStrokeText('LL', fontSize);
    const [left, bottom] = [-(2 * glyphWidthRatio * fontSize) / 2, -(0.7 * fontSize) / 2];
    const expected = [0, 1].flatMap((index) =>
      (lineAlphabet['L'] ?? []).map(({ x1, y1, x2, y2 }) => [
        [left + index * glyphWidthRatio * fontSize + x1 * 0.7 * fontSize, bottom + y1 * 0.7 * fontSize],
        [left + index * glyphWidthRatio * fontSize + x2 * 0.7 * fontSize, bottom + y2 * 0.7 * fontSize],
      ]),
    );
    expect(segments).toHaveLength(expected.length);
    for (const [index, segment] of segments.entries()) {
      expect(segment[0][0]).toBeCloseTo(expected[index]![0]![0]!, 9);
      expect(segment[0][1]).toBeCloseTo(expected[index]![0]![1]!, 9);
      expect(segment[1][0]).toBeCloseTo(expected[index]![1]![0]!, 9);
      expect(segment[1][1]).toBeCloseTo(expected[index]![1]![1]!, 9);
    }
    expect(strokeWidth).toBeCloseTo(0.18, 9);
  });

  it('aligns the advance box corner on the anchor', () => {
    const xs = (alignment: string) =>
      layoutStrokeText('L', 1, alignment)
        .segments.flat()
        .map(([x]) => x);
    const ys = (alignment: string) =>
      layoutStrokeText('L', 1, alignment)
        .segments.flat()
        .map(([, y]) => y);
    expect(Math.min(...xs('bottom_left'))).toBeGreaterThanOrEqual(0);
    expect(Math.min(...ys('bottom_left'))).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs('top_right'))).toBeLessThanOrEqual(0);
    expect(Math.max(...ys('top_right'))).toBeLessThanOrEqual(1e-9);
  });

  it('advances past a character the font lacks, drawing nothing for it', () => {
    const plain = layoutStrokeText('1 2', 1, 'bottom_left').segments;
    const colon = layoutStrokeText('1:2', 1, 'bottom_left').segments;
    expect(colon).toEqual(plain);
  });
});

describe('strokeAlphabetText', () => {
  const scale = 'data-real-to-screen-transform="matrix(10,0,0,-10,100,100)"';
  const font =
    '<style data-tscircuit-alphabet-font="" type="text/css">@font-face { font-family: \'TscircuitAlphabet\'; }</style>';
  const text = (body: string, extra = '') =>
    `<text x="0" y="0" font-family="TscircuitAlphabet" font-size="10" text-anchor="start" dominant-baseline="text-after-edge" transform="matrix(1,0,0,1,50,60)" fill="rgb(255, 255, 255)" data-type="pcb_silkscreen_text" data-pcb-silkscreen-text-id="t1" data-pcb-layer="top"${extra}>${body}</text>`;

  it('redraws stroke-font text as a scaling stroked path in place of the web font', () => {
    const svg = `<svg ${scale} width="200">${text('R1')}${font}</svg>`;
    const stroked = strokeAlphabetText(svg);
    expect(stroked).not.toContain('<text');
    expect(stroked).not.toContain('@font-face');
    const path = /<path [^>]*>/u.exec(stroked)?.[0] ?? '';
    expect(path).toContain('transform="matrix(1,0,0,1,50,60) scale(10 -10)"');
    expect(path).toContain('stroke="rgb(255, 255, 255)"');
    expect(path).toContain('stroke-width="0.09"');
    expect(path).toContain('vector-effect="none"');
    expect(path).toContain('data-pcb-silkscreen-text-id="t1"');
    // At bottom_left the path starts at or right of the anchor, at or above it (Y up before the flip).
    const numbers = [...(/ d="([^"]*)"/u.exec(path)?.[1] ?? '').matchAll(/-?[\d.]+/gu)].map((match) =>
      Number(match[0]),
    );
    expect(Math.min(...numbers)).toBeGreaterThanOrEqual(0);
  });

  it('keeps the web font while any text still uses it, and leaves an unscaled SVG alone', () => {
    const unscaled = `<svg width="200">${text('R1')}${font}</svg>`;
    expect(strokeAlphabetText(unscaled)).toBe(unscaled);
    const other = '<text font-family="Arial" font-size="3">1</text>';
    const stroked = strokeAlphabetText(`<svg ${scale}>${text('R1')}${other}${font}</svg>`);
    expect(stroked).toContain(other);
    expect(stroked).not.toContain('@font-face');
  });

  it('draws each tspan as a line and unescapes entities', () => {
    const svg = `<svg ${scale}>${text('<tspan x="0">A&amp;B</tspan><tspan x="0" dy="10">C</tspan>')}</svg>`;
    const single = strokeAlphabetText(`<svg ${scale}>${text('A&amp;B')}</svg>`);
    const length = (svg: string) => (/ d="([^"]*)"/u.exec(svg)?.[1] ?? '').length;
    expect(length(single)).toBeGreaterThan(0);
    expect(length(strokeAlphabetText(svg))).toBeGreaterThan(length(single));
  });
});
