import { describe, expect, it } from 'vitest';
import { admitElectrical } from '#admission.js';
import { createElectricalHitIndex, createGrid, maxCellsPerEntry } from '#hit-test.js';
import type { ElectricalHit } from '#hit-test.js';
import { boardFixture } from '#testing/payload.fixture.js';
import { electricalLayerIdSchema } from '#electrical-ids.js';
import type { TauElectricalPayload } from '#types.js';

/** A two-layer board, admitted from JSON text so the ids are the contract's own kinds. */
const admit = (document: Record<string, unknown>): TauElectricalPayload => {
  const outcome = admitElectrical(
    JSON.stringify({
      schemaVersion: 1,
      units: { length: 'mm', angle: 'deg' },
      boards: [
        {
          id: 'board:0',
          outline: [[-20, -20, 20, -20, 20, 20, -20, 20]],
          thickness: 1.6,
          layers: [
            { id: 'layer:top', name: 'Top copper', kind: 'copper', side: 'top' },
            { id: 'layer:inner1', name: 'Inner 1', kind: 'copper', side: 'inner' },
            { id: 'layer:bottom', name: 'Bottom copper', kind: 'copper', side: 'bottom' },
          ],
        },
      ],
      nets: [{ id: 'net:GND', name: 'GND' }],
      components: [{ id: 'component:u1', refdes: 'U1', side: 'top', at: [0, 0], rotation: 0 }],
      pads: [],
      traces: [],
      vias: [],
      pours: [],
      markers: [],
      ...document,
    }),
  );
  if (outcome.status !== 'admitted') {
    throw new Error(outcome.issues.map(({ message }) => message).join('; '));
  }
  return outcome.payload;
};

const pad = (id: string, shape: Record<string, unknown>, layers: readonly string[] = ['layer:top']) => ({
  id,
  component: 'component:u1',
  pin: id.split('.').at(-1),
  net: 'net:GND',
  layers,
  shape,
});

const ids = (hits: readonly ElectricalHit[]): string[] => hits.map(({ id }) => id);

describe('createElectricalHitIndex', () => {
  it('hits a rotated rectangle inside its rotated extent and misses its unrotated corner', () => {
    const payload = admit({
      pads: [pad('pad:u1.1', { type: 'rect', at: [5, 5], size: [4, 1], rotation: 90 })],
    });
    const index = createElectricalHitIndex(payload);

    // Rotated by 90°, the long side runs along y.
    expect(ids(index.hitTest([5, 6.8], { side: 'top' }))).toEqual(['pad:u1.1']);
    expect(ids(index.hitTest([6.8, 5], { side: 'top' }))).toEqual([]);
  });

  it('hits a pill on its rounded end and misses the corner its radius cuts away', () => {
    const payload = admit({
      pads: [pad('pad:u1.1', { type: 'rect', at: [0, 0], size: [4, 2], rotation: 0, radius: 1 })],
    });
    const index = createElectricalHitIndex(payload);

    expect(ids(index.hitTest([1.9, 0], { side: 'top' }))).toEqual(['pad:u1.1']);
    expect(ids(index.hitTest([1.9, 0.9], { side: 'top' }))).toEqual([]);
    expect(ids(index.hitTest([0, 0.95], { side: 'top' }))).toEqual(['pad:u1.1']);
  });

  it('hits a trace as a stadium: half its width from the centre line, round past its ends', () => {
    const payload = admit({
      traces: [{ id: 'trace:0', net: 'net:GND', layer: 'layer:top', width: 0.4, points: [0, 0, 10, 0, 10, 10] }],
    });
    const index = createElectricalHitIndex(payload);

    expect(ids(index.hitTest([5, 0.19], { side: 'top' }))).toEqual(['trace:0']);
    expect(ids(index.hitTest([5, 0.21], { side: 'top' }))).toEqual([]);
    // Past the start, within the round cap but outside the square one's corner.
    expect(ids(index.hitTest([-0.1, 0.1], { side: 'top' }))).toEqual(['trace:0']);
    expect(ids(index.hitTest([-0.19, 0.19], { side: 'top' }))).toEqual([]);
    expect(ids(index.hitTest([10.1, 5], { side: 'top' }))).toEqual(['trace:0']);
  });

  it('hits a pour inside its outline and misses its hole', () => {
    const payload = admit({
      pours: [
        {
          id: 'pour:0',
          net: 'net:GND',
          layer: 'layer:bottom',
          rings: [
            [-10, -10, 10, -10, 10, 10, -10, 10],
            [-2, -2, 2, -2, 2, 2, -2, 2],
          ],
        },
      ],
    });
    const index = createElectricalHitIndex(payload);

    expect(ids(index.hitTest([5, 5], { side: 'bottom' }))).toEqual(['pour:0']);
    expect(ids(index.hitTest([0, 0], { side: 'bottom' }))).toEqual([]);
    expect(ids(index.hitTest([11, 0], { side: 'bottom' }))).toEqual([]);
    expect(ids(index.hitTest([0, 0], { side: 'bottom', tolerance: 2.5 }))).toEqual(['pour:0']);
  });

  it('hits a via within its diameter on any layer it spans', () => {
    const payload = admit({
      vias: [
        { id: 'via:0', net: 'net:GND', at: [3, 3], diameter: 0.6, drill: 0.3, layers: ['layer:top', 'layer:bottom'] },
      ],
    });
    const index = createElectricalHitIndex(payload);

    expect(index.hitTest([3.29, 3], { side: 'top' })).toEqual([
      { kind: 'via', id: 'via:0', net: 'net:GND', layer: 'layer:top' },
    ]);
    expect(index.hitTest([3, 3], { side: 'bottom' })).toEqual([
      { kind: 'via', id: 'via:0', net: 'net:GND', layer: 'layer:bottom' },
    ]);
    expect(index.hitTest([3.31, 3], { side: 'top' })).toEqual([]);
    expect(index.hitTest([3.31, 3], { side: 'top', tolerance: 0.05 })).toHaveLength(1);
  });

  it('returns hits topmost first for the side seen from, pads before traces before pours on one layer', () => {
    const payload = admit({
      pads: [pad('pad:u1.1', { type: 'circle', at: [0, 0], diameter: 2 })],
      traces: [
        { id: 'trace:0', layer: 'layer:top', width: 1, points: [-5, 0, 5, 0] },
        { id: 'trace:1', layer: 'layer:inner1', width: 1, points: [-5, 0, 5, 0] },
      ],
      vias: [{ id: 'via:0', at: [0, 0], diameter: 1, drill: 0.5, layers: ['layer:top', 'layer:bottom'] }],
      pours: [
        { id: 'pour:0', layer: 'layer:top', rings: [[-9, -9, 9, -9, 9, 9, -9, 9]] },
        { id: 'pour:1', layer: 'layer:bottom', rings: [[-9, -9, 9, -9, 9, 9, -9, 9]] },
      ],
    });
    const index = createElectricalHitIndex(payload);

    expect(ids(index.hitTest([0, 0], { side: 'top' }))).toEqual([
      'pad:u1.1',
      'via:0',
      'trace:0',
      'pour:0',
      'trace:1',
      'pour:1',
    ]);
    expect(ids(index.hitTest([0, 0], { side: 'bottom' }))).toEqual([
      'via:0',
      'pour:1',
      'trace:1',
      'pad:u1.1',
      'trace:0',
      'pour:0',
    ]);
  });

  it('skips objects on hidden layers and reports a multi-layer object on its nearest visible layer', () => {
    const payload = admit({
      traces: [{ id: 'trace:0', layer: 'layer:top', width: 1, points: [-5, 0, 5, 0] }],
      vias: [{ id: 'via:0', at: [0, 0], diameter: 1, drill: 0.5, layers: ['layer:top', 'layer:bottom'] }],
    });
    const index = createElectricalHitIndex(payload);

    expect(
      index.hitTest([0, 0], { side: 'top', visibleLayers: [electricalLayerIdSchema.parse('layer:bottom')] }),
    ).toEqual([{ kind: 'via', id: 'via:0', layer: 'layer:bottom' }]);
    expect(index.hitTest([0, 0], { side: 'top', visibleLayers: [] })).toEqual([]);
  });

  it('skips pads whose shape is unknown, keeping the rest of the document', () => {
    const payload = admit({
      pads: [
        pad('pad:u1.1', { type: 'oval', at: [0, 0], size: [2, 2] }),
        pad('pad:u1.2', { type: 'circle', at: [0, 0], diameter: 2 }),
      ],
    });

    expect(payload.pads[0]?.shape).toEqual({ type: 'unknown' });
    expect(ids(createElectricalHitIndex(payload).hitTest([0, 0], { side: 'top' }))).toEqual(['pad:u1.2']);
  });

  it('indexes only the board asked for, and answers nothing for a board the document lacks', () => {
    const index = createElectricalHitIndex(boardFixture);

    expect(index.board).toBe('board:0');
    expect(ids(index.hitTest([2.2, 4.7], { side: 'top' }))).toEqual(['via:0', 'trace:0']);
    expect(ids(index.hitTest([-3.55, 14.2], { side: 'top' }))).toEqual(['pad:u1.2']);

    const missing = createElectricalHitIndex({ ...boardFixture, boards: [] });
    expect(missing.board).toBeUndefined();
    expect(missing.hitTest([2.2, 4.7], { side: 'top' })).toEqual([]);
  });

  it('answers the same from a grid of thousands of objects as from a linear scan', () => {
    const traces = Array.from({ length: 4000 }, (_, index) => ({
      id: `trace:${index}`,
      layer: index % 2 === 0 ? 'layer:top' : 'layer:bottom',
      width: 0.2,
      points: [(index % 80) - 40, Math.floor(index / 80) - 25, (index % 80) - 39.5, Math.floor(index / 80) - 24.5],
    }));
    const payload = admit({ traces });
    const index = createElectricalHitIndex(payload);
    const probes = Array.from(
      { length: 200 },
      (_, probe) => [((probe * 37) % 800) / 10 - 40, ((probe * 53) % 500) / 10 - 25] as const,
    );

    for (const point of probes) {
      const expected = payload.traces
        .filter(({ points: [x0 = 0, y0 = 0, x1 = 0, y1 = 0] }) => {
          const t = Math.min(
            1,
            Math.max(
              0,
              ((point[0] - x0) * (x1 - x0) + (point[1] - y0) * (y1 - y0)) / ((x1 - x0) ** 2 + (y1 - y0) ** 2),
            ),
          );
          return Math.hypot(x0 + t * (x1 - x0) - point[0], y0 + t * (y1 - y0) - point[1]) <= 0.1;
        })
        .map(({ id }) => id);
      expect(ids(index.hitTest(point, { side: 'top' })).sort()).toEqual([...expected].sort());
    }
  });
  it('lists board-wide entries once, so the grid stays bounded, and still finds them in order', () => {
    // Thousands of small traces size the grid finely; board-wide diagonals would each span every cell of it.
    const small = Array.from({ length: 4000 }, (_, index) => ({
      id: `trace:${index}`,
      layer: 'layer:top',
      width: 0.2,
      points: [
        (index % 80) / 2 - 20,
        Math.floor(index / 80) / 2 - 20,
        (index % 80) / 2 - 19.8,
        Math.floor(index / 80) / 2 - 19.8,
      ],
    }));
    const broad = Array.from({ length: 2000 }, (_, index) => ({
      id: `trace:${4000 + index}`,
      layer: 'layer:top',
      width: 0.2,
      points: [-20, -20, 20, 20],
    }));
    const payload = admit({ traces: [...small, ...broad] });
    const bounds = payload.traces.map(({ points: [x0 = 0, y0 = 0, x1 = 0, y1 = 0] }) => ({
      bounds: [Math.min(x0, x1) - 0.1, Math.min(y0, y1) - 0.1, Math.max(x0, x1) + 0.1, Math.max(y0, y1) + 0.1] as const,
    }));

    const grid = createGrid(bounds);
    const references = grid.cells.reduce((total, cell) => total + cell.length, 0);
    expect(grid.broad).toHaveLength(broad.length);
    expect(references).toBeLessThanOrEqual(maxCellsPerEntry * payload.traces.length);
    // Replicated across every cell, the diagonals alone would hold millions of references.
    expect(references).toBeLessThan(broad.length * grid.columns);

    const hits = ids(createElectricalHitIndex(payload).hitTest([5, 5], { side: 'top' }));
    // Every diagonal passes through (5, 5), the later in the document first.
    expect(hits).toEqual(broad.map(({ id }) => id).reverse());
  });

  it('hits every edge of a polygon pad and pour at zero tolerance', () => {
    const square = [0, 0, 2, 0, 2, 2, 0, 2];
    const payload = admit({
      pads: [pad('pad:u1.1', { type: 'polygon', rings: [square] })],
      pours: [{ id: 'pour:0', net: 'net:GND', layer: 'layer:bottom', rings: [square.map((value) => value + 10)] }],
    });
    const index = createElectricalHitIndex(payload);

    for (const point of [
      [0, 1],
      [2, 1],
      [1, 0],
      [1, 2],
      [2, 2],
    ] as const) {
      expect(ids(index.hitTest(point, { side: 'top' }))).toEqual(['pad:u1.1']);
      expect(ids(index.hitTest([point[0] + 10, point[1] + 10], { side: 'bottom' }))).toEqual(['pour:0']);
    }
    expect(ids(index.hitTest([2.01, 1], { side: 'top' }))).toEqual([]);
  });
});
