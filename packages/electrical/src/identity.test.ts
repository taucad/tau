import { describe, expect, it } from 'vitest';
import { isDurableElectricalId } from '#identity.js';
import {
  electricalBoardIdSchema,
  electricalComponentIdSchema,
  electricalLayerIdSchema,
  electricalMarkerIdSchema,
  electricalNetIdSchema,
  electricalPadIdSchema,
  electricalPourIdSchema,
  electricalTraceIdSchema,
  electricalViaIdSchema,
} from '#electrical-ids.js';

describe('isDurableElectricalId', () => {
  it('keeps components, pads, layers, boards and authored nets', () => {
    for (const id of [
      electricalComponentIdSchema.parse('component:u1'),
      electricalPadIdSchema.parse('pad:u1.1'),
      electricalLayerIdSchema.parse('layer:top'),
      electricalBoardIdSchema.parse('board:0'),
      electricalNetIdSchema.parse('net:GND'),
    ]) {
      expect(isDurableElectricalId(id)).toBe(true);
    }
  });

  it('drops traces, vias, pours, markers and unnamed nets', () => {
    for (const id of [
      electricalTraceIdSchema.parse('trace:12'),
      electricalViaIdSchema.parse('via:3'),
      electricalPourIdSchema.parse('pour:0'),
      electricalMarkerIdSchema.parse('marker:0'),
      electricalNetIdSchema.parse('net:~7'),
    ]) {
      expect(isDurableElectricalId(id)).toBe(false);
    }
  });
});
