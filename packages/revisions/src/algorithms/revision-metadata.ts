import { leasedRunIdSchema, turnIdSchema } from '@taucad/project-core/chat-history-id';
import { revisionIdSchema } from '@taucad/project-core/revision-id';
import { z } from 'zod';

/**
 * The person half of a recorded identity (S37, A26).
 *
 * Strict: a record whose person carries any other field, an address among
 * them, does not parse (I3, I7: there is no reader for that shape).
 *
 * @public
 */
export const revisionUserIdentitySchema = z
  .object({
    kind: z.literal('user'),
    id: z.string().min(1),
    name: z.string().optional(),
    anonymous: z.boolean().optional(),
  })
  .strict();

/**
 * What asked for a revision (S30), as `RevisionTrigger` names it.
 *
 * @public
 */
export const revisionCaptureSchema = z.enum([
  'turn',
  'save',
  'idle',
  'hidden',
  'close',
  'merge',
  'restore',
  'switch',
  /* The Start version, V1 (A6): a project made in Tau, or one brought in. */
  'create',
  'import',
]);

/**
 * Which Tau leg recorded a revision, as `RevisionVia` names it (blueprint B1).
 *
 * @public
 */
export const revisionViaSchema = z.enum(['browser', 'desktop', 'cli', 'serve', 'cloud']);

/** The refused ids already warned about, by field; at most {@link warnedLimit}, then it starts again. */
const warned = new Set<string>();
const warnedLimit = 256;

/**
 * An optional id field that a record keeps without: a value its kind refuses reads as absent, with a warning once per
 * field and value, so the rest of the record (who made it, and why) still reads (branded ids ID3).
 *
 * @internal
 * @param schema - The id's schema.
 * @param field - The field, for the warning.
 * @returns The field's schema.
 */
export const setAsideIfRefused = <Kind, Input>(
  schema: z.ZodType<Kind, Input>,
  field: string,
): z.ZodUnion<[z.ZodOptional<z.ZodType<Kind, Input>>, z.ZodPipe<z.ZodUnknown, z.ZodTransform<undefined>>]> =>
  z.union([
    schema.optional(),
    z.unknown().transform((value) => {
      const key = `${field}\u0000${JSON.stringify(value)}`;
      if (!warned.has(key)) {
        if (warned.size >= warnedLimit) {
          warned.clear();
        }
        warned.add(key);
        console.warn(`[revisions] a revision record's ${field} is not one, so it is set aside`);
      }
      return undefined;
    }),
  ]);

/**
 * Who one capture is by, as version 2 of the record carries it (blueprint B1):
 * a person, or an agent and the person it ran for. Both are required, so a
 * record that names no one does not parse (I1). The agent's run is a run name
 * (`LeasedRunName`): one its kind refuses, which an earlier build could write, is
 * set aside with a warning, and the agent and its person still read.
 *
 * @public
 */
export const revisionIdentitySchema = z.discriminatedUnion('kind', [
  revisionUserIdentitySchema,
  z
    .object({
      kind: z.literal('agent'),
      id: z.string().min(1),
      runId: setAsideIfRefused(leasedRunIdSchema, "actor's run id"),
      onBehalfOf: revisionUserIdentitySchema,
    })
    .strict(),
]);

/* Each held run its kind refuses is set aside alone, so the others still read. */
const eachHeldRunSchema = z
  .array(setAsideIfRefused(leasedRunIdSchema, 'held run id'))
  .transform((runIds) => runIds.filter((runId) => runId !== undefined));

/**
 * A revision's provenance, version 2 (blueprint B1): identity, capture and leg
 * required. There is no version 1 reader (I7). Its turn is a turn id
 * (`@taucad/project-core/chat-history-id`), its restore source a revision id, and its
 * run and held runs run names (`LeasedRunName`: a run id, or the legacy run id an
 * earlier build wrote): a value its kind refuses is set aside with a warning (one
 * held run alone, the others kept), and the rest of the record still reads.
 *
 * @public
 */
export const revisionProvenanceSchema = z.object({
  source: z.enum(['user', 'agent', 'merge', 'restore', 'import']),
  actor: revisionIdentitySchema,
  capture: revisionCaptureSchema,
  via: revisionViaSchema,
  runId: setAsideIfRefused(leasedRunIdSchema, 'run id'),
  attempt: z.number().optional(),
  turnCut: z.enum(['base', 'result']).optional(),
  heldRunIds: setAsideIfRefused(eachHeldRunSchema, 'held run ids'),
  turnId: setAsideIfRefused(turnIdSchema, 'turn id'),
  restoredFrom: setAsideIfRefused(revisionIdSchema, 'restore source'),
  createdAt: z.number(),
});

/**
 * Persisted revision metadata shared by browser storage and native Git notes.
 *
 * One identifier field, named `id`. The pair `id | revisionId` existed because
 * two writers named the same value differently and neither could be required;
 * a revision id is now the commit id, so there is one value and one name for it.
 *
 * @public
 */
export const revisionMetadataSchema = z.object({
  version: z.literal(2),
  id: revisionIdSchema,
  parents: z.array(revisionIdSchema),
  provenance: revisionProvenanceSchema,
  summary: z.object({
    generated: z.string(),
    edited: z.string().optional(),
  }),
});
