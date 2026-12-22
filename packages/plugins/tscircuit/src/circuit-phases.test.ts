/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
import { describe, expect, it } from 'vitest';

import { joinHalves, schematicInputOf, settleTogether } from '#circuit-phases.js';

type Element = { type: string } & Record<string, unknown>;

const element = (type: string, id: number, props: Record<string, unknown> = {}): Element => ({
  type,
  [`${type}_id`]: `${type}_${id}`,
  ...props,
});

describe('settleTogether', () => {
  it('should settle the loads under way in the order they were asked for, whichever ends first', async () => {
    const inStep = settleTogether();
    const settled: string[] = [];
    const ends = [Promise.withResolvers<string>(), Promise.withResolvers<string>(), Promise.withResolvers<string>()];
    const loads = ends.map(async ({ promise }, index) => {
      try {
        settled.push(await inStep(async () => promise));
      } catch {
        settled.push(`failed ${index}`);
      }
    });
    ends[2]!.resolve('third');
    ends[1]!.reject(new Error('missing'));
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
    expect(settled).toEqual([]);
    ends[0]!.resolve('first');
    await Promise.all(loads);
    expect(settled).toEqual(['first', 'failed 1', 'third']);
    expect(await inStep(async () => 'later')).toBe('later');
  });
});

describe('joinHalves', () => {
  const part = element('source_component', 0, { name: 'R1' });
  const port = element('schematic_port', 0, { source_port_id: 'source_port_0', center: { x: 0, y: 0 } });
  const drawn = { ...port, center: { x: 4, y: 2 } };
  const trace = element('schematic_trace', 0);
  const pad = element('pcb_smtpad', 0);

  it('should take the schematic from its half and everything else from the board half, in the engine order', () => {
    const own = { ...part, supplier_part_numbers: { lcsc: ['C1'] } };
    const error = element('schematic_layout_error', 0, { message: 'crowded' });
    const joined = joinHalves([own, port, pad], [part, drawn, trace, error]);
    expect(joined).toEqual([own, drawn, trace, error, pad]);
  });

  it('should keep every element of a type without ids', () => {
    const box = (x: number, width: number): Element => ({ type: 'schematic_box', x, width });
    const joined = joinHalves([part, box(0, 1), box(0, 2), pad], [part, box(5, 1), box(6, 2), box(7, 3)]);
    expect(joined).toEqual([part, box(5, 1), box(6, 2), box(7, 3), pad]);
  });

  it('should refuse halves whose parts or ports differ under one id', () => {
    expect(joinHalves([part, port, pad], [element('source_component', 0, { name: 'R2' }), drawn])).toBeUndefined();
    expect(joinHalves([part, port, pad], [part, { ...drawn, source_port_id: 'source_port_1' }])).toBeUndefined();
    expect(joinHalves([part, element('source_component', 1), pad], [part])).toBeUndefined();
  });

  it('should not compare diagnostics, whose text numbers each render', () => {
    const warning = (render: number) => element('source_part_warning', 0, { message: `<chip#${render} />` });
    const joined = joinHalves([part, warning(1), pad], [part, warning(2), trace]);
    expect(joined).toEqual([part, warning(1), trace, pad]);
  });
});

describe('schematicInputOf', () => {
  type Root = NonNullable<Parameters<typeof schematicInputOf>[0]>;
  const component = (componentName: string, props: Record<string, unknown> = {}, ...children: Root[]): Root =>
    ({ componentName, props, children }) as unknown as Root;
  const circuit = (part: Record<string, unknown>, board: Record<string, unknown> = {}) =>
    component('Board', { width: 20, height: 10, ...board }, component('Resistor', { name: 'R1', ...part }));
  const elements = [element('source_component', 0, { name: 'R1' }), element('pcb_component', 0, { center: { x: 1 } })];
  const base = schematicInputOf(circuit({ pcbX: 1 }), elements);

  it('should read alike when a part or the board is only placed or shaped otherwise', () => {
    expect(base).toBeDefined();
    expect(schematicInputOf(circuit({ pcbX: 2, pcbY: 3, pcbRotation: 90 }), elements)).toBe(base);
    expect(schematicInputOf(circuit({ pcbX: 1 }, { width: 30, outline: [{ x: 0, y: 0 }] }), elements)).toBe(base);
    expect(schematicInputOf(circuit({}), [elements[0]!, element('pcb_component', 0, { center: { x: 5 } })])).toBe(base);
  });

  it('should tell every other prop, part and connection apart, known or not', () => {
    const others = [
      schematicInputOf(circuit({ schX: 1 }), elements),
      schematicInputOf(circuit({ width: 1 }), elements),
      schematicInputOf(circuit({ somethingNew: undefined }), elements),
      schematicInputOf(circuit({ somethingNew: Number.NaN }), elements),
      schematicInputOf(
        circuit({ symbol: { $$typeof: Symbol.for('react.element'), type: 'symbol', props: {} } }),
        elements,
      ),
      schematicInputOf(circuit({}), [...elements, element('source_trace', 0)]),
      schematicInputOf(component('Board', { width: 20, height: 10 }), elements),
    ];
    expect(new Set([base, ...others]).size).toBe(others.length + 1);
    expect(others).not.toContain(undefined);
  });

  it('should keep where a footprint’s own pads lie, from which a part may take its pins', () => {
    const withPad = (pcbX: number) =>
      schematicInputOf(component('Chip', {}, component('Footprint', {}, component('SmtPad', { pcbX }))), elements);
    expect(withPad(1)).not.toBe(withPad(2));
  });

  it('should read no circuit that carries a value no text tells apart', () => {
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    const component = (): undefined => undefined;
    for (const value of [component, Symbol('s'), new Map(), 1n, circular, { type: component }, [component]]) {
      expect(schematicInputOf(circuit({ value }), elements)).toBeUndefined();
    }
  });

  it('should not read diagnostics, whose text numbers each render', () => {
    const warned = [...elements, element('source_part_warning', 0, { message: '<chip#1 />' })];
    expect(schematicInputOf(circuit({}), warned)).toBe(base);
  });
});
