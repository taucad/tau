import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { randomUuid } from '@taucad/utils/id';

/**
 * One collection pass of a project's compute cache (`runId` in `.tau/cache/compute/v1/gc/state.json`): a v4 UUID, as
 * every build has written it.
 *
 * @internal
 */
export type ComputeRunId = Id<'ComputeRunId'>;

/**
 * Parses a compute cache collection pass id: the UUIDs `z.uuid()` admits, which every build wrote here.
 *
 * @internal
 */
export const computeRunIdSchema: IdSchema<ComputeRunId> = idSchema(
  opaqueIdFormat({ noun: 'compute run id', maxLength: 36, alphabet: 'any' }).regex(
    /^(?:[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}|0{8}-0{4}-0{4}-0{4}-0{12}|f{8}-f{4}-f{4}-f{4}-f{12})$/iu,
    'Expected a compute run id: a UUID.',
  ),
);

/**
 * Mints a compute cache collection pass id.
 *
 * @internal
 * @returns A fresh collection pass id.
 */
export const generateComputeRunId = (): ComputeRunId => computeRunIdSchema.parse(randomUuid());
