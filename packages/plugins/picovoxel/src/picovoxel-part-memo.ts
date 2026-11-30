/**
 * Per-part memo (PicoVoxel compute-reuse blueprint BP-5): what the kernel derives from one delivered Voxels part,
 * kept across builds in one worker.
 *
 * A part is keyed by the operation tier's identity of its field (its lineage key), plus voxel size, provenance (the
 * field's lane), region and meshing (adaptivity, the adaptive flag and the session lane). A hit skips `trim`, the
 * mesh, validation, `memUsage` and the cost report's `gridHash`: it returns the validated mesh arrays and the report
 * figures. The packed GLB node and the STL bytes are kept beside the mesh, keyed on everything else they read.
 *
 * A part the tier cannot name is keyed by its `gridHash` instead, for mesh-derived artefacts only: equal canonical
 * hashes can hold different grid representations, so its report figures are always read fresh (never a grid
 * record).
 */
import type { GlbNode } from '@taucad/geometry-core';
import type { Voxels } from 'picovoxel';

import type { PicovoxelShapeSnapshot } from '#picovoxel.geometry.js';
import type { PicovoxelLane, PicovoxelRegion } from '#picovoxel.schemas.js';

/** The worker's memo budget: mesh arrays, packed nodes and STL bytes together. */
export const partMemoCapacity = 256 * 1024 * 1024;

/** The cost-report figures of one meshed part. */
export type PartVoxels = Readonly<{ activeVoxels?: number; memoryBytes: number }>;

/** One part's mesh, as validated and as the report figured it. */
export type PartMesh = {
  readonly vertices: Float32Array<ArrayBuffer>;
  /** After validation and the zero-area filter. */
  readonly triangles: Uint32Array<ArrayBuffer>;
  readonly lane: PicovoxelLane;
  /** Absent for a part keyed by its hash: its figures are read fresh. */
  readonly voxels?: PartVoxels;
};

type Entry = PartMesh & {
  readonly key: string;
  readonly nodes: Map<string, GlbNode>;
  readonly stls: Map<string, Uint8Array<ArrayBuffer>>;
  bytes: number;
};

/** The per-part memo of one kernel worker. */
export type PartMemo = {
  /**
   * The memoized mesh of a part key, most recently used from now on.
   *
   * @param key - From {@link partKey}.
   * @returns The mesh, or `undefined`.
   */
  readonly mesh: (key: string) => PartMesh | undefined;
  /**
   * Keep a part's mesh. A key already kept is left as it is; an entry larger than the whole budget is not kept.
   *
   * @param key - From {@link partKey}.
   * @param mesh - The delivered arrays and figures, shared with the handle that delivered them.
   */
  readonly store: (key: string, mesh: PartMesh) => void;
  /**
   * The part key of a delivered vertex array, when the memo delivered or kept it.
   *
   * @param vertices - A delivered shape's vertices.
   * @returns The part key, or `undefined`.
   */
  readonly keyOf: (vertices: Float32Array) => string | undefined;
  /**
   * A packed GLB node of a memoized part. A part key repeated within one scene is built fresh and not kept, so the
   * writer's per-buffer dedupe sees the distinct buffers a whole write does.
   *
   * @param input - The part key, everything else the node reads, the scene's keys so far, and the builder.
   * @returns The node.
   */
  readonly node: (input: {
    readonly part: string | undefined;
    readonly extra: string;
    readonly seen: Set<string>;
    readonly build: () => GlbNode;
  }) => GlbNode;
  /**
   * A memoized part's STL bytes, served as a copy so a transfer of the export never detaches the memo.
   *
   * @param input - The part key, the export options the bytes read, and the builder.
   * @returns The bytes.
   */
  readonly stl: (input: {
    readonly part: string | undefined;
    readonly extra: string;
    readonly build: () => Uint8Array<ArrayBuffer>;
  }) => Uint8Array<ArrayBuffer>;
  /**
   * Entries kept and the bytes they hold.
   *
   * @returns The totals.
   */
  readonly totals: () => { readonly entries: number; readonly bytes: number };
};

/**
 * Spell a part's memo key from everything its mesh depends on.
 *
 * @param input - The field's identity (`L` + lineage key, or `H` + grid hash), and what the mesh further depends on.
 * @returns The key, as JSON.
 */
export const partKey = (input: {
  readonly identity: string;
  readonly voxelSize: number;
  readonly provenance: unknown;
  readonly region?: unknown;
  readonly meshing: unknown;
}): string =>
  JSON.stringify([input.identity, input.voxelSize, input.provenance ?? null, input.region ?? null, input.meshing]);

/**
 * Bytes a packed node holds beyond the part's own arrays: its transformed and derived attribute arrays.
 *
 * @param node - The packed node.
 * @param shared - The part's own arrays, which the memo already counts.
 * @returns The node's extra bytes.
 */
const nodeBytes = (node: GlbNode, shared: readonly ArrayBufferView[]): number => {
  let bytes = 0;
  for (const primitive of node.primitives) {
    for (const value of Object.values(primitive)) {
      const views = Array.isArray(value) ? value : [value];
      for (const view of views) {
        if (ArrayBuffer.isView(view) && !shared.includes(view)) {
          bytes += view.byteLength;
        }
      }
    }
  }
  return bytes;
};

/**
 * Create a worker's per-part memo.
 *
 * @param capacity - The budget in bytes; least recently used entries go first.
 * @returns An empty memo.
 */
export const createPartMemo = (capacity: number = partMemoCapacity): PartMemo => {
  const entries = new Map<string, Entry>();
  const keys = new WeakMap<Float32Array, string>();
  let bytes = 0;

  const touch = (key: string): Entry | undefined => {
    const entry = entries.get(key);
    if (entry) {
      entries.delete(key);
      entries.set(key, entry);
    }
    return entry;
  };

  /**
   * Evict least recently used entries until the memo fits its budget.
   *
   * @param keep - The entry that just grew, which is never evicted.
   */
  const fit = (keep: Entry): void => {
    for (const [key, entry] of entries) {
      if (bytes <= capacity) {
        return;
      }
      if (entry !== keep) {
        entries.delete(key);
        bytes -= entry.bytes;
      }
    }
  };

  const grow = (entry: Entry, added: number): void => {
    entry.bytes += added;
    bytes += added;
    fit(entry);
  };

  return {
    mesh: touch,
    store: (key, mesh) => {
      const size = mesh.vertices.byteLength + mesh.triangles.byteLength;
      if (entries.has(key) || size > capacity) {
        return;
      }
      const entry: Entry = { ...mesh, key, nodes: new Map(), stls: new Map(), bytes: 0 };
      entries.set(key, entry);
      keys.set(mesh.vertices, key);
      grow(entry, size);
    },
    keyOf: (vertices) => keys.get(vertices),
    node: ({ part, extra, seen, build }) => {
      if (part === undefined || seen.has(part)) {
        return build();
      }
      seen.add(part);
      const entry = touch(part);
      const kept = entry?.nodes.get(extra);
      if (kept !== undefined || entry === undefined) {
        return kept ?? build();
      }
      const node = build();
      entry.nodes.set(extra, node);
      grow(entry, nodeBytes(node, [entry.vertices, entry.triangles]));
      return node;
    },
    stl: ({ part, extra, build }) => {
      const entry = part === undefined ? undefined : touch(part);
      const kept = entry?.stls.get(extra);
      if (kept) {
        return new Uint8Array(kept);
      }
      const stl = build();
      if (entry) {
        entry.stls.set(extra, new Uint8Array(stl));
        grow(entry, stl.byteLength);
      }
      return stl;
    },
    totals: () => ({ entries: entries.size, bytes }),
  };
};

/** A part the memo answered, as the kernel measures it. */
export type PartDelivery = Readonly<{
  shape: PicovoxelShapeSnapshot;
  /** Milliseconds. */
  elapsed: number;
  voxels?: PartVoxels;
}>;

/** What a build needs to consult the per-part memo: the memo and the operation tier's names. */
export type PartMemoInput = {
  readonly parts: PartMemo;
  readonly identity: (value: unknown) => string | undefined;
};

/** A Voxels part's memo key, and the memo's mesh when it holds one. */
export type PartLookup = {
  readonly key: string;
  readonly hit: PartMesh | undefined;
  /** A part keyed by its grid hash: its report figures, read fresh. */
  readonly voxels?: Readonly<{ activeVoxels: number; memoryBytes: number }>;
};

/** One build's pass over the per-part memo. */
export type PartRun = {
  /** Look a part up by the tier's name for its field; `undefined` when the tier cannot name it. */
  readonly named: (field: Voxels) => PartLookup | undefined;
  /** Look a part the tier cannot name up by its grid hash; `undefined` for a grid too large to count. */
  readonly hashed: (field: Voxels) => PartLookup | undefined;
  /** Deliver a part the memo answered. */
  readonly deliver: (
    found: PartLookup,
    delivery: {
      readonly part: Readonly<{ index: number; name: string }>;
      readonly appearance: Readonly<Pick<PicovoxelShapeSnapshot, 'material' | 'authoredName'>>;
      readonly started: number;
    },
  ) => PartDelivery;
  /** Keep a meshed part; a part keyed by its grid hash keeps its mesh only. */
  readonly keep: (found: PartLookup | undefined, snapshot: PicovoxelShapeSnapshot, voxels: PartVoxels) => void;
  /** Parts the pass delivered from the memo. */
  readonly reused: () => number;
};

/**
 * One part's STL bytes, from the per-part memo when it holds the part.
 *
 * @param memo - The worker's memo; without one the bytes are always written.
 * @param input - The part key, the options the bytes read, and the writer.
 * @returns The bytes.
 */
export const memoizedStl = (
  memo: PartMemo | undefined,
  input: Parameters<PartMemo['stl']>[0],
): Uint8Array<ArrayBuffer> => (memo ? memo.stl(input) : input.build());

/**
 * One build's pass over the per-part memo (BP-5). A part key repeated within the handle is delivered from fresh copies,
 * because the GLB writer deduplicates by buffer identity and a whole write meshes each occurrence on its own.
 *
 * @param memo - The memo and the tier's names.
 * @param build - What the mesh depends on beyond the field: voxel size, region, meshing and the session.
 * @param build.voxelSize - The session's voxel edge length.
 * @param build.region - The crop box, when the build asked for one.
 * @param build.meshing - Adaptive meshing, when the view asked for one.
 * @param build.session - The session's lane and whether it meshes adaptively.
 * @param build.hashMaxBytes - The largest grid the pass hashes.
 * @returns The pass: look a part up, deliver a hit, keep a miss, and count what it reused.
 */
export const createPartRun = (
  memo: PartMemoInput,
  build: {
    readonly voxelSize: number;
    readonly region?: PicovoxelRegion;
    readonly meshing?: unknown;
    readonly session: Readonly<{ lane: PicovoxelLane; adaptive: boolean }>;
    /** Grids above this many bytes are never hashed: the cost report does not count them either. */
    readonly hashMaxBytes: number;
  },
): PartRun => {
  const seen = new Set<string>();
  let reused = 0;
  const keyOf = (identity: string, provenance: unknown): string =>
    partKey({
      identity,
      voxelSize: build.voxelSize,
      provenance,
      region: build.region,
      meshing: [build.meshing ?? null, build.session.adaptive, build.session.lane],
    });
  const lookup = (key: string, voxels?: PartLookup['voxels']): PartLookup => ({
    key,
    hit: memo.parts.mesh(key),
    ...(voxels === undefined ? {} : { voxels }),
  });
  return {
    /**
     * Look a part up by the tier's name for its field.
     *
     * @param field - The delivered Voxels.
     * @returns The lookup, or `undefined` when the tier cannot name the field.
     */
    named: (field: Voxels): PartLookup | undefined => {
      const identity = memo.identity(field);
      return identity === undefined ? undefined : lookup(keyOf(`L${identity}`, field.lane));
    },
    /**
     * Look a part the tier cannot name up by its grid hash. A grid too large to count is not keyed.
     *
     * @param field - The part's field, trimmed to the region.
     * @returns The lookup, or `undefined`.
     */
    hashed: (field: Voxels): PartLookup | undefined => {
      const memoryBytes = field.memUsage;
      if (memoryBytes > build.hashMaxBytes) {
        return undefined;
      }
      const { hash, activeVoxels } = field.gridHash();
      return lookup(keyOf(`H${hash}`, field.lane), { activeVoxels, memoryBytes });
    },
    /**
     * Deliver a part the memo answered.
     *
     * @param found - A lookup with a hit.
     * @param delivery - The part's name, its appearance and when its normalization started.
     * @param delivery.part - Resolved display name and zero-based output index.
     * @param delivery.appearance - The part's material and authored name.
     * @param delivery.started - `performance.now()` when its normalization started.
     * @returns The measured shape.
     */
    deliver: (
      found: PartLookup,
      delivery: {
        readonly part: Readonly<{ index: number; name: string }>;
        readonly appearance: Readonly<Pick<PicovoxelShapeSnapshot, 'material' | 'authoredName'>>;
        readonly started: number;
      },
    ): PartDelivery => {
      const hit = found.hit!;
      const duplicate = seen.has(found.key);
      seen.add(found.key);
      reused++;
      return {
        shape: {
          name: delivery.part.name,
          vertices: duplicate ? new Float32Array(hit.vertices) : hit.vertices,
          triangles: duplicate ? new Uint32Array(hit.triangles) : hit.triangles,
          lane: hit.lane,
          ...delivery.appearance,
        },
        elapsed: performance.now() - delivery.started,
        voxels: found.voxels ?? hit.voxels,
      };
    },
    /**
     * Keep a meshed part. A part keyed by its grid hash keeps its mesh only.
     *
     * @param found - The part's lookup, if it has a key.
     * @param snapshot - The delivered shape.
     * @param voxels - Its report figures.
     */
    keep: (found: PartLookup | undefined, snapshot: PicovoxelShapeSnapshot, voxels: PartVoxels): void => {
      if (found === undefined || seen.has(found.key)) {
        return;
      }
      seen.add(found.key);
      const { vertices, triangles, lane } = snapshot;
      memo.parts.store(found.key, {
        vertices,
        triangles,
        lane,
        ...(found.voxels === undefined ? { voxels } : {}),
      });
    },
    reused: (): number => reused,
  };
};

/**
 * Mesh one delivered Voxels part, or deliver it from the per-part memo.
 *
 * @param shape - The part's field.
 * @param input - The part's name and appearance, the build's region, its memo pass, and how the kernel meshes a field.
 * @param input.part - Resolved display name and zero-based output index.
 * @param input.appearance - The part's material and authored name.
 * @param input.region - The crop box, when the build asked for one.
 * @param input.memo - The build's pass over the memo, when the tier serves the build.
 * @param input.hashMaxBytes - Grids above this many bytes are not counted in the cost report.
 * @param input.mesh - Mesh and validate a (trimmed) field as the delivered shape, without its appearance.
 * @returns The measured part, or `undefined` when the region misses it.
 */
export const measureVoxels = (
  shape: Voxels,
  input: {
    readonly part: Readonly<{ index: number; name: string }>;
    readonly appearance: Readonly<Pick<PicovoxelShapeSnapshot, 'material' | 'authoredName'>>;
    readonly region: PicovoxelRegion | undefined;
    readonly memo: PartRun | undefined;
    readonly hashMaxBytes: number;
    readonly mesh: (field: Voxels) => PicovoxelShapeSnapshot;
  },
): PartDelivery | undefined => {
  const { part, appearance, region, memo } = input;
  const started = performance.now();
  const named = memo?.named(shape);
  if (named?.hit) {
    return memo!.deliver(named, { part, appearance, started });
  }
  const field = region === undefined ? shape : shape.trim({ min: region.min, max: region.max });
  // A part the box misses entirely is outside the region, not an authoring error.
  if (field.isEmpty) {
    return undefined;
  }
  // A part the tier cannot name is keyed by its grid hash, for its mesh only.
  const hashed = named === undefined ? memo?.hashed(field) : undefined;
  if (hashed?.hit) {
    return memo!.deliver(hashed, { part, appearance, started });
  }
  const snapshot = { ...input.mesh(field), ...appearance };
  const elapsed = performance.now() - started;
  // Read after meshing so the grid query never counts toward the reported meshing time.
  const memoryBytes = field.memUsage;
  const voxels =
    memoryBytes <= input.hashMaxBytes
      ? (hashed?.voxels ?? { activeVoxels: field.gridHash().activeVoxels, memoryBytes })
      : { memoryBytes };
  memo?.keep(named ?? hashed, snapshot, voxels);
  return { shape: snapshot, elapsed, voxels };
};
