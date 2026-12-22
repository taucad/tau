/**
 * Writes a board's GLB from geometry that was built and kept apart: each part's body, each marking and the board itself
 * are {@link Piece}s whose bytes are copied as they are, once however many parts share them. Where a piece lies, what
 * it is called and what the file says of it are given at assembly, so none of them is a reason to build geometry again.
 *
 * Every primitive says which geometry it holds (`extras.tau.digest`) and every node what it is (`extras.tau.id`), so a
 * reader that holds the file before an edit can tell what the edit left as it was.
 *
 * It lives in the lazily loaded engine so the toolkit stays small.
 */

type Json = boolean | number | string | readonly Json[] | JsonObject;
// oxlint-disable-next-line typescript/consistent-indexed-object-style -- A `Record` cannot refer to itself.
type JsonObject = { readonly [key: string]: Json | undefined };

/** Vertex or index data as it is stored: its bytes and how to read them, as a glTF accessor and its view say it. */
export type VertexData = {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly byteStride?: number;
  readonly componentType: number;
  readonly type: string;
  readonly count: number;
  readonly normalized?: boolean;
  readonly min?: readonly number[];
  readonly max?: readonly number[];
};

/** An image and how it is sampled. */
type PieceTexture = {
  readonly sampler?: JsonObject;
  readonly image: { readonly name?: string; readonly mimeType: string; readonly bytes: Uint8Array<ArrayBuffer> };
};

/** A glTF material whose texture references count in its own `textures`. */
export type PieceMaterial = { readonly json: JsonObject; readonly textures: readonly PieceTexture[] };

/** One primitive with nothing of the file it is written to. */
export type PiecePrimitive = {
  readonly mode: number;
  readonly attributes: Readonly<Record<string, VertexData>>;
  readonly indices?: VertexData;
  readonly material?: PieceMaterial;
  readonly extras?: JsonObject;
};

/** Geometry that is built, kept and placed as one. */
export type Piece = { readonly primitives: readonly PiecePrimitive[]; readonly byteLength: number };

type GltfPrimitive = {
  readonly mode?: number;
  readonly attributes: Readonly<Record<string, number>>;
  readonly indices?: number;
  readonly material?: number;
  readonly extras?: JsonObject;
};
type GltfJson = {
  readonly accessors?: ReadonlyArray<
    Omit<VertexData, 'bytes' | 'byteStride'> & { bufferView?: number; byteOffset?: number }
  >;
  readonly bufferViews?: ReadonlyArray<{ byteOffset?: number; byteLength: number; byteStride?: number }>;
  readonly materials?: readonly JsonObject[];
  readonly textures?: ReadonlyArray<{ readonly source?: number; readonly sampler?: number }>;
  readonly images?: ReadonlyArray<{ readonly name?: string; readonly mimeType?: string; readonly bufferView?: number }>;
  readonly samplers?: readonly JsonObject[];
  readonly nodes?: ReadonlyArray<{
    readonly name?: string;
    readonly mesh?: number;
    readonly translation?: readonly [number, number, number];
    readonly extras?: JsonObject;
  }>;
  readonly meshes?: ReadonlyArray<{ readonly primitives: readonly GltfPrimitive[] }>;
};

const isObject = (value: unknown): value is Record<string, Json> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A material's JSON with each texture reference's index replaced. */
const withTextureIndices = (value: Json, indexOf: (index: number) => number, key = ''): Json => {
  if (Array.isArray(value)) {
    return value.map((entry: Json) => withTextureIndices(entry, indexOf));
  }
  if (!isObject(value)) {
    return value;
  }
  const isReference = /texture$/iu.test(key) && typeof value['index'] === 'number';
  return Object.fromEntries(
    Object.entries(value).map(([name, entry]) => [
      name,
      isReference && name === 'index' ? indexOf(entry as number) : withTextureIndices(entry, indexOf, name),
    ]),
  );
};

const componentBytes: Readonly<Record<number, number>> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const componentCounts: ReadonlyMap<string, number> = new Map([
  ['SCALAR', 1],
  ['VEC2', 2],
  ['VEC3', 3],
  ['VEC4', 4],
]);

const chunksOf = (glb: Uint8Array<ArrayBuffer>): { json: GltfJson; bin: Uint8Array<ArrayBuffer> } => {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength))) as GltfJson;
  const start = 20 + jsonLength + 8;
  const bin = start <= glb.byteLength ? glb.subarray(start, start + view.getUint32(start - 8, true)) : new Uint8Array();
  return { json, bin };
};

/** A node of a GLB and what it shows. */
export type PlacedPiece = {
  readonly name?: string;
  readonly translation?: readonly [number, number, number];
  readonly extras?: JsonObject;
  readonly piece: Piece;
};

/**
 * Takes the meshes out of a GLB written with each attribute in a view of its own.
 *
 * @param glb - The GLB. Its bytes are not copied: the pieces are views of them.
 * @returns The piece of each node with a mesh, in node order.
 */
export const piecesOf = (glb: Uint8Array<ArrayBuffer>): PlacedPiece[] => {
  const { json, bin } = chunksOf(glb);
  const viewBytes = (index: number, offset = 0): Uint8Array<ArrayBuffer> => {
    const view = json.bufferViews![index]!;
    const start = (view.byteOffset ?? 0) + offset;
    return bin.subarray(start, (view.byteOffset ?? 0) + view.byteLength);
  };
  const accessors = (json.accessors ?? []).map(
    ({ bufferView, byteOffset, componentType, type, count, normalized, min, max }): VertexData => {
      const byteStride = bufferView === undefined ? undefined : json.bufferViews![bufferView]!.byteStride;
      const elementBytes = componentBytes[componentType]! * componentCounts.get(type)!;
      const length = count === 0 ? 0 : (byteStride ?? elementBytes) * (count - 1) + elementBytes;
      return {
        // An accessor without a view is all zeros.
        bytes:
          bufferView === undefined ? new Uint8Array(length) : viewBytes(bufferView, byteOffset).subarray(0, length),
        ...(byteStride === undefined || byteStride === elementBytes ? {} : { byteStride }),
        componentType,
        type,
        count,
        ...(normalized ? { normalized } : {}),
        ...(min ? { min } : {}),
        ...(max ? { max } : {}),
      };
    },
  );
  const materials = (json.materials ?? []).map((material): PieceMaterial => {
    const used: number[] = [];
    const own = withTextureIndices(material, (index) => {
      const known = used.indexOf(index);
      return known === -1 ? used.push(index) - 1 : known;
    });
    const textures = used.map((index): PieceTexture => {
      const { source, sampler } = json.textures![index]!;
      const { name, mimeType, bufferView } = json.images![source!]!;
      return {
        ...(sampler === undefined ? {} : { sampler: json.samplers![sampler]! }),
        image: {
          ...(name === undefined ? {} : { name }),
          mimeType: mimeType ?? 'image/png',
          bytes: viewBytes(bufferView!),
        },
      };
    });
    return { json: own as JsonObject, textures };
  });
  return (json.nodes ?? []).flatMap(({ name, mesh, translation, extras: nodeExtras }) => {
    if (mesh === undefined) {
      return [];
    }
    const primitives = json.meshes![mesh]!.primitives.map(
      ({ mode = 4, attributes, indices, material, extras }): PiecePrimitive => ({
        mode,
        attributes: Object.fromEntries(
          Object.entries(attributes).map(([semantic, index]) => [semantic, accessors[index]!]),
        ),
        ...(indices === undefined ? {} : { indices: accessors[indices]! }),
        ...(material === undefined ? {} : { material: materials[material]! }),
        ...(extras === undefined ? {} : { extras }),
      }),
    );
    return [
      {
        ...(name === undefined ? {} : { name }),
        ...(translation === undefined ? {} : { translation }),
        ...(nodeExtras === undefined ? {} : { extras: nodeExtras }),
        piece: { primitives, byteLength: byteLengthOf(primitives) },
      },
    ];
  });
};

/** The bytes a piece's primitives hold, counting data they share once. */
export const byteLengthOf = (primitives: readonly PiecePrimitive[]): number =>
  [
    ...new Set(
      primitives.flatMap(({ attributes, indices, material }) => [
        ...Object.values(attributes).map(({ bytes }) => bytes),
        ...(indices ? [indices.bytes] : []),
        ...(material?.textures ?? []).map(({ image }) => image.bytes),
      ]),
    ),
  ].reduce((total, bytes) => total + bytes.byteLength, 0);

/** A piece in a scene, with the digest of everything it was built from. */
export type KeyedPiece = { readonly key: string; readonly piece: Piece };

/** One thing in the scene: a part's body, a marking, the board. */
export type SceneNode = {
  /** What it is, the same after any edit that leaves it on the board. */
  readonly identity: string;
  readonly name?: string | undefined;
  /** Where it lies, in the scene's Y-up millimetres. */
  readonly translation?: readonly [number, number, number];
  /** What it shows. The primitives of all of them make its mesh, in order. */
  readonly pieces: readonly KeyedPiece[];
  readonly extras?: Readonly<Record<string, unknown>>;
};

/** Where a scene node was written: the indices the file's metadata refers to. */
export type WrittenNode = { readonly node: number; readonly mesh: number; readonly primitives: number };

/** What the file says of its scene, given where the scene's nodes are. */
export type SceneMetadata = {
  /** Root extensions; a `Uint8Array` value becomes the index of a buffer view that holds it. */
  readonly extensions: Readonly<Record<string, Readonly<Record<string, Json | Uint8Array<ArrayBuffer> | undefined>>>>;
};

/** What a view option may change of a material. */
export type MaterialStyle = { readonly baseColorFactor: readonly number[]; readonly roughnessFactor: number };

const styled = (json: JsonObject, style: MaterialStyle | undefined): JsonObject => {
  const { pbrMetallicRoughness: shading = {} } = json;
  return style && isObject(shading)
    ? {
        ...json,
        pbrMetallicRoughness: {
          ...shading,
          baseColorFactor: style.baseColorFactor,
          roughnessFactor: style.roughnessFactor,
        },
      }
    : json;
};

/** The scene to write. */
export type BoardScene = {
  readonly nodes: readonly SceneNode[];
  /** The one root node, which takes the scene to the file's units and axes. */
  readonly root: { readonly name: string; readonly scale: number; readonly rotation?: readonly number[] };
  /** The base colour and roughness a view option gives a material, by its name. */
  readonly styleOf?: (materialName: unknown) => MaterialStyle | undefined;
  readonly metadata?: (written: readonly WrittenNode[]) => SceneMetadata;
};

const align = (length: number): number => Math.ceil(length / 4) * 4;

/** The binary chunk as it grows, storing each array once. */
class Chunk {
  public readonly views: JsonObject[] = [];
  public byteLength = 0;
  readonly #parts: Array<{ offset: number; bytes: Uint8Array<ArrayBuffer> }> = [];
  readonly #known = new Map<Uint8Array<ArrayBuffer>, number>();

  public add(bytes: Uint8Array<ArrayBuffer>, layout: JsonObject = {}): number {
    const known = this.#known.get(bytes);
    if (known !== undefined) {
      return known;
    }
    this.#parts.push({ offset: this.byteLength, bytes });
    const index =
      this.views.push({ buffer: 0, byteOffset: this.byteLength, byteLength: bytes.byteLength, ...layout }) - 1;
    this.byteLength += align(bytes.byteLength);
    this.#known.set(bytes, index);
    return index;
  }

  public writeTo(target: Uint8Array<ArrayBuffer>): void {
    for (const { offset, bytes } of this.#parts) {
      target.set(bytes, offset);
    }
  }
}

/** The distinct entries of a kind, by a text that tells them apart. */
class Table {
  public readonly entries: JsonObject[] = [];
  readonly #known = new Map<string, number>();

  public add(entry: JsonObject): number {
    const text = JSON.stringify(entry);
    const index = this.#known.get(text) ?? this.entries.push(entry) - 1;
    this.#known.set(text, index);
    return index;
  }
}

/** The extensions a value's objects name. */
const extensionsIn = (value: Json | undefined, found: Set<string>): void => {
  if (Array.isArray(value)) {
    for (const entry of value) {
      extensionsIn(entry as Json, found);
    }
  } else if (isObject(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (key === 'extensions' && isObject(entry)) {
        for (const name of Object.keys(entry)) {
          found.add(name);
        }
      }
      extensionsIn(entry, found);
    }
  }
};

/** What a buffer view holds, by glTF's constants: vertex data (`ARRAY_BUFFER`) or indices (`ELEMENT_ARRAY_BUFFER`). */
const arrayBuffer = 34_962;
const elementArrayBuffer = 34_963;

/**
 * Writes a scene as one GLB. The same scene gives the same bytes: everything is numbered in the order the nodes use it.
 *
 * @param scene - The scene.
 * @returns The GLB.
 */
export const assembleGlb = ({ nodes, root, styleOf, metadata }: BoardScene): Uint8Array<ArrayBuffer> => {
  const chunk = new Chunk();
  const [materials, textures, images, samplers] = [new Table(), new Table(), new Table(), new Table()];
  const accessors: JsonObject[] = [];
  const accessorIndices = new Map<VertexData, number>();
  const accessorOf = (data: VertexData, target: number): number => {
    const known = accessorIndices.get(data);
    if (known !== undefined) {
      return known;
    }
    const { bytes, byteStride, ...layout } = data;
    const bufferView = chunk.add(bytes, { ...(byteStride === undefined ? {} : { byteStride }), target });
    const index = accessors.push({ bufferView, ...layout }) - 1;
    accessorIndices.set(data, index);
    return index;
  };
  const materialIndices = new Map<PieceMaterial, number>();
  const materialIndexOf = (material: PieceMaterial): number => {
    const known = materialIndices.get(material);
    if (known !== undefined) {
      return known;
    }
    const { json, textures: own } = material;
    const index = materials.add(
      withTextureIndices(styled(json, styleOf?.(json['name'])), (reference) => {
        const { sampler, image } = own[reference]!;
        const { bytes, ...named } = image;
        return textures.add({
          source: images.add({ ...named, bufferView: chunk.add(bytes) }),
          ...(sampler ? { sampler: samplers.add(sampler) } : {}),
        });
      }) as JsonObject,
    );
    materialIndices.set(material, index);
    return index;
  };

  const meshes: JsonObject[] = [];
  const meshIndices = new Map<string, number>();
  const meshOf = ({ name, pieces }: SceneNode): number => {
    const shape = pieces.map(({ key }) => key).join(' ');
    const known = meshIndices.get(shape);
    if (known !== undefined) {
      return known;
    }
    const primitives = pieces.flatMap(({ key, piece }) =>
      piece.primitives.map(
        ({ mode, attributes, indices, material, extras }, index): JsonObject => ({
          attributes: Object.fromEntries(
            Object.entries(attributes).map(([semantic, data]) => [semantic, accessorOf(data, arrayBuffer)]),
          ),
          mode,
          ...(indices ? { indices: accessorOf(indices, elementArrayBuffer) } : {}),
          ...(material ? { material: materialIndexOf(material) } : {}),
          extras: { ...extras, tau: { digest: `${key}/${String(index)}` } },
        }),
      ),
    );
    const index = meshes.push({ ...(name === undefined ? {} : { name }), primitives }) - 1;
    meshIndices.set(shape, index);
    return index;
  };
  const written: WrittenNode[] = [];
  const gltfNodes = nodes.map((node, index): JsonObject => {
    const mesh = meshOf(node);
    written.push({ node: index, mesh, primitives: (meshes[mesh]!['primitives'] as readonly Json[]).length });
    const { identity, name, translation, extras } = node;
    return {
      ...(name === undefined ? {} : { name }),
      extras: { ...(extras as JsonObject | undefined), tau: { id: identity } },
      ...(translation?.some((value) => value !== 0) ? { translation } : {}),
      mesh,
    };
  });
  gltfNodes.push({
    name: root.name,
    extras: { tau: { id: 'root' } },
    ...(root.rotation ? { rotation: root.rotation } : {}),
    scale: [root.scale, root.scale, root.scale],
    children: nodes.map((_, index) => index),
  });

  const extensions = Object.fromEntries(
    Object.entries(metadata?.(written).extensions ?? {}).map(([name, extension]) => [
      name,
      Object.fromEntries(
        Object.entries(extension).map(([key, value]) => [key, value instanceof Uint8Array ? chunk.add(value) : value]),
      ) as JsonObject,
    ]),
  );
  const used = new Set<string>();
  extensionsIn(materials.entries, used);
  for (const name of Object.keys(extensions)) {
    used.add(name);
  }
  const listed = (key: string, entries: readonly Json[]): JsonObject =>
    entries.length === 0 ? {} : { [key]: entries };
  const json: JsonObject = {
    asset: { generator: 'Tau', version: '2.0' },
    ...listed('accessors', accessors),
    ...listed('bufferViews', chunk.views),
    ...listed('samplers', samplers.entries),
    ...listed('textures', textures.entries),
    ...listed('images', images.entries),
    ...listed('buffers', chunk.byteLength === 0 ? [] : [{ byteLength: chunk.byteLength }]),
    ...listed('materials', materials.entries),
    ...listed('meshes', meshes),
    nodes: gltfNodes,
    scenes: [{ nodes: [nodes.length] }],
    scene: 0,
    ...listed('extensionsUsed', [...used].toSorted()),
    ...(Object.keys(extensions).length === 0 ? {} : { extensions }),
  };

  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = align(text.byteLength);
  const glb = new Uint8Array(20 + jsonLength + 8 + chunk.byteLength);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46_54_6c_67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, glb.byteLength, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e_4f_53_4a, true);
  glb.set(text, 20);
  glb.fill(0x20, 20 + text.byteLength, 20 + jsonLength);
  view.setUint32(20 + jsonLength, chunk.byteLength, true);
  view.setUint32(24 + jsonLength, 0x00_4e_49_42, true);
  chunk.writeTo(glb.subarray(28 + jsonLength));
  return glb;
};
