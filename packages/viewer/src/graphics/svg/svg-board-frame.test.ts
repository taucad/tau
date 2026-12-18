import { describe, expect, it } from 'vitest';
import {
  affineScale,
  applyAffine,
  determinant,
  invertAffine,
  parseAffineTransform,
  parseExtentSize,
} from '#graphics/svg/svg-board-frame.js';

describe('parseAffineTransform', () => {
  it('reads the whole matrix, translation included', () => {
    expect(parseAffineTransform('matrix(30.8,0,0,-30.8,412.3,662.9)')).toEqual([30.8, 0, 0, -30.8, 412.3, 662.9]);
    expect(parseAffineTransform(' matrix( 10 0 0 -10 50 50 ) ')).toEqual([10, 0, 0, -10, 50, 50]);
  });

  it('composes a transform list, applying its last item first', () => {
    const matrix = parseAffineTransform('translate(50, 50) scale(10, -10)');
    expect(matrix).toEqual([10, 0, 0, -10, 50, 50]);
    expect(applyAffine(parseAffineTransform('rotate(90)')!, [1, 0]).map((value) => Math.round(value))).toEqual([0, 1]);
  });

  it('refuses text that is not an invertible SVG transform list', () => {
    for (const value of [undefined, '', 'matrix(1,0,0)', 'matrix(0,0,0,0,1,1)', 'spin(3)', 'matrix(1,0,0,1,a,0)']) {
      expect(parseAffineTransform(value), String(value)).toBeUndefined();
    }
  });
});

describe('affine maps', () => {
  it('inverts a mirrored board map back onto board millimetres', () => {
    // A bottom view: the top view's matrix (y flipped to point down the page, a negative determinant) mirrored left to
    // right about an 800 px wide drawing, which flips the sign back.
    const top = parseAffineTransform('matrix(28.39,0,0,-28.39,402.5,641.8)')!;
    const bottom = parseAffineTransform('matrix(-28.39,0,0,-28.39,397.5,641.8)')!;
    expect(determinant(top)).toBeLessThan(0);
    expect(determinant(bottom)).toBeGreaterThan(0);
    const pad = [5.25, -8.5] as const;
    const [x, y] = applyAffine(invertAffine(bottom), applyAffine(bottom, pad));
    expect(x).toBeCloseTo(pad[0], 12);
    expect(y).toBeCloseTo(pad[1], 12);
  });

  it('measures the length scale whatever the mirror or rotation', () => {
    expect(affineScale([-10, 0, 0, -10, 1, 2])).toBe(10);
    expect(affineScale(parseAffineTransform('rotate(30) scale(4)')!)).toBeCloseTo(4, 12);
  });
});

describe('parseExtentSize', () => {
  it('reads a minX minY maxX maxY extent as a width and height', () => {
    expect(parseExtentSize('-13 -21 13 21')).toEqual([26, 42]);
    expect(parseExtentSize('0,0,2.5,1')).toEqual([2.5, 1]);
  });

  it('refuses anything but four numbers enclosing an area', () => {
    for (const value of [undefined, '', '1 2 3', '0 0 0 5', '5 5 1 1', '0 0 a 1']) {
      expect(parseExtentSize(value), String(value)).toBeUndefined();
    }
  });
});
