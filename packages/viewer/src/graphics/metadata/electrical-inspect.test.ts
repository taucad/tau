import { describe, expect, it } from 'vitest';
import {
  admitElectrical,
  electricalBoardIdSchema,
  electricalPadIdSchema,
  electricalPourIdSchema,
  electricalTraceIdSchema,
  electricalViaIdSchema,
} from '@taucad/electrical';
import type { TauElectricalPayload } from '@taucad/electrical';
import {
  describeElectricalObject,
  electricalClickTarget,
  electricalComponentAt,
  electricalFeatureNet,
  electricalLookup,
  formatBoardLength,
} from '#graphics/metadata/electrical-inspect.js';
import {
  electricalDocumentText,
  twoBoardElectricalDocumentText,
} from '#graphics/metadata/electrical-manifest.test-utils.js';

const admitted = (text = electricalDocumentText()): TauElectricalPayload => {
  const outcome = admitElectrical(text);
  if (outcome.status !== 'admitted') {
    throw new Error('The fixture is admitted.');
  }
  return outcome.payload;
};

describe('electrical inspect text (charter W5, hover row)', () => {
  it('names a pad by its part with its pin and net, a trace by its net with layer and width', () => {
    const document = admitted();
    expect(
      describeElectricalObject(document, {
        componentId: 'component:u1',
        featureId: electricalPadIdSchema.parse('pad:u1.1'),
      }),
    ).toEqual({
      name: 'U1',
      detail: 'pin 1 · GND',
    });
    expect(describeElectricalObject(document, { featureId: electricalTraceIdSchema.parse('trace:0') })).toEqual({
      name: 'GND',
      detail: 'Top copper · 0.25 mm',
    });
    expect(describeElectricalObject(document, { featureId: electricalViaIdSchema.parse('via:0') })).toEqual({
      name: 'GND',
      detail: 'Via · 0.6 mm',
    });
    expect(describeElectricalObject(document, { featureId: electricalPourIdSchema.parse('pour:0') })?.detail).toMatch(
      /pour$/u,
    );
    expect(describeElectricalObject(document, { componentId: 'component:nope' })).toBeUndefined();
  });

  it('reads widths in the display unit', () => {
    expect(formatBoardLength(0.25, { symbol: 'mil', metersPerUnit: 0.0000254 })).toBe('9.843 mil');
    expect(formatBoardLength(0.15)).toBe('0.15 mm');
  });

  it("finds a feature's net and each net's members", () => {
    const document = admitted();
    expect(electricalFeatureNet(document, electricalPadIdSchema.parse('pad:j1.1'))).toBe('net:~1');
    expect(electricalFeatureNet(document, electricalTraceIdSchema.parse('trace:nope'))).toBeUndefined();
    const members = electricalLookup(document).membersByNet.get('net:GND');
    expect(members?.pads.map(({ id }) => id)).toEqual(['pad:u1.1']);
    expect([members?.traces.length, members?.vias.length, members?.pours.length]).toEqual([1, 1, 1]);
  });

  it('finds a part by its body, from its pads when it declares no size, on the side it is mounted', () => {
    const document = admitted();
    expect(electricalComponentAt(document, { point: [-1, 0.2], side: 'top' })).toBe('component:u1');
    expect(electricalComponentAt(document, { point: [-1, 0.2], side: 'bottom' })).toBeUndefined();
    expect(electricalComponentAt(document, { point: [1000, 1000], side: 'top' })).toBeUndefined();
  });

  it("names a layer by its own board's stack when two boards reuse a layer id", () => {
    const document = admitted(twoBoardElectricalDocumentText());
    // The first trace names no board, so it is on the first one.
    expect(describeElectricalObject(document, { featureId: electricalTraceIdSchema.parse('trace:0') })?.detail).toBe(
      'Top copper · 0.25 mm',
    );
    expect(describeElectricalObject(document, { featureId: electricalTraceIdSchema.parse('trace:1') })?.detail).toBe(
      'Second top · 0.25 mm',
    );
    expect(describeElectricalObject(document, { featureId: electricalPourIdSchema.parse('pour:0') })?.detail).toBe(
      'Bottom copper pour',
    );
  });

  it('finds only a part of the board asked about', () => {
    const document = admitted(twoBoardElectricalDocumentText());
    // U2 of the second board covers the origin; the first board has no part there.
    expect(
      electricalComponentAt(document, { point: [0, 0], side: 'top', board: electricalBoardIdSchema.parse('board:0') }),
    ).toBeUndefined();
    expect(
      electricalComponentAt(document, { point: [0, 0], side: 'top', board: electricalBoardIdSchema.parse('board:1') }),
    ).toBe('component:u2');
    expect(
      electricalComponentAt(document, {
        point: [-1, 0.2],
        side: 'top',
        board: electricalBoardIdSchema.parse('board:0'),
      }),
    ).toBe('component:u1');
  });
});

describe('board click target', () => {
  const pad = { componentId: 'component:u1', featureId: electricalPadIdSchema.parse('pad:u1.1') };
  const pour = { featureId: electricalPourIdSchema.parse('pour:0') };

  it.each([true, false])('should clear a selected pour that is alone under the click (repeat: %s)', (isRepeat) => {
    expect(electricalClickTarget([pour], { selected: {}, isRepeat })).toBe(pour);
    expect(electricalClickTarget([pour], { selected: pour, isRepeat })).toBeUndefined();
  });

  it('should step a repeated click through everything under it, then clear, then start again', () => {
    const click = (selected: Parameters<typeof electricalClickTarget>[1]['selected']) =>
      electricalClickTarget([pad, pour], { selected, isRepeat: true });
    expect(click(pad)).toBe(pour);
    expect(click(pour)).toBeUndefined();
    expect(click({})).toBe(pad);
  });

  it('should select the topmost object on a first click over a selected one below it', () => {
    expect(electricalClickTarget([pad, pour], { selected: pour, isRepeat: false })).toBe(pad);
  });

  it('should select a pad when only its part is selected', () => {
    expect(electricalClickTarget([pad], { selected: { componentId: 'component:u1' }, isRepeat: false })).toBe(pad);
  });

  it('should clear the selection on a click over nothing', () => {
    const nothing: Array<typeof pour> = [];
    expect(electricalClickTarget(nothing, { selected: pour, isRepeat: true })).toBeUndefined();
  });
});
