/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
import { Document } from '@gltf-transform/core';
import type { ExtensionProperty } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';

import { buildPresentationBoard } from '#board-geometry.js';

/** A 20 x 10 mm board: one top pad with a trace, a plated hole, a mounting hole and silkscreen text. */
const circuitJson: Array<{ type: string } & Record<string, unknown>> = [
  { type: 'pcb_board', pcb_board_id: 'b', center: { x: 0, y: 0 }, width: 20, height: 10, thickness: 1.6 },
  { type: 'pcb_smtpad', shape: 'rect', layer: 'top', x: -5, y: 0, width: 1.5, height: 1 },
  {
    type: 'pcb_trace',
    route: [
      { route_type: 'wire', x: -5, y: 0, width: 0.3, layer: 'top' },
      { route_type: 'wire', x: 3, y: 0, width: 0.3, layer: 'top' },
    ],
  },
  {
    type: 'pcb_plated_hole',
    shape: 'circle',
    x: 3,
    y: 0,
    hole_diameter: 1,
    outer_diameter: 1.8,
    layers: ['top', 'bottom'],
  },
  { type: 'pcb_hole', hole_shape: 'circle', x: 8, y: 3, hole_diameter: 2 },
  { type: 'pcb_silkscreen_text', layer: 'top', text: 'R1', font_size: 1, anchor_position: { x: -5, y: 2 } },
];

type Bounds = { min: number[]; max: number[] };

/** Each layer is one primitive of the board mesh; its position accessor is named after the layer. */
const layerPositions = (document: Document, name: string) =>
  document
    .getRoot()
    .listAccessors()
    .find((accessor) => accessor.getName() === `${name}-position`);

const layerNames = (document: Document): string[] =>
  document
    .getRoot()
    .listAccessors()
    .map((accessor) => accessor.getName())
    .filter((name) => name.endsWith('-position'))
    .map((name) => name.slice(0, -'-position'.length));

const boundsOf = (document: Document, name: string): Bounds | undefined => {
  const position = layerPositions(document, name);
  return position ? { min: position.getMin([]), max: position.getMax([]) } : undefined;
};

describe('buildPresentationBoard', () => {
  it('returns nothing for circuit JSON without a board', async () => {
    expect(await buildPresentationBoard(new Document(), [{ type: 'source_component' }])).toBeUndefined();
  });

  it('builds the core, copper, finish, mask and silkscreen layers as named slabs', async () => {
    const document = new Document();
    const board = await buildPresentationBoard(document, circuitJson);

    expect(board?.getName()).toBe('pcb');
    expect(board?.getMesh()?.listPrimitives().length).toBe(layerNames(document).length);
    expect(layerNames(document)).toEqual(
      expect.arrayContaining([
        'core',
        'barrels',
        'top-copper',
        'top-finish',
        'top-mask',
        'top-mask-copper',
        'top-silkscreen',
      ]),
    );
    const materials = document
      .getRoot()
      .listMaterials()
      .map((material) => material.getName());
    expect(materials).toEqual(expect.arrayContaining(['pcb-core', 'pcb-finish', 'pcb-mask-top', 'pcb-silkscreen-top']));
  });

  it('places the core in the converter frame: Y-up millimetres spanning the outline and thickness', async () => {
    const document = new Document();
    await buildPresentationBoard(document, circuitJson);

    const core = boundsOf(document, 'core');
    expect(core).toBeDefined();
    const [width, height, depth] = [0, 1, 2].map((axis) => core!.max[axis]! - core!.min[axis]!);
    expect(width).toBeCloseTo(20, 3);
    expect(height).toBeCloseTo(1.6, 3);
    expect(depth).toBeCloseTo(10, 3);
    // Layers stack outward from the core's top face.
    expect(boundsOf(document, 'top-mask')!.max[1]).toBeGreaterThan(core!.max[1]!);
    expect(boundsOf(document, 'top-silkscreen')!.max[1]).toBeGreaterThan(boundsOf(document, 'top-mask')!.max[1]!);
  });

  describe('silkscreen height', () => {
    /** Printed ink thickness: the silkscreen's only height above the mask it is printed on. */
    const silkscreenThickness = 0.012;
    /** A 20 x 10 mm board with a copper pour under its right half and a label over each half. */
    const labels: Array<{ type: string } & Record<string, unknown>> = [
      circuitJson[0]!,
      { type: 'pcb_copper_pour', shape: 'rect', layer: 'top', center: { x: 5, y: 0 }, width: 10, height: 10 },
      { type: 'pcb_silkscreen_text', layer: 'top', text: 'GND', font_size: 1, anchor_position: { x: -5, y: 0 } },
      { type: 'pcb_silkscreen_text', layer: 'top', text: '5V', font_size: 1, anchor_position: { x: 5, y: 0 } },
      { type: 'pcb_silkscreen_text', layer: 'bottom', text: 'GND', font_size: 1, anchor_position: { x: -5, y: 0 } },
    ];

    it('should print silkscreen over laminate one ink thickness above the mask on the laminate', async () => {
      const document = new Document();
      await buildPresentationBoard(document, labels);

      const maskTop = boundsOf(document, 'top-mask')!.max[1]!;
      const silk = boundsOf(document, 'top-silkscreen')!;
      // No part of the ink lies inside the mask, where the viewer's depth bias could show it.
      expect(silk.min[1]).toBeCloseTo(maskTop, 6);
      expect(silk.max[1]).toBeCloseTo(maskTop + silkscreenThickness, 6);
      // The label lies wholly over the laminate half (scene X = -pcb.x).
      expect(silk.min[0]).toBeGreaterThan(0);
    });

    it('should print silkscreen over copper one ink thickness above the mask on the copper', async () => {
      const document = new Document();
      await buildPresentationBoard(document, labels);

      const maskTop = boundsOf(document, 'top-mask-copper')!.max[1]!;
      const silk = boundsOf(document, 'top-silkscreen-copper')!;
      expect(silk.min[1]).toBeCloseTo(maskTop, 6);
      expect(silk.max[1]).toBeCloseTo(maskTop + silkscreenThickness, 6);
      expect(silk.max[0]).toBeLessThan(0);
    });

    it('should mirror the silkscreen height on the bottom side', async () => {
      const document = new Document();
      await buildPresentationBoard(document, labels);

      const maskBottom = boundsOf(document, 'bottom-mask')!.min[1]!;
      const silk = boundsOf(document, 'bottom-silkscreen')!;
      expect(silk.max[1]).toBeCloseTo(maskBottom, 6);
      expect(silk.min[1]).toBeCloseTo(maskBottom - silkscreenThickness, 6);
    });

    it('should split a line that crosses a copper edge at that edge', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [
        labels[0]!,
        labels[1]!,
        {
          type: 'pcb_silkscreen_path',
          layer: 'top',
          route: [
            { x: -2, y: 3 },
            { x: 2, y: 3 },
          ],
          stroke_width: 0.2,
        },
      ]);

      const onLaminate = boundsOf(document, 'top-silkscreen')!;
      const onCopper = boundsOf(document, 'top-silkscreen-copper')!;
      const maskStep = boundsOf(document, 'top-mask-copper')!.max[1]! - boundsOf(document, 'top-mask')!.max[1]!;
      expect(onLaminate.min[0]).toBeCloseTo(0, 6);
      expect(onCopper.max[0]).toBeCloseTo(0, 6);
      expect(onCopper.max[1]! - onLaminate.max[1]!).toBeCloseTo(maskStep, 6);
    });
  });

  it.each([
    { fontSize: 1, glyph: 0.72 },
    // Reference designators (tscircuit's 0.4 mm): no fixed minimum line, so small labels keep their counters open.
    { fontSize: 0.4, glyph: 0.288 },
  ])(
    'draws $fontSize mm silkscreen text at the PCB view size with a line 1/7 of its height',
    async ({ fontSize, glyph }) => {
      const document = new Document();
      await buildPresentationBoard(document, [
        circuitJson[0]!,
        { type: 'pcb_silkscreen_text', layer: 'top', text: 'I', font_size: fontSize, anchor_position: { x: 0, y: 0 } },
      ]);

      const silkscreen = boundsOf(document, 'top-silkscreen')!;
      const [width, , depth] = [0, 1, 2].map((axis) => silkscreen.max[axis]! - silkscreen.min[axis]!);
      // An `I` is one vertical stroke: its width is the line, its depth the stem plus the line's round caps.
      expect(width).toBeCloseTo(glyph / 7, 2);
      expect(depth! / width!).toBeGreaterThan(5);
      expect(depth).toBeLessThan(glyph + width!);
    },
  );

  it('colours the mask from the board and the exposed pads from the finish', async () => {
    const blue = new Document();
    await buildPresentationBoard(blue, [{ ...circuitJson[0]!, solder_mask_color: 'blue' }, ...circuitJson.slice(1)], {
      finish: 'hasl',
    });
    const factor = (document: Document, name: string) =>
      document
        .getRoot()
        .listMaterials()
        .find((material) => material.getName() === name)
        ?.getBaseColorFactor();

    const mask = factor(blue, 'pcb-mask-top')!;
    expect(mask[2]).toBeGreaterThan(mask[1]);
    const finish = factor(blue, 'pcb-finish')!;
    // HASL is tin: a neutral grey, not ENIG gold.
    expect(Math.abs(finish[0] - finish[2])).toBeLessThan(0.1);
  });

  it('should author every solder mask as a matte base under a soft lacquer coat', async () => {
    const document = new Document();
    await buildPresentationBoard(document, circuitJson);
    const materials = document.getRoot().listMaterials();

    for (const name of ['pcb-mask-top', 'pcb-mask-bottom', 'pcb-mask-copper-top', 'pcb-mask-copper-bottom']) {
      const material = materials.find((candidate) => candidate.getName() === name)!;
      expect(material.getRoughnessFactor(), name).toBe(0.6);
      const clearcoat = material.getExtension<
        ExtensionProperty & { getClearcoatFactor: () => number; getClearcoatRoughnessFactor: () => number }
      >('KHR_materials_clearcoat');
      expect(clearcoat?.getClearcoatFactor(), name).toBe(0.15);
      expect(clearcoat?.getClearcoatRoughnessFactor(), name).toBe(0.25);
      const specular = material.getExtension<ExtensionProperty & { getSpecularFactor: () => number }>(
        'KHR_materials_specular',
      );
      expect(specular?.getSpecularFactor(), name).toBe(0.5);
    }
  });

  it('drills the board through: the mounting hole removes core area', async () => {
    const solid = new Document();
    const drilled = new Document();
    await buildPresentationBoard(solid, circuitJson.slice(0, 1));
    await buildPresentationBoard(drilled, [circuitJson[0]!, circuitJson[4]!]);
    const triangles = (document: Document) => layerPositions(document, 'core')!.getCount();
    expect(triangles(drilled)).toBeGreaterThan(triangles(solid));
  });
});
