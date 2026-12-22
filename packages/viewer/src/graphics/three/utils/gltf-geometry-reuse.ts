import type { BufferAttribute, BufferGeometry, InterleavedBufferAttribute, Material, Object3D, Texture } from 'three';
import type { GLTF, GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { GltfJson, GltfPrimitive, ParsedGltf } from '#graphics/metadata/gltf-component-manifest.js';
import { getFatLinePrototypeSource } from '#graphics/three/materials/gltf-edges.js';
import { usesMeshoptCompression } from '#graphics/three/utils/gltf-meshopt.js';
import { holdGeometry } from '#graphics/three/utils/shared-geometry.js';

const linesMode = 1;
const trianglesMode = 4;
/* eslint-disable @typescript-eslint/naming-convention -- glTF accessor type names are the format's own identifiers. */
const componentsByType: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
/* eslint-enable @typescript-eslint/naming-convention -- scope ends with the glTF constant. */
/** Bytes per component of each glTF component type. */
const componentBytes: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

/** The presented scene a new file may take geometry from, with the bytes that scene shows now. */
export type HeldGltf = Readonly<{
  scene: Object3D;
  associations: ReadonlyMap<Object3D | Material | Texture, { meshes?: number; primitives?: number } | undefined>;
  parsed: ParsedGltf;
  /** Whether LINES geometry still holds the loader's vertices; false once they were updated in place. */
  linesReusable: boolean;
}>;

type HeldPrimitive = {
  readonly key: string;
  readonly primitive: GltfPrimitive;
  readonly geometry: BufferGeometry;
  /** The de-indexed geometry drawn for a LINES primitive; `geometry` is then its never-drawn source. */
  readonly fatLine?: LineSegmentsGeometry;
};

/** What a new file takes from the presented scene; nothing is held or changed until {@link loadGltfWithReuse}. */
export type GltfGeometryReuse = Readonly<{
  parsed: ParsedGltf;
  /** Adopted loader geometry by the loader's own primitive key. */
  geometries: ReadonlyMap<string, BufferGeometry>;
  /** The new primitive each adopted geometry stands for. */
  primitives: ReadonlyMap<BufferGeometry, GltfPrimitive>;
  /** Drawn fat-line geometry by the source geometry it was de-indexed from. */
  fatLines: ReadonlyMap<BufferGeometry, LineSegmentsGeometry>;
}>;

/** The kernel's `extras.tau.digest` of a primitive: equal digests name equal vertex and index data. */
function primitiveDigest(primitive: GltfPrimitive): string | undefined {
  const tau: unknown = primitive.extras?.['tau'];
  const digest: unknown = typeof tau === 'object' && tau !== null && 'digest' in tau ? tau.digest : undefined;
  return typeof digest === 'string' && digest !== '' ? digest : undefined;
}

/** `GLTFParser.primitiveCache`'s key. A loader that changes it finds no entry and loads the primitive itself. */
function primitiveCacheKey({ attributes = {}, indices, mode }: GltfPrimitive): string {
  const names = Object.keys(attributes).sort();
  return `${indices}:${names.map((name) => `${name}:${attributes[name]};`).join('')}:${mode}`;
}

/** Only one embedded buffer, read as stored, can be compared and sliced without the loader's extensions. */
function hasPlainStorage(json: GltfJson): boolean {
  const { buffers, skins } = json as { buffers?: ReadonlyArray<{ uri?: string }>; skins?: unknown[] };
  return (
    buffers?.length === 1 &&
    buffers[0]?.uri === undefined &&
    !skins?.length &&
    !usesMeshoptCompression(json as Parameters<typeof usesMeshoptCompression>[0]) &&
    (json.bufferViews ?? []).every((view) => !('extensions' in view) && (!('buffer' in view) || view.buffer === 0))
  );
}

/** A primitive the loader turns into one plain geometry of its accessors. */
function isPlainPrimitive(primitive: GltfPrimitive): boolean {
  return (
    (primitive.mode === undefined || primitive.mode === trianglesMode || primitive.mode === linesMode) &&
    !('targets' in primitive) &&
    !('extensions' in primitive) &&
    primitive.attributes?.['POSITION'] !== undefined
  );
}

type AccessorWindow = Readonly<{ layout: string; start: number; length: number }>;

/** The bytes the loader reads for an accessor, and the layout it reads them with. */
function accessorWindow({ json, bin }: ParsedGltf, accessorIndex: number): AccessorWindow | undefined {
  const accessor = json.accessors?.[accessorIndex];
  const view = accessor?.bufferView === undefined ? undefined : json.bufferViews?.[accessor.bufferView];
  const itemBytes = (componentsByType[accessor?.type ?? ''] ?? 0) * (componentBytes[accessor?.componentType ?? 0] ?? 0);
  if (!accessor || !view || itemBytes === 0 || 'sparse' in accessor) {
    return undefined;
  }
  const offset = accessor.byteOffset ?? 0;
  const interleaved = view.byteStride !== undefined && view.byteStride !== 0 && view.byteStride !== itemBytes;
  const stride = interleaved ? view.byteStride! : itemBytes;
  // Interleaved attributes share one window over whole elements, as the loader's interleaved buffer does.
  const within = interleaved ? offset % stride : 0;
  const start = (view.byteOffset ?? 0) + offset - within;
  const length = accessor.count * stride;
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(length) || start + length > bin.byteLength) {
    return undefined;
  }
  const { count, componentType, type, normalized = false, min, max } = accessor;
  return {
    layout: JSON.stringify([count, componentType, type, normalized, min, max, stride, within, interleaved]),
    start,
    length,
  };
}

function sameBytes(left: Uint8Array<ArrayBuffer>, right: Uint8Array<ArrayBuffer>): boolean {
  if (left.byteLength !== right.byteLength) {
    return false;
  }
  const isWordAligned = [left.byteOffset, right.byteOffset, left.byteLength].every((value) => value % 4 === 0);
  const a = isWordAligned ? new Uint32Array(left.buffer, left.byteOffset, left.byteLength / 4) : left;
  const b = isWordAligned ? new Uint32Array(right.buffer, right.byteOffset, right.byteLength / 4) : right;
  // oxlint-disable-next-line unicorn-js/no-for-loop -- Indexed typed-array compare over megabytes.
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) {
      return false;
    }
  }
  return true;
}

/**
 * Compares primitives of two files by what the loader would build from them. A digest only nominates a match: a file
 * edited by a tool that copies `extras` keeps its old digests, and must never show the old shape.
 */
function createPrimitiveComparison(
  held: ParsedGltf,
  next: ParsedGltf,
): (heldPrimitive: GltfPrimitive, nextPrimitive: GltfPrimitive) => boolean {
  // Primitives commonly share a vertex pool, and interleaved attributes one window: compare each pair once.
  const compared = new Map<string, boolean>();
  const sameAccessor = (heldIndex: number, nextIndex: number): boolean => {
    const a = accessorWindow(held, heldIndex);
    const b = accessorWindow(next, nextIndex);
    if (!a || a.layout !== b?.layout) {
      return false;
    }
    const key = `${a.start}:${b.start}:${a.length}`;
    const known = compared.get(key);
    if (known !== undefined) {
      return known;
    }
    const same = sameBytes(
      held.bin.subarray(a.start, a.start + a.length),
      next.bin.subarray(b.start, b.start + b.length),
    );
    compared.set(key, same);
    return same;
  };
  return (a, b) => {
    const names = Object.keys(a.attributes ?? {});
    return (
      (a.mode ?? trianglesMode) === (b.mode ?? trianglesMode) &&
      names.length === Object.keys(b.attributes ?? {}).length &&
      (a.indices === undefined) === (b.indices === undefined) &&
      names.every((name) => {
        const index = b.attributes?.[name];
        return index !== undefined && sameAccessor(a.attributes![name]!, index);
      }) &&
      (a.indices === undefined || sameAccessor(a.indices, b.indices!))
    );
  };
}

const isLoaderGeometry = (geometry: BufferGeometry, primitive: GltfPrimitive): boolean =>
  Object.keys(geometry.attributes).length === Object.keys(primitive.attributes ?? {}).length &&
  (geometry.index === null) === (primitive.indices === undefined);

/** The presented geometries that carry a digest, once each. */
function collectHeldPrimitives({ scene, associations, parsed, linesReusable }: HeldGltf): HeldPrimitive[] {
  const presented = new Set<Object3D>();
  scene.traverse((object) => presented.add(object));
  const byGeometry = new Map<BufferGeometry, HeldPrimitive>();
  const drawnSources = new Set<BufferGeometry>();
  for (const [object, association] of associations) {
    if (
      !('isObject3D' in object) ||
      !presented.has(object) ||
      !('geometry' in object) ||
      association?.meshes === undefined ||
      association.primitives === undefined
    ) {
      continue;
    }
    const primitive = parsed.json.meshes?.[association.meshes]?.primitives?.[association.primitives];
    if (!primitive || !isPlainPrimitive(primitive)) {
      continue;
    }
    const drawn = object.geometry as BufferGeometry;
    const source = getFatLinePrototypeSource(object);
    if (!source) {
      drawnSources.add(drawn);
    }
    const geometry = source ?? drawn;
    if ((primitive.mode === linesMode && !linesReusable) || !isLoaderGeometry(geometry, primitive)) {
      continue;
    }
    byGeometry.set(geometry, {
      key: `${association.meshes}/${association.primitives}`,
      primitive,
      geometry,
      fatLine: source ? (drawn as LineSegmentsGeometry) : undefined,
    });
  }
  // Lines expanded after their scene was presented keep the source in the scene too: its own buffers decide then.
  return [...byGeometry.values()].map((held) =>
    held.fatLine && drawnSources.has(held.geometry) ? { ...held, fatLine: undefined } : held,
  );
}

const attributeStorage = (attribute: BufferAttribute | InterleavedBufferAttribute): WeakKey =>
  'data' in attribute ? attribute.data : attribute;

/**
 * Disposing a geometry frees the buffers of its attributes, which primitives over one vertex pool share. Such a group
 * is therefore adopted whole or not at all: otherwise the old scene's disposal frees buffers the new scene draws.
 */
function dropSplitGroups(scene: Object3D, adopted: Set<BufferGeometry>): void {
  const drawn = new Set<BufferGeometry>();
  scene.traverse((object) => {
    if ('geometry' in object) {
      drawn.add(object.geometry as BufferGeometry);
    }
  });
  const users = new Map<WeakKey, BufferGeometry[]>();
  const storages = new Map<BufferGeometry, WeakKey[]>();
  for (const geometry of drawn) {
    const keys = Object.values(geometry.attributes).map((attribute) => attributeStorage(attribute));
    if (geometry.index) {
      keys.push(geometry.index);
    }
    storages.set(geometry, keys);
    for (const key of keys) {
      const sharing = users.get(key);
      if (sharing) {
        sharing.push(geometry);
      } else {
        users.set(key, [geometry]);
      }
    }
  }
  const refused = [...drawn].filter((geometry) => !adopted.has(geometry));
  const visited = new Set(refused);
  for (let geometry = refused.pop(); geometry; geometry = refused.pop()) {
    adopted.delete(geometry);
    for (const key of storages.get(geometry)!) {
      for (const sharing of users.get(key)!) {
        if (!visited.has(sharing)) {
          visited.add(sharing);
          refused.push(sharing);
        }
      }
    }
  }
}

/**
 * Find the presented geometry a new file's primitives can keep, by `mesh.primitives[].extras.tau.digest`.
 *
 * Read-only. Returns `undefined`, for a full load, when neither file can be compared as stored or nothing matches; a
 * file without digests costs one walk over its primitives.
 *
 * @param held - The presented scene and the file it shows.
 * @param next - The file to present.
 * @returns The geometry to adopt.
 */
export function planGltfGeometryReuse(held: HeldGltf, next: ParsedGltf): GltfGeometryReuse | undefined {
  const candidates = (next.json.meshes ?? []).flatMap(({ primitives = [] }) =>
    primitives.filter((primitive) => isPlainPrimitive(primitive) && primitiveDigest(primitive) !== undefined),
  );
  if (candidates.length === 0 || !hasPlainStorage(next.json) || !hasPlainStorage(held.parsed.json)) {
    return undefined;
  }
  const heldByDigest = new Map<string, HeldPrimitive[]>();
  for (const heldPrimitive of collectHeldPrimitives(held)) {
    const digest = primitiveDigest(heldPrimitive.primitive);
    if (digest !== undefined) {
      const sameDigest = heldByDigest.get(digest);
      if (sameDigest) {
        sameDigest.push(heldPrimitive);
      } else {
        heldByDigest.set(digest, [heldPrimitive]);
      }
    }
  }

  const isSame = createPrimitiveComparison(held.parsed, next);
  const matches = new Map<string, { held: HeldPrimitive; primitive: GltfPrimitive }>();
  for (const primitive of candidates) {
    const key = primitiveCacheKey(primitive);
    if (matches.has(key)) {
      continue;
    }
    const sameDigest = heldByDigest.get(primitiveDigest(primitive)!) ?? [];
    const index = sameDigest.findIndex((candidate) => isSame(candidate.primitive, primitive));
    if (index !== -1) {
      // Taken once: two primitives a fresh load keeps apart must not become one geometry, and so one batch.
      matches.set(key, { held: sameDigest.splice(index, 1)[0]!, primitive });
    }
  }

  const adopted = new Set<BufferGeometry>();
  for (const { held: match } of matches.values()) {
    adopted.add(match.fatLine ?? match.geometry);
  }
  dropSplitGroups(held.scene, adopted);

  const geometries = new Map<string, BufferGeometry>();
  const primitives = new Map<BufferGeometry, GltfPrimitive>();
  const fatLines = new Map<BufferGeometry, LineSegmentsGeometry>();
  for (const [key, { held: match, primitive }] of matches) {
    if (!adopted.has(match.fatLine ?? match.geometry)) {
      continue;
    }
    geometries.set(key, match.geometry);
    primitives.set(match.geometry, primitive);
    if (match.fatLine) {
      fatLines.set(match.geometry, match.fatLine);
    }
  }
  return geometries.size === 0 ? undefined : { parsed: next, geometries, primitives, fatLines };
}

type ReuseParser = {
  readonly cache: { add(key: string, value: unknown): void };
  primitiveCache: Record<string, { primitive: GltfPrimitive; promise: Promise<BufferGeometry> }>;
};

/**
 * Load a file through the ordinary loader, giving it the adopted geometry in place of the primitives it would build.
 * Nodes, transforms, materials and extras all come from the new file. The loaded scene then holds each adopted
 * geometry beside the scene it came from; release both through `releaseGeometry`.
 *
 * The binary chunk is sliced per buffer view rather than copied whole, so adopted primitives cost no copy.
 *
 * @param loader - The loader to parse with.
 * @param reuse - A plan for this file.
 * @returns The loaded file, as `loader.parseAsync` returns it.
 */
export async function loadGltfWithReuse(loader: GLTFLoader, reuse: GltfGeometryReuse): Promise<GLTF> {
  const { json, bin } = reuse.parsed;
  const plugin: Parameters<GLTFLoader['register']>[0] = (parser) => ({
    name: 'TAU_geometry_reuse',
    // The loader clears its caches just before this hook, and reads them for the first time after it.
    _markDefs(): void {
      const { cache, primitiveCache } = parser as unknown as ReuseParser;
      cache.add(
        'buffer:0',
        Promise.resolve({
          byteLength: bin.byteLength,
          slice: (begin = 0, end = bin.byteLength): ArrayBuffer => bin.slice(begin, end).buffer,
        }),
      );
      for (const [key, geometry] of reuse.geometries) {
        primitiveCache[key] = { primitive: reuse.primitives.get(geometry)!, promise: Promise.resolve(geometry) };
      }
    },
  });
  loader.register(plugin);
  let loading: Promise<GLTF>;
  try {
    // The parser takes its plugins synchronously, so no other load can see this one. A parsed file is accepted as is.
    loading = loader.parseAsync(json as unknown as string, '');
  } finally {
    loader.unregister(plugin);
  }
  const gltf = await loading;
  // The presented scene never drew the source of a fat line, so it has no hold on it to share.
  const held = new Set<BufferGeometry>();
  gltf.scene.traverse((object) => {
    if ('geometry' in object) {
      const geometry = object.geometry as BufferGeometry;
      if (reuse.primitives.has(geometry) && !reuse.fatLines.has(geometry)) {
        held.add(geometry);
      }
    }
  });
  for (const geometry of held) {
    holdGeometry(geometry);
  }
  return gltf;
}

/** Give adopted geometry the new file's extras. Call as the new scene replaces the old one, never before. */
export function commitGltfGeometryReuse({ primitives }: GltfGeometryReuse): void {
  for (const [geometry, { extras }] of primitives) {
    geometry.userData = { ...extras };
  }
}
