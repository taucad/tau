/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
import { describe, expect, it } from 'vitest';

import {
  boardHalfOf,
  joinHalves,
  limitPhases,
  schematicInputOf,
  schematicOf,
  settleTogether,
} from '#engine/circuit-phases.js';
import { orderedRenderPhases, RootCircuit } from '#engine/core.js';
import { React } from '#engine/react.js';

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

describe('limitPhases', () => {
  const h = (type: string, props: Record<string, unknown>, ...children: React.ReactNode[]) =>
    React.createElement(type, props, ...children);
  const footprint = '0402';
  const pads = [1, 2, 3, 4].map((pin) => ({
    type: 'pcb_smtpad',
    shape: 'rect',
    x: pin,
    y: 0,
    width: 0.5,
    height: 1,
    layer: 'top',
    port_hints: [String(pin)],
  }));
  const circuits: Record<string, () => React.ReactElement> = {
    'parts, traces and net labels': () =>
      h(
        'board',
        { width: 30, height: 20 },
        h('resistor', { name: 'R1', resistance: '1k', footprint, pcbX: -5 }),
        h('capacitor', { name: 'C1', capacitance: '1uF', footprint, pcbX: 5 }),
        h('led', { name: 'D1', footprint: '0603', pcbY: 5 }),
        h('trace', { from: '.R1 > .pin2', to: '.C1 > .pin1' }),
        h('trace', { from: '.R1 > .pin1', to: 'net.VCC' }),
        h('trace', { from: '.C1 > .pin2', to: 'net.GND' }),
        h('trace', { from: '.D1 > .pin2', to: 'net.GND' }),
      ),
    'groups, a subcircuit and a footprint that arrives late': () =>
      h(
        'board',
        { width: 40, height: 30 },
        h('chip', {
          name: 'U1',
          footprint: 'late:four',
          pinLabels: { pin1: 'VCC', pin2: 'GND', pin3: 'A', pin4: 'B' },
        }),
        h(
          'group',
          { name: 'G1', pcbX: -10 },
          h('resistor', { name: 'R1', resistance: '1k', footprint, connections: { pin1: '.U1 > .A' } }),
        ),
        h(
          'subcircuit',
          { name: 'S1', pcbX: 10 },
          h('resistor', { name: 'R1', resistance: '2k', footprint, connections: { pin1: 'net.X' } }),
          h('capacitor', { name: 'C1', capacitance: '1uF', footprint, pcbX: 3, connections: { pin1: 'net.X' } }),
        ),
        h('trace', { from: '.U1 > .GND', to: 'net.GND' }),
      ),
    'a part whose box its checks find too wide': () =>
      h(
        'board',
        { width: 40, height: 30 },
        h('chip', {
          name: 'U1',
          footprint: 'soic8',
          schWidth: 12,
          pinLabels: Object.fromEntries(Array.from('ABCDEFGH', (label, index) => [`pin${String(index + 1)}`, label])),
        }),
        h('resistor', { name: 'R1', resistance: '1k', footprint, pcbX: 10, connections: { pin1: '.U1 > .A' } }),
      ),
  };
  const settle = async (circuitOf: () => React.ReactElement, scope?: 'board' | 'schematic') => {
    const circuit = new RootCircuit({
      platform: {
        placementDrcChecksDisabled: true,
        footprintLibraryMap: {
          async late() {
            await new Promise((resolve) => {
              setTimeout(resolve, 5);
            });
            return { footprintCircuitJson: pads };
          },
        },
      },
    });
    circuit.add(circuitOf());
    const limited = scope && limitPhases(circuit, { scope, phases: orderedRenderPhases });
    await circuit.renderUntilSettled();
    return { circuit, limited };
  };
  // Core names a component in its messages by the number of its render, which differs between circuits.
  const textOf = (elements: ReadonlyArray<{ type: string }> | undefined) =>
    elements?.map((entry) => JSON.stringify(entry).replaceAll(/#\d+/gu, ''));

  it.each(Object.keys(circuits))('should draw on a settled board the schematic of one pass: %s', async (name) => {
    const { circuit: whole } = await settle(circuits[name]!);
    const { circuit, limited } = await settle(circuits[name]!, 'board');
    expect(limited!.isLimited()).toBe(true);
    const board = boardHalfOf(circuit.getCircuitJson());
    const before = structuredClone(board);
    const drawn = await limited!.drawSchematic();
    expect(textOf(joinHalves(board, drawn))).toEqual(textOf(whole.getCircuitJson()));
    expect(joinHalves(board, schematicOf(drawn))).toHaveLength(whole.getCircuitJson().length);
    expect(whole.getCircuitJson().length).toBeGreaterThan(board.length);
    expect(board).toEqual(before);
  });

  it.each(Object.keys(circuits))('should read one schematic input from either half: %s', async (name) => {
    const inputs = await Promise.all(
      (['board', 'schematic'] as const).map(async (scope) => {
        const { circuit } = await settle(circuits[name]!, scope);
        return schematicInputOf(circuit.firstChild ?? undefined, circuit.getCircuitJson());
      }),
    );
    expect(inputs[1]).toEqual(inputs[0]);
  });

  it('should check the schematic it draws, though the board has been checked', async () => {
    const { circuit, limited } = await settle(circuits['a part whose box its checks find too wide']!, 'board');
    const findings = () =>
      circuit.getCircuitJson().filter(({ type }) => type === 'schematic_component_styling_warning').length;
    expect(findings()).toBe(0);
    await limited!.drawSchematic();
    expect(findings()).toBeGreaterThan(0);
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
  const textOf = (...input: Parameters<typeof schematicInputOf>) => schematicInputOf(...input).text;
  const base = textOf(circuit({ pcbX: 1 }), elements);

  it('should read alike when a part or the board is only placed or shaped otherwise', () => {
    expect(schematicInputOf(circuit({}), elements).isOpaque).toBe(false);
    expect(textOf(circuit({ pcbX: 2, pcbY: 3, pcbRotation: 90 }), elements)).toBe(base);
    expect(textOf(circuit({ pcbX: 1 }, { width: 30, outline: [{ x: 0, y: 0 }] }), elements)).toBe(base);
    expect(textOf(circuit({}), [elements[0]!, element('pcb_component', 0, { center: { x: 5 } })])).toBe(base);
  });

  it('should tell every other prop, part and connection apart, known or not', () => {
    const others = [
      textOf(circuit({ schX: 1 }), elements),
      textOf(circuit({ width: 1 }), elements),
      textOf(circuit({ somethingNew: undefined }), elements),
      textOf(circuit({ somethingNew: Number.NaN }), elements),
      textOf(circuit({ symbol: { $$typeof: Symbol.for('react.element'), type: 'symbol', props: {} } }), elements),
      textOf(circuit({}), [...elements, element('source_trace', 0)]),
      textOf(component('Board', { width: 20, height: 10 }), elements),
    ];
    expect(new Set([base, ...others]).size).toBe(others.length + 1);
  });

  it('should keep where a footprint’s own pads lie, from which a part may take its pins', () => {
    const withPad = (pcbX: number) =>
      textOf(component('Chip', {}, component('Footprint', {}, component('SmtPad', { pcbX }))), elements);
    expect(withPad(1)).not.toBe(withPad(2));
  });

  it('should say when a prop’s value cannot be told, and still tell the others apart', () => {
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    const component = (): undefined => undefined;
    for (const value of [component, Symbol('s'), new Map(), 1n, circular, { type: component }, [component]]) {
      const opaque = schematicInputOf(circuit({ value }), elements);
      expect(opaque.isOpaque).toBe(true);
      expect(textOf(circuit({ value }), elements)).toBe(opaque.text);
      expect(textOf(circuit({ value, schX: 1 }), elements)).not.toBe(opaque.text);
    }
  });

  it('should not read diagnostics, whose text numbers each render', () => {
    const warned = [...elements, element('source_part_warning', 0, { message: '<chip#1 />' })];
    expect(textOf(circuit({}), warned)).toBe(base);
  });
});
