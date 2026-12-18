import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  bb400,
  bb830,
  breadboardConnectivity,
  expectedConnectivity,
  holeKey,
  holePosition,
  layoutBreadboard,
  nodeOf,
  pitch,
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

describe.each(fixtures)('breadboard layout of %s', (name) => {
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
  it('should build a small circuit on the half board and a big one on stacked BB830s', () => {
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
});
