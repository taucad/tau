/*
 * The annotation image id kind (TypeScript policy § 14). A message's annotations hold an entry for each picture with a
 * view, marks or pins; the page that adds the picture mints the entry's id before the picture is stored, and the pins
 * in the same annotations name their picture by it. It is not the picture's attachment, which its URL names.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { randomUuid } from '@taucad/utils/id';

/** One annotated picture of a draft or a sent message. @public */
export type AnnotationImageId = Id<'AnnotationImageId'>;

/** Parses an {@link AnnotationImageId}: any characters, 1 to 64 of them. @public */
export const annotationImageIdSchema: IdSchema<AnnotationImageId> = idSchema(
  opaqueIdFormat({ noun: 'annotation image id', maxLength: 64, alphabet: 'any' }),
);

/** Mint the id of a picture that joins a draft's annotations. @returns A random UUID. @public */
export const generateAnnotationImageId = (): AnnotationImageId => annotationImageIdSchema.parse(randomUuid());
