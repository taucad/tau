/*
 * The model attempt id kind (TypeScript policy § 14). An agent host names each attempt at a model call and sends the
 * name to the gateway, which keys the call by it until it settles; the chat's log and its usage record the attempt. It
 * joins a run id to its attempt and position, so it has a bounded opaque format rather than a prefix. Here because the
 * chat's message schemas name it below the agent host.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One model invocation attempt: the gateway's attempt key (`x-tau-attempt-id`), recorded by the
 * `model.invocation-*` rows and asked about again until the gateway settles it.
 *
 * @public
 */
export type ModelAttemptId = Id<'ModelAttemptId'>;

/**
 * A model attempt id: 1 to 128 letters, digits and `. _ : -`, such as `run_…:1:0`, the gateway's attempt key bound.
 *
 * @public
 */
export const modelAttemptIdSchema: IdSchema<ModelAttemptId> = idSchema(
  opaqueIdFormat({ noun: 'model attempt id', maxLength: 128 }),
);
