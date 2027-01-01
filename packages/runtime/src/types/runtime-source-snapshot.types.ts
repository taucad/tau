import type { KernelResult } from '#types/runtime.types.js';

/** Semantic ownership of one file selected by a runtime source snapshot. @public */
export type RuntimeSourceSnapshotFileRole = 'entry' | 'kernel-dependency' | 'middleware-dependency' | 'additional';

/** One coherent runtime source file with owned bytes and exact content hash. @public */
export type RuntimeSourceSnapshotFile = {
  readonly path: string;
  readonly content: Uint8Array<ArrayBuffer>;
  readonly sha256: string;
  readonly role: RuntimeSourceSnapshotFileRole;
};

/**
 * Successful runtime source-closure snapshot data.
 * @template KernelId - IDs of the runtime's kernels; any string for a runtime whose kernels are not known.
 * @public
 */
export type RuntimeSourceSnapshotData<KernelId extends string = string> = {
  readonly entryPath: string;
  readonly files: readonly RuntimeSourceSnapshotFile[];
  readonly unresolvedPaths: readonly string[];
  readonly kernelId: KernelId;
};

/** Result of collecting a runtime source closure without computing geometry. @public */
export type RuntimeSourceSnapshotResult<KernelId extends string = string> = KernelResult<
  RuntimeSourceSnapshotData<KernelId>
>;
