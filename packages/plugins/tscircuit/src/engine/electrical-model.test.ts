// @vitest-environment node

/**
 * The electrical document of the audited JST programmer board (electronics viewer charter W2, finding F9), built from
 * its settled circuit JSON: every trace, via and pour has a net, every pad a component, and the ids do not depend on
 * the order of the circuit's elements.
 */

import { readFile } from 'node:fs/promises';
import { admitElectrical, serializeElectrical } from '@taucad/electrical';
import { describe, expect, it } from 'vitest';

import { electricalModelOf } from '#engine/electrical-model.js';

type Element = { readonly type: string } & Readonly<Record<string, unknown>>;

const fixture = JSON.parse(
  await readFile(new URL('../fixtures/electrical-model/jst-programmer.json', import.meta.url), 'utf8'),
) as { circuitJson: Element[] };
const { circuitJson } = fixture;
const producer = { name: 'tscircuit', version: 'test' };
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
