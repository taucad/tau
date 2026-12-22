/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  bb400,
  bb830,
  bodyCentre,
  breadboardConnectivity,
  expectedConnectivity,
  holeKey,
  holePosition,
  isRadial,
  layoutBreadboard,
  nodeOf,
  pitch,
  radialHalfDepth,
} from '#engine/breadboard-layout.js';
import type { BreadboardLayout, Hole } from '#engine/breadboard-layout.js';

type Element = { type: string } & Record<string, unknown>;

/** A fixture's circuit JSON (see each fixture's `provenance` and `fixtures/breadboard/boards.ts`). */
const fixture = (name: string): Element[] =>
  (
    JSON.parse(readFileSync(new URL(`../fixtures/breadboard/${name}.json`, import.meta.url), 'utf8')) as {
      circuitJson: Element[];
    }
  ).circuitJson;

const fixtures = ['led', 'blinker555', 'transistor', 'mcu', 'jst-programmer'] as const;

const everyHole = (layout: BreadboardLayout): Hole[] => [
  ...layout.parts.flatMap((part) => part.legs.map((leg) => leg.hole)),
  ...layout.wires.flatMap((wire) => [wire.from, wire.to]),
  ...layout.supplies.flatMap((supply) => [supply.positive.hole, supply.negative.hole]),
];

type Point = { x: number; y: number };

/** Points every quarter millimetre along a polyline. */
const sampled = (points: readonly Point[]): Point[] =>
  points.slice(1).flatMap((point, index) => {
    const start = points[index]!;
    const count = Math.max(1, Math.ceil(Math.hypot(point.x - start.x, point.y - start.y) / 0.25));
    return Array.from({ length: count + 1 }, (_, step) => ({
      x: start.x + ((point.x - start.x) * step) / count,
      y: start.y + ((point.y - start.y) * step) / count,
    }));
  });

/** The points of `b` bucketed by millimetre, for {@link longestRunNear}. */
const buckets = (points: readonly Point[]): Map<string, Point[]> => {
  const map = new Map<string, Point[]>();
  for (const point of points) {
    const key = `${Math.floor(point.x)}:${Math.floor(point.y)}`;
    map.set(key, [...(map.get(key) ?? []), point]);
  }
  return map;
};

/** The longest stretch of `a` that lies within `distance` (at most 1 mm) of `b`, in millimetres. */
const longestRunNear = ([a, b]: readonly [readonly Point[], Map<string, Point[]>], distance: number): number => {
  let [run, longest] = [0, 0];
  for (const point of a) {
    const [cx, cy] = [Math.floor(point.x), Math.floor(point.y)];
    let near = false;
    for (let dx = -1; dx <= 1 && !near; dx++) {
      for (let dy = -1; dy <= 1 && !near; dy++) {
        near = (b.get(`${cx + dx}:${cy + dy}`) ?? []).some(
          (other) => Math.hypot(point.x - other.x, point.y - other.y) < distance,
        );
      }
    }
    run = near ? run + 0.25 : 0;
    longest = Math.max(longest, run);
  }
  return longest;
};

const legsOf = (layout: BreadboardLayout, name: string): Hole[] =>
  layout.parts.find((part) => part.name === name)?.legs.map((leg) => leg.hole) ?? [];

describe('breadboard models', () => {
  it('should match the BB830 and its half: tie points, pitch, channel and rail groups', () => {
    expect(bb830.columns * 10 + 4 * bb830.railColumns.length).toBe(830);
    expect(bb400.columns * 10 + 4 * bb400.railColumns.length).toBe(400);
    expect([bb830.width, bb830.height]).toEqual([165.1, 54.6]);
    const at = (hole: Hole) => holePosition(bb830, hole);
    expect(
      at({ board: 0, kind: 'strip', column: 2, row: 0 }).x - at({ board: 0, kind: 'strip', column: 1, row: 0 }).x,
    ).toBeCloseTo(pitch);
    // Rows e to f across the channel: three pitches, 7.62 mm.
    expect(
      at({ board: 0, kind: 'strip', column: 1, row: 5 }).y - at({ board: 0, kind: 'strip', column: 1, row: 4 }).y,
    ).toBeCloseTo(7.62);
    // Rails in groups of five with one pitch between groups, centred over the strips.
    const gaps = bb830.railColumns.slice(1).map((column, index) => column - bb830.railColumns[index]!);
    expect(gaps.filter((gap) => gap === 2)).toHaveLength(9);
    expect(gaps.filter((gap) => gap === 1)).toHaveLength(40);
    expect((bb830.railColumns[0]! + bb830.railColumns.at(-1)!) / 2).toBe(32);
    // Every hole lies on the body.
    for (const spec of [bb830, bb400]) {
      for (const hole of [
        { board: 0, kind: 'strip', column: 1, row: 0 },
        { board: 0, kind: 'strip', column: spec.columns, row: 9 },
        { board: 0, kind: 'rail', rail: 0, column: spec.railColumns[0]! },
        { board: 0, kind: 'rail', rail: 3, column: spec.railColumns.at(-1)! },
      ] as const) {
        const { x, y } = holePosition(spec, hole);
        expect(x > 2 && x < spec.width - 2 && y > 2 && y < spec.height - 2).toBe(true);
      }
    }
  });
});

// The 63-part stress test takes a few seconds to lay out and route.
describe.each(fixtures)('breadboard layout of %s', { timeout: 30_000 }, (name) => {
  const circuitJson = fixture(name);
  const layout = layoutBreadboard(circuitJson);

  it("should wire exactly the circuit's nets over the parts it places", () => {
    expect(breadboardConnectivity(layout)).toEqual(expectedConnectivity(layout));
  });

  it('should place every part that has a breadboard form', () => {
    const parts = circuitJson.filter((element) => element.type === 'source_component').length;
    expect(layout.parts.length + layout.supplies.length).toBe(parts);
    expect(layout.skipped).toEqual([]);
  });

  it('should put one leg or wire end in a hole, on the board', () => {
    const holes = everyHole(layout);
    expect(new Set(holes.map((hole) => holeKey(hole))).size).toBe(holes.length);
    for (const hole of holes) {
      expect(hole.board).toBeLessThan(layout.boards);
      if (hole.kind === 'strip') {
        expect(hole.column >= 1 && hole.column <= layout.spec.columns && hole.row >= 0 && hole.row <= 9).toBe(true);
      } else {
        expect(layout.spec.railColumns).toContain(hole.column);
      }
    }
  });

  it('should run every wire from its hole to its hole in straight runs along rows and columns', () => {
    for (const wire of layout.wires) {
      const [first, last] = [wire.path[0]!, wire.path.at(-1)!];
      const [from, to] = [holePosition(layout.spec, wire.from), holePosition(layout.spec, wire.to)];
      expect(Math.hypot(first.x - from.x, first.y - from.y)).toBeLessThan(1e-6);
      expect(Math.hypot(last.x - to.x, last.y - to.y)).toBeLessThan(1e-6);
      for (const [index, point] of wire.path.slice(1).entries()) {
        const start = wire.path[index]!;
        expect(Math.min(Math.abs(point.x - start.x), Math.abs(point.y - start.y))).toBeLessThan(1e-6);
      }
    }
  });

  it('should never lay a wire along another, so no wire hides another', () => {
    // 22 AWG insulation is 1.6 mm wide: centre lines under 1 mm apart would hide one under the other.
    const runs = layout.wires.map((wire) => sampled(wire.path));
    const bucketed = runs.map((run) => buckets(run));
    for (const [index, run] of runs.entries()) {
      for (const other of bucketed.slice(index + 1)) {
        expect(longestRunNear([run, other], 1)).toBeLessThan(2.5);
      }
    }
  });

  it('should never lay a wire over a leg or another wire end', () => {
    const ends = everyHole(layout).map((hole) => holePosition(layout.spec, hole));
    let covered = 0;
    for (const wire of layout.wires) {
      const own = [holePosition(layout.spec, wire.from), holePosition(layout.spec, wire.to)];
      const run = sampled(wire.path);
      for (const end of ends) {
        const isOwn = own.some((point) => Math.hypot(point.x - end.x, point.y - end.y) < 1e-6);
        if (!isOwn && run.some((point) => Math.hypot(point.x - end.x, point.y - end.y) < 0.7)) {
          covered++;
        }
      }
    }
    expect(covered).toBe(0);
  });

  it("should keep every other leg and wire end out from under an axial part's bare leads", () => {
    const axial = new Set(['resistor', 'diode', 'inductor', 'fuse', 'two-terminal']);
    const holes = everyHole(layout);
    for (const part of layout.parts.filter((candidate) => axial.has(candidate.kind))) {
      const [a, b] = part.legs.map((leg) => holePosition(layout.spec, leg.hole)) as [Point, Point];
      const own = new Set(part.legs.map((leg) => holeKey(leg.hole)));
      for (const hole of holes.filter((candidate) => !own.has(holeKey(candidate)))) {
        const point = holePosition(layout.spec, hole);
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        const t = Math.min(1, Math.max(0, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy)));
        expect(Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy))).toBeGreaterThan(0.9);
      }
    }
  });

  it('should bend every radial part over beside its legs, so both legs show in their holes', () => {
    for (const part of layout.parts.filter((candidate) => isRadial(candidate.kind))) {
      expect(part.lean).toBeDefined();
      const [a, b] = part.legs.map((leg) => holePosition(layout.spec, leg.hole)) as [Point, Point];
      const centre = bodyCentre([a, b], [part.kind, part.capacitance, part.lean]);
      const depth = radialHalfDepth(part.kind, part.capacitance);
      // Each hole sits beyond the body's edge, measured across the legs.
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      const across = Math.abs(((b.y - a.y) * (centre.x - a.x) - (b.x - a.x) * (centre.y - a.y)) / length);
      expect(across).toBeGreaterThan(depth + 0.5);
    }
  });

  it("should never short a part's own terminals", () => {
    for (const part of layout.parts.filter((candidate) => candidate.kind !== 'push-button')) {
      const nets = part.legs.map((leg) => layout.portNets.get(leg.sourcePort));
      const nodes = part.legs.map((leg) => nodeOf(leg.hole));
      for (const [index, node] of nodes.entries()) {
        for (const [other, otherNode] of nodes.entries()) {
          if (other > index && node === otherNode) {
            expect(nets[index]).toBe(nets[other]);
          }
        }
      }
    }
  });
});

describe('breadboard layout', () => {
  it('should build a small circuit on the half board and a big one on stacked BB830s', { timeout: 30_000 }, () => {
    expect(layoutBreadboard(fixture('led')).spec.name).toBe('BB400');
    const jst = layoutBreadboard(fixture('jst-programmer'));
    expect(jst.spec.name).toBe('BB830');
    expect(jst.boards).toBe(2);
  });

  it('should straddle the channel with a DIP, pin 1 at the bottom left and counting anticlockwise', () => {
    const legs = legsOf(layoutBreadboard(fixture('blinker555')), 'U1');
    expect(legs).toHaveLength(8);
    const [pin1, pin4, pin5, pin8] = [legs[0]!, legs[3]!, legs[4]!, legs[7]!];
    expect(pin1).toMatchObject({ kind: 'strip', row: 5 });
    expect(pin4).toMatchObject({ kind: 'strip', row: 5, column: pin1.column + 3 });
    expect(pin5).toMatchObject({ kind: 'strip', row: 4, column: pin1.column + 3 });
    expect(pin8).toMatchObject({ kind: 'strip', row: 4, column: pin1.column });
  });

  it('should seat a chip of more than 40 pins on a breakout board', () => {
    const layout = layoutBreadboard(fixture('mcu'));
    expect(layout.parts.find((part) => part.name === 'U1')).toMatchObject({ kind: 'breakout', pinCount: 44 });
    expect(layoutBreadboard(fixture('blinker555')).parts.find((part) => part.name === 'U1')?.kind).toBe('dip');
  });

  it('should feed the top rails from the battery: + to the outer rail, − to the inner', () => {
    const [supply] = layoutBreadboard(fixture('led')).supplies;
    expect(supply).toMatchObject({ name: 'BAT1', style: 'battery' });
    expect(supply?.positive.hole).toMatchObject({ kind: 'rail', rail: 0 });
    expect(supply?.negative.hole).toMatchObject({ kind: 'rail', rail: 1 });
  });

  it('should take the rails by net name when the circuit has no supply', () => {
    const layout = layoutBreadboard(fixture('mcu'));
    expect(layout.supplies).toEqual([]);
    expect(layout.rails.map(({ rail, label }) => [rail, label])).toEqual(
      expect.arrayContaining([
        [0, 'VCC'],
        [1, 'GND'],
      ]),
    );
  });

  it('should colour power wires red and ground wires black', () => {
    const layout = layoutBreadboard(fixture('blinker555'));
    const names = new Map(
      fixture('blinker555')
        .filter((element) => element.type === 'source_net')
        .map((element) => [element['source_net_id'], element['name']]),
    );
    expect(names.size).toBeGreaterThan(0);
    const railNet = (rail: number) => layout.rails.find((entry) => entry.rail === rail)?.net;
    for (const wire of layout.wires) {
      if (wire.net === railNet(0)) {
        expect(wire.color).toBe('red');
      } else if (wire.net === railNet(1)) {
        expect(wire.color).toBe('black');
      } else {
        expect(['red', 'black']).not.toContain(wire.color);
      }
    }
  });

  it("should join a push button's two terminals across the channel only when pressed", () => {
    const layout = layoutBreadboard(fixture('transistor'));
    const legs = legsOf(layout, 'SW1');
    expect(legs).toHaveLength(4);
    const columns = [...new Set(legs.map((hole) => hole.column))];
    expect(columns).toHaveLength(2);
    expect(Math.abs(columns[0]! - columns[1]!)).toBe(2);
    expect(legs.map((hole) => (hole.kind === 'strip' ? hole.row : -1)).toSorted((a, b) => a - b)).toEqual([4, 4, 5, 5]);
  });

  /** One chip of `pins` pins with a resistor from its first to its last. */
  const chipCircuit = (pins: number): Element[] => [
    { type: 'source_component', source_component_id: 'chip', name: 'U1', ftype: 'simple_chip' },
    ...Array.from(
      { length: pins },
      (_, index): Element => ({
        type: 'source_port',
        source_port_id: `chip_${index + 1}`,
        source_component_id: 'chip',
        pin_number: index + 1,
        name: `pin${index + 1}`,
      }),
    ),
    { type: 'source_component', source_component_id: 'r', name: 'R1', ftype: 'simple_resistor', resistance: 1000 },
    { type: 'source_port', source_port_id: 'r_1', source_component_id: 'r', pin_number: 1, name: 'pin1' },
    { type: 'source_port', source_port_id: 'r_2', source_component_id: 'r', pin_number: 2, name: 'pin2' },
    { type: 'source_trace', source_trace_id: 't1', connected_source_port_ids: ['r_1', 'chip_1'] },
    { type: 'source_trace', source_trace_id: 't2', connected_source_port_ids: ['r_2', `chip_${pins}`] },
  ];

  it('should seat a 64-pin chip, too wide for a half board, on a BB830', () => {
    const layout = layoutBreadboard(chipCircuit(64));
    expect(layout.spec.name).toBe('BB830');
    expect(layout.skipped).toEqual([]);
    expect(legsOf(layout, 'U1')).toHaveLength(64);
    expect(breadboardConnectivity(layout)).toEqual(expectedConnectivity(layout));
  });

  it('should leave a 256-pin chip off the breadboard with the reason, and place the rest', () => {
    const layout = layoutBreadboard(chipCircuit(256));
    expect(layout.skipped).toEqual([
      { componentId: 'chip', name: 'U1', reason: 'its 256 pins need 128 columns and a breadboard has 63' },
    ]);
    expect(layout.parts.map((part) => part.name)).toEqual(['R1']);
    expect(breadboardConnectivity(layout)).toEqual(expectedConnectivity(layout));
  });
});
