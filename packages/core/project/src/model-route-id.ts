/*
 * The model route id kind (TypeScript policy § 14; branded ids GI2). One entry of the model list an agent host offers:
 * the id a person's model choice stores, a turn asks for and the chat's history records beside the invocation. The
 * gateway's catalog names its entries (`/v1/models`), and a local provider or an external agent names its own. Declared
 * here because the agent host, the page's chat libraries and the API's gateway all name it, and none of them can depend
 * on the others.
 *
 * It is not the model's name at its supplier. The gateway resolves a route to a supplier and the supplier's own model
 * name (`openai-gpt-6.1-terra` runs `gpt-6.1-terra`), and usage is priced by that second name, which billing owns. Nor
 * is it the handle a viewer gives a loaded model.
 *
 * It is opaque, because a local provider chooses its shape. The bound is the widest one a writer enforces, the agent
 * log's.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One model an agent host can run, as the list that offers it names it.
 *
 * @public
 */
export type ModelRouteId = Id<'ModelRouteId'>;

/**
 * A model route id: any characters, 1 to 256 of them.
 *
 * @public
 */
export const modelRouteIdSchema: IdSchema<ModelRouteId> = idSchema(
  opaqueIdFormat({ noun: 'model route id', maxLength: 256, alphabet: 'any' }),
);
