/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
import { Document } from '@gltf-transform/core';
import type { ExtensionProperty } from '@gltf-transform/core';
import { getManifoldModule } from '@tscircuit/manifold-2d';
import { describe, expect, it, vi } from 'vitest';

import { buildPresentationBoard } from '#board-geometry.js';
import type { BoardPresentationOptions } from '#board-geometry.js';
import type { BoardMesh } from '#engine/alignment.js';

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
 * A layer's triangles in the converter frame, three corners of three coordinates each, whether the primitive is
 * indexed (relief surfaces) or not (slabs).
 * @param document - The built board.
 * @param name - The layer.
 * @returns Flat corner coordinates, nine per triangle.
 */
const trianglesOf = (document: Document, name: string): Float32Array => {
  const positions = layerPositions(document, name)?.getArray();
  if (!positions) {
    return new Float32Array();
  }
  const indices = document
    .getRoot()
    .listAccessors()
    .find((accessor) => accessor.getName() === `${name}-index`)
    ?.getArray();
  if (!indices) {
    return positions as Float32Array;
  }
  const corners = new Float32Array(indices.length * 3);
  for (const [corner, vertex] of indices.entries()) {
    corners.set(positions.subarray(vertex * 3, vertex * 3 + 3), corner * 3);
  }
  return corners;
};

/**
 * Whether a layer's flat faces cover the PCB point (x, y), in the converter frame (scene X = -pcb.x, Z = pcb.y).
 * @param document - The built board.
 * @param name - The layer.
 * @param point - The PCB point.
 * @returns `true` when a top or bottom face of the layer lies over the point.
 */
const covers = (document: Document, name: string, point: { x: number; y: number }): boolean => {
  const positions = trianglesOf(document, name);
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

/**
 * The highest point of a layer's surface over a board point, interpolated on its triangles; 0 off it.
 * @param document - The built board.
 * @param name - The layer.
 * @param point - The board point.
 * @returns The scene height (Y) there.
 */
const surfaceHeightAt = (document: Document, name: string, { x, y }: { x: number; y: number }): number => {
  const corners = trianglesOf(document, name);
  let height = Number.NEGATIVE_INFINITY;
  for (let offset = 0; offset < corners.length; offset += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = [...corners.subarray(offset, offset + 9)] as number[];
    // Board frame: x = -scene x, y = scene z.
    const [pax, pay, pbx, pby, pcx, pcy] = [-ax!, az!, -bx!, bz!, -cx!, cz!];
    const area = (pbx - pax) * (pcy - pay) - (pby - pay) * (pcx - pax);
    if (Math.abs(area) < 1e-12) {
      continue;
    }
    const u = ((pbx - x) * (pcy - y) - (pby - y) * (pcx - x)) / area;
    const v = ((pcx - x) * (pay - y) - (pcy - y) * (pax - x)) / area;
    if (u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9) {
      height = Math.max(height, u * ay! + v * by! + (1 - u - v) * cy!);
    }
  }
  return Number.isFinite(height) ? height : 0;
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
    /**
     * Placed parts and an unpopulated footprint on a 20 x 10 mm board, 1.6 mm thick (copper top at z = 0.835):
     *
     * - C1, an 0805 chip: two pads, the left with a paste aperture, and two metal end caps 0.6 mm tall;
     * - U1, one gull-wing lead: a 0.15 mm foot on a longer pad, its leg rising at the heel;
     * - T1, a through-hole lead in a plated hole, protruding from both sides;
     * - J1, a footprint with no model: one pad.
     */
    const assembly: Array<{ type: string } & Record<string, unknown>> = [
      circuitJson[0]!,
      ...['c1', 'u1', 't1', 'j1'].flatMap((id) => [
        { type: 'pcb_component', pcb_component_id: id, layer: 'top' },
        {
          type: 'cad_component',
          cad_component_id: `cad_${id}`,
          pcb_component_id: id,
          position: { x: 0, y: 0, z: 0.8 },
          ...(id === 'j1' ? {} : { model_glb_url: `https://example.test/${id}.glb` }),
        },
      ]),
      ...[-5.9125, -4.0875].map((x, index) => ({
        type: 'pcb_smtpad',
        pcb_smtpad_id: `c1_${index}`,
        pcb_component_id: 'c1',
        shape: 'rect',
        layer: 'top',
        x,
        y: 0,
        width: 1.025,
        height: 1.4,
      })),
      {
        type: 'pcb_solder_paste',
        pcb_smtpad_id: 'c1_0',
        shape: 'rect',
        layer: 'top',
        x: -5.9125,
        y: 0,
        width: 0.9,
        height: 1.25,
      },
      { type: 'pcb_smtpad', pcb_component_id: 'u1', shape: 'rect', layer: 'top', x: 5, y: 0, width: 1.5, height: 0.6 },
      { type: 'pcb_smtpad', pcb_component_id: 'j1', shape: 'rect', layer: 'top', x: 0, y: 3, width: 1, height: 1 },
      {
        type: 'pcb_plated_hole',
        pcb_component_id: 't1',
        shape: 'circle',
        x: 0,
        y: -3,
        hole_diameter: 0.8,
        outer_diameter: 1.6,
        layers: ['top', 'bottom'],
      },
    ];
    /** A box's eight corners and twelve triangles, appended to a board-frame mesh. */
    const box = (mesh: { positions: number[]; triangles: number[] }, min: number[], max: number[]): void => {
      const base = mesh.positions.length / 3;
      for (let corner = 0; corner < 8; corner++) {
        // Bit 0 of the corner picks x, bit 1 y, bit 2 z.
        const [ix, iy, iz] = [corner % 2, Math.floor(corner / 2) % 2, Math.floor(corner / 4) % 2];
        mesh.positions.push(ix ? max[0]! : min[0]!, iy ? max[1]! : min[1]!, iz ? max[2]! : min[2]!);
      }
      for (const face of [
        [0, 1, 3, 2],
        [4, 6, 7, 5],
        [0, 4, 5, 1],
        [2, 3, 7, 6],
        [0, 2, 6, 4],
        [1, 5, 7, 3],
      ]) {
        const [a, b, c, d] = face.map((corner) => base + corner) as [number, number, number, number];
        mesh.triangles.push(a, b, c, a, c, d);
      }
    };
    const partMeshes = new Map<string, BoardMesh>(
      Object.entries({
        // End caps: 0.4 mm long, 1.25 mm wide, 0.6 mm tall, the outer face 0.425 mm short of the pad's outer edge.
        c1: [
          [
            [-6, -0.625, 0.8],
            [-5.6, 0.625, 1.4],
          ],
          [
            [-4.4, -0.625, 0.8],
            [-4, 0.625, 1.4],
          ],
        ],
        // The foot (0.15 mm thick) and the leg rising from its heel; the pad runs 0.2 mm past the heel and 0.35 mm
        // past the toe.
        u1: [
          [
            [4.6, -0.2, 0.8],
            [5.4, 0.2, 0.95],
          ],
          [
            [4.45, -0.2, 0.85],
            [4.6, 0.2, 1.6],
          ],
        ],
        t1: [
          [
            [-0.25, -3.25, -2.5],
            [0.25, -2.75, 3],
          ],
        ],
      }).map(([id, boxes]) => {
        const mesh = { positions: [] as number[], triangles: [] as number[] };
        for (const [min, max] of boxes) {
          box(mesh, min!, max!);
        }
        return [id, { positions: Float64Array.from(mesh.positions), triangles: Uint32Array.from(mesh.triangles) }];
      }),
    );
    const meshOf = vi.fn((id: string) => partMeshes.get(id));
    const build = async (options?: BoardPresentationOptions): Promise<Document> => {
      const document = new Document();
      await buildPresentationBoard(document, assembly, { ...options, parts: async () => ({ meshOf }) });
      return document;
    };
    const copperTop = 0.835;

    /** The solder's top surface heights above the copper, in the board frame: one entry per vertex. */
    const solderVertices = (document: Document, side: 'top' | 'bottom' = 'top') => {
      const positions = layerPositions(document, `${side}-solder`)!.getArray()!;
      const sign = side === 'top' ? 1 : -1;
      return Array.from({ length: positions.length / 3 }, (_, vertex) => ({
        x: -positions[vertex * 3]!,
        y: positions[vertex * 3 + 2]!,
        h: sign * positions[vertex * 3 + 1]! - copperTop,
      }));
    };

    const solderHeightAt = (document: Document, x: number, y: number): number =>
      surfaceHeightAt(document, 'top-solder', { x, y }) - copperTop;

    /** Volume of the top solder over a pad's plan bounds: each face's plan area times its mean height. */
    const solderVolumeOver = (document: Document, bounds: { x0: number; x1: number; y0: number; y1: number }) => {
      const corners = trianglesOf(document, 'top-solder');
      let volume = 0;
      for (let offset = 0; offset < corners.length; offset += 9) {
        const [ax, ay, az, bx, by, bz, cx, cy, cz] = [...corners.subarray(offset, offset + 9)];
        const [pax, pay, pbx, pby, pcx, pcy] = [-ax!, az!, -bx!, bz!, -cx!, cz!];
        const [mx, my] = [(pax + pbx + pcx) / 3, (pay + pby + pcy) / 3];
        if (mx < bounds.x0 || mx > bounds.x1 || my < bounds.y0 || my > bounds.y1) {
          continue;
        }
        const area = ((pbx - pax) * (pcy - pay) - (pby - pay) * (pcx - pax)) / 2;
        volume += (area * (ay! + by! + cy! - 3 * copperTop)) / 3;
      }
      return volume;
    };

    it('should wet each populated pad with its paste volume after reflow, within 10 %', async () => {
      const document = await build();

      const pads = [
        // The paste aperture: 0.9 x 1.25 mm, through a 0.12 mm stencil, half of it metal after reflow.
        { bounds: { x0: -6.5, x1: -5.35, y0: -0.75, y1: 0.75 }, paste: 0.9 * 1.25 * 0.12 * 0.5 },
        // No aperture: the pad less 10 %.
        { bounds: { x0: -4.65, x1: -3.5, y0: -0.75, y1: 0.75 }, paste: 1.025 * 1.4 * 0.9 * 0.12 * 0.5 },
        { bounds: { x0: 4.2, x1: 5.8, y0: -0.35, y1: 0.35 }, paste: 1.5 * 0.6 * 0.9 * 0.12 * 0.5 },
      ];
      for (const { bounds, paste } of pads) {
        expect(Math.abs(solderVolumeOver(document, bounds) / paste - 1)).toBeLessThan(0.1);
      }
    });

    it('should keep solder below the top of every termination it wets', async () => {
      const document = await build();
      const vertices = solderVertices(document);

      // Chip end caps stand 0.565 mm above the copper.
      const chip = vertices.filter(({ x }) => x < -3);
      expect(Math.max(...chip.map(({ h }) => h))).toBeLessThanOrEqual(0.565);
      // The gull-wing foot is 0.115 mm above the copper; past its toe the solder stays below that.
      const toe = vertices.filter(({ x, y }) => x > 5.4 && x < 6 && Math.abs(y) < 0.4);
      expect(toe.length).toBeGreaterThan(0);
      expect(Math.max(...toe.map(({ h }) => h))).toBeLessThanOrEqual(0.115);
    });

    it('should give a chip concave toe fillets at both ends, wetting 25-75 % up the end cap', async () => {
      const document = await build();

      for (const { cap, padEdge } of [
        { cap: -6, padEdge: -6.425 },
        { cap: -4, padEdge: -3.575 },
      ]) {
        const toward = Math.sign(padEdge - cap);
        const wetting = solderHeightAt(document, cap + toward * 0.005, 0);
        expect(wetting / 0.565).toBeGreaterThanOrEqual(0.25 - 0.02);
        expect(wetting / 0.565).toBeLessThanOrEqual(0.75);
        // A meniscus, not a pillow: halfway out the solder is well under half the wetting height.
        const middle = solderHeightAt(document, (cap + padEdge) / 2, 0);
        expect(middle).toBeGreaterThan(0);
        expect(middle).toBeLessThan(wetting / 2);
        expect(solderHeightAt(document, padEdge - toward * 0.005, 0)).toBeLessThan(0.02);
      }
    });

    it('should give a gull-wing lead heel and toe fillets, the heel climbing its leg', async () => {
      const document = await build();

      const heel = solderHeightAt(document, 4.44, 0);
      const toe = solderHeightAt(document, 5.41, 0);
      expect(heel).toBeGreaterThan(0.1);
      expect(toe).toBeGreaterThan(0.02);
      expect(heel).toBeGreaterThan(toe);
      // Beside the foot the solder wets the pad too (side fillets).
      expect(solderHeightAt(document, 5, 0.25)).toBeGreaterThan(0);
    });

    it('should fill a plated hole around its lead with a concave cone on both sides', async () => {
      const document = await build();

      // The lead's corners stand 0.354 mm from the drill's centre; the ring's edge is at 0.8 mm.
      const nearLead = solderHeightAt(document, 0.37, -3);
      const atRing = solderHeightAt(document, 0.78, -3);
      expect(nearLead).toBeGreaterThan(0.2);
      expect(atRing).toBeLessThan(nearLead / 4);
      expect(layerNames(document)).toContain('bottom-solder');
      const bottom = solderVertices(document, 'bottom');
      expect(Math.max(...bottom.map(({ h }) => h))).toBeGreaterThan(0.2);
    });

    it('should put solder on the pads of placed parts and the finish on unpopulated pads', async () => {
      const document = await build();

      for (const pad of [
        { x: -5.9125, y: 0 },
        { x: -4.0875, y: 0 },
        { x: 5, y: 0 },
      ]) {
        expect(covers(document, 'top-solder', pad)).toBe(true);
        expect(covers(document, 'top-finish', pad)).toBe(false);
      }
      expect(covers(document, 'top-finish', { x: 0, y: 3 })).toBe(true);
      expect(covers(document, 'top-solder', { x: 0, y: 3 })).toBe(false);
      expect(meshOf).not.toHaveBeenCalledWith('j1');
      const material = materialNamed(document, 'pcb-solder')!;
      expect(material.getMetallicFactor()).toBe(1);
      expect(material.getRoughnessFactor()).toBe(0.35);
      const [r, g, b] = srgbOf(document, 'pcb-solder');
      expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(0.05);
    });

    it('should smooth-shade the solder so the meniscus reads as one curved surface', async () => {
      const document = await build();
      const primitive = document
        .getRoot()
        .listMeshes()
        .flatMap((mesh) => mesh.listPrimitives())
        .find((candidate) => candidate.getAttribute('POSITION')?.getName() === 'top-solder-position')!;

      // Indexed, with shared vertices: a face normal per triangle would be three vertices per triangle.
      expect(primitive.getIndices()!.getCount()).toBeGreaterThan(primitive.getAttribute('POSITION')!.getCount());
    });

    it.each<BoardPresentationOptions>([{ assembly: 'bare' }, { solder: false }])(
      'should show the finish on every pad and build no solder with %o',
      async (options) => {
        meshOf.mockClear();
        const document = await build(options);

        expect(layerNames(document).filter((name) => name.endsWith('-solder'))).toEqual([]);
        expect(materialNamed(document, 'pcb-solder')).toBeUndefined();
        expect(meshOf).not.toHaveBeenCalled();
        for (const pad of [
          { x: -5.9125, y: 0 },
          { x: 0, y: 3 },
        ]) {
          expect(covers(document, 'top-finish', pad)).toBe(true);
        }
      },
    );
  });

  describe('bevelled mask over copper', () => {
    const coreTop = 0.8;
    const zigzag = (width: number) => ({
      type: 'pcb_trace',
      route: Array.from({ length: 7 }, (_, index) => ({
        route_type: 'wire',
        x: -6 + 2 * index,
        y: index % 2 === 0 ? -2 : 2,
        width,
        layer: 'top',
      })),
    });

    /** The mask over copper's vertices in the board frame, heights from the core face. */
    const ridgeVertices = (document: Document) => {
      const positions = layerPositions(document, 'top-mask-copper')!.getArray()!;
      return Array.from({ length: positions.length / 3 }, (_, vertex) => ({
        x: -positions[vertex * 3]!,
        y: positions[vertex * 3 + 2]!,
        h: positions[vertex * 3 + 1]! - coreTop,
      }));
    };

    it('should slope from the laminate mask at the outline to the ridge top 40 µm in', async () => {
      const document = new Document();
      await buildPresentationBoard(document, circuitJson);

      // A cross-section of the 0.3 mm trace's straight run, at x = -1, in 0.5 µm steps out from its centre line.
      const profile = Array.from({ length: 320 }, (_, step) => {
        const y = step * 0.0005;
        return { y, h: surfaceHeightAt(document, 'top-mask-copper', { x: -1, y }) - coreTop };
      }).filter(({ h }) => h > 0);
      const ridgeTop = Math.max(...profile.map(({ h }) => h));
      const lastTop = Math.max(...profile.filter(({ h }) => h > ridgeTop - 1e-6).map(({ y }) => y));
      const edge = Math.max(...profile.map(({ y }) => y));
      // The flat top ends at the bevel's inset: w = 40 µm ± 5 µm.
      expect(edge).toBeCloseTo(0.15, 3);
      expect(edge - lastTop).toBeGreaterThan(0.035);
      expect(edge - lastTop).toBeLessThan(0.045);
      // The ridge stands the copper's 35 µm over the laminate mask at the outline, and nothing stands above it.
      const foot = profile.at(-1)!.h;
      expect(ridgeTop).toBeCloseTo(0.057, 6);
      expect(foot).toBeCloseTo(0.022, 3);
      expect(Math.max(...ridgeVertices(document).map(({ h }) => h))).toBeLessThanOrEqual(0.057 + 1e-6);
      // Rounded: steep at the foot, levelling off at the top.
      const at = (y: number): number => profile.find((sample) => sample.y >= y)!.h;
      expect(at(edge - 0.01) - foot).toBeGreaterThan(at(lastTop) - at(lastTop + 0.01));
    });

    it('should keep a flat top on a trace too thin for the full bevel', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, zigzag(0.08)]);

      const top = ridgeVertices(document).filter(({ h }) => Math.abs(h - 0.057) < 1e-6);
      expect(top.length).toBeGreaterThan(0);
    });

    it('should close the bevel down to the core face at its outline, against the laminate mask', async () => {
      const document = new Document();
      await buildPresentationBoard(document, circuitJson);

      expect(boundsOf(document, 'top-mask-copper')!.min[1]).toBeCloseTo(coreTop, 6);
      // Every outline vertex of the bevel meets the laminate mask's top.
      const laminateTop = boundsOf(document, 'top-mask')!.max[1]! - coreTop;
      const outline = ridgeVertices(document).filter(({ h }) => h > 1e-6 && h < 0.0221);
      expect(outline.every(({ h }) => Math.abs(h - laminateTop) < 1e-6)).toBe(true);
    });

    it.each([0.15, 0.3])(
      'should grow the triangle count of a %d mm trace by no more than 3x over the flat mask-over-copper slab',
      async (width) => {
        const m = await getManifoldModule();
        const document = new Document();
        const trace = zigzag(width);
        await buildPresentationBoard(document, [circuitJson[0]!, trace]);
        // The flat slab: the same capsules, unioned and extruded.
        const circleAt = (x: number, y: number) => {
          const circle = m.CrossSection.circle(width / 2, 32);
          const placed = circle.translate([x, y]);
          circle.delete();
          return placed;
        };
        const capsules = trace.route.slice(1).map((point, index) => {
          const from = trace.route[index]!;
          const ends = [circleAt(from.x, from.y), circleAt(point.x, point.y)];
          const hull = m.CrossSection.hull(ends);
          for (const end of ends) {
            end.delete();
          }
          return hull;
        });
        const region = m.CrossSection.union(capsules);
        const slab = region.extrude(0.057);
        const flat = slab.numTri();
        for (const section of [...capsules, region, slab]) {
          section.delete();
        }
        const bevelled = trianglesOf(document, 'top-mask-copper').length / 9;
        expect(bevelled).toBeLessThanOrEqual(3 * flat);
      },
    );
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
