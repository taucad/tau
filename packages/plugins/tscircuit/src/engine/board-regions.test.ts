// @vitest-environment node
/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON's own field names. */

import { getManifoldModule } from '@tscircuit/manifold-2d';
import { describe, expect, it } from 'vitest';

import type { Element } from '#engine/board-regions.js';
import { collectRegions, createShapes, drawnTypes, drillCenterOf, marksOf } from '#engine/board-regions.js';
import type { Box } from '#engine/planar-index.js';

const at = { x: 1.3, y: -0.7 };
const wire = (x: number, y: number, more: Record<string, unknown> = {}) => ({
  route_type: 'wire',
  layer: 'top',
  width: 0.2,
  x,
  y,
  ...more,
});
const ring = [
  { x: 0, y: 0, bulge: 0.6 },
  { x: 4, y: 0 },
  { x: 4, y: 3, bulge: 0.3 },
];

/** Every shape an element of a board may have, turned where it can be. */
const elements: Readonly<Record<string, Element>> = {
  'a rectangular pad': { type: 'pcb_smtpad', shape: 'rect', ...at, width: 1, height: 2 },
  'a turned pad': { type: 'pcb_smtpad', shape: 'rotated_rect', ...at, width: 1, height: 2, ccw_rotation: 35 },
  'a wide opening': { type: 'pcb_smtpad', shape: 'rect', ...at, width: 1, height: 2, soldermask_margin: 0.4 },
  'a round pad': { type: 'pcb_smtpad', shape: 'circle', ...at, radius: 0.6 },
  'a pill pad': { type: 'pcb_smtpad', shape: 'rotated_pill', ...at, width: 1, height: 2, ccw_rotation: 70 },
  'a polygon pad': { type: 'pcb_smtpad', shape: 'polygon', points: ring },
  'a mask opening': { type: 'pcb_soldermask_opening', shape: 'rect', ...at, width: 3, height: 1, ccw_rotation: 20 },
  'a plated hole': { type: 'pcb_plated_hole', shape: 'circle', ...at, outer_diameter: 1.4, hole_diameter: 0.8 },
  'a plated slot': {
    type: 'pcb_plated_hole',
    shape: 'pill',
    ...at,
    outer_width: 1,
    outer_height: 2.4,
    hole_width: 0.6,
    hole_height: 2,
    ccw_rotation: 25,
  },
  'a drill off its pad': {
    type: 'pcb_plated_hole',
    shape: 'circular_hole_with_rect_pad',
    ...at,
    rect_pad_width: 1,
    rect_pad_height: 1,
    rect_ccw_rotation: 45,
    hole_diameter: 0.6,
    hole_offset_x: 0.9,
    hole_offset_y: -0.4,
  },
  'a hole in a polygon pad': {
    type: 'pcb_plated_hole',
    shape: 'hole_with_polygon_pad',
    ...at,
    pad_outline: ring,
    hole_diameter: 0.6,
  },
  'a via': { type: 'pcb_via', ...at, outer_diameter: 0.6, hole_diameter: 0.3 },
  'an open via': { type: 'pcb_via', ...at, outer_diameter: 0.6, hole_diameter: 0.3, is_tented: false },
  'a hole': { type: 'pcb_hole', hole_shape: 'circle', ...at, hole_diameter: 3 },
  'a turned slot': { type: 'pcb_hole', hole_shape: 'rect', ...at, hole_width: 1, hole_height: 3, ccw_rotation: 40 },
  'a trace': { type: 'pcb_trace', route: [wire(0, 0), wire(3, 0), wire(9, 7), { route_type: 'via', x: 9, y: 9 }] },
  'a teardrop': {
    type: 'pcb_trace',
    route: [wire(0, 0, { start_width: 0.2, end_width: 1.2, width_interpolation_mode: 'linear' }), wire(2, 2)],
  },
  'a pour': { type: 'pcb_copper_pour', shape: 'brep', brep_shape: { outer_ring: { vertices: ring } } },
  'a polygon pour': { type: 'pcb_copper_pour', shape: 'polygon', points: ring },
  'a rectangular pour': { type: 'pcb_copper_pour', shape: 'rect', center: at, width: 4, height: 2, rotation: 30 },
  'an ink path': { type: 'pcb_silkscreen_path', stroke_width: 0.2, route: [at, { x: 4, y: 4 }, { x: 5, y: 4 }] },
  'an ink dot': { type: 'pcb_silkscreen_path', stroke_width: 0.2, route: [at] },
  'an ink line': { type: 'pcb_silkscreen_line', stroke_width: 0.3, x1: 0, y1: 0, x2: 3, y2: -4 },
  'an ink rectangle': { type: 'pcb_silkscreen_rect', center: at, width: 3, height: 1, stroke_width: 0.4 },
  'an ink circle': { type: 'pcb_silkscreen_circle', center: at, radius: 1, stroke_width: 0.4 },
  'an ink pill': { type: 'pcb_silkscreen_pill', center: at, width: 3, height: 1, ccw_rotation: 15 },
  'an ink oval': { type: 'pcb_silkscreen_oval', center: at, radius_x: 2, radius_y: 1, ccw_rotation: 15 },
  'an ink graphic': {
    type: 'pcb_silkscreen_graphic',
    shape: 'brep',
    brep_shape: { outer_ring: { vertices: ring } },
  },
  'an ink text': {
    type: 'pcb_silkscreen_text',
    text: 'Jy\nU1',
    font_size: 1.2,
    anchor_position: at,
    anchor_alignment: 'top_left',
    ccw_rotation: 30,
  },
};

const reach = { copper: 0.06, opening: 0.022 };

describe('the marks of a board', () => {
  it.each(Object.entries(elements))('should hold all that %s covers and shapes in boxes', async (_, element) => {
    const manifold = await getManifoldModule();
    const { CrossSection } = manifold;
    for (const layer of ['top', 'bottom'] as const) {
      const route = (element['route'] as Element[] | undefined)?.map((point) => ({ ...point, layer }));
      const own: Element = { ...element, layer, ...(route ? { route } : {}) };
      const marks = marksOf([own], reach);
      const board = { type: 'pcb_board' };
      const [whole, parted] = [[own], marks.map((mark) => mark.element)].map((drawn) =>
        collectRegions(createShapes(manifold), drawn, board, 0.025),
      );
      for (const side of ['top', 'bottom'] as const) {
        const here = marks.filter(({ sides }) => sides.includes(side));
        const boxes = CrossSection.union([
          CrossSection.square([0, 0]),
          ...here
            .flatMap((mark): readonly Box[] => mark.boxes)
            .map(([x0, y0, x1, y1]) => CrossSection.square([x1 - x0, y1 - y0]).translate([x0, y0])),
        ]);
        const { copper, openings, tents, silkscreen } = whole!.sides[side];
        const beyond = [
          ...[...copper, ...tents].map((section) => section.offset(reach.copper, 'Round', 2, 64)),
          ...[...openings, ...whole!.drills].map((section) => section.offset(reach.opening, 'Round', 2, 64)),
          ...silkscreen,
        ].map((section) => section.subtract(boxes).area());
        expect(Math.max(0, ...beyond)).toBeLessThan(1e-6);
        // What is left of its name and its other segments' draws the same.
        const areaOf = (sections: ReadonlyArray<InstanceType<typeof CrossSection>>): number =>
          CrossSection.union([CrossSection.square([0, 0]), ...sections]).area();
        for (const name of ['copper', 'openings', 'tents', 'silkscreen'] as const) {
          expect(areaOf(parted!.sides[side][name])).toBeCloseTo(areaOf(whole!.sides[side][name]), 6);
        }
      }
      const center = drillCenterOf(own);
      expect(center === undefined).toBe(whole!.drills.length === 0);
      if (center) {
        const point = CrossSection.square([0.01, 0.01], true).translate([center.x, center.y]);
        expect(point.subtract(whole!.drills[0]!).area()).toBeCloseTo(0, 9);
      }
    }
  });

  it('should hold every type of element a board is drawn from', () => {
    const types = new Set(Object.values(elements).map(({ type }) => type));
    expect([...types].toSorted()).toEqual([...drawnTypes].toSorted());
    for (const [name, element] of Object.entries(elements)) {
      const boxes = marksOf([element], reach).flatMap((mark) => mark.boxes);
      expect(boxes.length, name).toBeGreaterThan(0);
    }
  });

  it('should leave out what lies on no outer layer and draws nothing', () => {
    const inner = { type: 'pcb_trace', route: [wire(0, 0, { layer: 'inner1' }), wire(1, 0, { layer: 'inner1' })] };
    expect(marksOf([inner, { type: 'pcb_component', ...at }, { type: 'source_trace' }], reach)).toEqual([]);
  });
});
