/**
 * Provenance carried by the agent's tool contract (blueprint R4, invariant I5).
 *
 * A read names the source revision it was computed from; a write names the revision it produced.
 * Both speak the digest vocabulary the runtime's `SourceRevision` and the parameter manifest's
 * `identity.sourceFiles` already use, so the two are directly comparable — which is what lets a
 * host gate notice that a verdict answers for bytes the agent has since replaced.
 *
 * @module
 */

import { z } from 'zod';
import { sha256DigestFormat } from '@taucad/ids';
import { rootedFilePathSchema } from '#schemas/rooted-path.schema.js';

/**
 * A file's revision in the tool contract: the content digest of its bytes (`sha256:` and 64 lowercase hex digits, the
 * format `@taucad/cache-core`'s `contentDigestSchema` brands), or `'missing'` where no file exists at that path. The
 * text is not branded here: the tool contract is plain JSON, and a host compares it with the runtime's branded digest
 * as text.
 *
 * @public
 */
export const fileRevisionSchema = z.union([sha256DigestFormat({ noun: 'content digest' }), z.literal('missing')]);

/** The source closure a kernel-backed result was computed from. @public */
export const sourceRevisionSchema = z
  .object({
    entry: rootedFilePathSchema.describe('Entry file the kernel evaluated.'),
    files: z
      .record(rootedFilePathSchema, fileRevisionSchema)
      .describe('Digest of every source file in the entry closure, including the entry itself.'),
  })
  .strict();

/** The revision a write produced: the digest now at that path, or `'missing'` after a delete. @public */
export const writeRevisionSchema = z
  .object({
    path: rootedFilePathSchema.describe('Path the write produced.'),
    digest: fileRevisionSchema.describe('Digest of the bytes written, or "missing" once deleted.'),
  })
  .strict();

/** The source closure a kernel-backed result was computed from. @public */
export type SourceRevisionOutput = z.infer<typeof sourceRevisionSchema>;
/** The revision one write produced. @public */
export type WriteRevisionOutput = z.infer<typeof writeRevisionSchema>;
