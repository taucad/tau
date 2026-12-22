/* A small board-like GLB, built from a description, whose primitives name their data with `extras.tau.digest`. */

/** @public */
export type ReusePart = Readonly<{
  name: string;
  /** Names the part's shape; equal shapes are one glTF mesh, placed once per part. */
  shape: number;
  at: readonly [number, number, number];
  value: string;
}>;

/** @public */
export type ReuseModel = Readonly<{
  parts: readonly ReusePart[];
  /** Base colour of the shared finish material. */
  finish: readonly [number, number, number];
  /** Write no digests, as a kernel that knows none. */
  isUndigested?: boolean;
  /** Leave each shape's second surface without a digest. */
  isPartlyDigested?: boolean;
  /** Name every primitive as if its shape were this one: a file whose digests no longer describe its data. */
  digestShape?: number;
  /** Turn every normal over, which no digest and no bound shows. */
  isInverted?: boolean;
}>;

/** Deterministic values in [0, 1). @public */
export function createRandom(seed: number): () => number {
  let state = seed * 7919 + 1;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

/** Two triangles from one interleaved vertex pool, each its own primitive, and the outline of both. */
const quad = (shape: number, normal: number): number[] => {
  const random = createRandom(shape);
  const width = 1 + random();
  const height = 1 + random();
  const lift = random();
  return [
    [0, 0, 0],
    [width, 0, 0],
    [width, height, lift],
    [0, height, lift],
  ].flatMap((point) => [...point, 0, 0, normal]);
};

/* eslint-disable @typescript-eslint/naming-convention -- glTF attribute semantics are the format's own identifiers. */
/** @public */
export function buildReuseGlb(model: ReuseModel): Uint8Array<ArrayBuffer> {
  const chunks: Array<Uint8Array<ArrayBuffer>> = [];
  let length = 0;
  const bufferViews: unknown[] = [];
  const accessors: unknown[] = [];
  const addView = (data: Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>, byteStride?: number): number => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.byteLength, byteStride });
    chunks.push(bytes);
    length += bytes.byteLength;
    const padding = (4 - (length % 4)) % 4;
    chunks.push(new Uint8Array(padding));
    length += padding;
    return bufferViews.length - 1;
  };
  const addIndices = (indices: readonly number[]): number =>
    accessors.push({
      bufferView: addView(Uint16Array.from(indices)),
      componentType: 5123,
      count: indices.length,
      type: 'SCALAR',
    }) - 1;

  const shapes = [...new Set(model.parts.map((part) => part.shape))];
  const meshes = shapes.map((shape) => {
    const pool = quad(shape, model.isInverted ? -1 : 1);
    const view = addView(Float32Array.from(pool), 24);
    const points = [0, 1, 2, 3].map((vertex) =>
      pool.slice(vertex * 6, vertex * 6 + 3).map((value) => Math.fround(value)),
    );
    const min = [0, 1, 2].map((axis) => Math.min(...points.map((point) => point[axis]!)));
    const max = [0, 1, 2].map((axis) => Math.max(...points.map((point) => point[axis]!)));
    const position = accessors.push({ bufferView: view, componentType: 5126, count: 4, type: 'VEC3', min, max }) - 1;
    const normal =
      accessors.push({ bufferView: view, byteOffset: 12, componentType: 5126, count: 4, type: 'VEC3' }) - 1;
    const extras = (name: string): unknown =>
      model.isUndigested === true || (model.isPartlyDigested === true && name === 'second')
        ? undefined
        : { tau: { digest: `${model.digestShape ?? shape}:${name}` }, owners: model.parts.length };
    return {
      name: `shape-${shape}`,
      primitives: [
        {
          attributes: { POSITION: position, NORMAL: normal },
          indices: addIndices([0, 1, 2]),
          material: 0,
          extras: extras('first'),
        },
        {
          attributes: { POSITION: position, NORMAL: normal },
          indices: addIndices([0, 2, 3]),
          material: 1,
          mode: 4,
          extras: extras('second'),
        },
        {
          attributes: { POSITION: position },
          indices: addIndices([0, 1, 1, 2, 2, 3, 3, 0]),
          mode: 1,
          // A middleware that derives edges copies the surface's extras, digest included.
          extras: extras('first'),
        },
      ],
    };
  });
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: model.parts.map((_, index) => index) }],
    nodes: model.parts.map((part) => ({
      name: part.name,
      mesh: shapes.indexOf(part.shape),
      translation: part.at,
      extras: { tau: { id: part.name }, value: part.value },
    })),
    meshes,
    materials: [
      { name: 'finish', pbrMetallicRoughness: { baseColorFactor: [...model.finish, 1], roughnessFactor: 0.5 } },
      { name: 'body', pbrMetallicRoughness: { baseColorFactor: [0.1, 0.1, 0.1, 1], roughnessFactor: 0.9 } },
    ],
    accessors,
    bufferViews,
    buffers: [{ byteLength: length }],
  };
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = Math.ceil(text.byteLength / 4) * 4;
  const glb = new Uint8Array(28 + jsonLength + length);
  const header = new DataView(glb.buffer);
  for (const [index, value] of [0x46_54_6c_67, 2, glb.byteLength, jsonLength, 0x4e_4f_53_4a].entries()) {
    header.setUint32(index * 4, value, true);
  }
  glb.fill(0x20, 20, 20 + jsonLength);
  glb.set(text, 20);
  header.setUint32(20 + jsonLength, length, true);
  header.setUint32(24 + jsonLength, 0x00_4e_49_42, true);
  let offset = 28 + jsonLength;
  for (const chunk of chunks) {
    glb.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return glb;
}

/* eslint-enable @typescript-eslint/naming-convention -- scope ends with the glTF writer. */

/** One random edit of `model`: a move, a finish, a value, a new shape, an added or a removed part. @public */
export function editReuseModel(model: ReuseModel, random: () => number): ReuseModel {
  const pick = Math.floor(random() * model.parts.length);
  const replace = (change: Partial<ReusePart>): ReuseModel => ({
    ...model,
    parts: model.parts.map((part, index) => (index === pick ? { ...part, ...change } : part)),
  });
  const place = (): [number, number, number] => [random() * 20, random() * 20, random() * 4];
  switch (Math.floor(random() * 6)) {
    case 0: {
      return replace({ at: place() });
    }
    case 1: {
      return { ...model, finish: [random(), random(), random()] };
    }
    case 2: {
      return replace({ value: `value-${random()}` });
    }
    case 3: {
      return replace({ shape: Math.floor(random() * 6) });
    }
    case 4: {
      const shape = Math.floor(random() * 6);
      return { ...model, parts: [...model.parts, { name: `part-${random()}`, shape, at: place(), value: 'new' }] };
    }
    default: {
      return model.parts.length > 2
        ? { ...model, parts: model.parts.filter((_, index) => index !== pick) }
        : replace({ at: place() });
    }
  }
}
