import {
  admitElectrical,
  electricalSvgAttributes,
  electricalSvgMajorVersion,
  electricalSvgMetadataType,
  isDurableElectricalId,
  serializeElectrical,
} from '@taucad/electrical';
import type {
  ElectricalBoardBinding,
  ElectricalBoardId,
  ElectricalNetId,
  ElectricalPadId,
  ElectricalPourId,
  ElectricalTraceId,
  ElectricalViaId,
  TauElectricalPayload,
} from '@taucad/electrical';
import type {
  GeometryComponentCapabilities,
  GeometryComponentElectrical,
  GeometryComponentManifest,
  GeometryComponentNode,
} from '@taucad/types';
import { tauElectricalExtension } from '@taucad/types/constants';

/**
 * The electrical document's reader: admission from either carrier, the manifest an SVG pane builds from it, and the
 * one typed way to read it back off a manifest (charter D11, I4).
 */

/** The largest document the viewer admits, in bytes; above it the document is ignored (charter D10). */
const maxElectricalBytes = 8 * 1024 * 1024;

/** Documents this module admitted: the only ones {@link electricalDocument} hands back typed (I4). */
const admittedDocuments = new WeakSet<GeometryComponentElectrical>();

/**
 * Admits untrusted text or bytes, warning once when the document is dropped. The picture never depends on it.
 *
 * @param source - The carrier's payload text or bytes.
 * @param carrier - Where it came from, for the warning.
 * @returns The admitted document, or `undefined` with one warning.
 */
const admit = (source: string | Uint8Array<ArrayBuffer>, carrier: 'GLB' | 'SVG'): TauElectricalPayload | undefined => {
  const outcome = admitElectrical(source, { maxBytes: maxElectricalBytes });
  if (outcome.status === 'invalid') {
    const [issue] = outcome.issues;
    console.warn(`Ignoring the ${carrier}'s electrical document: ${issue?.code} ${issue?.message}`, outcome.issues);
    return undefined;
  }
  admittedDocuments.add(outcome.payload);
  return outcome.payload;
};

/** The JSON chunk fields the GLB carrier reads. */
type GltfElectricalJson = {
  readonly extensions?: Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>;
  readonly bufferViews?: ReadonlyArray<{ readonly byteOffset?: number; readonly byteLength: number }>;
};

/**
 * Reads the `TAU_electrical` root extension of a GLB from its JSON chunk and BIN slice. A GLB without the extension
 * is an ordinary model and reads as nothing, silently; one whose extension is unreadable or whose document admission
 * refuses reads as nothing with one warning.
 *
 * @param gltf - The GLB's JSON chunk and BIN chunk.
 * @returns The admitted document, or `undefined`.
 * @public
 */
export const readGltfElectrical = (gltf: {
  readonly json: GltfElectricalJson;
  readonly bin: Uint8Array<ArrayBuffer>;
}): TauElectricalPayload | undefined => {
  const definition: unknown = gltf.json.extensions?.[tauElectricalExtension];
  if (definition === undefined) {
    return undefined;
  }
  // The JSON chunk is untrusted: an extension that is not an object is unreadable, not a failed model.
  if (typeof definition !== 'object' || definition === null || Array.isArray(definition)) {
    console.warn(`Ignoring the GLB's electrical document: ${tauElectricalExtension} is not an object.`);
    return undefined;
  }
  const viewIndex = (definition as Readonly<Record<string, unknown>>)['payloadBufferView'];
  const view = typeof viewIndex === 'number' ? gltf.json.bufferViews?.[viewIndex] : undefined;
  const start = view?.byteOffset ?? 0;
  if (view === undefined || start < 0 || start + view.byteLength > gltf.bin.byteLength) {
    console.warn(`Ignoring the GLB's electrical document: ${tauElectricalExtension} names no bufferView of this GLB.`);
    return undefined;
  }
  const document = admit(gltf.bin.subarray(start, start + view.byteLength), 'GLB');
  if (document !== undefined) {
    boardBindings.set(
      document,
      readBoardBindings(document, (definition as Readonly<Record<string, unknown>>)['boards']),
    );
  }
  return document;
};

/** The board bindings each GLB-admitted document came with: board frame to its node's local space (charter D1). */
const boardBindings = new WeakMap<TauElectricalPayload, ReadonlyMap<ElectricalBoardId, ElectricalBoardBinding>>();

/**
 * The well-formed board bindings of a `TAU_electrical` definition, for the document's own boards. The JSON chunk is
 * untrusted: an entry that names no node index or lacks a matrix of 16 finite numbers is left out, so that board has
 * no 3D frame and is not resolved.
 *
 * @param document - The admitted document.
 * @param boards - The definition's `boards` member.
 * @returns The bindings by board id.
 */
const readBoardBindings = (
  document: TauElectricalPayload,
  boards: unknown,
): ReadonlyMap<ElectricalBoardId, ElectricalBoardBinding> => {
  const bindings = new Map<ElectricalBoardId, ElectricalBoardBinding>();
  if (typeof boards !== 'object' || boards === null || Array.isArray(boards)) {
    return bindings;
  }
  for (const { id } of document.boards) {
    const binding: unknown = Object.hasOwn(boards, id) ? Reflect.get(boards, id) : undefined;
    if (typeof binding !== 'object' || binding === null) {
      continue;
    }
    const node: unknown = Reflect.get(binding, 'node');
    const matrix: unknown = Reflect.get(binding, 'matrix');
    if (
      typeof node === 'number' &&
      Number.isSafeInteger(node) &&
      node >= 0 &&
      Array.isArray(matrix) &&
      matrix.length === 16 &&
      matrix.every((value) => Number.isFinite(value))
    ) {
      bindings.set(id, { node, matrix: matrix.map(Number) });
    }
  }
  return bindings;
};

/**
 * Where a board of a GLB's electrical document sits in the file: the node it is bound to, and the column-major matrix
 * from the board frame (millimetres, z up from the board) to that node's local space. A document admitted from an SVG
 * has no bindings.
 *
 * @param document - An admitted document.
 * @param board - The board; the document's first board by default.
 * @returns The binding, or `undefined` when the carrier declared none for the board.
 * @public
 */
export const electricalBoardBinding = (
  document: TauElectricalPayload,
  board: ElectricalBoardId | undefined = document.boards[0]?.id,
): ElectricalBoardBinding | undefined => (board === undefined ? undefined : boardBindings.get(document)?.get(board));

const metadataSelector = `metadata[${electricalSvgAttributes.electrical}="${electricalSvgMetadataType}"]`;
const metadataOpenTag = /<metadata\b[^>]*\bdata-tau-electrical\s*=\s*["']application\/json["'][^>]*>/u;
const metadataCloseTag = '</metadata>';

/**
 * A raw drawing with every electrical metadata block that holds markup taken out. The canonical text escapes `<`, so a
 * tag inside a block is not the producer's document; left in, it could reshape the drawing as the sanitizer parses it
 * (an `<img>` leaves SVG content in an HTML parser), so it is cut before anything parses the text. Every block is
 * screened, not only the first: a safe block does not vouch for a later one.
 *
 * @param content - The raw SVG text.
 * @returns The text to sanitize, and whether any block was cut for holding markup.
 * @public
 */
export const screenSvgElectrical = (content: string): { readonly content: string; readonly heldMarkup: boolean } => {
  const openTags = new RegExp(metadataOpenTag.source, 'gu');
  let screened = '';
  let kept = 0;
  let heldMarkup = false;
  for (let open = openTags.exec(content); open !== null; open = openTags.exec(content)) {
    const textStart = open.index + open[0].length;
    const next = content.indexOf('<', textStart);
    if (next === -1 || content.startsWith(metadataCloseTag, next)) {
      continue;
    }
    const close = content.indexOf(metadataCloseTag, textStart);
    const end = close === -1 ? content.length : close + metadataCloseTag.length;
    screened += content.slice(kept, open.index);
    kept = end;
    heldMarkup = true;
    openTags.lastIndex = end;
  }
  return heldMarkup ? { content: screened + content.slice(kept), heldMarkup } : { content, heldMarkup };
};

/**
 * Takes the electrical document out of a sanitized PCB drawing. The metadata block is removed from `root` whether or
 * not it is admitted, so its JSON never enters the live DOM; a drawing whose root does not declare the major version
 * this reader understands is left without a warning when it is a plain SVG.
 *
 * @param root - The sanitized drawing's root element; its metadata block is removed.
 * @param screened - What {@link screenSvgElectrical} found in the raw text.
 * @returns The admitted document, or `undefined`.
 * @public
 */
export const extractSvgElectrical = (
  root: Element,
  screened: { readonly heldMarkup: boolean },
): TauElectricalPayload | undefined => {
  const blocks = [...root.querySelectorAll(metadataSelector)];
  for (const block of blocks) {
    block.remove();
  }
  const version = root.getAttribute(electricalSvgAttributes.electrical);
  if (version === null) {
    return undefined;
  }
  if (version !== electricalSvgMajorVersion) {
    console.warn(
      `Ignoring the SVG's electrical document: version ${version} is not supported; this reader understands ${electricalSvgMajorVersion}.`,
    );
    return undefined;
  }
  const [block] = blocks;
  if (block === undefined || blocks.length > 1 || screened.heldMarkup) {
    console.warn(
      `Ignoring the SVG's electrical document: expected one ${metadataSelector} block holding the document's canonical text.`,
    );
    return undefined;
  }
  return admit(block.textContent, 'SVG');
};

/**
 * The admitted document a manifest carries, typed. Only a document this module admitted is returned, so nothing that
 * reached a manifest by another path (a copy across a worker, a hand-built object) is read as admitted (I4).
 *
 * @param manifest - A component manifest, or nothing.
 * @returns The document, or `undefined` when the manifest has none this viewer admitted.
 * @public
 */
export const electricalDocument = (
  manifest: Pick<GeometryComponentManifest, 'electrical'> | undefined,
): TauElectricalPayload | undefined => {
  const document = manifest?.electrical;
  return document !== undefined && isAdmitted(document) ? document : undefined;
};

/**
 * Whether this module admitted a document.
 *
 * @param document - A manifest's document.
 * @returns `true` for a document {@link admit} returned.
 */
const isAdmitted = (document: GeometryComponentElectrical): document is TauElectricalPayload =>
  admittedDocuments.has(document);

/** Whether two distinct admitted documents carry the same canonical bytes, by document pair. */
const evaluationComparisons = new WeakMap<TauElectricalPayload, WeakMap<TauElectricalPayload, boolean>>();

/**
 * Whether two manifests carry the document of one evaluation: the same object, or the same canonical bytes (a GLB
 * and an SVG of one evaluation carry identical bytes, I5).
 *
 * @param previous - The manifest before a change.
 * @param next - The manifest after it.
 * @returns `true` when both carry a document and it is the same evaluation's.
 * @public
 */
export const sameElectricalEvaluation = (
  previous: GeometryComponentManifest | undefined,
  next: GeometryComponentManifest | undefined,
): boolean => {
  const [left, right] = [electricalDocument(previous), electricalDocument(next)];
  if (left === undefined || right === undefined) {
    return false;
  }
  if (left === right) {
    return true;
  }
  // A manifest swap asks this once for every held net; the documents are immutable, so one comparison answers all.
  let compared = evaluationComparisons.get(left);
  if (compared === undefined) {
    compared = new WeakMap();
    evaluationComparisons.set(left, compared);
  }
  let same = compared.get(right);
  if (same === undefined) {
    same = serializeElectrical(left) === serializeElectrical(right);
    compared.set(right, same);
  }
  return same;
};

/**
 * A board feature a selection can hold beside its components: a pad, trace, via or pour.
 *
 * @public
 */
export type ElectricalFeatureId = ElectricalPadId | ElectricalTraceId | ElectricalViaId | ElectricalPourId;

/**
 * Whether an electrical id held by a selection or highlight may survive a change of manifest: a durable id survives
 * when the next document still has it; an evaluation-scoped one (`trace:`, `via:`, `pour:`, `net:~`) only when the
 * next document is the same evaluation (I11).
 *
 * @param id - The held feature or net id.
 * @param manifests - The manifest before the change and after it.
 * @returns Whether to keep the id.
 * @public
 */
export const keepsElectricalId = (
  id: ElectricalFeatureId | ElectricalNetId,
  manifests: { readonly previous: GeometryComponentManifest | undefined; readonly next: GeometryComponentManifest },
): boolean => {
  const document = electricalDocument(manifests.next);
  if (document === undefined || !electricalObjectIds(document).has(id)) {
    return false;
  }
  return isDurableElectricalId(id) || sameElectricalEvaluation(manifests.previous, manifests.next);
};

const objectIdCache = new WeakMap<TauElectricalPayload, ReadonlySet<string>>();

/**
 * Every pad, trace, via, pour and net id of a document.
 *
 * @param document - An admitted document.
 * @returns The ids, as text.
 */
const electricalObjectIds = (document: TauElectricalPayload): ReadonlySet<string> => {
  let ids = objectIdCache.get(document);
  if (ids === undefined) {
    ids = new Set<string>([
      ...document.pads.map(({ id }) => id),
      ...document.nets.map(({ id }) => id),
      ...document.traces.map(({ id }) => id),
      ...document.vias.map(({ id }) => id),
      ...document.pours.map(({ id }) => id),
    ]);
    objectIdCache.set(document, ids);
  }
  return ids;
};

/**
 * Attaches an admitted document to a manifest.
 *
 * @param manifest - The manifest.
 * @param document - The admitted document, or nothing.
 * @returns The manifest with `electrical` set, or the same manifest when there is no document.
 * @public
 */
export const withElectrical = (
  manifest: GeometryComponentManifest,
  document: TauElectricalPayload | undefined,
): GeometryComponentManifest => (document === undefined ? manifest : { ...manifest, electrical: document });

/** A drawing's parts can be selected and hovered; hiding, isolating, fading and framing belong to the 3D view. */
const drawingCapabilities: GeometryComponentCapabilities = {
  canHide: false,
  canIsolate: false,
  canFocus: false,
  canAdjustOpacity: false,
  hasDrawings: false,
  hasPreciseTopology: false,
  exports: [],
};

const rootId = 'root';

/**
 * The component manifest a PCB drawing builds from its electrical document, used only while the unit has no glTF
 * manifest (charter D11): one row per placed part, named by its designator, with the same ids the GLB's topology
 * uses. It declares no hide, isolate, opacity or focus capability, so the part menu does not offer them for a drawing.
 *
 * @param document - The admitted document.
 * @param options - The source file and artifact key the unit is named by.
 * @returns The manifest, carrying the document.
 * @public
 */
export const createElectricalComponentManifest = (
  document: TauElectricalPayload,
  options: Readonly<{ sourceFile?: string; geometryHash?: string }> = {},
): GeometryComponentManifest => {
  const nodesById: Record<string, GeometryComponentNode> = {};
  const childIds: string[] = [];
  for (const component of document.components) {
    const name = component.refdes;
    childIds.push(component.id);
    nodesById[component.id] = {
      id: component.id,
      name,
      kind: 'part',
      selector: component.id,
      parentId: rootId,
      childIds: [],
      depth: 1,
      path: ['Model', name],
      meshNodeIndices: [],
      primitiveIndices: [],
      materialIndices: [],
      capabilities: drawingCapabilities,
      ...(options.sourceFile === undefined
        ? {}
        : {
            reference: {
              scheme: 'tau-cad',
              filePath: options.sourceFile,
              componentId: component.id,
              selector: component.id,
              ...(options.geometryHash === undefined ? {} : { geometryHash: options.geometryHash }),
              label: name,
              kind: 'part',
            },
          }),
    };
  }
  nodesById[rootId] = {
    id: rootId,
    name: 'Model',
    kind: 'model',
    selector: 'root',
    childIds,
    depth: 0,
    path: ['Model'],
    meshNodeIndices: [],
    primitiveIndices: [],
    materialIndices: [],
    capabilities: drawingCapabilities,
  };
  return {
    schemaVersion: 1,
    ...(options.sourceFile === undefined ? {} : { sourceFile: options.sourceFile }),
    ...(options.geometryHash === undefined ? {} : { geometryHash: options.geometryHash }),
    rootId,
    nodeOrder: [rootId, ...childIds],
    nodesById,
    capabilities: drawingCapabilities,
    electrical: document,
  };
};
