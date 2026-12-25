/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
import { Document, TextureInfo } from '@gltf-transform/core';
import type { ExtensionProperty } from '@gltf-transform/core';
import { getManifoldModule } from '@tscircuit/manifold-2d';
import { unzlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { readFile } from 'node:fs/promises';

import { solderMaskPresets } from '#board-colors.js';
import { boardFinishStyle, buildPresentationBoard } from '#engine/board-geometry.js';
import { arcTolerance, circleSegmentsFor, presentationArcResolution } from '#engine/arcs.js';
import { lineAlphabet } from '#engine/alphabet.js';
import {
  boreOcclusionCoordinate,
  boreOcclusionSize,
  boreOcclusionTexels,
  boreVisibility,
} from '#engine/bore-occlusion.js';
import { laminateInOpening, maskThicknessOverKnee } from '#engine/mask-optics.js';

/** A 20 x 10 mm board: one top pad with a trace, a plated hole, a mounting hole and silkscreen text. */
const circuitJson: Array<{ type: string } & Record<string, unknown>> = [
  {
    type: 'pcb_board',
    pcb_board_id: 'b',
    center: { x: 0, y: 0 },
    width: 20,
    height: 10,
    thickness: 1.6,
  },
  {
    type: 'pcb_smtpad',
    shape: 'rect',
    layer: 'top',
    x: -5,
    y: 0,
    width: 1.5,
    height: 1,
  },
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
  {
    type: 'pcb_silkscreen_text',
    layer: 'top',
    text: 'R1',
    font_size: 1,
    anchor_position: { x: -5, y: 2 },
  },
];

/** The synthetic arc board: bulged pours, a rounded outline, round cutouts and silkscreen curves. */
const arcBoard = (
  JSON.parse(await readFile(new URL('../fixtures/arcs/arc-board.json', import.meta.url), 'utf8')) as {
    circuitJson: Array<{ type: string } & Record<string, unknown>>;
  }
).circuitJson;

/** A through via at (x, y) with the 0.3 mm drill and 0.6 mm pad tscircuit routes with. */
const viaAt = (x: number, y: number) => ({
  type: 'pcb_via',
  x,
  y,
  hole_diameter: 0.3,
  outer_diameter: 0.6,
  layers: ['top', 'bottom'],
});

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
 * The plan area of a layer's faces that look up (`1`) or down (`-1`), square millimetres.
 * @param document - The built board.
 * @param name - The layer.
 * @param facing - Which way the counted faces look.
 * @returns The area.
 */
const planArea = (document: Document, name: string, facing: 1 | -1): number => {
  const positions = trianglesOf(document, name);
  let area = 0;
  for (let offset = 0; offset < positions.length; offset += 9) {
    const [ax, , az, bx, , bz, cx, , cz] = [...positions.subarray(offset, offset + 9)];
    // The normal's Y: up in the converter frame.
    const normalY = (bz! - az!) * (cx! - ax!) - (bx! - ax!) * (cz! - az!);
    if (normalY * facing > 0) {
      area += Math.abs(normalY) / 2;
    }
  }
  return area;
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

/**
 * The mask's height over a board point: the highest of the mask over laminate, over copper and over tented drills.
 * @param document - The built board.
 * @param point - The board point.
 * @returns The scene height (Y) of the mask's outer face there.
 */
const maskHeightAt = (document: Document, point: { x: number; y: number }): number =>
  Math.max(
    ...['top-mask', 'top-mask-copper', 'top-mask-tent']
      .filter((name) => layerPositions(document, name))
      .map((name) => surfaceHeightAt(document, name, point)),
  );

/**
 * The top laminate mask's height, read on flat laminate far from copper: the laminate mask's primitive also holds the
 * fillet that climbs to a copper outline, so its highest point is the copper's knee, not its level height.
 * @param document - The built board.
 * @param point - A board point on bare laminate under the mask, more than the fillet's width from copper.
 * @returns The scene height (Y) of the laminate mask's outer face there.
 */
const laminateMaskAt = (document: Document, point: { x: number; y: number }): number =>
  surfaceHeightAt(document, 'top-mask', point);

/** A layer's vertices in the board frame (x = -scene x, y = scene z) with their scene height. */
const verticesOf = (document: Document, name: string): Array<{ x: number; y: number; h: number }> => {
  const positions = layerPositions(document, name)?.getArray() ?? [];
  return Array.from({ length: positions.length / 3 }, (_, vertex) => ({
    x: -positions[vertex * 3]!,
    y: positions[vertex * 3 + 2]!,
    h: positions[vertex * 3 + 1]!,
  }));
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

/** Relative luminance of an sRGB colour, from its linear channels. */
const linearLuminance = (rgb: [number, number, number]): number =>
  luminance(rgb.map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)) as typeof rgb);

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
      expect.arrayContaining([
        'core',
        'laminate-face',
        'barrels',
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
    const laminateMask = laminateMaskAt(document, { x: 0, y: 4 });
    expect(laminateMask).toBeGreaterThan(core!.max[1]!);
    expect(boundsOf(document, 'top-silkscreen')!.max[1]).toBeGreaterThan(laminateMask);
  });

  describe('silkscreen height', () => {
    /** Printed ink thickness: the silkscreen's only height above the mask it is printed on. */
    const silkscreenThickness = 0.012;
    /** A 20 x 10 mm board with a copper pour under its right half and a label over each half. */
    const labels: Array<{ type: string } & Record<string, unknown>> = [
      circuitJson[0]!,
      {
        type: 'pcb_copper_pour',
        shape: 'rect',
        layer: 'top',
        center: { x: 5, y: 0 },
        width: 10,
        height: 10,
      },
      {
        type: 'pcb_silkscreen_text',
        layer: 'top',
        text: 'GND',
        font_size: 1,
        anchor_position: { x: -5, y: 0 },
      },
      {
        type: 'pcb_silkscreen_text',
        layer: 'top',
        text: '5V',
        font_size: 1,
        anchor_position: { x: 5, y: 0 },
      },
      {
        type: 'pcb_silkscreen_text',
        layer: 'bottom',
        text: 'GND',
        font_size: 1,
        anchor_position: { x: -5, y: 0 },
      },
    ];

    it('should print silkscreen over laminate one ink thickness above the mask on the laminate', async () => {
      const document = new Document();
      await buildPresentationBoard(document, labels.slice(0, 3));

      const maskTop = laminateMaskAt(document, { x: -8, y: -4 });
      const silk = boundsOf(document, 'top-silkscreen')!;
      // No part of the ink lies inside the mask, where the viewer's depth bias could show it.
      expect(silk.min[1]).toBeCloseTo(maskTop, 6);
      expect(silk.max[1]).toBeCloseTo(maskTop + silkscreenThickness, 6);
      // The label lies wholly over the laminate half (scene X = -pcb.x).
      expect(silk.min[0]).toBeGreaterThan(0);
    });

    it('should print silkscreen over copper one ink thickness above the mask on the copper', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [labels[0]!, labels[1]!, labels[3]!]);

      const maskTop = boundsOf(document, 'top-mask-copper')!.max[1]!;
      const silk = boundsOf(document, 'top-silkscreen')!;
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

    it('should drape a line that crosses a copper edge over the mask relief, in one piece', async () => {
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

      expect(layerNames(document)).not.toContain('top-silkscreen-copper');
      const laminateTop = laminateMaskAt(document, { x: -8, y: -4 });
      const ridgeTop = boundsOf(document, 'top-mask-copper')!.max[1]!;
      const vertices = verticesOf(document, 'top-silkscreen');
      // Every vertex is on the mask under it (a wall's foot) or one ink thickness above it (the ink's face).
      // The ink is built apart from the mask, and the levels of both are simplified: the two agree to a tenth of a
      // micrometre, a hundredth of the ink's thickness.
      const near = 1e-4;
      const above = vertices.map((vertex) => vertex.h - maskHeightAt(document, vertex));
      expect(above.every((gap) => Math.abs(gap) < near || Math.abs(gap - silkscreenThickness) < near)).toBe(true);
      // The ink climbs the bevel: some of its face lies between the laminate mask and the ridge top.
      const face = vertices.filter((_, index) => Math.abs(above[index]! - silkscreenThickness) < near);
      expect(
        face.some(({ h }) => h > laminateTop + silkscreenThickness + 1e-4 && h < ridgeTop + silkscreenThickness - 1e-4),
      ).toBe(true);
      expect(Math.min(...face.map(({ h }) => h))).toBeCloseTo(laminateTop + silkscreenThickness, 6);
      expect(Math.max(...face.map(({ h }) => h))).toBeCloseTo(ridgeTop + silkscreenThickness, 6);
    });
  });

  it.each([{ fontSize: 1 }, { fontSize: 0.4 }])(
    'draws $fontSize mm silkscreen text at the Gerber exporter’s size and line',
    async ({ fontSize }) => {
      const document = new Document();
      await buildPresentationBoard(document, [
        circuitJson[0]!,
        {
          type: 'pcb_silkscreen_text',
          layer: 'top',
          text: 'I',
          font_size: fontSize,
          anchor_position: { x: 0, y: 0 },
        },
      ]);

      const silkscreen = boundsOf(document, 'top-silkscreen')!;
      const [width, , depth] = [0, 1, 2].map((axis) => silkscreen.max[axis]! - silkscreen.min[axis]!);
      // An `I` is one vertical stroke: its width is the line (0.09 of the font size), its depth the stem (font units
      // × 0.7 of the font size) plus the line's round caps.
      const stem = (lineAlphabet['I'] ?? []).flatMap(({ y1, y2 }) => [y1, y2]);
      expect(width).toBeCloseTo(0.09 * fontSize, 3);
      expect(depth).toBeCloseTo((Math.max(...stem) - Math.min(...stem)) * 0.7 * fontSize + 0.09 * fontSize, 2);
    },
  );

  it('should refinish a built board to what building it with that finish gives, pads and bores alike', async () => {
    const factorsOf = (document: Document) =>
      document
        .getRoot()
        .listMaterials()
        .map((material) => [
          material.getName(),
          material.getBaseColorFactor(),
          material.getMetallicFactor(),
          material.getRoughnessFactor(),
        ]);
    const refinished = new Document();
    await buildPresentationBoard(refinished, circuitJson);
    expect(
      refinished
        .getRoot()
        .listMaterials()
        .map((material) => material.getName()),
    ).toContain('pcb-barrel');
    const finishes = ['hasl', 'bare', 'enig'] as const;
    const built = await Promise.all(
      finishes.map(async (finish) => {
        const document = new Document();
        await buildPresentationBoard(document, circuitJson, { finish });
        return { finish, document };
      }),
    );
    for (const { finish, document } of built) {
      for (const material of refinished.getRoot().listMaterials()) {
        const style = boardFinishStyle(material.getName(), finish);
        if (style) {
          material.setBaseColorFactor(style.baseColorFactor).setRoughnessFactor(style.roughnessFactor);
        }
      }
      expect(factorsOf(refinished)).toEqual(factorsOf(document));
    }
  });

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

  it('should finish ENIG pads as a matte gold metal, not a mirror of the room', async () => {
    const document = new Document();
    await buildPresentationBoard(document, circuitJson, { finish: 'enig' });
    const finish = materialNamed(document, 'pcb-finish')!;

    expect(finish.getMetallicFactor()).toBe(1);
    // A flat, uniform deposit over micro-etched copper: a near mirror at 0.24 showed the room's dark half as brown.
    expect(finish.getRoughnessFactor()).toBeGreaterThanOrEqual(0.4);
    const [r, g, b] = srgbOf(document, 'pcb-finish');
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
  });

  it('should author every solder mask as a diffuse body under a satin coat at the resin interface', async () => {
    const document = new Document();
    await buildPresentationBoard(document, [...circuitJson, { ...viaAt(0, 3) }]);
    const materials = document.getRoot().listMaterials();

    for (const name of [
      'pcb-mask-top',
      'pcb-mask-bottom',
      'pcb-mask-copper-top',
      'pcb-mask-copper-bottom',
      'pcb-mask-hole-top',
      'pcb-mask-hole-bottom',
    ]) {
      const material = materials.find((candidate) => candidate.getName() === name)!;
      expect(material, name).toBeDefined();
      expect(material.getMetallicFactor(), name).toBe(0);
      const clearcoat = material.getExtension<
        ExtensionProperty & {
          getClearcoatFactor: () => number;
          getClearcoatRoughnessFactor: () => number;
        }
      >('KHR_materials_clearcoat');
      // One air-to-resin interface at full strength, with a satin mask's soft highlight.
      expect(clearcoat?.getClearcoatFactor(), name).toBe(1);
      expect(clearcoat?.getClearcoatRoughnessFactor(), name).toBe(0.45);
      // The body under it has no second interface to reflect from.
      const specular = material.getExtension<ExtensionProperty & { getSpecularFactor: () => number }>(
        'KHR_materials_specular',
      );
      expect(specular?.getSpecularFactor(), name).toBe(0);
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

  /** A layer's vertex attribute by accessor suffix. */
  const attributeOf = (document: Document, name: string, suffix: string): number[] => [
    ...document
      .getRoot()
      .listAccessors()
      .find((accessor) => accessor.getName() === `${name}-${suffix}`)!
      .getArray()!,
  ];

  it.each([
    // An open plated hole: the finish is exposed on both sides, so the wall runs pad top to pad top.
    { label: 'plated hole', hole: circuitJson[3]!, drillRadius: 0.5, mouth: 0.039 },
    // A tented via: the mask covers both rims, so the wall runs core face to core face.
    { label: 'via', hole: viaAt(3, 0), drillRadius: 0.15, mouth: 0 },
  ])(
    'should draw a $label bore as one wall facing into it, from mouth to mouth, with no hidden outer wall or caps',
    async ({ hole, drillRadius, mouth }) => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, hole]);
      const half = 0.8;
      const inPlating = { x: 3 + drillRadius - 0.0125, y: 0 };
      const inBore = { x: 3 + drillRadius - 0.04, y: 0 };

      // The laminate stops at the drill and the plating lines it; the bore stays open.
      expect(covers(document, 'laminate-face', inPlating)).toBe(false);
      expect(covers(document, 'barrels', inBore)).toBe(false);
      // Over the plating ring only the knee is seen from above, where the finish is exposed; nothing at all under a
      // tent, so no cap hides behind the mask.
      expect(covers(document, 'barrels', inPlating)).toBe(mouth > 0);
      const barrels = boundsOf(document, 'barrels')!;
      expect(barrels.min[1]).toBeCloseTo(-half - mouth, 6);
      expect(barrels.max[1]).toBeCloseTo(half + mouth, 6);
      // Every vertex faces into the bore or up out of it: none faces the laminate behind the plating.
      const positions = attributeOf(document, 'barrels', 'position');
      const normals = attributeOf(document, 'barrels', 'normal');
      for (let vertex = 0; vertex < positions.length / 3; vertex++) {
        const [x, z] = [-positions[vertex * 3]!, positions[vertex * 3 + 2]!];
        const [nx, nz] = [-normals[vertex * 3]!, normals[vertex * 3 + 2]!];
        expect(nx * (3 - x) + nz * (0 - z)).toBeGreaterThanOrEqual(-1e-6);
      }
    },
  );

  describe('plating knee', () => {
    const half = 0.8;
    const top = 0.035 + 0.004;
    const wall = 0.025;
    const drillRadius = 0.5;

    it('should round the plating over from the bore wall onto the pad top along a quarter circle', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, circuitJson[3]!]);

      const positions = attributeOf(document, 'barrels', 'position');
      const normals = attributeOf(document, 'barrels', 'normal');
      let knee = 0;
      for (let vertex = 0; vertex < positions.length / 3; vertex++) {
        const radius = Math.hypot(-positions[vertex * 3]! - 3, positions[vertex * 3 + 2]!);
        const h = positions[vertex * 3 + 1]! - half;
        if (h < top - wall + 1e-6) {
          continue;
        }
        knee++;
        // On the quarter circle about the drill wall's top less one plating thickness.
        expect(Math.hypot(radius - drillRadius, h - (top - wall))).toBeCloseTo(wall, 4);
        // Facing up by as much as the curve has risen: inward at its foot, straight up on the pad.
        expect(normals[vertex * 3 + 1]).toBeCloseTo((h - (top - wall)) / wall, 3);
      }
      expect(knee).toBeGreaterThanOrEqual(64 * 4);
    });

    it('should mirror the knee on the bottom side, its normals turning straight down', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, circuitJson[3]!]);

      const positions = attributeOf(document, 'barrels', 'position');
      const normals = attributeOf(document, 'barrels', 'normal');
      let knee = 0;
      for (let vertex = 0; vertex < positions.length / 3; vertex++) {
        const radius = Math.hypot(-positions[vertex * 3]! - 3, positions[vertex * 3 + 2]!);
        const h = -positions[vertex * 3 + 1]! - half;
        if (h < top - wall + 1e-6) {
          continue;
        }
        knee++;
        expect(Math.hypot(radius - drillRadius, h - (top - wall))).toBeCloseTo(wall, 4);
        expect(normals[vertex * 3 + 1]).toBeCloseTo(-(h - (top - wall)) / wall, 3);
      }
      expect(knee).toBeGreaterThanOrEqual(64 * 4);
    });

    it('should stop the finish at the drill wall, sharing its rim with the knee and drawing no wall into the bore', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, circuitJson[3]!]);

      const barrel = new Set(verticesOf(document, 'barrels').map(({ x, y, h }) => `${x},${y},${h}`));
      const finish = verticesOf(document, 'top-finish');
      const rim = finish.filter(({ x, y }) => Math.abs(Math.hypot(x - 3, y) - drillRadius) < 1e-5);
      expect(rim.length).toBeGreaterThanOrEqual(64);
      for (const vertex of rim) {
        expect(vertex.h).toBeCloseTo(half + top, 6);
        expect(barrel.has(`${vertex.x},${vertex.y},${vertex.h}`)).toBe(true);
      }
      expect(finish.every(({ x, y }) => Math.hypot(x - 3, y) > drillRadius - 1e-5)).toBe(true);
      expect(covers(document, 'top-finish', { x: 3 + drillRadius + 0.01, y: 0 })).toBe(true);
      expect(covers(document, 'top-finish', { x: 3 + drillRadius - 0.0125, y: 0 })).toBe(false);
    });

    it('should share the finish’s rim with the knee around a slot’s ends as well as its sides', async () => {
      const document = new Document();
      const slot = {
        type: 'pcb_plated_hole',
        shape: 'pill',
        x: 3,
        y: 0,
        hole_width: 2,
        hole_height: 0.8,
        outer_width: 2.8,
        outer_height: 1.6,
        layers: ['top', 'bottom'],
      };
      await buildPresentationBoard(document, [circuitJson[0]!, slot]);

      const barrel = new Set(verticesOf(document, 'barrels').map(({ x, y, h }) => `${x},${y},${h}`));
      // Distance from the drill's stadium: its spine runs 0.6 mm either side of the centre, radius 0.4 mm.
      const offDrill = ({ x, y }: { x: number; y: number }) => Math.hypot(Math.max(0, Math.abs(x - 3) - 0.6), y) - 0.4;
      const rim = verticesOf(document, 'top-finish').filter((vertex) => Math.abs(offDrill(vertex)) < 1e-5);
      expect(rim.filter(({ x }) => Math.abs(x - 3) > 0.9).length).toBeGreaterThanOrEqual(8);
      // The drill's stadium is a rectangle 0.1 µm long rounded at both ends, so each apex has two vertices and the
      // bore one: the knee lands on one of them, and the finish's 0.1 µm edge between them has no knee edge.
      const knee = verticesOf(document, 'barrels');
      for (const vertex of rim) {
        if (Math.abs(vertex.y) > 1e-3) {
          expect(barrel.has(`${vertex.x},${vertex.y},${vertex.h}`)).toBe(true);
        } else {
          const gap = Math.min(
            ...knee
              .filter(({ h }) => Math.abs(h - vertex.h) < 1e-6)
              .map(({ x, y }) => Math.hypot(x - vertex.x, y - vertex.y)),
          );
          expect(gap).toBeLessThan(1.5e-4);
        }
      }
    });
  });

  describe('bore visibility', () => {
    it.each([
      [0, 0.5],
      [0.5, 0.171],
      [1, 0.061],
      [2, 0.0125],
    ])('should see %f diameters down a round bore with visibility %f', (depth, visibility) => {
      expect(Math.abs(boreVisibility(depth) - visibility)).toBeLessThan(1e-3);
    });

    it('should carry the visibility lookup as the occlusion of the plating alone, in the finish’s metal', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, circuitJson[3]!], { finish: 'hasl' });

      const occluded = document
        .getRoot()
        .listMaterials()
        .filter((material) => material.getOcclusionTexture());
      expect(occluded.map((material) => material.getName())).toEqual(['pcb-barrel']);
      const [barrel] = occluded;
      const finish = materialNamed(document, 'pcb-finish')!;
      expect(barrel!.getBaseColorFactor()).toEqual(finish.getBaseColorFactor());
      expect(barrel!.getMetallicFactor()).toBe(finish.getMetallicFactor());
      expect(barrel!.getRoughnessFactor()).toBe(finish.getRoughnessFactor());
      expect(barrel!.getOcclusionStrength()).toBe(1);
      const info = barrel!.getOcclusionTextureInfo()!;
      expect(info.getTexCoord()).toBe(0);
      expect([info.getWrapS(), info.getWrapT()]).toEqual([
        TextureInfo.WrapMode['CLAMP_TO_EDGE'],
        TextureInfo.WrapMode['CLAMP_TO_EDGE'],
      ]);
      const barrels = document
        .getRoot()
        .listMeshes()
        .flatMap((mesh) => mesh.listPrimitives())
        .find((primitive) => primitive.getMaterial() === barrel)!;
      expect(barrels.getAttribute('TEXCOORD_0')?.getType()).toBe('VEC2');

      // The PNG decodes to the lookup: 8-bit grey, one filter byte per row, texel (u, v) = min(1, V(u) + V(v)).
      const png = barrel!.getOcclusionTexture()!.getImage()!;
      const view = new DataView(png.buffer, png.byteOffset);
      expect([view.getUint32(16), view.getUint32(20), png[24], png[25]]).toEqual([
        boreOcclusionSize,
        boreOcclusionSize,
        8,
        0,
      ]);
      const idat = png.subarray(41, 41 + view.getUint32(33));
      const rows = unzlibSync(idat);
      const texels = boreOcclusionTexels();
      for (let row = 0; row < boreOcclusionSize; row++) {
        expect(rows[row * (boreOcclusionSize + 1)]).toBe(0);
        expect(rows.subarray(row * (boreOcclusionSize + 1) + 1, (row + 1) * (boreOcclusionSize + 1))).toEqual(
          texels.subarray(row * boreOcclusionSize, (row + 1) * boreOcclusionSize),
        );
      }
      // Fully open on the pad, half at a mouth, and two mouths at their sum.
      expect(texels[0]).toBe(255);
      expect(texels[boreOcclusionSize - 1]).toBe(Math.round((0.5 + boreVisibility(4)) * 255));
      const step = 4 / (boreOcclusionSize - 1);
      expect(texels[16 * boreOcclusionSize + 16]! / 255).toBeCloseTo(2 * boreVisibility(16 * step), 2);
    });

    it.each(['enig', 'bare'] as const)('should give the %s plating the finish’s own factors', async (finish) => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, circuitJson[3]!], { finish });

      const [barrel, pad] = [materialNamed(document, 'pcb-barrel')!, materialNamed(document, 'pcb-finish')!];
      expect(barrel.getBaseColorFactor()).toEqual(pad.getBaseColorFactor());
      expect(barrel.getMetallicFactor()).toBe(pad.getMetallicFactor());
      expect(barrel.getRoughnessFactor()).toBe(pad.getRoughnessFactor());
    });

    it('should read a slot’s straight walls as a trench and its round ends as a hole of its width', async () => {
      const document = new Document();
      const slot = {
        type: 'pcb_plated_hole',
        shape: 'pill',
        x: 3,
        y: 0,
        hole_width: 2,
        hole_height: 0.8,
        outer_width: 2.8,
        outer_height: 1.6,
        layers: ['top', 'bottom'],
      };
      await buildPresentationBoard(document, [circuitJson[0]!, slot]);
      const [half, top, wall, width] = [0.8, 0.039, 0.025, 0.8 - 2 * 0.025];

      const uv = attributeOf(document, 'barrels', 'texcoord');
      const atWallTop = verticesOf(document, 'barrels').flatMap(({ x, h }, vertex) =>
        Math.abs(h - (half + top - wall)) < 1e-6 ? [{ x, u: uv[vertex * 2]! }] : [],
      );
      // Along the straight sides, 1.6 widths; around the ends, the width.
      const sides = atWallTop.filter(({ x }) => Math.abs(x - 3) < 0.6 + 1e-6);
      const ends = atWallTop.filter(({ x }) => Math.abs(x - 3) > 0.7);
      expect(sides.length).toBeGreaterThan(0);
      expect(ends.length).toBeGreaterThan(0);
      for (const { u } of sides) {
        expect(u).toBeCloseTo(boreOcclusionCoordinate(wall / (1.6 * width)), 3);
      }
      for (const { u } of ends) {
        expect(u).toBeCloseTo(boreOcclusionCoordinate(wall / width), 3);
      }
    });

    it('should keep the wall’s coordinate linear in depth past the lookup’s far edge', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, { ...viaAt(3, 0), tented_on_top: false }]);
      const diameter = 0.3 - 2 * 0.025;
      const [half, top, wall] = [0.8, 0.039, 0.025];

      // The wall runs from a plating thickness under the open top mouth to the core's bottom face: 6.5 diameters,
      // deeper than the lookup's 4. The renderer interpolates between its two rings.
      const uv = attributeOf(document, 'barrels', 'texcoord');
      const ring = (height: number) =>
        verticesOf(document, 'barrels').findIndex(({ h }) => Math.abs(h - height) < 1e-6);
      const [upper, lower] = [ring(half + top - wall), ring(-half)];
      const [uUpper, uLower] = [uv[upper * 2]!, uv[lower * 2]!];
      expect(uLower).toBeGreaterThan(1);
      // One diameter below the mouth, the interpolated coordinate reads the lookup at one diameter.
      const share = (half + top - wall - (half + top - diameter)) / (half + top - wall + half);
      expect(uUpper + (uLower - uUpper) * share).toBeCloseTo(boreOcclusionCoordinate(1), 3);
    });

    it('should bake no occlusion into a plated hole the board edge cuts, and close its plating’s cut ends', async () => {
      const document = new Document();
      const castellation = { ...circuitJson[3]!, x: 10, y: 0 };
      await buildPresentationBoard(document, [circuitJson[0]!, castellation]);
      const [half, top, wall, bore] = [0.8, 0.039, 0.025, 0.475];

      // Open to the side: every coordinate reads the lookup at both mouths.
      const mouth = Math.fround(boreOcclusionCoordinate(0));
      expect(new Set(attributeOf(document, 'barrels', 'texcoord'))).toEqual(new Set([mouth]));
      // The plating's section at the outline faces out of the board, from the bore's edge to the drill wall, from
      // pad top to pad top; on top it follows the knee from a plating thickness under the pad to the pad.
      const normals = attributeOf(document, 'barrels', 'normal');
      const cut = verticesOf(document, 'barrels').filter(
        ({ x }, vertex) => Math.abs(x - 10) < 1e-6 && Math.abs(-normals[vertex * 3]! - 1) < 1e-6,
      );
      expect(cut.length).toBeGreaterThan(0);
      for (const { y } of cut) {
        expect(Math.abs(y)).toBeGreaterThanOrEqual(bore - 1e-4);
        expect(Math.abs(y)).toBeLessThanOrEqual(bore + wall + 1e-4);
      }
      const at = (radius: number, h: number) =>
        cut.some((vertex) => Math.abs(Math.abs(vertex.y) - radius) < 1e-4 && Math.abs(vertex.h - h) < 1e-6);
      expect(at(bore, half + top - wall)).toBe(true);
      expect(at(bore + wall, half + top)).toBe(true);
      expect(at(bore + wall, -half - top)).toBe(true);
    });

    it.each([
      { edge: 'right', x: 10, y: 0 },
      { edge: 'left', x: -10, y: 0 },
      { edge: 'top', x: 0, y: 5 },
      { edge: 'bottom', x: 0, y: -5 },
      { edge: 'right, 0.1 mm inside', x: 9.9, y: 0 },
    ])('should carry the knee to both cut ends of a castellation on the $edge edge', async ({ x, y }) => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, { ...circuitJson[3]!, x, y }]);
      const [half, top, wall] = [0.8, 0.039, 0.025];
      // Every column of the wall starts a knee: none ends at the core face under an exposed pad.
      const normals = attributeOf(document, 'barrels', 'normal');
      const atCoreFace = verticesOf(document, 'barrels').filter(
        ({ h }, vertex) => Math.abs(Math.abs(h) - half) < 1e-6 && Math.abs(normals[vertex * 3 + 1]!) < 1e-6,
      );
      expect(atCoreFace).toHaveLength(0);
      const feet = verticesOf(document, 'barrels').filter(({ h }) => Math.abs(h - (half + top - wall)) < 1e-6);
      const tops = verticesOf(document, 'barrels').filter(
        ({ h }, vertex) => Math.abs(h - (half + top)) < 1e-6 && normals[vertex * 3 + 1]! > 0.999,
      );
      expect(tops.length).toBeGreaterThan(0);
      // One knee top per wall column (the cut faces add one foot each).
      expect(tops).toHaveLength(feet.length - 2);
    });

    it('should give the wall its depth below each open mouth over the bore’s diameter, and a tented end none', async () => {
      const exposed = new Document();
      await buildPresentationBoard(exposed, [circuitJson[0]!, { ...viaAt(3, 0), tented_on_top: false }]);
      const tented = new Document();
      await buildPresentationBoard(tented, [circuitJson[0]!, viaAt(3, 0)]);
      const diameter = 0.3 - 2 * 0.025;
      const [half, top, wall] = [0.8, 0.039, 0.025];

      const closed = boreOcclusionCoordinate(Number.POSITIVE_INFINITY);
      const coordinates = (document: Document) => attributeOf(document, 'barrels', 'texcoord');
      const heights = (document: Document) => verticesOf(document, 'barrels').map(({ h }) => h);
      // Tented on both sides: no light enters from either end.
      expect(new Set(coordinates(tented))).toEqual(new Set([closed]));
      // Open on top: the wall's top, one plating thickness under the finish, is that deep below the mouth; the
      // bottom stays closed.
      const uv = coordinates(exposed);
      for (const [vertex, h] of heights(exposed).entries()) {
        const [u, v] = [uv[vertex * 2]!, uv[vertex * 2 + 1]!];
        if (Math.abs(h - (half + top - wall)) < 1e-6) {
          // The diameter is read from the bore's polygon, its width across flats: within 0.2% of the circle's.
          expect(u).toBeCloseTo(boreOcclusionCoordinate(wall / diameter), 4);
          expect(v).toBeCloseTo(closed, 6);
        } else if (Math.abs(h + half) < 1e-6) {
          // 6.6 diameters down, the 0.2% of the polygon's width is 0.013 diameters.
          expect(u).toBeCloseTo(boreOcclusionCoordinate((2 * half + top) / diameter), 2);
        } else if (Math.abs(h - (half + top)) < 1e-6) {
          // On the pad: fully open.
          expect([u, v]).toEqual(
            [boreOcclusionCoordinate(0), boreOcclusionCoordinate(0)].map((value) => Math.fround(value)),
          );
        }
      }
    });
  });

  it('should draw the laminate’s faces apart from its routed edge and drilled walls', async () => {
    const document = new Document();
    await buildPresentationBoard(document, circuitJson);

    const face = document
      .getRoot()
      .listMeshes()
      .flatMap((mesh) => mesh.listPrimitives())
      .find((primitive) => primitive.getAttribute('POSITION')?.getName() === 'laminate-face-position')!;
    expect(face.getMaterial()?.getName()).toBe('pcb-laminate-face');
    const normals = attributeOf(document, 'laminate-face', 'normal');
    for (let vertex = 0; vertex < normals.length / 3; vertex++) {
      expect(Math.abs(normals[vertex * 3 + 1]!)).toBe(1);
    }
    expect(planArea(document, 'core', 1)).toBe(0);
    expect(planArea(document, 'laminate-face', 1)).toBeGreaterThan(190);
    // The face is a provisional estimate, darker than the routed edge's pale cream.
    expect(linearLuminance(srgbOf(document, 'pcb-laminate-face'))).toBeLessThan(
      linearLuminance(srgbOf(document, 'pcb-core')) / 2,
    );
  });

  describe('bare laminate in mask openings', () => {
    const green = solderMaskPresets['green']!;
    const opening = { type: 'pcb_soldermask_opening', shape: 'rect', layer: 'top', x: -5, y: 0, width: 6, height: 4 };
    const build = async (elements: typeof circuitJson, board = {}): Promise<Document> => {
      const document = new Document();
      await buildPresentationBoard(document, [{ ...circuitJson[0]!, ...board }, ...elements]);
      return document;
    };
    const linearOf = (document: Document, name: string): number[] =>
      materialNamed(document, name)!.getBaseColorFactor().slice(0, 3);
    const laminateNames = (document: Document): string[] =>
      layerNames(document).filter((name) => name.includes('laminate-face'));

    it('should colour both faces from the clearance and the mask, as one primitive with nothing baked on', async () => {
      const document = await build([viaAt(3, 0)]);

      expect(laminateNames(document)).toEqual(['laminate-face']);
      expect(linearOf(document, 'pcb-laminate-face')).toEqual([...laminateInOpening(green, 0.05)]);
      expect(materialNamed(document, 'pcb-laminate-face')!.getOcclusionTexture()).toBeNull();
      expect(planArea(document, 'laminate-face', 1)).toBeCloseTo(planArea(document, 'laminate-face', -1), 6);
    });

    it('should give each side the colour its own mask lets through', async () => {
      const document = await build([viaAt(3, 0)], { bottom_solder_mask_color: 'white' });

      expect(laminateNames(document)).toEqual(['top-laminate-face', 'bottom-laminate-face']);
      expect(linearOf(document, 'pcb-laminate-face-top')).toEqual([...laminateInOpening(green, 0.05)]);
      expect(linearOf(document, 'pcb-laminate-face-bottom')).toEqual([
        ...laminateInOpening(solderMaskPresets['white']!, 0.05),
      ]);
      expect(planArea(document, 'top-laminate-face', -1)).toBe(0);
      expect(planArea(document, 'bottom-laminate-face', 1)).toBe(0);
    });

    it('should draw a wide opening as a face of its own beside the clearances, covering the board once', async () => {
      const document = await build([viaAt(3, 0), opening]);

      expect(laminateNames(document)).toEqual([
        'top-laminate-face-open-1',
        'top-laminate-face',
        'bottom-laminate-face',
      ]);
      // Twice the area over the perimeter: 2 · 24 / 20 mm.
      expect(linearOf(document, 'pcb-laminate-face-top-open-1')).toEqual([...laminateInOpening(green, 2.4)]);
      expect(linearOf(document, 'pcb-laminate-face-top')).toEqual([...laminateInOpening(green, 0.05)]);
      expect(planArea(document, 'top-laminate-face-open-1', 1)).toBeCloseTo(24, 4);
      expect(covers(document, 'top-laminate-face', { x: -5, y: 0 })).toBe(false);
      expect(planArea(document, 'top-laminate-face', 1) + 24).toBeCloseTo(
        planArea(document, 'bottom-laminate-face', -1),
        4,
      );
    });

    it('should not count the edge of the board as a border of a bare strip along it', async () => {
      // A 1 mm strip bare along the whole 20 mm side has mask on one side only, as half of a 2 mm one has.
      const document = await build([{ ...opening, x: 0, y: 4.5, width: 20, height: 1 }]);

      expect(linearOf(document, 'pcb-laminate-face-top-open-1')).toEqual([...laminateInOpening(green, 2)]);
    });

    it('should show open laminate on a side with no mask at all', async () => {
      const document = await build([{ ...opening, x: 0, width: 20, height: 10 }]);

      for (const [index, value] of linearOf(document, 'pcb-laminate-face-top-open-1').entries()) {
        expect(value).toBeCloseTo([0.24, 0.22, 0.1][index]!, 12);
      }
      expect(laminateNames(document)).not.toContain('top-laminate-face');
    });
  });

  it('should leave a drill too narrow for the plating open rather than plug it', async () => {
    const document = new Document();
    await buildPresentationBoard(document, [circuitJson[0]!, { ...viaAt(3, 0), hole_diameter: 0.04 }]);

    expect(layerNames(document)).not.toContain('barrels');
    expect(covers(document, 'laminate-face', { x: 3, y: 0 })).toBe(false);
  });

  it('should cut the plating where another hole overlaps a drill, so no arc of it stands across that hole', async () => {
    const document = new Document();
    const overlapping = { type: 'pcb_hole', hole_shape: 'circle', x: 3.6, y: 0, hole_diameter: 0.6 };
    await buildPresentationBoard(document, [circuitJson[0]!, circuitJson[3]!, overlapping]);

    // The ring's far side, where the unplated hole crosses it, is gone; its near side lines the drill as before.
    expect(covers(document, 'barrels', { x: 3.4875, y: 0 })).toBe(false);
    expect(covers(document, 'barrels', { x: 2.5125, y: 0 })).toBe(true);
  });

  describe('conformal mask', () => {
    it('should draw no copper under the mask, only the mask rising from the core face over it', async () => {
      const document = new Document();
      await buildPresentationBoard(document, circuitJson);

      expect(materialNamed(document, 'pcb-copper')).toBeUndefined();
      expect(layerNames(document).filter((name) => name.endsWith('-copper') && !name.includes('mask'))).toEqual([]);
      const coreTop = boundsOf(document, 'core')!.max[1]!;
      const overCopper = boundsOf(document, 'top-mask-copper')!;
      const overLaminate = laminateMaskAt(document, { x: 0, y: 4 });
      // The trace's walls are mask from the core face up, so no copper wall shows beside the thinner mask.
      expect(overCopper.min[1]).toBeCloseTo(coreTop, 6);
      // Over copper the mask is thinner than over laminate (10 µm against 22 µm), as the liquid drains off a trace.
      expect(overCopper.max[1]).toBeCloseTo(coreTop + 0.035 + 0.01, 6);
      expect(overLaminate).toBeCloseTo(coreTop + 0.022, 6);
      // So the ridge over a trace stands less than the copper's 35 µm above the laminate mask.
      expect(overCopper.max[1]! - overLaminate).toBeCloseTo(0.023, 6);
      // The laminate mask's fillet climbs to its thinnest cover on the copper's knee, and no higher.
      expect(boundsOf(document, 'top-mask')!.max[1]).toBeCloseTo(coreTop + 0.035 + maskThicknessOverKnee, 6);
      // The trace between the pad and the hole is under the raised mask.
      expect(covers(document, 'top-mask-copper', { x: -1, y: 0 })).toBe(true);
      expect(covers(document, 'top-mask', { x: -1, y: 0 })).toBe(false);
    });

    it('should widen a trace along its taper, and only there', async () => {
      const document = new Document();
      const tapered: Array<{ type: string } & Record<string, unknown>> = [
        { type: 'pcb_board', center: { x: 0, y: 0 }, width: 10, height: 6, thickness: 1.6 },
        {
          type: 'pcb_trace',
          route: [
            { route_type: 'wire', x: -3, y: 0, width: 0.2, layer: 'top' },
            {
              route_type: 'wire',
              x: 0,
              y: 0,
              width: 0.2,
              start_width: 0.2,
              end_width: 1.2,
              width_interpolation_mode: 'quadratic',
              layer: 'top',
            },
            { route_type: 'wire', x: 2, y: 0, width: 0.2, layer: 'top' },
          ],
        },
      ];
      await buildPresentationBoard(document, tapered);

      // Three quarters along, the half width is (0.2 + 1 × 0.75²) / 2 = 0.38 mm; the plain run stays 0.1 mm.
      expect(covers(document, 'top-mask-copper', { x: 1.5, y: 0.35 })).toBe(true);
      expect(covers(document, 'top-mask-copper', { x: 1.5, y: 0.41 })).toBe(false);
      expect(covers(document, 'top-mask-copper', { x: -1.5, y: 0.13 })).toBe(false);
    });

    it('should open the mask where the circuit places a solder mask opening', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [
        ...circuitJson,
        { type: 'pcb_soldermask_opening', layer: 'top', shape: 'rect', x: -1, y: 0, width: 0.4, height: 0.4 },
      ]);

      expect(covers(document, 'top-mask-copper', { x: -1, y: 0 })).toBe(false);
      expect(covers(document, 'top-finish', { x: -1, y: 0 })).toBe(true);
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
      const overLaminate = boundsOf(document, 'bottom-mask')!;
      // A trace with no mask opening rises from the laminate mask's surface: the fillet climbs from the laminate mask
      // to the knee, the mask over copper from the knee to the ridge, and no wall drops to the core face.
      expect(overLaminate.min[1]).toBeCloseTo(coreBottom - 0.035 - maskThicknessOverKnee, 6);
      expect(overCopper.max[1]).toBeCloseTo(coreBottom - 0.035 - maskThicknessOverKnee, 6);
      expect(overCopper.min[1]).toBeCloseTo(coreBottom - 0.045, 6);
    });
  });

  describe('mask seam at a copper outline', () => {
    const bottomTrace = [
      circuitJson[0]!,
      {
        type: 'pcb_trace',
        route: [
          { route_type: 'wire', x: -5, y: 0, width: 0.3, layer: 'bottom' },
          { route_type: 'wire', x: 3, y: 2, width: 0.3, layer: 'bottom' },
        ],
      },
    ];
    /** Vertical triangles of a layer: walls. */
    const wallsOf = (document: Document, name: string): number => {
      const corners = trianglesOf(document, name);
      let walls = 0;
      for (let index = 0; index + 8 < corners.length; index += 9) {
        const [ax, ay, az, bx, by, bz, cx, cy, cz] = corners.subarray(index, index + 9) as unknown as number[];
        const [ux, uy, uz, vx, vy, vz] = [bx! - ax!, by! - ay!, bz! - az!, cx! - ax!, cy! - ay!, cz! - az!];
        const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
        if (Math.abs(ny) < 0.2 * Math.hypot(nx, ny, nz)) {
          walls++;
        }
      }
      return walls;
    };

    it('should join the mask over copper to the mask over laminate with no hidden wall between them', async () => {
      const document = new Document();
      await buildPresentationBoard(document, bottomTrace);

      // A hidden wall at the seam stands right behind the visible mask, where the viewer's slope-scaled depth bias
      // lets it show through as a jagged line along the trace.
      expect(wallsOf(document, 'bottom-mask-copper')).toBe(0);
      // The laminate mask keeps its wall at the board's outline only: four sides, two triangles each.
      expect(wallsOf(document, 'bottom-mask')).toBe(8);
    });

    it('should share every outline position of the mask over copper with the mask over laminate, so no crack opens', async () => {
      const document = new Document();
      await buildPresentationBoard(document, bottomTrace);

      const key = ({ x, y, h }: { x: number; y: number; h: number }): string => `${x},${y},${h}`;
      const laminate = new Set(verticesOf(document, 'bottom-mask').map((vertex) => key(vertex)));
      // The two meet on the copper's outline, at the knee.
      const knee = boundsOf(document, 'core')!.min[1]! - 0.035 - maskThicknessOverKnee;
      const outline = verticesOf(document, 'bottom-mask-copper').filter(({ h }) => Math.abs(h - knee) < 1e-6);
      expect(outline.length).toBeGreaterThan(16);
      expect(outline.every((vertex) => laminate.has(key(vertex)))).toBe(true);
    });

    it('should draw the mask underside inside the mask, under the trace too, in the laminate mask material', async () => {
      const document = new Document();
      await buildPresentationBoard(document, bottomTrace);

      const coreBottom = boundsOf(document, 'core')!.min[1]!;
      const underside = boundsOf(document, 'bottom-mask-underside')!;
      // Behind a bevel face the viewer's depth bias pushes back, the mask shows rather than the bare laminate.
      expect(underside.min[1]).toBeCloseTo(coreBottom - 0.011, 6);
      expect(underside.max[1]).toBeCloseTo(coreBottom - 0.011, 6);
      expect(covers(document, 'bottom-mask-underside', { x: -1, y: 0.5 })).toBe(true);
      const primitive = document
        .getRoot()
        .listMeshes()
        .flatMap((mesh) => mesh.listPrimitives())
        .find((candidate) => candidate.getAttribute('POSITION')?.getName() === 'bottom-mask-underside-position');
      expect(primitive?.getMaterial()?.getName()).toBe('pcb-mask-bottom');
    });
  });

  describe('outer copper layers only', () => {
    it('should draw no ridge for a trace on an inner layer', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [
        circuitJson[0]!,
        {
          type: 'pcb_trace',
          route: [
            { route_type: 'wire', x: -5, y: 0, width: 0.3, layer: 'inner1' },
            { route_type: 'wire', x: 3, y: 0, width: 0.3, layer: 'inner1' },
          ],
        },
      ]);

      expect(layerNames(document)).not.toContain('top-mask-copper');
      expect(layerNames(document)).not.toContain('bottom-mask-copper');
    });

    it('should draw a route that dives through a via on its outer segment only', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [
        circuitJson[0]!,
        {
          type: 'pcb_trace',
          route: [
            { route_type: 'wire', x: -5, y: 0, width: 0.3, layer: 'top' },
            { route_type: 'wire', x: 0, y: 0, width: 0.3, layer: 'top' },
            { route_type: 'via', x: 0, y: 0, from_layer: 'top', to_layer: 'inner2' },
            { route_type: 'wire', x: 0, y: 0, width: 0.3, layer: 'inner2' },
            { route_type: 'wire', x: 5, y: 0, width: 0.3, layer: 'inner2' },
          ],
        },
      ]);

      expect(covers(document, 'top-mask-copper', { x: -2.5, y: 0 })).toBe(true);
      expect(covers(document, 'top-mask-copper', { x: 2.5, y: 0 })).toBe(false);
      expect(covers(document, 'top-mask', { x: 2.5, y: 0 })).toBe(true);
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

    it('should keep the opaque black mask its colour over laminate where it covers copper', async () => {
      const document = await withMask('black');
      const overLaminate = srgbOf(document, 'pcb-mask-top');
      const overCopper = srgbOf(document, 'pcb-mask-copper-top');

      // Carbon black absorbs what copper would return: a trace shows only by its relief.
      for (const channel of [0, 1, 2]) {
        expect(Math.abs(overCopper[channel]! - overLaminate[channel]!)).toBeLessThan(0.01);
      }
    });

    it('should hide copper under the titanium white mask without a pink tint', async () => {
      const document = await withMask('white');
      const overLaminate = srgbOf(document, 'pcb-mask-top');
      const overCopper = srgbOf(document, 'pcb-mask-copper-top');

      // A rutile-loaded white scatters light back before it reaches the copper: a trace shows only by its relief.
      const contrast = linearLuminance(overCopper) / linearLuminance(overLaminate);
      expect(contrast).toBeGreaterThan(0.95);
      expect(contrast).toBeLessThanOrEqual(1);
      expect(Math.max(...overCopper) - Math.min(...overCopper)).toBeLessThan(0.04);
    });

    it('should show copper under the translucent yellow mask, lighter and toward orange', async () => {
      const document = await withMask('yellow');
      const overLaminate = srgbOf(document, 'pcb-mask-top');
      const overCopper = srgbOf(document, 'pcb-mask-copper-top');

      expect(linearLuminance(overCopper) / linearLuminance(overLaminate)).toBeGreaterThan(1.3);
      expect(hueOf(overCopper)).toBeLessThan(hueOf(overLaminate) - 10);
    });

    it.each(['green', 'red', 'blue', 'purple', 'yellow', '#2a4a6a'])(
      'should show the dyed %s mask lighter over copper and darker over a tented drill',
      async (color) => {
        const document = await withMask(color);
        const overLaminate = srgbOf(document, 'pcb-mask-top');

        expect(linearLuminance(srgbOf(document, 'pcb-mask-copper-top'))).toBeGreaterThan(
          1.5 * linearLuminance(overLaminate),
        );
        expect(linearLuminance(srgbOf(document, 'pcb-mask-copper-bottom'))).toBeGreaterThan(
          1.5 * linearLuminance(srgbOf(document, 'pcb-mask-bottom')),
        );
        expect(linearLuminance(srgbOf(document, 'pcb-mask-hole-top'))).toBeLessThan(linearLuminance(overLaminate));
      },
    );

    it('should show green over copper at the contrast and toward the yellow of photographed boards', async () => {
      const document = await withMask('green');
      const overLaminate = srgbOf(document, 'pcb-mask-top');
      const overCopper = srgbOf(document, 'pcb-mask-copper-top');

      // Photographs of green boards: a trace is 2.1 to 2.7 times the mask's luminance, its hue 5° to 25° yellower.
      const contrast = linearLuminance(overCopper) / linearLuminance(overLaminate);
      expect(contrast).toBeGreaterThan(1.9);
      expect(contrast).toBeLessThan(2.7);
      const shift = hueOf(overLaminate) - hueOf(overCopper);
      expect(shift).toBeGreaterThan(5);
      expect(shift).toBeLessThan(30);
      // Warmer: copper light raises red against blue, and the mask's own green still dominates.
      expect(overCopper[0] - overCopper[2]).toBeGreaterThan(overLaminate[0] - overLaminate[2]);
      expect(hueOf(overCopper)).toBeGreaterThan(75);
      expect(hueOf(overCopper)).toBeLessThan(180);
      // The preset is the mask over laminate, (34, 82, 31).
      expect(overLaminate.map((value) => Math.round(value * 255))).toEqual([34, 82, 31]);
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

    it('should fillet from the laminate mask up to the knee at the outline and round over to the ridge top', async () => {
      const document = new Document();
      await buildPresentationBoard(document, circuitJson);

      // A cross-section of the 0.3 mm trace's straight run, at x = -1, in 0.5 µm steps out from its centre line.
      const profile = Array.from({ length: 500 }, (_, step) => {
        const y = step * 0.0005;
        return { y, h: maskHeightAt(document, { x: -1, y }) - coreTop };
      });
      const at = (y: number): number => profile.find((sample) => sample.y >= y - 1e-9)!.h;
      // Level on the copper's top to the round's inset, 10 µm in from the outline.
      expect(profile.filter(({ y }) => y <= 0.14).every(({ h }) => Math.abs(h - 0.045) < 5e-4)).toBe(true);
      // The knee, on the outline: copper plus the mask's thinnest cover.
      expect(at(0.15)).toBeCloseTo(0.035 + maskThicknessOverKnee, 4);
      // Halfway out the fillet, and level on the laminate from its width on.
      expect(at(0.17)).toBeCloseTo(0.02675, 3);
      expect(profile.filter(({ y }) => y >= 0.19).every(({ h }) => Math.abs(h - 0.022) < 5e-4)).toBe(true);
      // Falling all the way, steeper at the outline than at either end.
      expect(profile.every((sample, index) => index === 0 || sample.h <= profile[index - 1]!.h + 1e-7)).toBe(true);
      expect(at(0.15) - at(0.16)).toBeGreaterThan(at(0.18) - at(0.19));
      expect(at(0.15) - at(0.16)).toBeGreaterThan(at(0.13) - at(0.14));
      // Nothing stands above the ridge.
      expect(Math.max(...ridgeVertices(document).map(({ h }) => h))).toBeLessThanOrEqual(0.045 + 1e-6);
    });

    it('should keep a flat top on a trace too thin for the full bevel', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, zigzag(0.08)]);

      const top = ridgeVertices(document).filter(({ h }) => Math.abs(h - 0.045) < 1e-6);
      expect(top.length).toBeGreaterThan(0);
    });

    it('should close the bevel down to the core face at the pad opening and meet the laminate mask elsewhere', async () => {
      const document = new Document();
      await buildPresentationBoard(document, circuitJson);

      expect(boundsOf(document, 'top-mask-copper')!.min[1]).toBeCloseTo(coreTop, 6);
      // Every vertex of the mask over copper on the outline, at the knee, is a vertex of the fillet too.
      const key = ({ x, y }: { x: number; y: number }): string => `${x},${y}`;
      const fillet = new Set(
        verticesOf(document, 'top-mask')
          .filter(({ h }) => Math.abs(h - coreTop - 0.035 - maskThicknessOverKnee) < 1e-6)
          .map((vertex) => key(vertex)),
      );
      const outline = ridgeVertices(document).filter(({ h }) => Math.abs(h - 0.035 - maskThicknessOverKnee) < 1e-6);
      expect(outline.length).toBeGreaterThanOrEqual(4);
      expect(outline.every((vertex) => fillet.has(key(vertex)))).toBe(true);
    });

    it('should keep the ridge at full height up to the pad opening instead of bevelling down to it', async () => {
      const document = new Document();
      await buildPresentationBoard(document, circuitJson);

      // The 0.3 mm trace leaves the pad's opening (x = -4.2) along y = 0: just past the cut the mask is at the ridge
      // top, above the exposed finish, as a developed mask ends in a wall square to the trace.
      for (const x of [-4.1975, -4.19, -4.17]) {
        expect(surfaceHeightAt(document, 'top-mask-copper', { x, y: 0 }) - coreTop).toBeCloseTo(0.045, 4);
      }
    });

    it('should cover the copper outline above the exposed finish where a trace leaves a pad opening', async () => {
      const document = new Document();
      await buildPresentationBoard(document, circuitJson);

      // The pad's opening ends at x = -4.2 across the 0.3 mm trace. Just outside it the mask, on the trace's top, its
      // round and its knee, stands above the finish just inside it, so no part of the stub shows beside the mask.
      for (const y of [0.149, 0.14, 0.12]) {
        const mask = maskHeightAt(document, { x: -4.19, y });
        const finish = surfaceHeightAt(document, 'top-finish', { x: -4.21, y });
        expect(mask - finish, `y = ${y}`).toBeGreaterThan(0.001);
      }
      // Because the knee's cover is thicker than the finish.
      const finishThickness = boundsOf(document, 'top-finish')!.max[1]! - coreTop - 0.035;
      expect(maskThicknessOverKnee).toBeGreaterThan(finishThickness);
    });

    it('should change the mask tone on the copper outline, not at the fillet foot', async () => {
      const document = new Document();
      await buildPresentationBoard(document, circuitJson);

      expect(covers(document, 'top-mask-copper', { x: -1, y: 0.149 })).toBe(true);
      expect(covers(document, 'top-mask-copper', { x: -1, y: 0.151 })).toBe(false);
      expect(covers(document, 'top-mask', { x: -1, y: 0.151 })).toBe(true);
    });

    it('should shade the mask over copper and its fillet as one surface across the outline', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, zigzag(0.3)]);

      const normalsBy = (name: string): Map<string, string> => {
        const positions = layerPositions(document, name)!.getArray()!;
        const normals = document
          .getRoot()
          .listAccessors()
          .find((accessor) => accessor.getName() === `${name}-normal`)!
          .getArray()!;
        const byPosition = new Map<string, string>();
        for (let vertex = 0; vertex < positions.length / 3; vertex++) {
          const [x, h, y] = positions.subarray(vertex * 3, vertex * 3 + 3);
          // The seam's surface vertices, at the knee; walls stand on the openings only.
          if (
            Math.abs(h! - coreTop - 0.035 - maskThicknessOverKnee) < 1e-6 &&
            Math.abs(normals[vertex * 3 + 1]!) > 0.1
          ) {
            byPosition.set(`${x},${y}`, [...normals.subarray(vertex * 3, vertex * 3 + 3)].join(','));
          }
        }
        return byPosition;
      };
      const copper = normalsBy('top-mask-copper');
      const fillet = normalsBy('top-mask');
      const shared = [...copper.keys()].filter((key) => fillet.has(key));
      expect(shared.length).toBeGreaterThan(16);
      expect(shared.every((key) => copper.get(key) === fillet.get(key))).toBe(true);
    });

    it('should keep the whole mask of a zigzag trace within its triangle budget', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, zigzag(0.15)]);
      const triangles = (name: string): number => trianglesOf(document, name).length / 9;

      // Measured at 2,338 (the fillet, the round over the knee and the level mask, around trace ends of 64 sides);
      // pinned with about 15% headroom. It was 1,215 with 32-sided ends, which showed facets under a macro view.
      expect(triangles('top-mask') + triangles('top-mask-copper')).toBeLessThanOrEqual(2700);
    });

    it.each([0.15, 0.3])(
      'should grow the triangle count of a %d mm trace by no more than 3x over the flat mask-over-copper slab',
      async (width) => {
        const m = await getManifoldModule();
        const document = new Document();
        const trace = zigzag(width);
        await buildPresentationBoard(document, [circuitJson[0]!, trace]);
        // The flat slab: the same capsules, with the board's own round ends, unioned and extruded.
        const circleAt = (x: number, y: number) => {
          const circle = m.CrossSection.circle(width / 2, circleSegmentsFor(width / 2, presentationArcResolution));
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

  describe('rounded pad finish', () => {
    const coreTop = 0.8;
    const top = 0.035 + 0.004;

    it('should round the finish over a pad edge and keep it level inside', async () => {
      const document = new Document();
      await buildPresentationBoard(document, circuitJson);

      // The pad's top edge is y = 0.5: level 10 µm inside it, 8 µm lower on it.
      expect(surfaceHeightAt(document, 'top-finish', { x: -5, y: 0.49 }) - coreTop).toBeCloseTo(top, 5);
      expect(surfaceHeightAt(document, 'top-finish', { x: -5, y: 0.49995 }) - coreTop).toBeCloseTo(top - 0.008, 3);
      expect(boundsOf(document, 'top-finish')!.min[1]).toBeCloseTo(coreTop, 6);
    });

    it('should keep the stub square where the opening cuts across the trace', async () => {
      const document = new Document();
      await buildPresentationBoard(document, circuitJson);

      // The pad's opening ends at x = -4.2 across the 0.3 mm trace: level at the finish's top right up to the cut.
      for (const x of [-4.21, -4.2005]) {
        expect(surfaceHeightAt(document, 'top-finish', { x, y: 0 }) - coreTop).toBeCloseTo(top, 5);
      }
    });

    it('should keep a pad the mask defines on a pour level up to its opening', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [
        circuitJson[0]!,
        { type: 'pcb_copper_pour', shape: 'rect', layer: 'top', center: { x: 5, y: 0 }, width: 10, height: 10 },
        { type: 'pcb_smtpad', shape: 'rect', layer: 'top', x: 5, y: 0, width: 1, height: 1 },
      ]);

      // The opening, 50 µm past the pad, cuts the pour: no copper edge there, so no rounding.
      for (const y of [0, 0.5, 0.549]) {
        expect(surfaceHeightAt(document, 'top-finish', { x: 5, y }) - coreTop, `y = ${y}`).toBeCloseTo(top, 5);
      }
    });
  });

  describe('wall shading', () => {
    /** The distinct wall normals at each wall vertex position of a layer. */
    const wallNormals = (document: Document, name: string): Map<string, Set<string>> => {
      const positions = layerPositions(document, name)!.getArray()!;
      const normals = document
        .getRoot()
        .listAccessors()
        .find((accessor) => accessor.getName() === `${name}-normal`)!
        .getArray()!;
      const byPosition = new Map<string, Set<string>>();
      for (let vertex = 0; vertex < positions.length / 3; vertex++) {
        if (Math.abs(normals[vertex * 3 + 1]!) > 1e-6) {
          continue;
        }
        const key = [...positions.subarray(vertex * 3, vertex * 3 + 3)].map((value) => value.toFixed(5)).join(',');
        const normal = [...normals.subarray(vertex * 3, vertex * 3 + 3)].map((value) => value.toFixed(4)).join(',');
        byPosition.set(key, (byPosition.get(key) ?? new Set()).add(normal));
      }
      return byPosition;
    };

    it('should shade a round pad’s wall as one curved surface and keep a rectangular pad’s corners crisp', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [
        circuitJson[0]!,
        { type: 'pcb_smtpad', shape: 'circle', layer: 'top', x: -3, y: 0, radius: 0.4 },
        { type: 'pcb_smtpad', shape: 'rect', layer: 'top', x: 3, y: 0, width: 1, height: 1 },
      ]);

      const walls = [...wallNormals(document, 'top-finish').entries()];
      const round = walls.filter(([key]) => Number(key.split(',')[0]) > 0);
      const square = walls.filter(([key]) => Number(key.split(',')[0]) < 0);
      expect(round.length).toBeGreaterThan(32);
      expect(round.every(([, normals]) => normals.size === 1)).toBe(true);
      // Each of the square pad's four corners carries both of its sides' normals.
      expect(square.filter(([, normals]) => normals.size === 2).length).toBeGreaterThanOrEqual(4 * 2);
    });
  });

  describe('via tenting', () => {
    const via = {
      type: 'pcb_via',
      x: 0,
      y: 0,
      hole_diameter: 0.3,
      outer_diameter: 0.6,
      layers: ['top', 'bottom'],
    };
    const ring = { x: 0.25, y: 0 };
    const centre = { x: 0, y: 0 };

    it('should tent a via by default: the mask covers its pad and sinks into its open drill on both sides', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, via]);

      expect(layerNames(document)).not.toContain('top-finish');
      expect(layerNames(document)).not.toContain('bottom-finish');
      for (const side of ['top', 'bottom']) {
        expect(covers(document, `${side}-mask-copper`, ring), side).toBe(true);
        expect(covers(document, `${side}-mask-tent`, centre), side).toBe(true);
        expect(covers(document, `${side}-mask-copper`, centre), side).toBe(false);
        expect(covers(document, `${side}-mask`, ring), side).toBe(false);
        // The mask's underside stops at the drill, where the dimple sinks below the core face.
        expect(covers(document, `${side}-mask-underside`, ring), side).toBe(true);
        expect(covers(document, `${side}-mask-underside`, centre), side).toBe(false);
      }
      // A dimple: the mask over the drill's middle lies 50 µm below the mask over the ring, as unplugged mask cures.
      const ringTop = surfaceHeightAt(document, 'top-mask-copper', ring);
      const tent = boundsOf(document, 'top-mask-tent')!;
      expect(tent.max[1]).toBeCloseTo(ringTop, 6);
      expect(surfaceHeightAt(document, 'top-mask-tent', centre)).toBeCloseTo(ringTop - 0.05, 6);
      // The barrel's plating stays under the mask that covers its ring.
      expect(boundsOf(document, 'barrels')!.max[1]).toBeLessThan(ringTop);
      // Nothing is behind the mask over the hole, so it is the darkest mask on the board.
      expect(materialNamed(document, 'pcb-mask-hole-top')).toBeDefined();
      expect(linearLuminance(srgbOf(document, 'pcb-mask-hole-top'))).toBeLessThan(
        linearLuminance(srgbOf(document, 'pcb-mask-top')),
      );
    });

    it('should level the dimple at its floor and where it leaves the rim', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, via]);

      const positions = layerPositions(document, 'top-mask-tent')!.getArray()!;
      const normals = document
        .getRoot()
        .listAccessors()
        .find((accessor) => accessor.getName() === 'top-mask-tent-normal')!
        .getArray()!;
      const indices = document
        .getRoot()
        .listAccessors()
        .find((accessor) => accessor.getName() === 'top-mask-tent-index')!
        .getArray()!;
      const floor = boundsOf(document, 'top-mask-tent')!.min[1]!;
      let count = 0;
      for (let corner = 0; corner + 2 < indices.length; corner += 3) {
        const triangle = [0, 1, 2].map((offset) => indices[corner + offset]!);
        if (triangle.every((vertex) => Math.abs(positions[vertex * 3 + 1]! - floor) < 1e-6)) {
          // The floor's normals point straight out: no star of facets across it.
          expect(triangle.map((vertex) => normals[vertex * 3 + 1])).toEqual([1, 1, 1]);
          count++;
        }
      }
      expect(count).toBeGreaterThan(0);
      // Level where it leaves the rim: 5 µm in, it has sunk by under 3 µm (a 45° parabola had sunk by 4 µm).
      const ringTop = surfaceHeightAt(document, 'top-mask-copper', ring);
      expect(ringTop - surfaceHeightAt(document, 'top-mask-tent', { x: 0.145, y: 0 })).toBeLessThan(0.003);
    });

    it('should shade the dimple as the true profile does, the same all the way round', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, via]);

      const positions = layerPositions(document, 'top-mask-tent')!.getArray()!;
      const normals = document
        .getRoot()
        .listAccessors()
        .find((accessor) => accessor.getName() === 'top-mask-tent-normal')!
        .getArray()!;
      // The ring halfway down the shoulder, 50 µm inside the 0.15 mm drill's rim: its slope is steepest there.
      const tilts: number[] = [];
      for (let vertex = 0; vertex < positions.length / 3; vertex++) {
        if (Math.abs(Math.hypot(positions[vertex * 3]!, positions[vertex * 3 + 2]!) - 0.1) < 1e-4) {
          tilts.push(normals[vertex * 3 + 1]!);
        }
      }
      expect(tilts.length).toBeGreaterThanOrEqual(64);
      // Area-weighted normals of the concentric rings' arbitrary diagonals streaked the highlight.
      expect(Math.max(...tilts) - Math.min(...tilts)).toBeLessThan(1e-5);
      // Smoothstep: 1.5 times the shoulder's mean slope, 0.75 here.
      expect(tilts[0]).toBeCloseTo(1 / Math.hypot(1, 0.75), 4);
    });

    it('should expose a via that asks for it, on that side only', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, { ...via, tented_on_top: false }]);

      expect(covers(document, 'top-finish', ring)).toBe(true);
      expect(covers(document, 'top-mask-copper', ring)).toBe(false);
      expect(layerNames(document)).not.toContain('top-mask-tent');
      expect(covers(document, 'bottom-mask-tent', centre)).toBe(true);
      expect(layerNames(document)).not.toContain('bottom-finish');
    });

    it('should draw a via pad only on the outer layers the via reaches', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, { ...via, layers: ['top', 'inner1'] }]);

      expect(covers(document, 'top-mask-copper', ring)).toBe(true);
      expect(layerNames(document)).not.toContain('bottom-mask-copper');
    });

    it.each([
      {
        name: 'the deprecated is_tented',
        elements: [circuitJson[0]!, { ...via, is_tented: false }],
      },
      {
        name: "the board's via default",
        elements: [
          {
            ...circuitJson[0]!,
            default_via_tented_on_top: false,
            default_via_tented_on_bottom: false,
          },
          via,
        ],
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

  describe('circular arcs', () => {
    const built = (async () => {
      const document = new Document();
      await buildPresentationBoard(document, arcBoard);
      return document;
    })();

    it('should draw a clockwise B-rep pour with its bulged ends and hole as arcs, to the tolerance', async () => {
      const document = await built;
      // A 14 x 10 mm stadium with 5 mm half-circle ends, less a 3 mm round hole cut by two half circles.
      const exact = 14 * 10 + Math.PI * 25 - Math.PI * 1.5 ** 2;
      const area = planArea(document, 'bottom-mask-copper', -1);
      // Traced through points on the arcs: the outer ring a little small, the hole a little small.
      expect(Math.abs(area - exact)).toBeLessThan(arcTolerance * 2 * Math.PI * (5 + 1.5));
      // Read as chords, the outline would be the 140 mm² rectangle and the hole a sliver.
      expect(area).toBeGreaterThan(200);
      expect(covers(document, 'bottom-mask-copper', { x: 11.9, y: -6 })).toBe(true);
      expect(covers(document, 'bottom-mask-copper', { x: 0, y: -6 })).toBe(false);
      expect(covers(document, 'bottom-mask-copper', { x: 0, y: -7.4 })).toBe(false);
    });

    it('should draw a pour’s quarter-circle corner as an arc', async () => {
      const document = await built;
      const exact = 10 * 10 - 25 + (Math.PI * 25) / 4;
      const area = planArea(document, 'top-mask-copper', 1);
      expect(Math.abs(area - exact)).toBeLessThan(arcTolerance * ((Math.PI * 5) / 2));
      // On the arc's inside, not past it.
      expect(covers(document, 'top-mask-copper', { x: 15.4, y: 9.4 })).toBe(true);
      expect(covers(document, 'top-mask-copper', { x: 15.7, y: 9.7 })).toBe(false);
    });

    it('should cut circular and rounded-rectangle cutouts from the board', async () => {
      const document = await built;
      for (const name of ['top-mask-underside', 'bottom-mask-underside']) {
        expect(covers(document, name, { x: -14, y: 8 })).toBe(false);
        expect(covers(document, name, { x: -4, y: 8 })).toBe(false);
        expect(covers(document, name, { x: -14, y: 11.5 })).toBe(true);
      }
      // The bottom has no openings but the mounting hole's: the board's rounded outline less the cutouts and hole.
      const board = 40 * 30 - (4 - Math.PI) * 16;
      const cutouts = Math.PI * 9 + 6 * 4 - (4 - Math.PI) * 1.5 ** 2 + Math.PI * (3.2 + 0.1) ** 2;
      const area = planArea(document, 'bottom-mask-underside', -1);
      expect(Math.abs(area - (board - cutouts))).toBeLessThan(0.2);
    });

    it('should cut a large hole to the tolerance, not as a 32-gon', async () => {
      const document = await built;
      // The 6.4 mm mounting hole's 3.3 mm mask opening: 7 µm inside the circle, midway between a 32-gon's corners,
      // lies outside a 32-gon (its chords stand 16 µm in) but inside the traced circle.
      const [angle, radius] = [Math.PI / 32, 3.3 - 0.007];
      const point = { x: 15 + radius * Math.cos(angle), y: -9 + radius * Math.sin(angle) };
      expect(covers(document, 'bottom-mask-underside', point)).toBe(false);
    });

    it('should draw an open via’s ring and its mask opening with at least 64 sides', async () => {
      const document = new Document();
      await buildPresentationBoard(document, [circuitJson[0]!, { ...viaAt(0, 0), tented_on_top: false }]);

      const angles = (name: string, radius: number): number =>
        new Set(
          verticesOf(document, name)
            .filter(({ x, y }) => Math.abs(Math.hypot(x, y) - radius) < 1e-4)
            .map(({ x, y }) => Math.round(((Math.atan2(y, x) * 180) / Math.PI) * 100)),
        ).size;
      expect(angles('top-finish', 0.3)).toBeGreaterThanOrEqual(64);
      expect(angles('top-mask', 0.35)).toBeGreaterThanOrEqual(64);
    });

    it('should print a B-rep silkscreen graphic, a filled circle, a pill and an oval', async () => {
      const document = await built;
      // The graphic's ring (radii 4 and 2.5 about (5, -9)), between its bulged rings.
      expect(covers(document, 'top-silkscreen', { x: 5, y: -5.8 })).toBe(true);
      expect(covers(document, 'top-silkscreen', { x: 5, y: -9 })).toBe(false);
      expect(covers(document, 'top-silkscreen', { x: -14, y: -11 })).toBe(true);
      // The pill's and oval's 0.1 mm outlines at their right ends.
      expect(covers(document, 'top-silkscreen', { x: -1, y: -4 })).toBe(true);
      expect(covers(document, 'top-silkscreen', { x: -1, y: -9 })).toBe(true);
      expect(covers(document, 'top-silkscreen', { x: -4, y: -9 })).toBe(false);
    });
  });
});
