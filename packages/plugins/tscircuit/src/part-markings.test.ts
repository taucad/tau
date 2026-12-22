// @vitest-environment node
/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
/**
 * Part markings and package bodies measured from the board GLB of circuits core renders: the ink lies on each
 * model's own top face, inside it, reads from its own side, and the QFN body is black epoxy (audit W2, W4).
 */
import { Document } from '@gltf-transform/core';
import type { Material, Node } from '@gltf-transform/core';
import { createNodeIo, linearToSrgb } from '@taucad/geometry-core';
import { resolveRuntimePluginDefinition } from '@taucad/runtime/plugin';
import { createMockKernelRuntime } from '@taucad/runtime-testing';
import { getManifoldModule } from '@tscircuit/manifold-2d';
import { beforeAll, describe, expect, it } from 'vitest';

import { boardMeshOfNode } from '#engine/alignment.js';
import {
  hasGlyphs,
  inkThickness,
  minCapHeight,
  partNumberPrefixes,
  resistorCode,
  textSettings,
  topFaceOf,
} from '#engine/markings.js';
import { tscircuitKernel } from '#tscircuit.kernel.js';

type Element = { readonly type: string } & Record<string, unknown>;
type Part = { readonly element: string; readonly name: string } & Record<string, unknown>;
type Vec2 = readonly [number, number];

const renderCircuit = async (
  parts: readonly Part[],
  prints: ReadonlyArray<{ readonly element: string } & Record<string, unknown>> = [],
): Promise<Element[]> => {
  const [{ RootCircuit }, { React }] = await Promise.all([import('#engine/core.js'), import('#engine/react.js')]);
  const circuit = new RootCircuit();
  circuit.add(
    React.createElement(
      'board',
      { width: '60mm', height: '40mm', routingDisabled: true },
      ...parts.map(({ element, ...props }, index) =>
        React.createElement(element, {
          key: props.name,
          pcbX: -24 + (index % 5) * 12,
          pcbY: -12 + Math.floor(index / 5) * 12,
          ...props,
        }),
      ),
      ...prints.map(({ element, ...props }, index) =>
        React.createElement(element, { key: `print-${index}`, ...props }),
      ),
    ),
  );
  await circuit.renderUntilSettled();
  return circuit.getCircuitJson() as Element[];
};

const parts: readonly Part[] = [
  { element: 'chip', name: 'U1', footprint: 'qfn24_w4_h4_p0.5mm', manufacturerPartNumber: 'MPU-6050' },
  { element: 'chip', name: 'U2', footprint: 'qfn24_w4_h4_p0.5mm', manufacturerPartNumber: 'MPU-6050', pcbRotation: 30 },
  {
    element: 'chip',
    name: 'U3',
    footprint: 'qfn24_w4_h4_p0.5mm',
    manufacturerPartNumber: 'MPU-6050',
    layer: 'bottom',
    pcbRotation: 90,
  },
  { element: 'chip', name: 'U4', footprint: 'soic8', manufacturerPartNumber: 'NE555DR', pcbRotation: 90 },
  { element: 'chip', name: 'U5', footprint: 'sot23_5', manufacturerPartNumber: 'MCP73831T-2ACI/OT' },
  { element: 'chip', name: 'U6', footprint: '0402', manufacturerPartNumber: 'TPD1E10B06' },
  { element: 'resistor', name: 'R1', footprint: '0402', resistance: '1k', manufacturerPartNumber: 'RC0402' },
  {
    element: 'chip',
    name: 'U7',
    footprint: 'soic8',
    manufacturerPartNumber: 'NE555DR',
    layer: 'bottom',
    pcbRotation: 45,
  },
  // Small packages whose part numbers are shrunk to fit or shortened at a natural boundary.
  { element: 'chip', name: 'U8', footprint: 'sot23_6', manufacturerPartNumber: 'USBLC6-2SC6' },
  { element: 'chip', name: 'U9', footprint: 'sot23_5', manufacturerPartNumber: 'AP2112K-3.3TRG1' },
  { element: 'chip', name: 'Q1', footprint: 'sot23', manufacturerPartNumber: 'AO3401A' },
  { element: 'diode', name: 'D1', footprint: 'sod123', manufacturerPartNumber: 'B5819W' },
  { element: 'diode', name: 'D2', footprint: 'sod323', manufacturerPartNumber: 'B5819WS' },
  // A connector drawn as a <chip>: its model's KiCad library says it has no marking face, even as a flat placeholder.
  {
    element: 'chip',
    name: 'J1',
    footprint: 'soic8',
    manufacturerPartNumber: 'USB4105-GF-A',
    cadModel: { stepUrl: 'https://kicad-mod-cache.tscircuit.com/Connector_USB/USB_C_Receptacle.step' },
  },
  // Chip resistors carry a value code on their film, 0603 and larger; an axial one carries colour bands instead.
  { element: 'resistor', name: 'R2', footprint: '0603', resistance: '10k', pcbRotation: 90 },
  { element: 'resistor', name: 'R3', footprint: '0805', resistance: '10.2k', layer: 'bottom' },
  { element: 'resistor', name: 'R4', footprint: 'axial_p7.62mm', resistance: '10k' },
];
const codes: Readonly<Record<string, string>> = { R2: '103', R3: '1022' };

const definitionOf = async () => resolveRuntimePluginDefinition('kernel', tscircuitKernel({ parts: 'local' }));

let circuitJson: Element[];
let definition: Awaited<ReturnType<typeof definitionOf>>;

const renderBoard = async (options: { markings?: boolean }, circuit = circuitJson) => {
  const runtime = createMockKernelRuntime();
  const context = await definition.initialize({ parts: 'local' }, runtime);
  const handle = { circuitJson: circuit, sheets: new Map() };
  const rendered = await definition.render!({ view: 'board', handle, options }, runtime, context);
  const io = await createNodeIo();
  return io.readBinary(rendered.content as Uint8Array<ArrayBuffer>);
};

/** A node's vertices in the board frame (mm, z up from the board's mid-plane) from a metre-scaled board GLB. */
const boardPoints = (node: Node): Array<[number, number, number]> => {
  const { positions } = boardMeshOfNode(node, 1000);
  return Array.from({ length: positions.length / 3 }, (_, index) => [
    positions[index * 3]!,
    positions[index * 3 + 1]!,
    positions[index * 3 + 2]!,
  ]);
};

const hull = (points: readonly Vec2[]): Vec2[] => {
  const sorted = points.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: readonly Vec2[]) => {
    const out: Vec2[] = [];
    for (const point of list) {
      while (out.length >= 2 && turn(out.at(-2)!, out.at(-1)!, point) <= 1e-12) {
        out.pop();
      }
      out.push(point);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half(sorted.toReversed())];
};

/** Signed distance inside a counter-clockwise convex polygon: positive inside, the distance to the nearest edge. */
const insideDistance = (polygon: readonly Vec2[], [x, y]: Vec2): number => {
  let distance = Infinity;
  for (const [index, a] of polygon.entries()) {
    const b = polygon[(index + 1) % polygon.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    distance = Math.min(distance, ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / length);
  }
  return distance;
};

/** A body's top vertices (board frame, within 0.01 mm of its highest) grouped by their primitive's colour. */
const topByMaterial = (node: Node, up: 1 | -1 = 1): Map<string, Vec2[]> => {
  const all: Array<{ material: string; point: [number, number, number] }> = [];
  const visit = (current: Node): void => {
    const m = current.getWorldMatrix();
    for (const primitive of current.getMesh()?.listPrimitives() ?? []) {
      const array = primitive.getAttribute('POSITION')!.getArray()!;
      const material = JSON.stringify(primitive.getMaterial()?.getBaseColorFactor() ?? []);
      for (let index = 0; index + 2 < array.length; index += 3) {
        const [x, y, z] = [array[index]!, array[index + 1]!, array[index + 2]!];
        const sceneX = m[0] * x + m[4] * y + m[8] * z + m[12];
        const sceneY = m[1] * x + m[5] * y + m[9] * z + m[13];
        const sceneZ = m[2] * x + m[6] * y + m[10] * z + m[14];
        all.push({ material, point: [-sceneX * 1000, sceneZ * 1000, sceneY * 1000] });
      }
    }
    for (const child of current.listChildren()) {
      visit(child);
    }
  };
  visit(node);
  const top = Math.max(...all.map(({ point }) => point[2] * up));
  const groups = new Map<string, Vec2[]>();
  for (const { material, point } of all.filter((entry) => entry.point[2] * up >= top - 0.01)) {
    groups.set(material, [...(groups.get(material) ?? []), [point[0], point[1]]]);
  }
  return groups;
};

type MarkingExtras = {
  part: string;
  text?: string[];
  capHeight?: number;
  reading?: Vec2;
  upward?: Vec2;
  pin1?: Vec2;
};

const markingOf = (node: Node): MarkingExtras =>
  (node.getExtras() as { tscircuit: { marking: MarkingExtras } }).tscircuit.marking;

describe('part markings', () => {
  beforeAll(async () => {
    circuitJson = await renderCircuit(parts);
    definition = await definitionOf();
  }, 60_000);

  it('lies on each marked model top face, inside it less a margin, for top, turned and bottom parts', async () => {
    const document = await renderBoard({});
    const nodes = document.getRoot().listNodes();
    const markings = new Map(
      nodes.filter((node) => node.getName().endsWith(' marking')).map((node) => [markingOf(node).part, node]),
    );
    const layers = new Map(
      circuitJson
        .filter((element) => element.type === 'source_component')
        .map((source) => {
          const pcb = circuitJson.find(
            (element) =>
              element.type === 'pcb_component' && element['source_component_id'] === source['source_component_id'],
          );
          return [source['name'] as string, pcb?.['layer'] === 'bottom' ? -1 : 1] as const;
        }),
    );

    // Text on every QFN, SOIC, SOT-23 and SOD-123 package. Nothing where no text of three characters fits at the least
    // cap height: a chip on an 0402 face, and the SOD-323 beside its cathode band.
    for (const part of ['U1', 'U2', 'U3', 'U4', 'U5', 'U7', 'U8', 'U9', 'Q1', 'D1']) {
      expect(markingOf(markings.get(part)!).text, part).toBeDefined();
    }
    expect(markings.has('U6')).toBe(false);
    expect(markings.has('D2')).toBe(false);
    expect(markings.has('R1')).toBe(false);
    expect(markings.has('R4')).toBe(false);
    expect(markings.has('J1')).toBe(false);
    expect(nodes.some((node) => node.getName() === 'J1' && node.getMesh())).toBe(true);

    for (const [part, marking] of markings) {
      if (codes[part]) {
        continue; // Its face is the film alone: see the value code test.
      }
      const up = layers.get(part)!;
      const body = nodes.find((node) => node.getName() === part && node.getMesh())!;
      const bodyPoints = boardPoints(body);
      const top = Math.max(...bodyPoints.map((point) => point[2] * up));
      const face = hull(bodyPoints.filter((point) => point[2] * up >= top - 0.01).map(([x, y]): Vec2 => [x, y]));
      for (const [x, y, z] of boardPoints(marking)) {
        // On the face: from its height to the ink's thickness above it, never below it.
        expect(z * up - top, part).toBeGreaterThanOrEqual(-1e-4);
        expect(z * up - top, part).toBeLessThanOrEqual(0.01);
        // Inside the face, at least 0.1 mm from its edge.
        expect(insideDistance(face, [x, y]), part).toBeGreaterThanOrEqual(0.1);
      }
    }
  }, 120_000);

  it('draws each marking as one slab of ink, with no surface or wall inside it to fight for depth', async () => {
    const document = await renderBoard({});
    const m = await getManifoldModule();
    const markings = document
      .getRoot()
      .listNodes()
      .filter((node) => node.getName().endsWith(' marking'));
    expect(markings.length).toBeGreaterThan(0);
    for (const node of markings) {
      const { part } = markingOf(node);
      const points = boardPoints(node);
      const [ink] = node.getMesh()!.listPrimitives();
      const indices = [...ink!.getIndices()!.getArray()!];
      const up = part === 'U3' || part === 'U7' || part === 'R3' ? -1 : 1;
      const surface = Math.max(...points.map((point) => point[2] * up));
      const isSurface = (index: number) => points[index]![2] * up > surface - inkThickness / 2;
      // Corners at one place are one corner, to a tenth of a micron.
      const place = (index: number) => points[index]!.map((value) => Math.round(value * 1e4)).join(',');
      const edges = new Map<string, number>();
      const faces: Array<Array<[number, number]>> = [];
      for (let start = 0; start < indices.length; start += 3) {
        const corners = indices.slice(start, start + 3);
        if (corners.every((index) => isSurface(index))) {
          const face = corners.map((index): [number, number] => [points[index]![0], points[index]![1]]);
          faces.push(up > 0 ? face : face.toReversed());
        }
        for (const [step, a] of corners.entries()) {
          const b = corners[(step + 1) % 3]!;
          if (isSurface(a) && isSurface(b)) {
            const key = [place(a), place(b)].toSorted().join(' ');
            edges.set(key, (edges.get(key) ?? 0) + 1);
          }
        }
      }
      // The surface covers nothing twice: its triangles' areas add up to the area they cover.
      const areaOf = ([a, b, c]: Array<[number, number]>) =>
        ((b![0] - a![0]) * (c![1] - a![1]) - (b![1] - a![1]) * (c![0] - a![0])) / 2;
      const covered = new m.CrossSection(faces, 'Positive');
      const area = faces.reduce((sum, face) => sum + areaOf(face), 0);
      expect(area / covered.area(), part).toBeCloseTo(1, 3);
      covered.delete();
      // Each edge in the surface joins two triangles, so a wall stands only where the surface ends.
      expect(
        [...edges.values()].filter((count) => count !== 2),
        part,
      ).toEqual([]);
    }
  }, 120_000);

  it('lays no flat face of a board over another at the same height, whatever is printed on it or its parts', async () => {
    const bottom = { layer: 'bottom' };
    const circuit = await renderCircuit(
      [
        { element: 'chip', name: 'U1', footprint: 'soic8', manufacturerPartNumber: 'NE555DR', ...bottom },
        { element: 'chip', name: 'U2', footprint: 'tssop16', manufacturerPartNumber: 'SN74LVC8G' },
        { element: 'chip', name: 'U3', footprint: 'sot23_5', manufacturerPartNumber: 'AP2112K-3.3TRG1' },
        { element: 'diode', name: 'D1', footprint: 'sod123', manufacturerPartNumber: 'B5819W' },
        { element: 'resistor', name: 'R1', footprint: '1206', resistance: '4.7' },
        { element: 'resistor', name: 'R2', footprint: 'axial_p7.62mm', resistance: '10k' },
        { element: 'led', name: 'LED1', footprint: '0805', color: 'green' },
        { element: 'capacitor', name: 'C1', footprint: '0805', capacitance: '1uF' },
      ],
      [
        { element: 'silkscreentext', text: 'TAU 8693 @SG', fontSize: '2mm', pcbY: 16 },
        { element: 'silkscreentext', text: 'TAU 8693 @SG', fontSize: '2mm', pcbY: 16, ...bottom },
        { element: 'silkscreencircle', radius: '2mm', strokeWidth: '0.2mm', pcbX: -15, pcbY: 9 },
        { element: 'silkscreenrect', width: '4mm', height: '3mm', pcbX: 15, pcbY: 9 },
        {
          element: 'silkscreenpath',
          strokeWidth: '0.3mm',
          route: [
            { x: 5, y: 8 },
            { x: 9, y: 10 },
            { x: 7, y: 11 },
            { x: 7, y: 7 },
          ],
        },
      ],
    );
    const document = await renderBoard({}, circuit);
    const m = await getManifoldModule();
    // Level faces by height (to half a micron) and side, whichever node or material they belong to.
    const levels = new Map<string, { area: number; names: Set<string>; faces: Array<Array<[number, number]>> }>();
    for (const node of document.getRoot().listNodes()) {
      if (!node.getMesh()) {
        continue;
      }
      const { positions, triangles } = boardMeshOfNode(node, 1000);
      for (let start = 0; start < triangles.length; start += 3) {
        const [a, b, c] = [0, 1, 2].map((corner) => {
          const at = triangles[start + corner]! * 3;
          return [positions[at]!, positions[at + 1]!, positions[at + 2]!] as const;
        });
        const twice = (b![0] - a![0]) * (c![1] - a![1]) - (b![1] - a![1]) * (c![0] - a![0]);
        if (Math.abs(twice) < 1e-7 || Math.max(a![2], b![2], c![2]) - Math.min(a![2], b![2], c![2]) > 1e-4) {
          continue;
        }
        const key = `${twice > 0 ? 'up' : 'down'} at ${(Math.round(a![2] * 2000) / 2000).toFixed(4)}`;
        const level = levels.get(key) ?? { area: 0, names: new Set<string>(), faces: [] };
        level.area += Math.abs(twice) / 2;
        level.names.add(node.getName());
        const face = [a!, b!, c!].map(([x, y]): [number, number] => [x, y]);
        level.faces.push(twice > 0 ? face : face.toReversed());
        levels.set(key, level);
      }
    }
    const names = new Set([...levels.values()].flatMap((level) => [...level.names]));
    for (const printed of ['U1 marking', 'U2 marking', 'U3 marking', 'D1 marking', 'R1 marking', 'pcb']) {
      expect([...names]).toContain(printed);
    }
    const doubled: string[] = [];
    for (const [key, { area, names, faces }] of levels) {
      const covered = new m.CrossSection(faces, 'Positive');
      if (area - covered.area() > 1e-3) {
        doubled.push(`${(area - covered.area()).toFixed(4)} mm² ${key}: ${[...names].join(', ')}`);
      }
      covered.delete();
    }
    expect(doubled).toEqual([]);
  }, 120_000);

  it('shrinks small packages to fit, inside the top face less its margin, at the least cap height or more', async () => {
    const document = await renderBoard({});
    const nodes = document.getRoot().listNodes();
    for (const part of ['U5', 'U8', 'U9', 'Q1', 'D1']) {
      const marking = nodes.find((node) => node.getName() === `${part} marking`)!;
      const { text, capHeight } = markingOf(marking);
      expect(text, part).toBeDefined();
      expect(capHeight!, part).toBeGreaterThanOrEqual(minCapHeight);
      const bodyPoints = boardPoints(nodes.find((node) => node.getName() === part && node.getMesh())!);
      const top = Math.max(...bodyPoints.map((point) => point[2]));
      const face = hull(bodyPoints.filter((point) => point[2] >= top - 0.01).map(([x, y]): Vec2 => [x, y]));
      // The face's margin for a small package is its least, 0.15 mm.
      for (const [x, y] of boardPoints(marking)) {
        expect(insideDistance(face, [x, y]), part).toBeGreaterThanOrEqual(0.15 - 1e-3);
      }
    }
    // Diodes carry a cathode band, never a pin-1 dot, and their text keeps off the band (the top in another finish).
    const part = 'D1';
    const marking = nodes.find((node) => node.getName() === `${part} marking`)!;
    expect(markingOf(marking).pin1, part).toBeUndefined();
    const polygonArea = (points: readonly Vec2[]) => {
      let twice = 0;
      for (const [index, a] of points.entries()) {
        const b = points[(index + 1) % points.length]!;
        twice += a[0] * b[1] - a[1] * b[0];
      }
      return Math.abs(twice) / 2;
    };
    const regions = [...topByMaterial(nodes.find((node) => node.getName() === part && node.getMesh())!).values()]
      .map((points) => hull(points))
      .toSorted((a, b) => polygonArea(a) - polygonArea(b));
    expect(regions.length, part).toBeGreaterThan(1);
    const band = regions[0]!;
    expect(polygonArea(band), part).toBeGreaterThan(0.05);
    for (const [x, y] of boardPoints(marking)) {
      expect(insideDistance(band, [x, y]), part).toBeLessThan(0);
    }
  }, 120_000);

  it('runs the text along the part, reads it from its own side and puts the dot at pin 1', async () => {
    const document = await renderBoard({});
    const markings = document
      .getRoot()
      .listNodes()
      .filter((node) => node.getName().endsWith(' marking'))
      .map((node) => markingOf(node));
    const of = (part: string) => markings.find((marking) => marking.part === part)!;
    const crossZ = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];

    // Top parts read counter-clockwise up, bottom parts clockwise in the board frame: right-reading from their side.
    for (const part of ['U1', 'U2', 'U4']) {
      expect(crossZ(of(part).reading!, of(part).upward!), part).toBeCloseTo(1, 6);
    }
    for (const part of ['U3', 'U7']) {
      expect(crossZ(of(part).reading!, of(part).upward!), part).toBeCloseTo(-1, 6);
    }
    // The turned QFN's text runs along its own (turned) sides.
    const [rx, ry] = of('U2').reading!;
    const angle = ((((Math.atan2(ry, rx) * 180) / Math.PI) % 90) + 90) % 90;
    expect(Math.min(Math.abs(angle - 30), Math.abs(angle - 120 + 90))).toBeLessThan(0.5);
    // The SOIC's text runs along its body's long side, the pin rows, turned with the part.
    const soic = document
      .getRoot()
      .listNodes()
      .find((node) => node.getName() === 'U4' && node.getMesh())!;
    const soicPoints = boardPoints(soic);
    const soicTop = Math.max(...soicPoints.map((point) => point[2]));
    const extent = (direction: Vec2) => {
      const along = soicPoints
        .filter((point) => point[2] >= soicTop - 0.01)
        .map(([x, y]) => x * direction[0] + y * direction[1]);
      return Math.max(...along) - Math.min(...along);
    };
    expect(extent(of('U4').reading!)).toBeGreaterThan(1.2 * extent(of('U4').upward!));

    // Authored bodies get a dot nearest pin 1; KiCad models (the SOIC) mark pin 1 themselves.
    for (const part of ['U1', 'U2', 'U3']) {
      const dot = of(part).pin1!;
      const source = circuitJson.find((element) => element.type === 'source_component' && element['name'] === part)!;
      const pcb = circuitJson.find(
        (element) =>
          element.type === 'pcb_component' && element['source_component_id'] === source['source_component_id'],
      )!;
      const pads = circuitJson.filter(
        (element) => element.type === 'pcb_smtpad' && element['pcb_component_id'] === pcb['pcb_component_id'],
      );
      const nearest = pads.toSorted(
        (a, b) =>
          Math.hypot((a['x'] as number) - dot[0], (a['y'] as number) - dot[1]) -
          Math.hypot((b['x'] as number) - dot[0], (b['y'] as number) - dot[1]),
      )[0]!;
      expect(nearest['port_hints'], part).toContain('1');
    }
    expect(of('U4').pin1).toBeUndefined();
  }, 120_000);

  it('draws the whole part number or a leading part of it, never a reference designator', async () => {
    const document = await renderBoard({});
    for (const node of document
      .getRoot()
      .listNodes()
      .filter((candidate) => candidate.getName().endsWith(' marking'))) {
      const { part, text } = markingOf(node);
      if (codes[part]) {
        continue;
      }
      const mpn = parts.find((entry) => entry.name === part)!['manufacturerPartNumber'] as string;
      if (text) {
        expect([mpn, ...partNumberPrefixes(mpn)].flatMap((candidate) => textSettings(candidate))).toContainEqual(text);
        expect(text.join('')).not.toContain(part);
      }
    }
  }, 120_000);

  it('prints a chip resistor value code on its film, light on black, reading from its own side', async () => {
    const document = await renderBoard({});
    const nodes = document.getRoot().listNodes();
    for (const [part, code] of Object.entries(codes)) {
      const marking = nodes.find((node) => node.getName() === `${part} marking`)!;
      const { text, reading, upward, pin1 } = markingOf(marking);
      expect(text, part).toEqual([code]);
      expect(pin1, part).toBeUndefined();
      const up = part === 'R3' ? -1 : 1;
      expect(reading![0] * upward![1] - reading![1] * upward![0], part).toBeCloseTo(up, 6);
      const film = nodes
        .find((node) => node.getName() === part && node.getMesh())!
        .getMesh()!
        .listPrimitives()
        .map((primitive) => primitive.getMaterial()!)
        .find((material) => material.getMetallicFactor() === 0 && material.getBaseColorFactor()[0] < 0.05);
      const outline = hull(
        topByMaterial(nodes.find((node) => node.getName() === part && node.getMesh())!, up).get(
          JSON.stringify(film!.getBaseColorFactor()),
        )!,
      );
      for (const [x, y] of boardPoints(marking)) {
        expect(insideDistance(outline, [x, y]), part).toBeGreaterThan(0.1);
      }
      const [ink] = marking.getMesh()!.listPrimitives();
      expect(ink!.getMaterial()!.getName(), part).toBe('part-marking-light');
    }
  }, 120_000);

  it.each([
    [10_000, '103'],
    [47, '470'],
    [4.7, '4R7'],
    [0.47, 'R47'],
    [0.01, 'R010'],
    [0.001, 'R001'],
    [0, '0'],
    [10_200, '1022'],
    [4990, '4991'],
    [1.02, '1R02'],
    [0.0005, undefined],
    [-1, undefined],
    [Number.NaN, undefined],
  ])('codes %d ohms as %s', (ohms, code) => {
    expect(resistorCode(ohms)).toBe(code);
  });

  it('leaves a model that prints its own text unmarked, but not one with only a pin-1 dot', () => {
    const document = new Document();
    const [body, ink] = [document.createMaterial('body'), document.createMaterial('ink')];
    /** A 2 x 3 mm body 1.6 mm tall, with flat squares of ink engraved 0.01 mm into its top at `marks`. */
    const model = (marks: Vec2[]) => {
      const positions: number[] = [];
      const triangles: number[] = [];
      const materials: Material[] = [];
      const quad = (
        [x0, y0, x1, y1]: readonly [number, number, number, number],
        z: number,
        material: Material,
      ): void => {
        const base = positions.length / 3;
        positions.push(x0, y0, z, x1, y0, z, x1, y1, z, x0, y1, z);
        triangles.push(base, base + 1, base + 2, base, base + 2, base + 3);
        materials.push(material, material);
      };
      quad([-1, -1.5, 1, 1.5], 1.6, body);
      quad([-1, -1.5, 1, 1.5], 0, body);
      for (const [x, y] of marks) {
        quad([x - 0.1, y - 0.1, x + 0.1, y + 0.1], 1.59, ink);
      }
      return { positions, triangles, materials };
    };
    const printed = (marks: Vec2[]): boolean | string => {
      const face = topFaceOf(model(marks), 1);
      return typeof face === 'string' ? face : face.printed;
    };
    expect(printed([])).toBe(false);
    expect(printed([[-0.6, -1.1]])).toBe(false);
    expect(
      printed([
        [-0.4, 0],
        [0, 0],
        [0.4, 0],
      ]),
    ).toBe(true);
  });

  it('marks only text the stroke font can draw', () => {
    expect(hasGlyphs('AP2112K-3.3TRG1')).toBe(true);
    expect(hasGlyphs('PTS810 SJM')).toBe(true);
    expect(hasGlyphs('RES 1%')).toBe(false);
    expect(hasGlyphs('A&B')).toBe(false);
  });

  it('sets a long part number on two lines, broken after a separator', () => {
    expect(textSettings('MCP73831T-2ACI/OT')).toContainEqual(['MCP73831T-2ACI/', 'OT']);
    expect(textSettings('PTS810 SJM')).toContainEqual(['PTS810', 'SJM']);
    expect(textSettings('MPU6050')).toEqual([['MPU6050']]);
  });

  it('shortens a part number only at a separator or a letter-digit change, longest first', () => {
    // Before a separator, or at a letter-digit change after four characters; trailing punctuation is dropped.
    expect(partNumberPrefixes('ABCD12-EF/GH 7')).toEqual(['ABCD12-EF/GH', 'ABCD12-EF', 'ABCD12', 'ABCD']);
    expect(partNumberPrefixes('XY12.5Z')).toEqual(['XY12.5']);
    expect(partNumberPrefixes('AB-12')).toEqual([]);
    // A change in the first four characters is not a boundary.
    expect(partNumberPrefixes('LM7805')).toEqual([]);
    expect(partNumberPrefixes('AP2112K-3.3TRG1')).toContain('AP2112K');
    expect(partNumberPrefixes('USBLC6-2SC6')).toContain('USBLC6');
    expect(partNumberPrefixes('MCP73831T-2ACI/OT')).toContain('MCP73831T');
    expect(partNumberPrefixes('B5819WS')).toEqual(['B5819']);
    // Every shortened form is a leading part of at least three characters, never the whole.
    for (const text of ['SN74LVC1G08DBVR', 'TPS63020DSJR', 'A-B-C', '1N4148W-7-F']) {
      for (const prefix of partNumberPrefixes(text)) {
        expect(text.startsWith(prefix) && prefix !== text && prefix.length >= 3, `${text} ${prefix}`).toBe(true);
      }
    }
  });

  it('draws no markings when the option is off', async () => {
    const document = await renderBoard({ markings: false });
    expect(
      document
        .getRoot()
        .listNodes()
        .some((node) => node.getName().endsWith(' marking')),
    ).toBe(false);
    expect(
      document
        .getRoot()
        .listMaterials()
        .some((material) => material.getName().startsWith('part-marking')),
    ).toBe(false);
  }, 120_000);

  it('gives the footprinter QFN a black epoxy body and tin terminals (W4)', async () => {
    const document = await renderBoard({ markings: false });
    const body = document
      .getRoot()
      .listNodes()
      .find((node) => node.getName() === 'U1' && node.getMesh())!;
    // The material at the body's highest vertex is its moulded top.
    let top = { height: -Infinity, luminance: Infinity };
    const metals: number[] = [];
    for (const primitive of body.getMesh()!.listPrimitives()) {
      const material = primitive.getMaterial()!;
      const [r = 0, g = 0, b = 0] = material.getBaseColorFactor();
      const luminance = linearToSrgb(0.2126 * r + 0.7152 * g + 0.0722 * b);
      const height = primitive.getAttribute('POSITION')!.getMax([])[1]!;
      if (height > top.height) {
        top = { height, luminance };
      }
      metals.push(material.getMetallicFactor());
    }
    expect(top.luminance).toBeLessThan(0.15);
    expect(metals).toContain(1);
  }, 120_000);
});
