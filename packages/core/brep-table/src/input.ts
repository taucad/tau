/**
 * The writer's neutral input (face-table-v1.md § 13): one part as a kernel hands it over, with no kernel transport
 * format. `@taucad/occt-core` decodes the fork's `TFN2` part buffer into this (G2 ruling 16, O2).
 */

import type { TableMechanism } from '#header.js';

/**
 * 64-bit shadows of a part's float words (face-table-v1.md § 12): the same length in words as each section, the `f64`
 * value of every float word and `NaN` at `u32` words. In process only, never serialised.
 *
 * @public
 */
export type PartShadows = Readonly<{
  faces: Float64Array;
  surfaces: Float64Array;
  curves: Float64Array;
  trimPoles: Float64Array;
}>;

/**
 * Per-ordinal ids of a part's faces and edges.
 *
 * @public
 */
export type OrdinalIds = Readonly<{ faces: Int32Array; edges: Int32Array }>;

/**
 * One part for {@link writeFaceTable}: the sections of face-table-v1.md § 5 in their version 1 record layouts, with
 * their shadows. Derived sections (`faceBoxes`, `loopBoxes`) are not input: the writer computes them.
 *
 * @public
 */
export type FaceTablePartInput = Readonly<{
  name: string;
  /** Equal to the mesh view's `tauComponentId` for the same component. */
  componentId: string;
  /** Equal to the mesh view's `tauComponentSelector`. */
  selector: string;
  /** The kernel's own answer for the solid, never derived from edges. */
  closed: boolean;
  /** Default material index of the part's faces. */
  material: number;
  sections: Readonly<{
    faces: Uint32Array;
    surfaces: Uint32Array;
    loops: Uint32Array;
    curves: Uint32Array;
    trimPoles: Float32Array;
    edges?: Uint32Array;
    edgePoints?: Float32Array;
  }>;
  /** The 64-bit shadows (§ 12). The writer does not read them; `normalizeFrames` keeps them in step. */
  shadows?: PartShadows;
  /** The largest error of a fitted surface record and of an approximated trim, in mm; 0 when none. */
  tolerance: Readonly<{ surfaceFit: number; trimApproximation: number }>;
  /**
   * Host-only, never serialised: one byte a face saying which directions of the record's `(u, v)` are the writer's
   * patch-linear parameter rather than the kernel's (face-table-v1.md § 6; PA-1 question 3). 0 the kernel's parameter;
   * 1 patch-linear in `u`; 2 patch-linear in `v`; 3 both; other values reserved. The lift and the comparison at commit
   * read it in process beside the shadows. Omit it when no face is mapped.
   */
  parameterMaps?: Uint8Array<ArrayBuffer>;
  /**
   * Ids, used in process to decide `ids.complete` (§ 8 item 2); never on the wire. `kernel` is the kernel's id of each
   * ordinal of this table; `mesh` lists the kernel ids of the mesh view's elements in mesh order. Omit both when the
   * mesh view has every element at the same ordinal.
   */
  ids?: Readonly<{ kernel: OrdinalIds; mesh: OrdinalIds }>;
}>;

/**
 * A material (face-table-v1.md § 7.2).
 *
 * @public
 */
export type MaterialInput = Readonly<{
  /** When false the host applies its own defaults and ignores the other fields. */
  authored: boolean;
  /** Linear RGB. */
  colour: readonly [number, number, number];
  opacity: number;
  roughness: number;
  metallic: number;
}>;

/**
 * Twelve transform components: x axis, y axis, z axis, translation (`p = c0·x + c1·y + c2·z + c3`).
 *
 * @public
 */
export type Transform = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

/**
 * The identity transform.
 *
 * @public
 */
export const identityTransform: Transform = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

/**
 * An instance: one occurrence of a part (face-table-v1.md § 7.1).
 *
 * @public
 */
export type InstanceInput = Readonly<{
  part: number;
  transform: Transform;
  hidden?: boolean;
  /** Drawn only through a boolean tree. */
  operand?: boolean;
  /** Material override. */
  material?: number;
  componentId?: string;
  name?: string;
}>;

/**
 * A display tree of the `booleans` sidecar (face-table-v1.md § 7.3).
 *
 * @public
 */
export type BooleanTreeInput = Readonly<{
  /** Postfix: an operand instance index, or an operator. */
  postfix: ReadonlyArray<number | 'fuse' | 'cut' | 'intersect'>;
  /** Hits within `eps · max(1, t)` along the ray group are one. */
  eps: number;
  /** The result instances this tree stands in for during a preview (provisional). */
  replaces: readonly number[];
}>;

/**
 * Everything {@link writeFaceTable} takes.
 *
 * @public
 */
export type FaceTableInput = Readonly<{
  build: Readonly<{ kernel: string; kernelVersion: string; extractor: string; extractorVersion: string; id?: string }>;
  parts: readonly FaceTablePartInput[];
  instances: readonly InstanceInput[];
  materials: readonly MaterialInput[];
  /** The polylines' deflection; required exactly when a part has edges (then every part has a lines section). */
  edgeTolerance?: Readonly<{ linear: number; angular: number }>;
  /** The build's mechanism, from `mechanismReference`; `ref` alone when the table is not to carry it. */
  mechanism?: TableMechanism;
  booleans?: Readonly<{
    trees: readonly BooleanTreeInput[];
    leaves: ReadonlyArray<Readonly<{ instance: number; provenance: 'source' | 'post-boolean'; operation?: string }>>;
  }>;
}>;
