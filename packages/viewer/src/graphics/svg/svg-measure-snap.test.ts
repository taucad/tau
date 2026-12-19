import { describe, expect, it } from 'vitest';
import { admitElectrical, electricalBoardIdSchema, electricalLayerIdSchema } from '@taucad/electrical';
import type { TauElectricalPayload } from '@taucad/electrical';
import { describeSvgMeasurement, svgMeasurementParts } from '#cad/measure-control.jsx';
import { measurementDecimals, readoutDecimals } from '#cad/readout-length.js';
import {
  electricalDocumentFixture,
  electricalDocumentText,
} from '#graphics/metadata/electrical-manifest.test-utils.js';
import { formatMeasureLength } from '#graphics/svg/svg-measure-layer.jsx';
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
const inch = { metersPerUnit: 0.0254, symbol: 'in' } as const;

/** The fixture board (`electrical-manifest.test-utils`) admitted with `patch` merged at the top level. */
const admitFixture = (patch: Record<string, unknown>): TauElectricalPayload => {
  const outcome = admitElectrical(electricalDocumentText(patch));
  if (outcome.status !== 'admitted') {
    throw new Error(`The patched fixture is not admitted: ${JSON.stringify(outcome)}`);
  }
  return outcome.payload;
};

/** The fixture with one polygon pad on U1, whose snap point is the test's subject. */
const polygonPadPoint = (rings: ReadonlyArray<readonly number[]>) => {
  const [pad] = electricalDocumentFixture.pads;
  const targets = createSvgSnapTargets(
    admitFixture({ pads: [{ ...pad, shape: { type: 'polygon', rings } }], traces: [], vias: [] }),
    undefined,
  );
  return targets.find(({ kind }) => kind === 'pad')?.point;
};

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

  it('snaps to the area centre of a polygon pad, whether its ring repeats its first vertex or splits an edge', () => {
    // A 2 mm square, open, closed, and with its bottom edge split at x = 0.5: all one square, all centred at (1, 1).
    for (const ring of [
      [0, 0, 2, 0, 2, 2, 0, 2],
      [0, 0, 2, 0, 2, 2, 0, 2, 0, 0],
      [0, 0, 0.5, 0, 2, 0, 2, 2, 0, 2, 0, 0],
    ]) {
      const [x = Number.NaN, y = Number.NaN] = polygonPadPoint([ring]) ?? [];
      expect(x, JSON.stringify(ring)).toBeCloseTo(1, 12);
      expect(y, JSON.stringify(ring)).toBeCloseTo(1, 12);
    }
    // An L of three unit squares: its area centre is (5/6, 5/6), not its six vertices' mean (0.75, 0.75).
    const [x = Number.NaN, y = Number.NaN] = polygonPadPoint([[0, 0, 2, 0, 2, 1, 1, 1, 1, 2, 0, 2]]) ?? [];
    expect(x).toBeCloseTo(5 / 6, 12);
    expect(y).toBeCloseTo(5 / 6, 12);
  });

  it('offers the targets of the first board alone when no board is named, never a nearer pad of another board', () => {
    const [firstBoard] = electricalDocumentFixture.boards;
    const other = { ...firstBoard, id: 'board:1' };
    const document = admitFixture({
      boards: [firstBoard, other],
      components: [
        ...electricalDocumentFixture.components,
        { id: 'component:u2', refdes: 'U2', side: 'top', at: [0, 0], rotation: 0, board: 'board:1' },
      ],
      pads: [
        ...electricalDocumentFixture.pads,
        {
          id: 'pad:u2.1',
          component: 'component:u2',
          pin: '1',
          layers: ['layer:top'],
          shape: { type: 'circle', at: [-1.2, 0], diameter: 0.5 },
        },
      ],
    });
    const near = (board: string | undefined) =>
      snapSvgBoardPoint(
        createSvgSnapTargets(document, board === undefined ? undefined : electricalBoardIdSchema.parse(board)),
        [-1.15, 0],
        {
          tolerance: 1,
          visibleLayers: [electricalLayerIdSchema.parse('layer:top')],
        },
      )?.label;
    // U1 pin 1 is at (-1, 0) on the first board; U2 pin 1 at (-1.2, 0) on the second is nearer the point.
    expect(near(undefined)).toBe('U1 pin 1');
    expect(near('board:0')).toBe('U1 pin 1');
    expect(near('board:1')).toBe('U2 pin 1');
  });

  it('measures the snap radius on screen through the whole board-to-pixel map', () => {
    const pad = targets.find(({ kind }) => kind === 'pad');
    const at = (offsetY: number) => [pad!.point[0], pad!.point[1] + offsetY] as const;
    // One pixel per millimetre across, two down: a target 8 mm below the point is 16 px away on screen.
    const stretched = { tolerance: 10, visibleLayers: undefined, scale: [1, 0, 0, 2] as const };
    expect(snapSvgBoardPoint([pad!], at(8), stretched)).toBeUndefined();
    expect(snapSvgBoardPoint([pad!], at(4), stretched)).toBe(pad);
    // A mirror keeps the radius: 8 mm across is 8 px.
    expect(snapSvgBoardPoint([pad!], [pad!.point[0] + 8, pad!.point[1]], { ...stretched, scale: [-1, 0, 0, 1] })).toBe(
      pad,
    );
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

  it('resolves one micrometre in mil and inches: 2 and 5 decimals, where the pointer readout keeps 1 and 4', () => {
    expect([millimetre, mil, inch].map(({ metersPerUnit }) => measurementDecimals(metersPerUnit))).toEqual([3, 2, 5]);
    expect([millimetre, mil, inch].map(({ metersPerUnit }) => readoutDecimals(metersPerUnit))).toEqual([3, 1, 4]);
    // 1.27125 mm is 50.049… mil and 0.0500492… in: a 1.25 µm difference the bar must not round away.
    const meters = 1.27125e-3;
    expect(formatMeasureLength(meters, mil)).toBe('50.05 mil');
    expect(formatMeasureLength(meters, inch)).toBe('0.05005 in');
    expect(svgMeasurementParts({ start: [0, 0], end: [meters, 0] }, mil).distance).toBe('50.05');
    expect(svgMeasurementParts({ start: [0, 0], end: [meters, 0] }, inch).distance).toBe('0.05005');
  });

  it('says what to click next before the measurement is complete', () => {
    expect(describeSvgMeasurement(undefined, millimetre)).toBe('Click the first point.');
    expect(describeSvgMeasurement({ start: measurement.start, end: undefined }, millimetre)).toBe(
      'First point placed at D_VBUS pin 1. Click the second point.',
    );
  });
});
