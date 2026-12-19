import { describe, expect, it } from 'vitest';

import { twoPadKicadFootprint } from '#fixtures/project-models.js';
import { arcTolerance } from '#engine/arcs.js';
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

  describe('silkscreen arcs and circles', () => {
    type Route = Array<{ x: number; y: number }>;
    const routeOf = (text: string): Route => {
      const [path] = parseKicadFootprint(text);
      expect(path).toMatchObject({ type: 'pcb_silkscreen_path', layer: 'top', stroke_width: 0.12 });
      return path!['route'] as Route;
    };
    /** The largest distance from the unit circle about (cx, cy) to a route's points and chord midpoints. */
    const offUnitCircle = (route: Route, [cx, cy]: readonly [number, number]): number =>
      Math.max(
        ...route.flatMap((point, index) => {
          const next = route[index + 1] ?? point;
          const mid = { x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 };
          return [point, mid].map(({ x, y }) => Math.abs(Math.hypot(x - cx, y - cy) - 1));
        }),
      );

    it('traces a KiCad 6 arc through its mid point, Y flipped up, to the tolerance', () => {
      // Through the top of the unit circle as drawn, which is below it with Y up.
      const route = routeOf(
        '(footprint "a" (fp_arc (start -1 0) (mid 0 1) (end 1 0) (stroke (width 0.12) (type solid)) (layer "F.SilkS")))',
      );
      expect(route[0]).toEqual({ x: -1, y: 0 });
      expect(route.at(-1)).toEqual({ x: 1, y: 0 });
      expect(Math.max(...route.map(({ y }) => y))).toBe(0);
      expect(Math.min(...route.map(({ y }) => y))).toBeCloseTo(-1, 5);
      expect(offUnitCircle(route, [0, 0])).toBeLessThanOrEqual(arcTolerance);
      // A half circle of radius 1 at the 32-gon's step.
      expect(route).toHaveLength(17);
    });

    it('traces a KiCad 5 arc from its centre and angle, clockwise as drawn', () => {
      const route = routeOf('(module "a" (fp_arc (start 1 1) (end 2 1) (angle 90) (layer F.SilkS) (width 0.12)))');
      expect(route[0]).toEqual({ x: 2, y: -1 });
      // A quarter turn clockwise as drawn (Y down) is a quarter turn clockwise with Y up too: down from the start.
      expect(route.at(-1)!.x).toBeCloseTo(1, 6);
      expect(route.at(-1)!.y).toBeCloseTo(-2, 6);
      expect(offUnitCircle(route, [1, -1])).toBeLessThanOrEqual(arcTolerance);
    });

    it('keeps a circle a circle, filled when KiCad fills it', () => {
      expect(
        parseKicadFootprint(
          '(footprint "c" (fp_circle (center 1 1) (end 1.5 1) (stroke (width 0.15)) (fill solid) (layer "B.SilkS")) (fp_circle (center 0 0) (end 0 2) (layer "F.Fab")))',
        ),
      ).toEqual([
        {
          type: 'pcb_silkscreen_circle',
          pcb_silkscreen_circle_id: 'kicad_mod_0',
          layer: 'bottom',
          center: { x: 1, y: -1 },
          radius: 0.5,
          stroke_width: 0.15,
          is_filled: true,
        },
      ]);
    });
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
