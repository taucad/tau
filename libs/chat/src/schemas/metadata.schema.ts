// oxlint-disable-next-line eslint-plugin-import/no-named-as-default -- standard zod default import
import z from 'zod';
import {
  cameraPresets,
  knownPanesOnly,
  paneIdSchema,
  projectPathSchema,
  workbenchViewIdSchema,
  workbenchLanesSchema,
  workbenchTabSchema,
} from '@taucad/workbench';
import { recordRevisionSchema, refusalReasons } from '#schemas/tools/arrange-workbench.tool.schema.js';
import { messageStatuses, snapshotKernelUnavailableReason } from '#constants/message.constants.js';
import { binaryFileContentMetadataSchema, textFileContentMetadataSchema } from '#schemas/file-metadata.schema.js';
import { cadReferencesSchema } from '#references/cad-reference.schema.js';
import { messageAnnotationsSchema } from '#annotations/annotations.schema.js';
import { kernelPreferences, kernelProviders } from '@taucad/types/constants';

/**
 * Schema for a file entry in the project filesystem.
 * Constrained to match the FileTreeEntry type from @taucad/types.
 */
const baseFileTreeEntrySchema = z.object({
  path: z.string(),
  name: z.string(),
  size: z.number().int().nonnegative(),
});

const fileTreeEntrySchema = z.union([
  baseFileTreeEntrySchema.extend({ type: z.literal('dir') }).strict(),
  baseFileTreeEntrySchema.extend({ type: z.literal('file'), ...textFileContentMetadataSchema.shape }).strict(),
  baseFileTreeEntrySchema.extend({ type: z.literal('file'), ...binaryFileContentMetadataSchema.shape }).strict(),
  baseFileTreeEntrySchema.extend({ type: z.literal('file') }).strict(),
]);

const baseFileReferenceSchema = z
  .object({
    path: z.string(),
    name: z.string(),
  })
  .strict();

const fileReferenceSchema = z.union([
  baseFileReferenceSchema
    .extend({ size: z.number().int().nonnegative(), ...textFileContentMetadataSchema.shape })
    .strict(),
  baseFileReferenceSchema
    .extend({ size: z.number().int().nonnegative(), ...binaryFileContentMetadataSchema.shape })
    .strict(),
  baseFileReferenceSchema,
]);

/** The most files a snapshot's `fileTree` lists (D18). @public */
export const maxSnapshotFileTreeEntries = 500;

/**
 * The largest `tau.json` a snapshot's `manifest` carries, in UTF-8 bytes (SN-1). A larger manifest is left for the
 * agent to read.
 *
 * @public
 */
export const maxSnapshotManifestBytes = 2048;

/**
 * The snapshot's `kernel` object (automatic kernel selection blueprint D4, AKS-7): what an external agent needs to
 * choose or keep a kernel. The snapshot reaches the vendor of an ACP agent, so an unavailable kernel carries only the
 * neutral reason and the object names no plan.
 *
 * @public
 */
export const snapshotKernelSchema = z.strictObject({
  /** The chat's preference: `auto`, or the kernel the person picked. */
  preference: z.enum(kernelPreferences),
  /** The kernel the runtime binds for the project's main entry; absent while the project is entry-less. */
  owner: z.strictObject({ kernel: z.enum(kernelProviders), entryPath: projectPathSchema }).optional(),
  /** The kernels routing may choose here, in catalog order. */
  available: z.array(z.enum(kernelProviders)),
  /** Every other catalog kernel, each with the neutral reason. */
  unavailable: z.array(
    z.strictObject({ kernel: z.enum(kernelProviders), reason: z.literal(snapshotKernelUnavailableReason) }),
  ),
  /** The rendered `kernel_skill` text for the current state: the routing card while the project is entry-less. */
  guidance: z.string(),
});

/**
 * Schema for the editor context snapshot.
 * Provides the LLM with awareness of what the user is currently working on.
 * @public
 */
export const snapshotSchema = z.object({
  /**
   * The project's files, shallowest first and then by path. The producer bounds
   * it at {@link maxSnapshotFileTreeEntries} so a large project costs the turn a
   * fixed amount of context (D18); the schema does not, so a client from before
   * the bound, which sends every file, is still accepted rather than refused.
   */
  fileTree: z.array(fileTreeEntrySchema).optional(),
  /** How many files the bound left out of `fileTree`; absent when it lists them all. */
  fileTreeOmitted: z.number().int().positive().optional(),
  /**
   * Present, and `true`, only when `fileTree` is every file of the project: the bound cut none and the producer had
   * read every project directory. The page reads directories as they are opened, so a tree with no omission count
   * can still be partial; a snapshot without this mark, which is every older client's, is read as partial.
   */
  fileTreeComplete: z.literal(true).optional(),
  /**
   * The project manifest `tau.json` as its text, when it is at most {@link maxSnapshotManifestBytes} and valid
   * UTF-8 (SN-1). The producer bounds it in bytes; a string of that many bytes has at most that many characters.
   */
  manifest: z.string().max(maxSnapshotManifestBytes).optional(),
  /** The file currently being rendered by the CAD engine */
  activeFile: z
    .union([
      baseFileReferenceSchema
        .extend({ size: z.number().int().nonnegative(), ...textFileContentMetadataSchema.shape })
        .strict(),
      baseFileReferenceSchema
        .extend({ size: z.number().int().nonnegative(), ...binaryFileContentMetadataSchema.shape })
        .strict(),
      baseFileReferenceSchema,
    ])
    .optional(),
  /** The files currently open in editor tabs */
  openFiles: z.array(fileReferenceSchema).optional(),
  workbench: z
    .strictObject({
      layoutDigest: recordRevisionSchema,
      lanes: workbenchLanesSchema,
      // The page and the server can be different builds: a pane one of them does not know is dropped, not refused.
      visible: knownPanesOnly(z.array(workbenchTabSchema).max(32)),
      views: z
        .array(
          z.strictObject({
            id: workbenchViewIdSchema,
            name: z.string().max(40),
            entryPath: projectPathSchema.nullable(),
            camera: z.union([z.enum(cameraPresets), z.enum(['look', 'pose'])]),
          }),
        )
        .max(16),
      entries: z
        .array(
          z.strictObject({
            path: projectPathSchema,
            renderTimeout: z.number().int().optional(),
            hidden: z.number().int(),
          }),
        )
        .max(16),
      unavailable: knownPanesOnly(z.array(paneIdSchema).max(16)),
      refused: knownPanesOnly(
        z.array(z.strictObject({ tab: workbenchTabSchema, reason: z.enum(refusalReasons) })).max(16),
      ),
    })
    .optional(),
  /** Kernel preference, owner, availability and the rendered kernel text (automatic kernel selection, AKS-7). */
  kernel: snapshotKernelSchema.optional(),
  /** The components the person has selected in the viewer, in the entry the viewer shows (blueprint D6). */
  viewerSelection: z
    .strictObject({
      entryPath: projectPathSchema,
      selected: cadReferencesSchema,
    })
    .optional(),
});

/**
 * Per-message metadata stamped onto `MyUIMessage` rows for UI display:
 * creation timestamp (badges, ordering) and lifecycle status
 * (`pending` / `success` / `error` / `cancelled` — drives spinners and retry
 * affordances). Persisted command intent, such as one-shot startup
 * auto-submit, must live outside message metadata.
 *
 * Per-turn agent configuration (kernel, model, mode, toolChoice,
 * testingEnabled, snapshot, contextPayload) lives on `body.agent` and is
 * enforced by `cadAgentConfigSchema`. Server handlers must never derive
 * request configuration from per-message metadata.
 *
 * @public
 */
export const messageMetadataSchema = z.object({
  createdAt: z.number().optional(),
  /**
   * When an assistant message's work ended, epoch milliseconds: its run's settling row, or the steering input that
   * sealed it. Absent while the run is open, and `null` once a stopped run resumes; the wall-clock time a turn worked is `endedAt - createdAt`.
   */
  endedAt: z.number().nullable().optional(),
  status: z.enum(messageStatuses).optional(),
  /** The structured geometry references a user message carries; its text holds each one's `@cad[...]` token. */
  references: cadReferencesSchema.optional(),
  /**
   * The numbered comments and annotated images a user message carries (comment pins and image mark up). A record this
   * build cannot read is dropped with the rest of the message kept, so a newer writer never costs an older reader the
   * message.
   */
  // oxlint-disable-next-line promise/prefer-await-to-then, unicorn/prefer-top-level-await -- zod's `.catch` is a schema fallback, not a promise.
  annotations: messageAnnotationsSchema.optional().catch(undefined),
});
