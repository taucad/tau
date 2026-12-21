/*
 * The supplier model id kind (TypeScript policy § 14; branded ids GI2). A model supplier, or the gateway or external
 * agent that serves its models, names each model it offers. Tau sends the name with a model request, prices the request
 * by it, and records it in the chat's history beside the invocation. Declared here because the agent host, the page's
 * chat libraries and the API's gateway all name it, and none of them can depend on the others.
 *
 * The id is opaque: the supplier chooses its shape (`claude-…`, `vendor/model:tag`, a versioned resource name). It is
 * never the handle a viewer gives a loaded model, which is a kind of its own.
 *
 * The bound is the widest one a writer enforces, the agent log's. Stored chat rows held the name with no bound, so a
 * store reads it as absent when it does not parse and never refuses the row for it.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One model a supplier serves, as the supplier names it.
 *
 * @public
 */
export type SupplierModelId = Id<'SupplierModelId'>;

/**
 * A supplier model id: any characters, 1 to 256 of them.
 *
 * @public
 */
export const supplierModelIdSchema: IdSchema<SupplierModelId> = idSchema(
  opaqueIdFormat({ noun: 'supplier model id', maxLength: 256, alphabet: 'any' }),
);
