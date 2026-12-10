import { describe, expect, it } from 'vitest';

import { twoPadKicadFootprint } from '#fixtures/project-models.js';
import { parseKicadFootprint } from '#engine/kicad-footprint.js';

/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names. */

describe('parseKicadFootprint', () => {
  it('keeps pads, holes and silkscreen lines with KiCad pad numbers and Y flipped up', () => {
    expect(parseKicadFootprint(twoPadKicadFootprint)).toEqual([
      {
        type: 'pcb_silkscreen_path',
        pcb_silkscreen_path_id: 'kicad_mod_4',
        layer: 'top',
        route: [
          { x: -2, y: 1.5 },
          { x: 2, y: 1.5 },
        ],
        stroke_width: 0.12,
      },
      {
        type: 'pcb_smtpad',
        pcb_smtpad_id: 'kicad_mod_6',
        shape: 'rect',
        x: -1,
        y: -0.5,
        width: 0.8,
        height: 1.2,
        rect_border_radius: 0.2,
        layer: 'top',
        port_hints: ['1'],
      },
      {
        type: 'pcb_smtpad',
        pcb_smtpad_id: 'kicad_mod_7',
        shape: 'rect',
        x: 1,
        y: -0.5,
        // A quarter turn swaps the pad's sides.
        width: 1.2,
        height: 0.8,
        layer: 'top',
        port_hints: ['2'],
      },
      {
        type: 'pcb_plated_hole',
        pcb_plated_hole_id: 'kicad_mod_8',
        shape: 'circle',
        x: 0,
        y: 1,
        hole_diameter: 0.8,
        outer_diameter: 1.6,
        layers: ['top', 'bottom'],
        port_hints: ['3'],
      },
      { type: 'pcb_hole', pcb_hole_id: 'kicad_mod_9', hole_shape: 'circle', hole_diameter: 1, x: 2.5, y: 0 },
    ]);
  });

  it('reads the older module form, rotated and oval pads, and oval drills', () => {
    const elements = parseKicadFootprint(`(module Tau_Oval (layer F.Cu)
      (pad 1 smd oval (at 0 0 45) (size 2 1) (layers B.Cu B.Paste B.Mask))
      (pad 2 smd rect (at 3 0 30) (size 2 1) (layers F.Cu))
      (pad 3 thru_hole oval (at 0 3) (size 2 1.2) (drill oval 1.2 0.6) (layers *.Cu))
      (pad 4 thru_hole rect (at 3 3 90) (size 2 1.2) (drill 0.7) (layers *.Cu))
    )`);

    expect(elements).toEqual([
      expect.objectContaining({
        shape: 'rotated_pill',
        width: 2,
        height: 1,
        radius: 0.5,
        ccw_rotation: 45,
        layer: 'bottom',
      }),
      expect.objectContaining({ shape: 'rotated_rect', width: 2, height: 1, ccw_rotation: 30, x: 3, y: 0 }),
      expect.objectContaining({
        type: 'pcb_plated_hole',
        shape: 'pill',
        hole_width: 1.2,
        hole_height: 0.6,
        outer_width: 2,
        outer_height: 1.2,
        y: -3,
      }),
      expect.objectContaining({
        type: 'pcb_plated_hole',
        shape: 'circular_hole_with_rect_pad',
        hole_diameter: 0.7,
        rect_pad_width: 1.2,
        rect_pad_height: 2,
      }),
    ]);
  });

  it('rejects text that is not a KiCad footprint', () => {
    expect(() => parseKicadFootprint('(kicad_pcb (version 1))')).toThrow(
      'Expected a KiCad footprint, found "(kicad_pcb"',
    );
    expect(() => parseKicadFootprint('(footprint "open"')).toThrow('ends inside an open list');
    expect(() => parseKicadFootprint('v 0 0 0')).toThrow('must be one parenthesised form');
  });
});

/* eslint-enable @typescript-eslint/naming-convention -- end of the circuit JSON fixtures. */
