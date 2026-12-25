/**
 * The parts of a board, each distinct one modelled once. A part's shape is the converter's output for that part alone,
 * at the origin, with its materials, its seams and its vertices finished; where it lies and what it is called are its
 * placement, which no shape is built for. So a part that is moved, renamed or given another value keeps its shape, and
 * parts of one kind share it.
 */

import { Document, VertexLayout, WebIO } from '@gltf-transform/core';
import type { Node } from '@gltf-transform/core';
import {
  allExtensions,
  detectEdges,
  markClosedMeshesSingleSided,
  normalizeGltfGeometryNames,
} from '@taucad/geometry-core';
import type { KernelIssue } from '@taucad/runtime/types';
import { cadEdgeOverlayMaterialDefaults } from '@taucad/runtime/types';
import { isRecordObject } from '@taucad/runtime/kernel';

import { compactGeometry } from '#engine/compact-geometry.js';
import type { PartAlignment } from '#engine/alignment.js';
import type { BoardSurface } from '#engine/board-units.js';
import type { KeyedPiece, Piece, PiecePrimitive, PlacedPiece, VertexData } from '#engine/assemble-board.js';
import type { PartMarking } from '#engine/markings.js';
import type { Point, ShapeSource } from '#engine/part-source.js';
import { modelReferenceOf, normalizeModelUrl } from '#model-resolver.js';
import type { ResolvedModels, ResolverElement } from '#model-resolver.js';
import type { PartAppearance } from '#engine/presentation-materials.js';
import type { Keyed, UnitCache } from '#unit-cache.js';

type Translation = readonly [number, number, number];

/** The name of the feature edges' material, which tells them from the meshes' own primitives. */
const edgeMaterialName = 'tau-edge-material';

/** The converter's own via barrels, which the presentation board draws itself. */
const converterViaPlatingName = 'Via Plating';

const stringField = (element: ResolverElement | undefined, key: string): string | undefined => {
  const value: unknown = element && Reflect.get(element, key);
  return typeof value === 'string' ? value : undefined;
};

const numberField = (element: ResolverElement | undefined, key: string): number | undefined => {
  const value: unknown = element && Reflect.get(element, key);
  return typeof value === 'number' ? value : undefined;
};

const nothingDrawn: Piece = { primitives: [], byteLength: 0 };

const boardIo = (): WebIO => new WebIO().registerExtensions(allExtensions);

// =============================================================================
// Documents and pieces
// =============================================================================

/** Takes the meshes out of a document, clearing the converter's generated names per the geometry naming policy. */
const piecesOfDocument = async (document: Document): Promise<PlacedPiece[]> => {
  const { piecesOf } = await import('#engine/assemble-board.js');
  const glb = await boardIo().setVertexLayout(VertexLayout.SEPARATE).writeBinary(document);
  return piecesOf(
    await normalizeGltfGeometryNames(new Uint8Array(glb), {
      format: 'glb',
      rewriteLegacyGeneratedShapeNames: true,
      materialNamePolicy: 'clear-generated',
      materialNameSource: 'external-generated',
      sceneNamePolicy: 'clear-generated',
      sceneNameSource: 'external-generated',
    }),
  );
};

/** A document with one node, which shows a piece at the origin. */
const documentOfPiece = async (body: KeyedPiece): Promise<{ document: Document; node: Node }> => {
  const { assembleGlb } = await import('#engine/assemble-board.js');
  const glb = assembleGlb({
    nodes: [{ identity: 'part', name: 'part', pieces: [body] }],
    root: { name: 'root', scale: 1 },
  });
  const document = await boardIo().readBinary(glb);
  return { document, node: document.getRoot().listNodes()[0]! };
};

/** An accessor's bytes where a typed array can view them. */
const alignedBytes = ({ bytes }: VertexData): Uint8Array<ArrayBuffer> =>
  bytes.byteOffset % 4 === 0 ? bytes : new Uint8Array(bytes);

const boundsOf = (values: Float32Array): { min: number[]; max: number[] } => {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const [index, value] of values.entries()) {
    const axis = index % 3;
    min[axis] = Math.min(min[axis]!, value);
    max[axis] = Math.max(max[axis]!, value);
  }
  return { min, max };
};

/** The feature edges (30 degrees) of a piece's triangles, as one LINES primitive for each that has any. */
const edgesOfPiece = (piece: Piece): Piece => {
  const { baseColorFactor, metallicFactor, roughnessFactor, doubleSided, alphaMode } = cadEdgeOverlayMaterialDefaults;
  const material = {
    json: {
      name: edgeMaterialName,
      pbrMetallicRoughness: { baseColorFactor: [...baseColorFactor], metallicFactor, roughnessFactor },
      doubleSided,
      alphaMode,
    },
    textures: [],
  };
  const primitives = piece.primitives.flatMap(({ mode, attributes, indices }) => {
    const position = attributes['POSITION'];
    if (mode !== 4 || position?.componentType !== 5126 || position.byteStride !== undefined) {
      return [];
    }
    const own = alignedBytes(position);
    const index = indices && alignedBytes(indices);
    const { positions } = detectEdges(
      new Float32Array(own.buffer, own.byteOffset, position.count * 3),
      index &&
        (indices.componentType === 5123
          ? new Uint16Array(index.buffer, index.byteOffset, indices.count)
          : new Uint32Array(index.buffer, index.byteOffset, indices.count)),
      30,
    );
    return positions.length === 0
      ? []
      : [
          {
            mode: 1,
            attributes: Object.fromEntries([
              [
                'POSITION',
                {
                  bytes: new Uint8Array(positions.buffer, positions.byteOffset, positions.byteLength),
                  componentType: 5126,
                  type: 'VEC3',
                  count: positions.length / 3,
                  ...boundsOf(positions),
                },
              ],
            ]),
            material,
          },
        ];
  });
  return {
    primitives,
    byteLength: primitives.reduce((total, { attributes }) => total + attributes['POSITION']!.bytes.byteLength, 0),
  };
};

/**
 * The feature edges of a piece.
 *
 * @param units - The units held.
 * @param body - The piece and its key.
 * @returns The edges, as a piece of their own.
 */
export const pieceEdges = async (units: UnitCache, { key, piece }: KeyedPiece): Promise<KeyedPiece> => {
  const edges = await units.unit('edges', key, () => edgesOfPiece(piece));
  return { key: edges.key, piece: edges.value };
};

/** A `pcb_board` field that says a colour, which is a matter of the board's materials alone. */
const boardColorField = /color/u;

/** The surfaces a file of a board has, each with the material and the electrical role a colour change gives it. */
type BoardStyle = {
  /** Of each surface to draw: its place among the board's surfaces. */
  readonly places: readonly number[];
  readonly primitives: readonly PiecePrimitive[];
  readonly byteLength: number;
};

/** What the surfaces of a board are made of, held apart from them: a colour changes a few bytes and no geometry. */
const boardStyleOf = async (
  units: UnitCache,
  board: ResolverElement,
  surfaces: ReadonlyArray<Pick<BoardSurface, 'surface' | 'side' | 'opening'>>,
): Promise<BoardStyle> => {
  const colors = Object.entries(board).filter(([name]) => boardColorField.test(name));
  const identities = surfaces.map(({ surface, side, opening }, place) => ({ surface, side, opening, place }));
  // An unbounded opening's width is no JSON number.
  const inputs = identities.map(({ surface, side, opening }) => [
    surface,
    side,
    opening?.order,
    String(opening?.width),
  ]);
  const { value } = await units.unit('board-style', [colors, inputs], async (): Promise<BoardStyle> => {
    const { boardStyles, drawnSurfaces } = await import('#engine/board-geometry.js');
    const document = new Document();
    const styleOf = await boardStyles(document, board);
    const drawn = drawnSurfaces(identities, board);
    const mesh = document.createMesh();
    const point = document
      .createAccessor()
      .setType('VEC3')
      .setArray(new Float32Array(9))
      .setBuffer(document.createBuffer());
    for (const surface of drawn) {
      const { material, extras } = styleOf(surface);
      mesh.addPrimitive(
        document.createPrimitive().setMaterial(material).setExtras(extras).setAttribute('POSITION', point),
      );
    }
    document.createScene().addChild(document.createNode().setMesh(mesh));
    const [placed] = await piecesOfDocument(document);
    return { places: drawn.map(({ place }) => place), ...placed!.piece };
  });
  return value;
};

const vertexWidths = new Map<string, number>([
  ['SCALAR', 1],
  ['VEC2', 2],
  ['VEC3', 3],
]);

/** A typed array as an accessor stores it. */
const vertexDataOf = (type: string, array: BoardSurface['indices'] | BoardSurface['positions']): VertexData => {
  let componentType = 5126;
  if (!(array instanceof Float32Array)) {
    componentType = array instanceof Uint16Array ? 5123 : 5125;
  }
  return {
    bytes: new Uint8Array(array.buffer, array.byteOffset, array.byteLength),
    componentType,
    type,
    count: array.length / vertexWidths.get(type)!,
  };
};

/** A board's surfaces, as the file stores them. */
type BoardBody = {
  readonly surfaces: ReadonlyArray<
    Pick<BoardSurface, 'key' | 'surface' | 'side' | 'opening'> & Pick<PiecePrimitive, 'attributes' | 'indices'>
  >;
  readonly byteLength: number;
};

/**
 * The presentation boards of a circuit, in the scene's Y-up millimetres.
 *
 * @param units - The units held.
 * @param circuitJson - The settled circuit, as far as the board reads it.
 * @param options - Whether the board has feature edges, and what stops the work when the request is cancelled.
 * @returns A piece for each material and side, keyed by its geometry; none for a circuit without a board.
 */
export const boardPieces = async (
  units: UnitCache,
  circuitJson: readonly ResolverElement[],
  { includeEdges, signal }: { includeEdges: boolean; signal: AbortSignal },
): Promise<KeyedPiece[]> => {
  const boards = circuitJson.filter(({ type }) => type === 'pcb_board');
  const plain = circuitJson.map((element) =>
    element.type === 'pcb_board'
      ? Object.fromEntries(Object.entries(element).filter(([name]) => !boardColorField.test(name)))
      : element,
  );
  const pieces: KeyedPiece[] = [];
  /* oxlint-disable no-await-in-loop -- The boards share one engine on one thread. */
  for (const [index, board] of boards.entries()) {
    const { value: body } = await units.unit('board', [index, plain], async (): Promise<BoardBody> => {
      const { boardSurfacesOf } = await import('#engine/board-geometry.js');
      const built = await boardSurfacesOf(circuitJson, board, { units, signal });
      const surfaces = built.map(({ key, surface, side, opening, positions, normals, coordinates, indices }) => ({
        key,
        surface,
        side,
        ...(opening ? { opening } : {}),
        attributes: Object.fromEntries([
          ['POSITION', { ...vertexDataOf('VEC3', positions), ...boundsOf(positions) }],
          ['NORMAL', vertexDataOf('VEC3', normals)],
          ...(coordinates ? [['TEXCOORD_0', vertexDataOf('VEC2', coordinates)] as const] : []),
        ]),
        indices: vertexDataOf('SCALAR', indices),
      }));
      return {
        surfaces,
        byteLength: surfaces
          .flatMap(({ attributes, indices }) => [...Object.values(attributes), indices])
          .reduce((total, { bytes }) => total + bytes.byteLength, 0),
      };
    });
    const { places, primitives: styles } = await boardStyleOf(units, board, body.surfaces);
    let core: KeyedPiece | undefined;
    for (const [at, place] of places.entries()) {
      const { key, surface, attributes, indices } = body.surfaces[place]!;
      const { material, extras } = styles[at]!;
      const primitive: PiecePrimitive = {
        mode: 4,
        attributes,
        ...(indices ? { indices } : {}),
        ...(material ? { material } : {}),
        ...(extras ? { extras } : {}),
      };
      const piece = { key, piece: { primitives: [primitive], byteLength: 0 } };
      pieces.push(piece);
      core = surface === 'core' ? piece : core;
    }
    // The board's core (its outline and holes) gets feature edges; copper, mask, finish and silkscreen get none, as
    // their outlines would be most of the lines and read as noise.
    if (includeEdges && core) {
      pieces.push(await pieceEdges(units, core));
    }
  }
  /* oxlint-enable no-await-in-loop */
  return pieces;
};

// =============================================================================
// Shapes
// =============================================================================

/** What a refused or failed request inside a conversion came to. */
export type OfflineOutcome<Value> = {
  readonly value: Value;
  readonly issues: readonly KernelIssue[];
  readonly failures: ReadonlySet<string>;
};

/** What modelling a board's parts needs of the kernel. */
export type PartsServices = {
  readonly units: UnitCache;
  /** Converts circuit JSON to a GLB. */
  readonly convert: (elements: readonly ResolverElement[]) => Promise<unknown>;
  /** Runs a task with every request but local ones refused. */
  readonly offline: <Value>(task: () => Promise<Value>) => Promise<OfflineOutcome<Value>>;
  /** Makes the circuit's model references local, given what conversions have shown so far. */
  readonly resolve: (known: ConversionFindings) => Promise<ResolvedModels>;
  readonly appearanceOf: (input: readonly ResolverElement[]) => Promise<ReadonlyMap<string, PartAppearance>>;
  /** Stops the work when the request is cancelled. */
  readonly signal: AbortSignal;
};

/** What converting a board's parts has shown of them: the models that do not load, draw nothing or miss their copper. */
export type ConversionFindings = {
  /** Model references, as {@link normalizeModelUrl} spells them. */
  readonly failed: ReadonlySet<string>;
  /** By `cad_component_id`. */
  readonly bodiless: ReadonlySet<string>;
  /** The residuals in millimetres, by `cad_component_id`. */
  readonly misaligned: ReadonlyMap<string, number>;
};

/** One part's body at the origin. */
type Shape = {
  /** `undefined` when the converter draws nothing for the part. */
  readonly piece: Piece | undefined;
  /** Where the converter put it: at the origin, but for a part whose shape depends on its place. */
  readonly translation: Translation;
  /** Whether the converter drew its box for a model that did not load. */
  readonly isUnloadedBox: boolean;
  /** Whether a model the converter asked for could not be read. */
  readonly hasFailed: boolean;
  readonly issues: readonly KernelIssue[];
  readonly byteLength: number;
};

// A part body the converter drew from nothing: when a model it was handed does not load (a GLB or STEP it cannot
// read), it draws one translucent box (`createBoxMesh`) in the part's place. A model the part asked to show
// translucent is not one, and neither is a loaded model whose own materials are translucent. The box is told apart by
// both marks the converter gives a meshless part (circuit-json-to-gltf `addMaterialFromColor` with `makeTransparent`):
// its material (blended, alpha 0.5, metalness 0.05, roughness 0.95, untextured) and its geometry (a single primitive
// whose vertices are exactly the eight corners of its bounds). A loaded model keeps its own materials.
const meshlessMaterial = {
  alpha: 0.5,
  metallic: 0.05,
  roughness: 0.95,
} as const;
const isUnloadedModelBox = (node: Node): boolean => {
  const primitives = node.getMesh()?.listPrimitives() ?? [];
  const [primitive] = primitives;
  const material = primitive?.getMaterial();
  const position = primitive?.getAttribute('POSITION');
  if (
    primitives.length !== 1 ||
    !material ||
    !position ||
    material.getAlphaMode() !== 'BLEND' ||
    material.getAlpha() !== meshlessMaterial.alpha ||
    material.getMetallicFactor() !== meshlessMaterial.metallic ||
    material.getRoughnessFactor() !== meshlessMaterial.roughness ||
    material.getBaseColorTexture() !== null
  ) {
    return false;
  }
  const min = position.getMin([]);
  const max = position.getMax([]);
  const corners = new Set<string>();
  const vertex: number[] = [];
  for (let index = 0; index < position.getCount(); index++) {
    position.getElement(index, vertex);
    if (vertex.some((value, axis) => value !== min[axis] && value !== max[axis])) {
      return false;
    }
    corners.add(vertex.join(','));
  }
  return corners.size === 8;
};

const convertedDocument = async (
  elements: readonly ResolverElement[],
  { convert }: Pick<PartsServices, 'convert'>,
): Promise<Document> => {
  const glb = await convert(elements);
  if (!(glb instanceof ArrayBuffer)) {
    throw new TypeError('circuit-json-to-gltf did not return binary GLB bytes.');
  }
  return boardIo().readBinary(new Uint8Array(glb));
};

/** Gives converted bodies their materials, smooth seams and single vertices. */
const finishBodies = async (
  document: Document,
  nodes: readonly Node[],
  appearance: PartAppearance | undefined,
): Promise<void> => {
  const { applyPartAppearances } = await import('#engine/presentation-materials.js');
  markClosedMeshesSingleSided(document);
  applyPartAppearances(document, nodes, () => appearance);
  compactGeometry(document);
};

const modelledShape = async (
  { elements, appearance, position }: ShapeSource,
  services: PartsServices,
): Promise<Shape> => {
  const { value, issues, failures } = await services.offline(async () => {
    const document = await convertedDocument(elements, services);
    const node = document
      .getRoot()
      .listNodes()
      .find((candidate) => {
        const metadata: unknown = candidate.getMesh() ? Reflect.get(candidate.getExtras(), 'tscircuit') : undefined;
        return isRecordObject(metadata) && typeof metadata['cad_component_id'] === 'string';
      });
    if (!node) {
      return undefined;
    }
    for (const other of document.getRoot().listNodes()) {
      if (other !== node && other.getMesh()) {
        other.getMesh()!.dispose();
        other.dispose();
      }
    }
    const isUnloadedBox = isUnloadedModelBox(node);
    await finishBodies(document, [node], appearance);
    const [placed] = await piecesOfDocument(document);
    return { isUnloadedBox, ...placed! };
  });
  return {
    piece: value?.piece,
    translation: position ? [0, 0, 0] : (value?.translation ?? [0, 0, 0]),
    isUnloadedBox: value?.isUnloadedBox === true,
    hasFailed: failures.size > 0,
    issues,
    byteLength: value?.piece.byteLength ?? 0,
  };
};

// =============================================================================
// Copper and markings under and on a shape
// =============================================================================

/** How a shape stands on its part's copper (`engine/alignment.ts`), or `undefined` when its copper cannot be read. */
const alignmentOf = async (
  shape: Keyed<Shape>,
  {
    pads,
    source,
    isBottom,
    thickness,
    services: { units, offline },
  }: {
    pads: readonly ResolverElement[];
    source: ShapeSource;
    isBottom: boolean;
    /** The board's. */
    thickness: number;
    services: PartsServices;
  },
): Promise<PartAlignment | undefined> => {
  const { boardMeshOfNode, measureAlignment, partCopper } = await import('#engine/alignment.js');
  const { regionFrom } = await import('#engine/part-source.js');
  const copper = partCopper(pads);
  const { piece, translation } = shape.value;
  if (!copper || !piece) {
    return undefined;
  }
  const { position = { x: 0, y: 0 } } = source;
  const seen = {
    drills: copper.drills.map((region) => regionFrom(region, position)),
    pads: copper.pads.map((region) => regionFrom(region, position)),
  };
  // A part's own place is on the surface it stands on.
  const surface = source.position ? 0 : ((isBottom ? -1 : 1) * thickness) / 2;
  const { value } = await units.unit('alignment', [shape.key, seen, surface, isBottom, thickness], async () => {
    const { value: body } = await offline(async () => documentOfPiece({ key: shape.key, piece }));
    const mesh = boardMeshOfNode(body.node.setTranslation([...translation]));
    return {
      alignment: measureAlignment(mesh, seen, { surface, inward: isBottom ? 1 : -1, thickness }),
      byteLength: 64,
    };
  });
  return value.alignment;
};

type Marking = { readonly marking: PartMarking | undefined; readonly piece: Piece; readonly byteLength: number };

/** The ink on a shape's top face, in the part's own frame. */
const markingOf = async (
  shape: Keyed<Shape>,
  {
    cad,
    authored,
    source,
    pcbComponent,
    pads,
    ports,
    position,
    services: { units, offline },
  }: {
    cad: ResolverElement;
    /** The part's element before its model was made local, whose URL names the model's library. */
    authored: ResolverElement;
    source: ResolverElement;
    pcbComponent: ResolverElement | undefined;
    pads: readonly ResolverElement[];
    /** The source port of each `pcb_port`. */
    ports: ReadonlyMap<string, ResolverElement>;
    position: Point | undefined;
    services: PartsServices;
  },
): Promise<Keyed<Marking> | undefined> => {
  const { addPartMarkings, markingElements } = await import('#engine/markings.js');
  const { onGrid } = await import('#engine/part-source.js');
  const { piece, translation } = shape.value;
  const elements =
    piece &&
    markingElements({
      cad,
      authored,
      source,
      pcbComponent,
      pads: pads.map((pad) => ({
        pad: {
          ...pad,
          x: onGrid((numberField(pad, 'x') ?? Number.NaN) - (position?.x ?? 0)),
          y: onGrid((numberField(pad, 'y') ?? Number.NaN) - (position?.y ?? 0)),
        },
        port: ports.get(stringField(pad, 'pcb_port_id') ?? ''),
      })),
    });
  if (!elements) {
    return undefined;
  }
  return units.unit('marking', [shape.key, elements], async () => {
    const {
      value: { document, node },
    } = await offline(async () => documentOfPiece({ key: shape.key, piece }));
    node.setTranslation([...translation]).setExtras(elements.nodeExtras);
    const drawn: Node[] = [];
    const [decision] = await addPartMarkings(
      document,
      { addChild: (marking) => drawn.push(marking) },
      { input: elements.input, nodes: [node], authored: elements.authored },
    );
    const [ink] = drawn;
    if (!ink || !decision || !('marked' in decision)) {
      return { marking: undefined, piece: nothingDrawn, byteLength: 0 };
    }
    node.getMesh()?.dispose();
    node.dispose();
    compactGeometry(document);
    const metadata = Reflect.get(ink.getExtras(), 'tscircuit') as { marking: PartMarking };
    const [placed] = await piecesOfDocument(document);
    return { marking: metadata.marking, piece: placed!.piece, byteLength: placed!.piece.byteLength };
  });
};

// =============================================================================
// Parts
// =============================================================================

/** Something of the circuit in the scene. */
export type PlacedBody = {
  readonly name: string | undefined;
  /** Y-up millimetres, as the converter places a part. */
  readonly translation: Translation;
  readonly body: KeyedPiece;
  /** What the node says of itself (`extras`), besides Tau's own. */
  readonly extras: Readonly<Record<string, unknown>>;
  /** The `pcb_component_id` of the part it shows. */
  readonly component?: string;
};

/** A board's parts, their markings and what else the converter draws, and the warnings of modelling them. */
export type PlacedParts = {
  readonly bodies: readonly PlacedBody[];
  readonly markings: readonly PlacedBody[];
  readonly issues: readonly KernelIssue[];
};

// Whether a part with no node is one the converter was to draw from its footprint string alone (no model, no JSCAD)
// and is not copper only: its kind has a body (`genericBodyOf`) and it is more than one lone pad or hole.
const takesGenericBody = async (
  element: ResolverElement,
  {
    circuitJson,
    own,
    ftype,
  }: { circuitJson: readonly ResolverElement[]; own: readonly ResolverElement[]; ftype: string | undefined },
): Promise<boolean> => {
  const pcbComponentId = stringField(element, 'pcb_component_id');
  if (
    pcbComponentId === undefined ||
    modelReferenceOf(element) !== undefined ||
    Boolean(Reflect.get(element, 'model_jscad'))
  ) {
    return false;
  }
  const { genericBodyOf } = await import('#engine/generic-body.js');
  const copper = own.filter((part) => part.type === 'pcb_smtpad' || part.type === 'pcb_plated_hole').length;
  const lonePad = copper <= 1 && !own.some((part) => part.type.startsWith('pcb_courtyard'));
  return !lonePad && genericBodyOf([...circuitJson], pcbComponentId, { ftype }) !== undefined;
};

// Footprint strings the converter drew no body for, kept for the life of the module so a later board gives their parts
// the generic body on its first pass. Learned from the converter's output only.
const bodilessFootprints = new Set<string>();

// The parts whose footprint string an earlier conversion drew no body for.
const knownBodiless = (circuitJson: readonly ResolverElement[]): Set<string> =>
  new Set(
    circuitJson.flatMap((element) => {
      const footprint = element.type === 'cad_component' ? stringField(element, 'footprinter_string') : undefined;
      const id = stringField(element, 'cad_component_id');
      return footprint !== undefined && id !== undefined && bodilessFootprints.has(footprint) ? [id] : [];
    }),
  );

const foldTypes = new Set(['pcb_board', 'pcb_bend', 'pcb_stiffener']);
const otherTypes = new Set(['pcb_stiffener', 'cad_sticker', 'cad_cable']);

/** What the converter draws besides parts and boards: stiffeners, stickers and cables, with their materials. */
const otherBodies = async (
  input: readonly ResolverElement[],
  services: PartsServices,
): Promise<{ bodies: PlacedBody[]; issues: readonly KernelIssue[] }> => {
  if (!input.some(({ type }) => otherTypes.has(type))) {
    return { bodies: [], issues: [] };
  }
  const elements = input.filter(({ type }) => type !== 'cad_component');
  const boards = elements.filter(({ type }) => type === 'pcb_board');
  // The converter's board slab: the root mesh spanning a board's outline and thickness (the converter names it
  // generically, so it is matched by size, not name).
  const isBoardSlab = (node: Node): boolean => {
    const bounds = node
      .getMesh()
      ?.listPrimitives()
      .map((primitive) => {
        const position = primitive.getAttribute('POSITION');
        return position && { min: position.getMin([]), max: position.getMax([]) };
      })
      .filter((extent) => extent !== null);
    if (!bounds || bounds.length === 0) {
      return false;
    }
    const size = [0, 1, 2].map(
      (axis) => Math.max(...bounds.map(({ max }) => max[axis]!)) - Math.min(...bounds.map(({ min }) => min[axis]!)),
    );
    return boards.some(
      (board) =>
        Math.abs(size[0]! - (numberField(board, 'width') ?? Number.NaN)) < 0.5 &&
        Math.abs(size[2]! - (numberField(board, 'height') ?? Number.NaN)) < 0.5 &&
        Math.abs(size[1]! - (numberField(board, 'thickness') ?? 1.6)) < 0.2,
    );
  };
  const { key, value } = await services.units.unit('others', elements, async () => {
    const converted = await services.offline(async () => {
      const document = await convertedDocument(elements, services);
      for (const node of document.getRoot().listNodes()) {
        if (node.getMesh() && (isBoardSlab(node) || node.getName() === converterViaPlatingName)) {
          node.getMesh()!.dispose();
          node.dispose();
        }
      }
      await finishBodies(document, document.getRoot().listNodes(), undefined);
      return piecesOfDocument(document);
    });
    return {
      placed: converted.value,
      issues: converted.issues,
      byteLength: converted.value.reduce((total, { piece }) => total + piece.byteLength, 0),
    };
  });
  return {
    bodies: value.placed.map(({ name, translation = [0, 0, 0], piece, extras = {} }, index) => ({
      name,
      translation,
      extras,
      body: { key: `${key}/${String(index)}`, piece },
    })),
    issues: value.issues,
  };
};

const urlOf = ({ details }: KernelIssue): unknown => (isRecordObject(details) ? details['url'] : undefined);

/**
 * Models a board's parts, each distinct one once. A model that does not load, a part the converter draws nothing for
 * and a checked model that misses its own copper are each modelled again as the resolver replaces them, with a warning.
 * Each pass finds strictly fewer, so the passes end.
 *
 * @param circuitJson - The settled circuit, as far as the board reads it.
 * @param services - The units held and the kernel's converter, resolver and request guard.
 * @returns The parts where they lie, with every warning of modelling them.
 */
export const placedPartsOf = async (
  circuitJson: readonly ResolverElement[],
  services: PartsServices,
): Promise<PlacedParts> => {
  const { shapeSourceOf } = await import('#engine/part-source.js');
  const { units, signal } = services;
  const byId = (type: string): Map<string, ResolverElement> =>
    new Map(
      circuitJson
        .filter((element) => element.type === type)
        .map((element) => [stringField(element, `${type}_id`) ?? '', element]),
    );
  const sources = byId('source_component');
  const pcbComponents = byId('pcb_component');
  const authored = byId('cad_component');
  const sourcePorts = byId('source_port');
  const ports = new Map(
    [...byId('pcb_port')].flatMap(([id, port]) => {
      const source = sourcePorts.get(stringField(port, 'source_port_id') ?? '');
      return source ? [[id, source] as const] : [];
    }),
  );
  const ownElements = Map.groupBy(
    circuitJson.filter(({ type }) => type.startsWith('pcb_')),
    (element) => stringField(element, 'pcb_component_id'),
  );
  const board = circuitJson.find(({ type }) => type === 'pcb_board');
  const thickness = numberField(board, 'thickness') ?? 1.6;

  const pass = async (known: ConversionFindings): Promise<PlacedParts> => {
    const resolved = await services.resolve(known);
    const { input, passThrough, alignmentChecked } = resolved;
    const appearances = await services.appearanceOf(input);
    const folds = input.some(({ type }) => type === 'pcb_bend') ? input.filter(({ type }) => foldTypes.has(type)) : [];
    const found = { failed: new Set<string>(), bodiless: new Set<string>(), misaligned: new Map<string, number>() };
    const issues: KernelIssue[] = [];
    const bodies: PlacedBody[] = [];
    const markings: PlacedBody[] = [];

    /* oxlint-disable no-await-in-loop -- The converter is one engine on one thread; a cancelled request stops between parts. */
    for (const cad of input) {
      if (cad.type !== 'cad_component') {
        continue;
      }
      signal.throwIfAborted();
      const id = stringField(cad, 'cad_component_id') ?? '';
      const component = stringField(cad, 'pcb_component_id');
      const pcbComponent = component === undefined ? undefined : pcbComponents.get(component);
      const own = ownElements.get(component) ?? [];
      const source = sources.get(stringField(cad, 'source_component_id') ?? '');
      const name = stringField(source, 'name');
      const reference = modelReferenceOf(cad);
      const url = reference && normalizeModelUrl(reference.url);
      const passedOn = url !== undefined && passThrough.has(url) ? url : undefined;
      const shapeSource = shapeSourceOf(cad, {
        pcbComponent,
        folds,
        board,
        appearance: name === undefined ? undefined : appearances.get(name),
      });
      let shape: Keyed<Shape>;
      try {
        const { elements, appearance } = shapeSource;
        shape = await units.unit('shape', [elements, appearance], async () => modelledShape(shapeSource, services));
      } catch (error) {
        signal.throwIfAborted();
        // The converter rejects a malformed OBJ, STL or glTF, which the resolver then replaces.
        if (passedOn === undefined || known.failed.has(passedOn)) {
          throw error;
        }
        found.failed.add(passedOn);
        continue;
      }
      const { piece, translation, isUnloadedBox, hasFailed } = shape.value;
      issues.push(...shape.value.issues);
      const isTranslucent = Reflect.get(cad, 'show_as_translucent_model') === true;
      if (
        passedOn !== undefined &&
        !known.failed.has(passedOn) &&
        (hasFailed || !piece || (isUnloadedBox && !isTranslucent))
      ) {
        found.failed.add(passedOn);
        continue;
      }
      if (!piece) {
        const footprint = stringField(cad, 'footprinter_string');
        if (
          footprint !== undefined &&
          (await takesGenericBody(cad, { circuitJson, own, ftype: stringField(source, 'ftype') }))
        ) {
          found.bodiless.add(id);
          bodilessFootprints.add(footprint);
        }
        continue;
      }
      const isBottom = stringField(pcbComponent, 'layer') === 'bottom';
      if (alignmentChecked.has(id) && component !== undefined && Reflect.get(cad, 'is_on_folded_board') !== true) {
        const alignment = await alignmentOf(shape, { pads: own, source: shapeSource, isBottom, thickness, services });
        if (alignment && alignment.rule !== 'unjudged' && !alignment.aligned && !known.misaligned.has(id)) {
          found.misaligned.set(id, alignment.residual);
          continue;
        }
      }
      const { position } = shapeSource;
      const at: Translation = position ? [-position.x || 0, position.z, position.y] : translation;
      bodies.push({
        name,
        translation: at,
        body: { key: shape.key, piece },
        extras: {
          tscircuit: Object.fromEntries([
            ...['cad_component_id', 'source_component_id', 'pcb_component_id'].map((key) => [
              key,
              stringField(cad, key),
            ]),
            ['componentName', name],
          ]),
        },
        ...(component === undefined ? {} : { component }),
      });
      const marking =
        source &&
        (await markingOf(shape, {
          cad,
          authored: authored.get(id) ?? cad,
          source,
          pcbComponent,
          pads: own.filter(({ type }) => type === 'pcb_smtpad' || type === 'pcb_plated_hole'),
          ports,
          position,
          services,
        }));
      if (marking?.value.marking) {
        const { part: _part, pin1, ...drawn } = marking.value.marking;
        const part = name ?? '';
        markings.push({
          name: `${part} marking`,
          translation: position ? at : [0, 0, 0],
          body: { key: marking.key, piece: marking.value.piece },
          extras: {
            tscircuit: {
              marking: {
                // The shape's markings know it by the id its elements carry; the board's part goes by its own.
                ...drawn,
                part,
                // eslint-disable-next-line @typescript-eslint/naming-convention -- circuit JSON's own id key, as on the part node.
                ...(component === undefined ? {} : { pcb_component_id: component }),
                ...(pin1 ? { pin1: [pin1[0] + (position?.x ?? 0), pin1[1] + (position?.y ?? 0)] } : {}),
              },
            },
          },
          ...(component === undefined ? {} : { component }),
        });
      }
    }
    /* oxlint-enable no-await-in-loop */

    const newly = {
      failed: [...found.failed].filter((url) => !known.failed.has(url)),
      bodiless: [...found.bodiless].filter((id) => !known.bodiless.has(id)),
      misaligned: [...found.misaligned].filter(([id]) => !known.misaligned.has(id)),
    };
    if (newly.failed.length > 0 || newly.bodiless.length > 0 || newly.misaligned.length > 0) {
      return pass({
        failed: new Set([...known.failed, ...newly.failed]),
        bodiless: new Set([...known.bodiless, ...newly.bodiless]),
        misaligned: new Map([...known.misaligned, ...newly.misaligned]),
      });
    }
    signal.throwIfAborted();
    const others = await otherBodies(input, services);
    // The resolver names each model it replaced once, by part; the trap does not repeat those URLs, nor say one twice.
    const refused = new Map(
      [...issues, ...others.issues]
        .filter((issue) => {
          const url = urlOf(issue);
          return typeof url !== 'string' || !resolved.reported.has(normalizeModelUrl(url));
        })
        .map((issue) => [issue.message, issue]),
    );
    return {
      bodies: [...bodies, ...others.bodies],
      markings,
      issues: [...resolved.issues, ...refused.values()],
    };
  };
  return pass({ failed: new Set(), bodiless: knownBodiless(circuitJson), misaligned: new Map() });
};
