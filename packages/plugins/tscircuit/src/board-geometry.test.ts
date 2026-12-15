/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
import { Document } from '@gltf-transform/core';
import type { ExtensionProperty } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';

import { buildPresentationBoard } from '#board-geometry.js';
import type { BoardPresentationOptions } from '#board-geometry.js';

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

/**
 * Whether a layer's flat faces cover the PCB point (x, y), in the converter frame (scene X = -pcb.x, Z = pcb.y).
 * @param document - The built board.
 * @param name - The layer.
 * @param point - The PCB point.
 * @returns `true` when a top or bottom face of the layer lies over the point.
 */
const covers = (document: Document, name: string, point: { x: number; y: number }): boolean => {
  const positions = layerPositions(document, name)?.getArray();
  if (!positions) {
    return false;
  }
  const px = -point.x;
  const pz = point.y;
  for (let offset = 0; offset < positions.length; offset += 9) {
    const [ax, , az, bx, , bz, cx, , cz] = [...positions.subarray(offset, offset + 9)];
    const area = (bx! - ax!) * (cz! - az!) - (bz! - az!) * (cx! - ax!);
    if (Math.abs(area) < 1e-12) {
      continue;
    }
    const u = ((bx! - px) * (cz! - pz) - (bz! - pz) * (cx! - px)) / area;
    const v = ((cx! - px) * (az! - pz) - (cz! - pz) * (ax! - px)) / area;
    if (u >= 0 && v >= 0 && u + v <= 1) {
      return true;
    }
  }
  return false;
};

const materialNamed = (document: Document, name: string) =>
  document
    .getRoot()
    .listMaterials()
    .find((material) => material.getName() === name);

/** A material's base colour back in sRGB (0–1). */
const srgbOf = (document: Document, name: string): [number, number, number] => {
  const [r = 0, g = 0, b = 0] = materialNamed(document, name)!.getBaseColorFactor();
  const encode = (value: number): number => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
  return [encode(r), encode(g), encode(b)];
};

const luminance = ([r, g, b]: [number, number, number]): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** HSV hue in degrees. */
const hueOf = ([r, g, b]: [number, number, number]): number => {
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  if (delta === 0) {
    return 0;
  }
  const sector = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return (sector * 60 + 360) % 360;
};

/** CIE 1976 L*a*b* (D65) of an sRGB colour. */
const labOf = (rgb: [number, number, number]): [number, number, number] => {
  const [r, g, b] = rgb.map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)) as [
    number,
    number,
    number,
  ];
  const f = (t: number): number => (t > 216 / 24_389 ? Math.cbrt(t) : ((24_389 / 27) * t + 16) / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505);
  const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.0888);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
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
      expect.arrayContaining(['core', 'barrels', 'top-finish', 'top-mask', 'top-mask-copper', 'top-silkscreen']),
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
  describe('conformal mask', () => {
    it('should draw no copper under the mask, only the mask rising from the core face over it', async () => {
      const document = new Document();
      await buildPresentationBoard(document, circuitJson);

      expect(materialNamed(document, 'pcb-copper')).toBeUndefined();
      expect(layerNames(document).filter((name) => name.endsWith('-copper') && !name.includes('mask'))).toEqual([]);
      const coreTop = boundsOf(document, 'core')!.max[1]!;
      const overCopper = boundsOf(document, 'top-mask-copper')!;
      const overLaminate = boundsOf(document, 'top-mask')!;
      // The trace's walls are mask from the core face up, so no copper wall shows beside the thinner mask.
      expect(overCopper.min[1]).toBeCloseTo(coreTop, 6);
      expect(overCopper.max[1]).toBeCloseTo(coreTop + 0.035 + 0.022, 6);
      // The ridge over a trace is still the copper's 35 µm.
      expect(overCopper.max[1]! - overLaminate.max[1]!).toBeCloseTo(0.035, 6);
      // The trace between the pad and the hole is under the raised mask.
      expect(covers(document, 'top-mask-copper', { x: -1, y: 0 })).toBe(true);
      expect(covers(document, 'top-mask', { x: -1, y: 0 })).toBe(false);
    });

    it('should mirror the conformal mask on the bottom side', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [
        circuitJson[0]!,
        {
          type: 'pcb_trace',
          route: [
            { route_type: 'wire', x: -5, y: 0, width: 0.3, layer: 'bottom' },
            { route_type: 'wire', x: 3, y: 0, width: 0.3, layer: 'bottom' },
          ],
        },
      ]);

      const coreBottom = boundsOf(document, 'core')!.min[1]!;
      const overCopper = boundsOf(document, 'bottom-mask-copper')!;
      expect(overCopper.max[1]).toBeCloseTo(coreBottom, 6);
      expect(overCopper.min[1]).toBeCloseTo(coreBottom - 0.057, 6);
    });
  });

  describe('mask tone over copper', () => {
    const withMask = async (color: string): Promise<Document> => {
      const document = new Document();
      await buildPresentationBoard(document, [
        { ...circuitJson[0]!, solder_mask_color: color },
        ...circuitJson.slice(1),
      ]);
      return document;
    };

    it.each(['black', 'white'])('should keep the opaque %s mask its base colour over copper', async (color) => {
      const document = await withMask(color);

      expect(srgbOf(document, 'pcb-mask-copper-top')).toEqual(srgbOf(document, 'pcb-mask-top'));
      expect(srgbOf(document, 'pcb-mask-copper-bottom')).toEqual(srgbOf(document, 'pcb-mask-bottom'));
    });

    it.each(['green', 'red', 'blue', 'purple', '#336699'])(
      'should show the translucent %s mask lighter and warmer over copper',
      async (color) => {
        const document = await withMask(color);
        const overLaminate = srgbOf(document, 'pcb-mask-top');
        const overCopper = srgbOf(document, 'pcb-mask-copper-top');

        expect(luminance(overCopper)).toBeGreaterThan(luminance(overLaminate));
        // Warmer: copper light raises red against blue.
        expect(overCopper[0] - overCopper[2]).toBeGreaterThan(overLaminate[0] - overLaminate[2]);
      },
    );

    it('should tone green over copper by a visible but partial step', async () => {
      const document = await withMask('green');
      const overLaminate = srgbOf(document, 'pcb-mask-top');
      const overCopper = srgbOf(document, 'pcb-mask-copper-top');

      expect(luminance(overCopper) - luminance(overLaminate)).toBeGreaterThan(0.02);
      // Still green: the mask's own colour dominates.
      expect(hueOf(overCopper)).toBeGreaterThan(90);
      expect(hueOf(overCopper)).toBeLessThan(180);
    });
  });

  it('should colour the FR-4 edge a matte pale laminate clearly off the ENIG hue', async () => {
    const document = new Document();
    await buildPresentationBoard(document, circuitJson, { finish: 'enig' });
    const core = srgbOf(document, 'pcb-core');
    const finish = srgbOf(document, 'pcb-finish');

    expect(Math.abs(hueOf(core) - hueOf(finish))).toBeGreaterThanOrEqual(15);
    const [l1, a1, b1] = labOf(core);
    const [l2, a2, b2] = labOf(finish);
    expect(Math.hypot(l1 - l2, a1 - a2, b1 - b2)).toBeGreaterThanOrEqual(25);
    expect(luminance(core)).toBeGreaterThan(0.6);
    expect(materialNamed(document, 'pcb-core')!.getMetallicFactor()).toBe(0);
    expect(materialNamed(document, 'pcb-core')!.getRoughnessFactor()).toBeGreaterThanOrEqual(0.8);
  });

  describe('assembled board', () => {
    /** A placed part (U1, with a model) on two pads, and an unpopulated footprint (J1) on two pads and a hole. */
    const assembly: Array<{ type: string } & Record<string, unknown>> = [
      circuitJson[0]!,
      { type: 'pcb_component', pcb_component_id: 'u1', center: { x: -5, y: 0 }, layer: 'top' },
      { type: 'pcb_component', pcb_component_id: 'j1', center: { x: 5, y: 0 }, layer: 'top' },
      {
        type: 'cad_component',
        cad_component_id: 'cad_u1',
        pcb_component_id: 'u1',
        position: { x: -5, y: 0, z: 0.8 },
        model_glb_url: 'https://example.test/u1.glb',
      },
      { type: 'cad_component', cad_component_id: 'cad_j1', pcb_component_id: 'j1', position: { x: 5, y: 0, z: 0.8 } },
      { type: 'pcb_smtpad', pcb_component_id: 'u1', shape: 'rect', layer: 'top', x: -6, y: 0, width: 1, height: 1 },
      { type: 'pcb_smtpad', pcb_component_id: 'u1', shape: 'rect', layer: 'top', x: -4, y: 0, width: 1, height: 1 },
      { type: 'pcb_smtpad', pcb_component_id: 'j1', shape: 'rect', layer: 'top', x: 4, y: 0, width: 1, height: 1 },
      {
        type: 'pcb_plated_hole',
        pcb_component_id: 'j1',
        shape: 'circle',
        x: 6,
        y: 0,
        hole_diameter: 0.8,
        outer_diameter: 1.6,
        layers: ['top', 'bottom'],
      },
    ];
    const build = async (options?: BoardPresentationOptions): Promise<Document> => {
      const document = new Document();
      await buildPresentationBoard(document, assembly, options);
      return document;
    };

    it('should put solder on the pads of a placed part and the finish on unpopulated pads', async () => {
      const document = await build();

      for (const pad of [
        { x: -6, y: 0 },
        { x: -4, y: 0 },
      ]) {
        expect(covers(document, 'top-solder', pad)).toBe(true);
        expect(covers(document, 'top-finish', pad)).toBe(false);
      }
      for (const pad of [
        { x: 4, y: 0 },
        { x: 6.6, y: 0 },
      ]) {
        expect(covers(document, 'top-finish', pad)).toBe(true);
        expect(covers(document, 'top-solder', pad)).toBe(false);
      }
      expect(layerNames(document)).not.toContain('bottom-solder');
      const coreTop = boundsOf(document, 'core')!.max[1]!;
      const solder = boundsOf(document, 'top-solder')!;
      // A reflowed land: a few tens of micrometres of solder on the copper.
      expect(solder.max[1]! - coreTop - 0.035).toBeGreaterThan(0.02);
      expect(solder.max[1]! - coreTop - 0.035).toBeLessThan(0.1);
      const material = materialNamed(document, 'pcb-solder')!;
      expect(material.getMetallicFactor()).toBe(1);
      expect(material.getRoughnessFactor()).toBe(0.35);
      const [r, g, b] = srgbOf(document, 'pcb-solder');
      expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(0.05);
    });

    it('should show the finish on every pad of the bare board', async () => {
      const document = await build({ assembly: 'bare' });

      expect(layerNames(document)).not.toContain('top-solder');
      expect(materialNamed(document, 'pcb-solder')).toBeDefined();
      for (const pad of [
        { x: -6, y: 0 },
        { x: 4, y: 0 },
      ]) {
        expect(covers(document, 'top-finish', pad)).toBe(true);
      }
    });
  });

  describe('via tenting', () => {
    const via = { type: 'pcb_via', x: 0, y: 0, hole_diameter: 0.3, outer_diameter: 0.6, layers: ['top', 'bottom'] };
    const ring = { x: 0.25, y: 0 };
    const centre = { x: 0, y: 0 };

    it('should tent a via by default: the mask caps its pad and drill on both sides', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, via]);

      expect(layerNames(document)).not.toContain('top-finish');
      expect(layerNames(document)).not.toContain('bottom-finish');
      for (const side of ['top', 'bottom']) {
        expect(covers(document, `${side}-mask-copper`, ring), side).toBe(true);
        expect(covers(document, `${side}-mask-copper`, centre), side).toBe(true);
        expect(covers(document, `${side}-mask`, ring), side).toBe(false);
      }
      // The barrel stays inside the board and its tent.
      const tentTop = boundsOf(document, 'top-mask-copper')!.max[1]!;
      expect(boundsOf(document, 'barrels')!.max[1]).toBeLessThan(tentTop);
    });

    it('should expose a via that asks for it, on that side only', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, { ...via, tented_on_top: false }]);

      expect(covers(document, 'top-finish', ring)).toBe(true);
      expect(covers(document, 'top-mask-copper', ring)).toBe(false);
      expect(covers(document, 'top-mask-copper', centre)).toBe(false);
      expect(covers(document, 'bottom-mask-copper', centre)).toBe(true);
      expect(layerNames(document)).not.toContain('bottom-finish');
    });

    it.each([
      { name: 'the deprecated is_tented', elements: [circuitJson[0]!, { ...via, is_tented: false }] },
      {
        name: "the board's via default",
        elements: [{ ...circuitJson[0]!, default_via_tented_on_top: false, default_via_tented_on_bottom: false }, via],
      },
    ])('should expose vias on both sides from $name', async ({ elements }) => {
      const document = new Document();
      await buildPresentationBoard(document, elements);

      for (const side of ['top', 'bottom']) {
        expect(covers(document, `${side}-finish`, ring), side).toBe(true);
        expect(covers(document, `${side}-mask-copper`, centre), side).toBe(false);
      }
    });
  });
});
