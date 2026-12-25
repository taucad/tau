/*
 * The parameter request id kind (TypeScript policy § 14; branded ids ID2, GI2). Whoever proposes a parameter operation
 * chooses the id: an agent, through `apply_parameter_operation`, or an editing surface of the page. The parameter set's
 * owner settles the request under it, and the proposer names it again to confirm or cancel the plan it proposed.
 * Declared here because the parameter engine, the viewer and the chat tool schemas all name it.
 */
import { idSchema, opaqueIdFormat, randomUuid } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One parameter operation, chosen by whoever proposes it and reused only for an identical retry.
 *
 * @public
 */
export type ParameterRequestId = Id<'ParameterRequestId'>;

/**
 * A parameter request id: any characters, 1 to 256 of them. The chat tool's input also refuses one of whitespace only.
 *
 * @public
 */
export const parameterRequestIdSchema: IdSchema<ParameterRequestId> = idSchema(
  opaqueIdFormat({ noun: 'parameter request id', maxLength: 256, alphabet: 'any' }),
);

/**
 * Mint the id of an operation an editing surface of the page proposes.
 *
 * @returns A random UUID.
 * @public
 */
export const generateParameterRequestId = (): ParameterRequestId => parameterRequestIdSchema.parse(randomUuid());
