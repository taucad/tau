import { Document, Logger, NodeIO } from '@gltf-transform/core';
import type { JSONDocument, mat4, Node } from '@gltf-transform/core';
import { describe, expect, it, vi } from 'vitest';
import { tauCadTopologyExtension, tauElectricalExtension } from '@taucad/runtime/types';
import { registerTauGltfExtensions } from '#extensions/registry.js';
import { TauCadTopology } from '#extensions/tau-cad-topology.js';
import type { TauCadTopologyRoot } from '#extensions/tau-cad-topology.js';
import { TauElectrical } from '#extensions/tau-electrical.js';
import type { TauElectricalRoot } from '#extensions/tau-electrical.js';
import { normalizeGltfGeometryNames, readGlbJson } from '#utils/gltf-geometry-name-normalizer.js';
import { transformGltfExportBytes } from '#utils/gltf-export-transform.js';

/** Canonical electrical text: ASCII, escaped, and of a length that is not a multiple of four. */
const payloadText = String.raw`{"boards":[{"id":"board:0","layers":[],"outline":[],"thickness":1.6}],"markers":[],"nets":[{"id":"net:GND","name":"\u00b5\u003c"}],"schemaVersion":1}`;
const payload = (): Uint8Array<ArrayBuffer> => new TextEncoder().encode(payloadText);
const boardFrame: mat4 = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0.5, 0, 0, 1];

const io = (): NodeIO => registerTauGltfExtensions(new NodeIO());

/** A scene with a parent, a spare node before the board, and the board node bound to board:0. */
const boardDocument = (): { document: Document; board: Node; spare: Node } => {
  const document = new Document();
  document.createBuffer();
  const spare = document.createNode('spare');
  const board = document.createNode('pcb').setTranslation([1, 2, 3]).setRotation([0, 0.6, 0, 0.8]);
  const wrapper = document.createNode('tscircuit').addChild(board).setScale([0.001, 0.001, 0.001]);
  document.createScene().addChild(spare).addChild(wrapper);
  const root = document
    .createExtension(TauElectrical)
    .createRoot()
    .setPayload(payload())
    .setBindings([{ board: 'board:0', node: board, matrix: boardFrame }]);
  document.getRoot().setExtension(tauElectricalExtension, root);
  return { document, board, spare };
};

/** Give the document a mesh-only `TAU_cad_topology` payload, the kind an export may keep and re-express. */
const withMeshTopology = (document: Document, board: Node): Document => {
  board.setExtras({ tauComponentId: 'component:board' });
  document.getRoot().setExtension(
    tauCadTopologyExtension,
    document
      .createExtension(TauCadTopology)
      .createRoot()
      .setPayload({
        schemaVersion: 1,
        components: [{ id: 'component:board', kind: 'part', capabilities: { hasPreciseTopology: false } }],
      }),
  );
  return document;
};

/** A transformed export that keeps the topology, and so the electrical metadata. */
const keepTopology = { preserveMeshTopology: true } as const;

const electricalOf = (document: Document): TauElectricalRoot | undefined =>
  document.getRoot().getExtension<TauElectricalRoot>(tauElectricalExtension) ?? undefined;

/** Where a board point lands in world space through the document's binding. */
const worldPoint = (document: Document, point: readonly [number, number]): number[] => {
  const [binding] = electricalOf(document)!.listBindings();
  const local = transformPoint(binding!.matrix, [point[0], point[1], 0]);
  return transformPoint(binding!.node.getWorldMatrix(), local);
};

const transformPoint = (matrix: readonly number[], [x, y, z]: readonly number[]): number[] =>
  [0, 1, 2].map((row) => matrix[row]! * x! + matrix[4 + row]! * y! + matrix[8 + row]! * z! + matrix[12 + row]!);

describe('TauElectrical', () => {
  it('keeps the payload byte for byte and the binding through a GLB write and read', async () => {
    const { document } = boardDocument();
    const glb = await io().writeBinary(document);
    const json = readGlbJson(glb);
    const read = await io().readBinary(glb);
    const electrical = electricalOf(read)!;

    expect(json.extensionsUsed).toContain('TAU_electrical');
    expect(json.extensionsRequired ?? []).not.toContain('TAU_electrical');
    expect(json.extensions?.['TAU_electrical']).toEqual({
      schemaVersion: 1,
      encoding: 'application/json',
      payloadBufferView: expect.any(Number) as number,
      boards: { 'board:0': { node: 1, matrix: boardFrame } },
    });
    expect(electrical.getPayload()).toEqual(payload());
    expect(new TextDecoder().decode(electrical.getPayload())).toBe(payloadText);
    expect(electrical.listBindings()).toEqual([
      { board: 'board:0', node: read.getRoot().listNodes()[1], matrix: boardFrame },
    ]);
  });

  it('keeps a byte-identical payload through normalizeGltfGeometryNames, GLB and glTF', async () => {
    const glb = await io().writeBinary(boardDocument().document);
    const normalizedGlb = await normalizeGltfGeometryNames(glb, { format: 'glb' });
    const gltf = await transformGltfExportBytes(glb, { format: 'gltf' });
    const normalizedGltf = await normalizeGltfGeometryNames(gltf, { format: 'gltf' });
    const fromGltf = await io().readJSON({
      json: JSON.parse(new TextDecoder().decode(normalizedGltf)) as JSONDocument['json'],
      resources: {},
    });

    expect(electricalOf(await io().readBinary(normalizedGlb))?.getPayload()).toEqual(payload());
    expect(electricalOf(fromGltf)?.getPayload()).toEqual(payload());
    expect(electricalOf(fromGltf)?.listBindings()[0]?.node.getName()).toBe('pcb');
  });

  it('creates a buffer for the payload when the document has none', async () => {
    const document = new Document();
    const board = document.createNode('pcb');
    document.createScene().addChild(board);
    document.getRoot().setExtension(
      tauElectricalExtension,
      document
        .createExtension(TauElectrical)
        .createRoot()
        .setPayload(payload())
        .setBindings([{ board: 'board:0', node: board, matrix: boardFrame }]),
    );

    expect(electricalOf(await io().readBinary(await io().writeBinary(document)))?.getPayload()).toEqual(payload());
  });

  it('remaps the bound node index when nodes before it are removed', async () => {
    const { document, spare } = boardDocument();
    spare.dispose();

    const json = readGlbJson(await io().writeBinary(document));

    expect(json.extensions?.['TAU_electrical']).toMatchObject({ boards: { 'board:0': { node: 0 } } });
    expect(json.nodes?.[0]?.name).toBe('pcb');
  });

  it('writes no extension, and does not declare it, when the bound node is gone or there is no payload', async () => {
    const unbound = boardDocument();
    unbound.board.dispose();
    const empty = boardDocument();
    electricalOf(empty.document)!.setPayload(new Uint8Array(0));

    const written = await Promise.all([unbound, empty].map(async ({ document }) => io().writeBinary(document)));
    for (const json of written.map((glb) => readGlbJson(glb))) {
      expect(json.extensions?.['TAU_electrical']).toBeUndefined();
      expect(json.extensionsUsed ?? []).not.toContain('TAU_electrical');
    }
    expect(electricalOf(unbound.document)?.isBound()).toBe(false);
    expect(electricalOf(unbound.document)?.listBindings()).toEqual([]);
  });

  it('drops the whole extension, with a warning, rather than keep a board silently unbound', async () => {
    const glb = await io().writeBinary(boardDocument().document);
    const json = JSON.parse(
      new TextDecoder().decode(await transformGltfExportBytes(glb, { format: 'gltf' })),
    ) as JSONDocument['json'];
    const definition = json.extensions!['TAU_electrical'] as Record<string, unknown>;
    const logger = new Logger(Logger.Verbosity.SILENT);
    const warn = vi.spyOn(logger, 'warn');
    const read = async (extension: unknown): Promise<TauElectricalRoot | undefined> =>
      electricalOf(
        await io()
          .setLogger(logger)
          .readJSON({
            json: { ...json, extensions: { ...json.extensions, [tauElectricalExtension]: extension } },
            resources: {},
          }),
      );

    const whole = await read({ ...definition, boards: { 'board:0': { node: 1, matrix: boardFrame } } });
    expect(whole?.getPayload()).toEqual(payload());
    expect(whole?.listBindings().map(({ board }) => board)).toEqual(['board:0']);
    expect(await read({ ...definition, boards: {} })).toBeDefined();
    expect(warn).not.toHaveBeenCalled();

    const invalid = [
      { 'board:1': { node: 99, matrix: boardFrame } },
      { 'board:2': { node: '1', matrix: boardFrame } },
      { 'board:3': { node: 1, matrix: [1, 2, 3] } },
      { 'board:4': 'node 1' },
    ];
    const reads = await Promise.all(
      invalid.map(async (boards) =>
        read({ ...definition, boards: { 'board:0': { node: 1, matrix: boardFrame }, ...boards } }),
      ),
    );
    expect(reads).toEqual(invalid.map(() => undefined));
    expect(await read({ ...definition, boards: undefined })).toBeUndefined();
    expect(await read({ ...definition, payloadBufferView: 99 })).toBeUndefined();
    expect(await read({ boards: {} })).toBeUndefined();
    expect(await read('TAU_electrical')).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(invalid.length + 4);
    expect(warn).toHaveBeenLastCalledWith(
      'TAU_electrical: the definition has no payload bufferView; the extension was dropped.',
    );
  });
});

describe('transformGltfExportBytes with TAU_electrical', () => {
  it('re-expresses the board binding so every board point lands where the scene put it (I6)', async () => {
    const { document, board } = boardDocument();
    const glb = await io().writeBinary(withMeshTopology(document, board));
    const source = await io().readBinary(glb);
    const points = [
      [0, 0],
      [13, -21],
      [-4.55, 14.2],
    ] as const;
    const before = points.map((point) => worldPoint(source, point));

    const exported = await io().readBinary(
      await transformGltfExportBytes(glb, {
        format: 'glb',
        unit: { length: 'millimeter' },
        coordinateSystem: 'z-up',
        ...keepTopology,
      }),
    );

    expect(electricalOf(exported)?.getPayload()).toEqual(payload());
    for (const [index, point] of points.entries()) {
      // Y-up metres to Z-up millimetres: (x, y, z) → 1000 · (x, −z, y).
      const [x, y, z] = before[index]!;
      const expected = [1000 * x!, -1000 * z!, 1000 * y!];
      for (const [axis, value] of worldPoint(exported, point).entries()) {
        expect(value).toBeCloseTo(expected[axis]!, 6);
      }
    }
  });

  it('passes untransformed bytes through unchanged', async () => {
    const glb = await io().writeBinary(boardDocument().document);

    expect(await transformGltfExportBytes(glb, { format: 'glb' })).toBe(glb);
  });

  it('strips the extension rather than leave a binding it cannot re-express', async () => {
    const { document, board } = boardDocument();
    electricalOf(document)!.setBindings([]);
    const glb = await io().writeBinary(withMeshTopology(document, board));

    const exported = await transformGltfExportBytes(glb, {
      format: 'glb',
      unit: { length: 'millimeter' },
      ...keepTopology,
    });
    const json = readGlbJson(exported);

    expect(json.extensions?.['TAU_cad_topology']).toBeDefined();
    expect(json.extensions?.['TAU_electrical']).toBeUndefined();
    expect(json.extensionsUsed ?? []).not.toContain('TAU_electrical');
  });

  it.each([
    { name: 'no topology option', options: {} },
    { name: 'a topology the export cannot keep', options: keepTopology, precise: true },
  ])('strips TAU_electrical with TAU_cad_topology and the component extras ($name, I2)', async (scenario) => {
    const { document, board } = boardDocument();
    withMeshTopology(document, board);
    if (scenario.precise === true) {
      const topology = document.getRoot().getExtension<TauCadTopologyRoot>(tauCadTopologyExtension)!;
      topology.setPayload({
        schemaVersion: 1,
        components: [{ id: 'component:board', kind: 'part', capabilities: { hasPreciseTopology: true } }],
      });
    }
    const glb = await io().writeBinary(document);

    const json = readGlbJson(
      await transformGltfExportBytes(glb, { format: 'glb', coordinateSystem: 'z-up', ...scenario.options }),
    );

    expect(json.extensions?.['TAU_cad_topology']).toBeUndefined();
    expect(json.extensions?.['TAU_electrical']).toBeUndefined();
    expect(json.extensionsUsed ?? []).not.toContain('TAU_electrical');
    expect(json.nodes?.some((node) => node.extras?.['tauComponentId'] !== undefined)).toBe(false);
  });

  it.each([
    { format: 'glb', unit: { length: 'millimeter' } },
    { format: 'glb', coordinateSystem: 'z-up' },
    { format: 'gltf', unit: { length: 'millimeter' }, coordinateSystem: 'z-up' },
  ] as const)('never writes a binding whose matrix disagrees with the transformed scene (%o)', async (options) => {
    const { document, board } = boardDocument();
    const glb = await io().writeBinary(withMeshTopology(document, board));
    const sourceWorld = worldPoint(await io().readBinary(glb), [3, 4]);
    const bytes = await transformGltfExportBytes(glb, { ...options, ...keepTopology });
    const exported =
      options.format === 'glb'
        ? await io().readBinary(bytes)
        : await io().readJSON({
            json: JSON.parse(new TextDecoder().decode(bytes)) as JSONDocument['json'],
            resources: {},
          });
    const scale = 'unit' in options ? 1000 : 1;
    const [x, y, z] = sourceWorld.map((value) => value * scale);
    const expected = 'coordinateSystem' in options ? [x, -z!, y] : [x, y, z];

    for (const [axis, value] of worldPoint(exported, [3, 4]).entries()) {
      expect(value).toBeCloseTo(expected[axis]!, 6);
    }
  });
});
