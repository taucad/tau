import { describe, expect, it } from 'vitest';
import { admitElectrical, electricalLayerIdSchema } from '@taucad/electrical';
import type { TauElectricalPayload } from '@taucad/electrical';
import { describeSvgMeasurement, svgMeasurementParts } from '#cad/measure-control.jsx';
import { createSvgSnapTargets, snapSvgBoardPoint } from '#graphics/svg/svg-measure-snap.js';
import drawing from '#graphics/svg/fixtures/pcb-electrical.svg?raw';

/*
 * Snapping on the JST programmer board's document (charter W8): pad centres, via centres and trace ends. The two pads
 * measured are `pcb_smtpad_0` (D_VBUS pin 1) at (-10.7, 7) mm and `pcb_smtpad_22` (C_ADC pin 1) at (7, 5.99) mm in the
 * board's circuit JSON (the tscircuit plugin's `fixtures/electrical-model/jst-programmer.json`).
 */
const document = ((): TauElectricalPayload => {
  const outcome = admitElectrical(/<metadata [^>]*>([^<]*)<\/metadata>/u.exec(drawing)![1]!);
  if (outcome.status !== 'admitted') {
    throw new Error('The fixture document is not admitted');
  }
  return outcome.payload;
})();
const targets = createSvgSnapTargets(document, undefined);
const circuitJsonPads = { first: [-10.7, 7], second: [7, 5.99] } as const;
const millimetre = { metersPerUnit: 0.001, symbol: 'mm' } as const;
const mil = { metersPerUnit: 0.0000254, symbol: 'mil' } as const;

describe('2D measure snapping (charter W8)', () => {
  it('offers every pad centre, via centre and trace end of the board', () => {
    const count = (kind: string) => targets.filter((target) => target.kind === kind).length;
    expect(count('pad')).toBe(document.pads.length);
    expect(count('via')).toBe(document.vias.length);
    expect(count('trace-end')).toBe(document.traces.length * 2);
  });

  it('snaps a point near a pad to its centre exactly, and names the pad', () => {
    const snapped = snapSvgBoardPoint(targets, [-10.65, 7.04], { tolerance: 0.2, visibleLayers: undefined });
    expect(snapped).toMatchObject({ kind: 'pad', point: circuitJsonPads.first, label: 'D_VBUS pin 1' });
    expect(snapSvgBoardPoint(targets, [7.03, 5.97], { tolerance: 0.2, visibleLayers: undefined })).toMatchObject({
      point: circuitJsonPads.second,
      label: 'C_ADC pin 1',
    });
  });

  it('snaps to a via centre and a trace end, and to nothing beyond the tolerance', () => {
    const [via] = document.vias;
    expect(
      snapSvgBoardPoint(targets, [via!.at[0] + 0.05, via!.at[1]], { tolerance: 0.1, visibleLayers: undefined }),
    ).toMatchObject({ kind: 'via', point: via!.at });
    // Every trace on this board ends on a pad or a via, which wins the tie; alone, the trace end is the snap.
    const [trace] = document.traces;
    const [x = 0, y = 0] = trace!.points;
    expect(snapSvgBoardPoint(targets, [x, y + 0.02], { tolerance: 0.1, visibleLayers: undefined })?.kind).not.toBe(
      'trace-end',
    );
    const traceEnds = targets.filter(({ kind }) => kind === 'trace-end');
    expect(snapSvgBoardPoint(traceEnds, [x, y + 0.02], { tolerance: 0.1, visibleLayers: undefined })).toMatchObject({
      kind: 'trace-end',
      point: [x, y],
    });
    expect(snapSvgBoardPoint(targets, [-10.7, 8.5], { tolerance: 0.01, visibleLayers: undefined })).toBeUndefined();
  });

  it('passes over a target on a hidden layer', () => {
    const visibleLayers = [electricalLayerIdSchema.parse('layer:bottom')];
    const snapped = snapSvgBoardPoint(targets, [-10.7, 7], { tolerance: 0.2, visibleLayers });
    expect(snapped?.point).not.toEqual(circuitJsonPads.first);
  });
});

describe('2D measure readout (charter W8)', () => {
  const measurement = {
    start: { point: [-0.0107, 0.007], snap: 'D_VBUS pin 1' },
    end: { point: [0.007, 0.00599], snap: 'C_ADC pin 1' },
  } as const;

  it('gives the distance, Δx and Δy in mm to one micrometre', () => {
    const expected = Math.hypot(7 - -10.7, 5.99 - 7);
    expect(svgMeasurementParts({ start: measurement.start.point, end: measurement.end.point }, millimetre)).toEqual({
      distance: expected.toFixed(3),
      deltaX: '17.700',
      deltaY: '\u22121.010',
    });
    expect(describeSvgMeasurement(measurement, millimetre)).toBe(
      `Distance ${expected.toFixed(3)} mm from D_VBUS pin 1 to C_ADC pin 1: \u0394x 17.700, \u0394y \u22121.010 mm.`,
    );
  });

  it('gives the same measurement in mil, the millimetre value times 39.3701', () => {
    const parts = svgMeasurementParts({ start: measurement.start.point, end: measurement.end.point }, mil);
    expect(Number(parts.deltaX)).toBeCloseTo(17.7 * 39.3701, 1);
    expect(Number(parts.distance)).toBeCloseTo(Math.hypot(17.7, 1.01) * 39.3701, 1);
  });

  it('says what to click next before the measurement is complete', () => {
    expect(describeSvgMeasurement(undefined, millimetre)).toBe('Click the first point.');
    expect(describeSvgMeasurement({ start: measurement.start, end: undefined }, millimetre)).toBe(
      'First point placed at D_VBUS pin 1. Click the second point.',
    );
  });
});
