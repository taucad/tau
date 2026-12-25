/*
 * The measurement id kind (TypeScript policy § 14; branded ids GI2). One measurement taken in a view of a model. The
 * viewer mints it, a pinned one keeps it in its view's record (`.tau/workbench/views/<id>.json`), and an agent that
 * writes a view chooses its own. Declared here because the viewer mints it and the workbench record stores it, and
 * neither package depends on the other.
 *
 * Records hold several shapes: a prefixed id, an older nanoid, or whatever an agent chose. So the format is opaque,
 * with the bound every record has been read with.
 */
import { generatePrefixedId, idPrefix, idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One measurement taken in a view of a model.
 *
 * @public
 */
export type MeasurementId = Id<'MeasurementId'>;

/**
 * A measurement id: any characters, 1 to 64 of them.
 *
 * @public
 */
export const measurementIdSchema: IdSchema<MeasurementId> = idSchema(
  opaqueIdFormat({ noun: 'measurement id', maxLength: 64, alphabet: 'any' }),
);

/**
 * Mint the id of a measurement a person takes.
 *
 * @returns `meas_` and random characters.
 * @public
 */
export const generateMeasurementId = (): MeasurementId =>
  measurementIdSchema.parse(generatePrefixedId(idPrefix.measurement));
