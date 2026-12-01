import type { z } from 'zod';

/**
 * The type of the id kind `Name`: a `Base` string that only `Name`'s schema produces.
 *
 * Declare each kind once, in the module that owns it, as the whole right-hand side of an alias of the same name.
 * Two kinds never assign to each other, and a plain string assigns to neither; an id is still a string wherever a
 * string is read.
 *
 * @example <caption>Declare a kind, and a kind over a narrower base</caption>
 * ```typescript
 * import type { Id } from '@taucad/ids';
 *
 * export type ProjectId = Id<'ProjectId'>;
 * export type ContentDigest = Id<'ContentDigest', `sha256:${string}`>;
 * ```
 *
 * @public
 */
export type Id<Name extends string, Base extends string = string> = Base & z.core.$brand<Name>;

/**
 * The declared type of an id kind's schema: it accepts a string and produces the kind.
 *
 * It names no zod internal newer than zod 4.1, so declarations that name it compile on the whole `^4.1.0` peer range.
 *
 * @public
 */
export type IdSchema<T extends Id<string>> = z.ZodType<T, string>;

/**
 * Brands a string format as the schema of one id kind. The kind comes from the annotation, so always annotate:
 * without it the schema's output assigns to no kind. The only `.brand()` call in the workspace.
 *
 * @param format - The string format the kind's values have, usually `prefixedIdFormat`, `sha256DigestFormat` or
 *   `opaqueIdFormat`.
 * @returns The kind's schema.
 *
 * @example <caption>Declare a kind and its schema in the module that owns it</caption>
 * ```typescript
 * import { idPrefix, idSchema, prefixedIdFormat } from '@taucad/ids';
 * import type { Id, IdSchema } from '@taucad/ids';
 *
 * export type ProjectId = Id<'ProjectId'>;
 * export const projectIdSchema: IdSchema<ProjectId> = idSchema(
 *   prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }),
 * );
 * ```
 *
 * @public
 */
export const idSchema = <T extends Id<string>>(format: z.ZodType<string, string>): IdSchema<T> =>
  // `.brand()` returns `format` itself; the cast states its output as the annotated kind, which zod cannot name.
  format.brand() as unknown as IdSchema<T>;
