import { tauCadTopologyExtension, tauElectricalExtension } from '@taucad/types/constants';

/**
 * A small two-layer board in the `TAU_electrical` contract's terms: two parts, a pad on each, one named and one
 * unnamed net, a trace, a via and a pour. Plain JSON, so a test can break it before it is admitted.
 */
export const electricalDocumentFixture = {
  schemaVersion: 1,
  units: { length: 'mm', angle: 'deg' },
  boards: [
    {
      id: 'board:0',
      outline: [[-10, -10, 10, -10, 10, 10, -10, 10]],
      thickness: 1.6,
      layers: [
        { id: 'layer:top', name: 'Top copper', kind: 'copper', side: 'top' },
        { id: 'layer:bottom', name: 'Bottom copper', kind: 'copper', side: 'bottom' },
      ],
    },
  ],
  nets: [
    { id: 'net:GND', name: 'GND' },
    { id: 'net:~1', name: 'U1.2' },
  ],
  components: [
    { id: 'component:u1', refdes: 'U1', side: 'top', at: [0, 0], rotation: 0 },
    { id: 'component:j1', refdes: 'J1', side: 'top', at: [5, 5], rotation: 0 },
  ],
  pads: [
    {
      id: 'pad:u1.1',
      component: 'component:u1',
      pin: '1',
      net: 'net:GND',
      layers: ['layer:top'],
      shape: { type: 'rect', at: [-1, 0], size: [1, 1] },
    },
    {
      id: 'pad:j1.1',
      component: 'component:j1',
      pin: '1',
      net: 'net:~1',
      layers: ['layer:top', 'layer:bottom'],
      shape: { type: 'circle', at: [5, 5], diameter: 1.2 },
    },
  ],
  traces: [{ id: 'trace:0', net: 'net:GND', layer: 'layer:top', width: 0.25, points: [-1, 0, -1, 5, 3, 5] }],
  vias: [{ id: 'via:0', net: 'net:GND', at: [3, 5], diameter: 0.6, drill: 0.3, layers: ['layer:top', 'layer:bottom'] }],
  pours: [{ id: 'pour:0', net: 'net:GND', layer: 'layer:bottom', rings: [[-9, -9, 9, -9, 9, -2, -9, -2]] }],
  markers: [],
};

/** Compact JSON of the fixture with `patch` merged at the top level. */
export const electricalDocumentText = (patch: Record<string, unknown> = {}): string =>
  JSON.stringify({ ...electricalDocumentFixture, ...patch });

const padTo4 = (bytes: Uint8Array<ArrayBuffer>, fill: number): Uint8Array<ArrayBuffer> => {
  const padded = new Uint8Array(Math.ceil(bytes.byteLength / 4) * 4).fill(fill);
  padded.set(bytes);
  return padded;
};

/**
 * A GLB whose nodes are the fixture's two parts, with `TAU_cad_topology` naming them and `TAU_electrical` carrying
 * `payload` in a bufferView.
 *
 * @param payload - The electrical payload's text, or `undefined` for a GLB without the extension.
 * @param definition - Replaces the `TAU_electrical` extension object, as a malformed producer might write it.
 * @returns The GLB bytes.
 */
export const glbWithElectrical = (
  payload: string | undefined,
  definition?: { readonly value: unknown },
): Uint8Array<ArrayBuffer> => {
  const bin = padTo4(new TextEncoder().encode(payload ?? ''), 0x20);
  const json = {
    asset: { version: '2.0' },
    scenes: [{ nodes: [0, 1] }],
    scene: 0,
    nodes: [{ name: 'U1' }, { name: 'J1' }],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: payload === undefined ? [] : [{ buffer: 0, byteOffset: 0, byteLength: payload.length }],
    extensionsUsed: [tauCadTopologyExtension, ...(payload === undefined ? [] : [tauElectricalExtension])],
    extensions: {
      [tauCadTopologyExtension]: {
        components: [
          { id: 'component:u1', name: 'U1', kind: 'part', selector: 'node/0', nodeIndex: 0 },
          { id: 'component:j1', name: 'J1', kind: 'part', selector: 'node/1', nodeIndex: 1 },
        ],
      },
      ...(payload === undefined
        ? {}
        : {
            [tauElectricalExtension]:
              definition === undefined
                ? {
                    schemaVersion: 1,
                    encoding: 'application/json',
                    payloadBufferView: 0,
                    boards: { 'board:0': { node: 0, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } },
                  }
                : definition.value,
          }),
    },
  };
  const jsonChunk = padTo4(new TextEncoder().encode(JSON.stringify(json)), 0x20);
  const glb = new Uint8Array(12 + 8 + jsonChunk.byteLength + 8 + bin.byteLength);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46_54_6c_67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, glb.byteLength, true);
  view.setUint32(12, jsonChunk.byteLength, true);
  view.setUint32(16, 0x4e_4f_53_4a, true);
  glb.set(jsonChunk, 20);
  const binStart = 20 + jsonChunk.byteLength;
  view.setUint32(binStart, bin.byteLength, true);
  view.setUint32(binStart + 4, 0x00_4e_49_42, true);
  glb.set(bin, binStart + 8);
  return glb;
};

/**
 * A PCB drawing that carries `payload` in its metadata block, with a board frame and one drawn trace.
 *
 * @param payload - The block's text, written as is (a test may put markup in it).
 * @param version - The root's `data-tau-electrical` value.
 * @returns The SVG text.
 */
export const pcbSvgWithElectrical = (payload: string, version = '1'): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 80" data-tau-electrical="${version}" data-tau-board="board:0" data-tau-side="top" data-real-to-screen-transform="matrix(10,0,0,-10,50,40)" data-stroke-scaling="physical"><metadata data-tau-electrical="application/json">${payload}</metadata><path class="pcb-trace" data-tau-layer="layer:top" d="M 40 40 L 40 -10" stroke="currentColor" stroke-width="2.5"/></svg>`;

/**
 * The fixture with a second board, `board:1`, that reuses the first board's layer ids under its own names and places
 * U2 where U1 is, with a GND pad, trace, via and pour of its own: what one board must not take from the other.
 */
export const twoBoardElectricalDocumentText = (): string =>
  electricalDocumentText({
    boards: [
      ...electricalDocumentFixture.boards,
      {
        id: 'board:1',
        outline: [[-10, -10, 10, -10, 10, 10, -10, 10]],
        thickness: 1.6,
        layers: [
          { id: 'layer:top', name: 'Second top', kind: 'copper', side: 'top' },
          { id: 'layer:bottom', name: 'Second bottom', kind: 'copper', side: 'bottom' },
        ],
      },
    ],
    components: [
      ...electricalDocumentFixture.components,
      { id: 'component:u2', board: 'board:1', refdes: 'U2', side: 'top', at: [0, 0], rotation: 0, size: [6, 6] },
    ],
    pads: [
      ...electricalDocumentFixture.pads,
      {
        id: 'pad:u2.1',
        component: 'component:u2',
        pin: '1',
        net: 'net:GND',
        layers: ['layer:top'],
        shape: { type: 'rect', at: [7, -7], size: [1, 1] },
      },
    ],
    traces: [
      ...electricalDocumentFixture.traces,
      { id: 'trace:1', board: 'board:1', net: 'net:GND', layer: 'layer:top', width: 0.25, points: [7, -7, 7, 7] },
    ],
    vias: [
      ...electricalDocumentFixture.vias,
      {
        id: 'via:1',
        board: 'board:1',
        net: 'net:GND',
        at: [7, 7],
        diameter: 0.6,
        drill: 0.3,
        layers: ['layer:top', 'layer:bottom'],
      },
    ],
    pours: [
      ...electricalDocumentFixture.pours,
      { id: 'pour:1', board: 'board:1', net: 'net:GND', layer: 'layer:top', rings: [[2, 2, 9, 2, 9, 9, 2, 9]] },
    ],
  });
