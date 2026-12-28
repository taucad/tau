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
import type { TauElectricalPayload } from '#types.js';

const board = electricalBoardIdSchema.parse('board:0');
const top = electricalLayerIdSchema.parse('layer:top');
const bottom = electricalLayerIdSchema.parse('layer:bottom');
const gnd = electricalNetIdSchema.parse('net:GND');
const signal = electricalNetIdSchema.parse('net:~7');
const u1 = electricalComponentIdSchema.parse('component:u1');
const connector = electricalComponentIdSchema.parse('component:j1');
const u1Pin1 = electricalPadIdSchema.parse('pad:u1.1');
const via = electricalViaIdSchema.parse('via:0');

/**
 * A small two-layer board with every object class, every pad shape and a non-ASCII part value.
 */
export const boardFixture = {
  schemaVersion: 1,
  units: { length: 'mm', angle: 'deg' },
  producer: { name: 'fixture', version: '1.0.0' },
  boards: [
    {
      id: board,
      outline: [
        [-13, -21, 13, -21, 13, 21, -13, 21],
        [0, 0, 1, 0, 1, 1],
      ],
      thickness: 1.6,
      layers: [
        {
          id: electricalLayerIdSchema.parse('layer:top-silkscreen'),
          name: 'Top silkscreen',
          kind: 'silkscreen',
          side: 'top',
        },
        { id: top, name: 'Top copper', kind: 'copper', side: 'top' },
        { id: bottom, name: 'Bottom copper', kind: 'copper', side: 'bottom' },
        { id: electricalLayerIdSchema.parse('layer:edge'), name: 'Board edge', kind: 'edge' },
      ],
    },
  ],
  nets: [
    { id: gnd, name: 'GND' },
    { id: signal, name: 'U1.GPIO7 <&>' },
  ],
  components: [
    {
      id: u1,
      refdes: 'U1',
      kind: 'ic',
      value: '10 µF',
      mpn: 'ESP32-S3-WROOM-1-N8R8',
      manufacturer: 'Espressif',
      footprint: 'ESP32-S3-WROOM-1',
      side: 'top',
      at: [4.2, 9.1],
      rotation: 90,
      size: [18, 25.5],
      source: { circuitJsonId: 'pcb_component_3' },
    },
    { id: connector, board, refdes: 'J1', kind: 'connector', side: 'bottom', at: [-8, -15], rotation: 0 },
  ],
  pads: [
    {
      id: u1Pin1,
      component: u1,
      pin: '1',
      name: 'GND',
      net: gnd,
      layers: [top],
      shape: { type: 'rect', at: [-4.55, 14.2], size: [0.9, 1.5], rotation: 0, radius: 0.1 },
    },
    {
      id: electricalPadIdSchema.parse('pad:u1.2'),
      component: u1,
      pin: '2',
      net: signal,
      layers: [top],
      shape: { type: 'circle', at: [-3.55, 14.2], diameter: 0.9 },
    },
    {
      id: electricalPadIdSchema.parse('pad:j1.1'),
      component: connector,
      pin: '1',
      layers: [top, bottom],
      shape: { type: 'polygon', rings: [[-9, -16, -7, -16, -7, -14]] },
      hole: { size: [0.6, 0.6], plated: true },
    },
  ],
  traces: [
    {
      id: electricalTraceIdSchema.parse('trace:0'),
      net: gnd,
      layer: top,
      width: 0.15,
      points: [1, 2, 1, 3.5, 2.2, 4.7],
    },
  ],
  vias: [{ id: via, net: gnd, at: [2.2, 4.7], diameter: 0.55, drill: 0.3, layers: [top, bottom] }],
  pours: [
    {
      id: electricalPourIdSchema.parse('pour:0'),
      board,
      net: gnd,
      layer: bottom,
      rings: [[12.8, -20.8, -12.8, -20.8, -12.8, 9.355]],
    },
  ],
  markers: [
    {
      id: electricalMarkerIdSchema.parse('marker:0'),
      severity: 'error',
      code: 'pad-pad-clearance',
      message: 'Pads are too close.',
      at: [3.1, -7.4],
      layer: top,
      refs: [u1Pin1, via],
    },
  ],
} satisfies TauElectricalPayload;

/** A JSON path into the fixture: keys and array indices. */
type FixturePath = ReadonlyArray<string | number>;

/**
 * The fixture as JSON text with one value replaced, or removed when `value` is `undefined`.
 *
 * @param path - Where to change the fixture.
 * @param value - The new value.
 * @returns The changed document's JSON text.
 */
export const fixtureWith = (path: FixturePath, value: unknown): string => {
  const copy: unknown = structuredClone(boardFixture);
  let parent = copy as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) {
    parent = parent[key] as Record<string | number, unknown>;
  }
  const last = path.at(-1)!;
  if (value === undefined) {
    Reflect.deleteProperty(parent, last);
  } else {
    parent[last] = value;
  }
  return JSON.stringify(copy);
};
