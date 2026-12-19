// @vitest-environment node

/**
 * The electrical document of the audited JST programmer board (electronics viewer charter W2, finding F9), built from
 * its settled circuit JSON: every trace, via and pour has a net, every pad a component, and the ids do not depend on
 * the order of the circuit's elements.
 */

import { readFile } from 'node:fs/promises';
import { admitElectrical, serializeElectrical } from '@taucad/electrical';
import { describe, expect, it } from 'vitest';

import { arcTolerance, ringPoints } from '#engine/arcs.js';
import { electricalModelOf } from '#engine/electrical-model.js';

type Element = { readonly type: string } & Readonly<Record<string, unknown>>;

const fixture = JSON.parse(
  await readFile(new URL('../fixtures/electrical-model/jst-programmer.json', import.meta.url), 'utf8'),
) as { circuitJson: Element[] };
const { circuitJson } = fixture;
const producer = { name: 'tscircuit', version: 'test' };
const arcBoard = (
  JSON.parse(await readFile(new URL('../fixtures/arcs/arc-board.json', import.meta.url), 'utf8')) as {
    circuitJson: Element[];
  }
).circuitJson;
const naturalOrder = (left: string, right: string): number => left.localeCompare(right);

const build = (elements: readonly Element[]) => {
  const model = electricalModelOf(elements, producer);
  if (!model) {
    throw new Error('The board has no electrical document.');
  }
  return model;
};

/** Each type's elements in reverse, and the types in reverse: every sibling moves. */
const reordered = (elements: readonly Element[]): Element[] => {
  const types = [...new Set(elements.map(({ type }) => type))].toReversed();
  return types.flatMap((type) => elements.filter((element) => element.type === type).toReversed());
};

describe('electricalModelOf', () => {
  const { payload, coverage } = build(circuitJson);

  it('should resolve the JST board copper to nets and its pads to components (F9)', () => {
    expect(coverage.traces).toEqual({ total: 158, withNet: 158 });
    expect(coverage.vias).toEqual({ total: 121, withNet: 121 });
    expect(coverage.pours).toEqual({ total: 1, withNet: 1 });
    expect(coverage.pads.withComponent).toBe(coverage.pads.total);
    expect(coverage.pads.withNet).toBeGreaterThanOrEqual(200);
    expect(payload.traces.every(({ net }) => net !== undefined)).toBe(true);
    expect(payload.vias.every(({ net }) => net !== undefined)).toBe(true);
    expect(payload.pours.map(({ net, layer }) => [net, layer])).toEqual([['net:GND', 'layer:bottom']]);
  });

  it('should list one component per designator, with the designator as its id', () => {
    const designators = circuitJson.filter(({ type }) => type === 'source_component').map(({ name }) => String(name));
    expect(payload.components.map(({ refdes }) => refdes).toSorted(naturalOrder)).toEqual(
      designators.toSorted(naturalOrder),
    );
    expect(payload.components.find(({ refdes }) => refdes === 'U1')).toMatchObject({
      id: 'component:u1',
      kind: 'chip',
      mpn: 'RP2040',
      side: 'top',
    });
    expect(payload.components.find(({ refdes }) => refdes === 'D_VBUS')?.id).toBe('component:d-vbus');
  });

  it('should name authored nets and number the rest', () => {
    expect(payload.nets).toHaveLength(42);
    expect(payload.nets.filter(({ id }) => !id.startsWith('net:~')).map(({ name }) => name)).toEqual(
      expect.arrayContaining(['GND', 'VBUS', 'V3V3', 'SWCLK']),
    );
    expect(payload.nets.find(({ id }) => id.startsWith('net:~'))?.name).toMatch(/^[\w-]+\.[\w-]+$/u);
  });

  it('should place each clearance error as a marker that names what it is between', () => {
    const clearance = payload.markers.filter(({ code }) => code === 'pad-pad-clearance');
    expect(clearance).toHaveLength(13);
    for (const marker of clearance) {
      expect(marker.severity).toBe('error');
      expect(marker.refs.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('should be admitted as written, without a warning', () => {
    const outcome = admitElectrical(serializeElectrical(payload));
    expect(outcome.status).toBe('admitted');
    expect(outcome.status === 'admitted' ? outcome.warnings : undefined).toEqual([]);
  });

  it('should keep every durable id and object when the circuit elements are reordered', () => {
    const again = build(reordered(circuitJson)).payload;
    expect(again.components).toEqual(payload.components);
    expect(again.pads).toEqual(payload.pads);
    expect(again.nets).toEqual(payload.nets);
    expect(again.boards).toEqual(payload.boards);
    // Traces and vias are evaluation-scoped: the same objects, in any order.
    const withoutId = <T extends { id: string }>(items: readonly T[]) =>
      items.map(({ id: _id, ...rest }) => JSON.stringify(rest)).toSorted();
    expect(withoutId(again.traces)).toEqual(withoutId(payload.traces));
    expect(withoutId(again.vias)).toEqual(withoutId(payload.vias));
  });

  it('should write nothing for a circuit without a board', () => {
    expect(electricalModelOf([], producer)).toBeUndefined();
  });
});

describe('electricalModelOf, circular arcs', () => {
  const { payload } = build(arcBoard);
  /** Half the shoelace sum of a flat ring: positive counter-clockwise. */
  const area = (ring: readonly number[]): number => {
    let sum = 0;
    for (let index = 0; index < ring.length; index += 2) {
      const next = (index + 2) % ring.length;
      sum += ring[index]! * ring[next + 1]! - ring[next]! * ring[index + 1]!;
    }
    return sum / 2;
  };
  /** The largest distance of a ring's points from a circle. */
  const offCircle = (ring: readonly number[], [cx, cy, radius]: readonly [number, number, number]): number =>
    Math.max(
      ...Array.from({ length: ring.length / 2 }, (_, index) =>
        Math.abs(Math.hypot(ring[2 * index]! - cx, ring[2 * index + 1]! - cy) - radius),
      ),
    );
  const pourOf = (id: string) => {
    const element = arcBoard.find((candidate) => candidate['pcb_copper_pour_id'] === id)!;
    return payload.pours[arcBoard.filter(({ type }) => type === 'pcb_copper_pour').indexOf(element)]!;
  };

  it('should trace a pour’s bulged edges as arcs, to its analytic area', () => {
    const [outer, hole] = pourOf('pour_bottom').rings;
    expect(Math.abs(area(outer!)) - (14 * 10 + Math.PI * 25)).toBeLessThan(0);
    expect(Math.abs(Math.abs(area(outer!)) - (14 * 10 + Math.PI * 25))).toBeLessThan(arcTolerance * Math.PI * 10);
    expect(offCircle(hole!, [0, -6, 1.5])).toBeLessThanOrEqual(0.001);
    expect(Math.abs(area(hole!))).toBeCloseTo(Math.PI * 1.5 ** 2, 1);
    const [corner] = pourOf('pour_top').rings;
    expect(Math.abs(area(corner!) - (75 + (Math.PI * 25) / 4))).toBeLessThan(arcTolerance * ((Math.PI * 5) / 2));
  });

  it('should record a pour through the points the 3D board draws its copper with, to the document’s 1 µm', () => {
    const brep = arcBoard.find((element) => element['pcb_copper_pour_id'] === 'pour_bottom')!['brep_shape'] as {
      outer_ring: { vertices: unknown[] };
    };
    const drawn = ringPoints(brep.outer_ring.vertices).flatMap(({ x, y }) => [x, y]);
    const [outer] = pourOf('pour_bottom').rings;
    expect(outer).toHaveLength(drawn.length);
    expect(Math.max(...outer!.map((value, index) => Math.abs(value - drawn[index]!)))).toBeLessThanOrEqual(0.0005);
  });

  it('should cut round and rounded-rectangle cutouts from the outline to the tolerance', () => {
    const [edge, circle, rounded] = payload.boards[0]!.outline;
    expect(edge).toHaveLength(2 * (arcBoard[0]!['outline'] as unknown[]).length);
    expect(offCircle(circle!, [-14, 8, 3])).toBeLessThanOrEqual(0.001);
    expect(circle!.length / 2).toBeGreaterThan(32);
    // A 6 x 4 mm rectangle with 1.5 mm corners: its corners rounded, not square.
    expect(area(rounded!)).toBeLessThanOrEqual(24 - (4 - Math.PI) * 1.5 ** 2 + 0.001);
    expect(area(rounded!)).toBeGreaterThan(24 - (4 - Math.PI) * 1.5 ** 2 - arcTolerance * 3 * Math.PI);
  });

  it('should round a board’s corners from its border radius when it has no outline', () => {
    const [board] = arcBoard;
    // eslint-disable-next-line @typescript-eslint/naming-convention -- circuit JSON field name.
    const rounded = build([{ ...board!, outline: undefined, border_radius: 4 }]).payload.boards[0]!.outline[0]!;
    const exact = 40 * 30 - (4 - Math.PI) * 16;
    expect(area(rounded)).toBeLessThanOrEqual(exact);
    expect(exact - area(rounded)).toBeLessThan(arcTolerance * 2 * Math.PI * 4);
    expect(area(build([{ ...board!, outline: undefined }]).payload.boards[0]!.outline[0]!)).toBe(1200);
  });
});
