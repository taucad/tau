import { describe, expectTypeOf, it } from 'vitest';
import {
  admitElectrical,
  electricalComponentIdSchema,
  electricalLayerIdSchema,
  electricalNetIdSchema,
  electricalPadIdSchema,
  electricalTraceIdSchema,
} from '@taucad/electrical';
import type {
  AdmitElectricalOutcome,
  ElectricalComponentId,
  ElectricalPad,
  ElectricalTrace,
  TauElectricalPayload,
} from '@taucad/electrical';

const top = electricalLayerIdSchema.parse('layer:top');
const gnd = electricalNetIdSchema.parse('net:GND');
const u1 = electricalComponentIdSchema.parse('component:u1');
const pad = electricalPadIdSchema.parse('pad:u1.1');
const trace = electricalTraceIdSchema.parse('trace:0');

describe('TauElectricalPayload types', () => {
  it('rejects a pad without a component', () => {
    // @ts-expect-error -- `component` is required.
    const orphan: ElectricalPad = {
      id: pad,
      pin: '1',
      layers: [top],
      shape: { type: 'circle', at: [0, 0], diameter: 1 },
    };
    const placed: ElectricalPad = {
      id: pad,
      component: u1,
      pin: '1',
      layers: [top],
      shape: { type: 'circle', at: [0, 0], diameter: 1 },
    };
    expectTypeOf(placed.component).toEqualTypeOf<ElectricalComponentId>();
    expectTypeOf(orphan).toEqualTypeOf<ElectricalPad>();
  });

  it('rejects a trace without a layer', () => {
    // @ts-expect-error -- `layer` is required.
    const floating: ElectricalTrace = { id: trace, width: 0.2, points: [0, 0, 1, 1] };
    expectTypeOf(floating).toEqualTypeOf<ElectricalTrace>();
  });

  it('rejects literal ids and crossed kinds', () => {
    // @ts-expect-error -- a string is not an ElectricalComponentId.
    const literal: ElectricalPad['component'] = 'component:u1';
    // @ts-expect-error -- an ElectricalNetId is not an ElectricalComponentId.
    const crossed: ElectricalPad['component'] = gnd;
    expectTypeOf(literal).toEqualTypeOf(crossed);
  });

  it('fixes the version and the units', () => {
    // @ts-expect-error -- schemaVersion is 1.
    const future: TauElectricalPayload['schemaVersion'] = 2;
    // @ts-expect-error -- version 1 lengths are millimetres.
    const mils: TauElectricalPayload['units'] = { length: 'mil', angle: 'deg' };
    expectTypeOf(future).toEqualTypeOf<1>();
    expectTypeOf(mils).toEqualTypeOf<TauElectricalPayload['units']>();
  });

  it('narrows the admission outcome', () => {
    const outcome = admitElectrical('{}');
    expectTypeOf(outcome).toEqualTypeOf<AdmitElectricalOutcome>();
    if (outcome.status === 'admitted') {
      expectTypeOf(outcome.payload).toEqualTypeOf<TauElectricalPayload>();
    }
  });
});
