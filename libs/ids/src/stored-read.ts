import { z } from 'zod';

/*
 * Its own module, so a bundle that reads nothing stored loads none of it.
 *
 * A value an earlier build wrote is never refused whole, hidden, lost or rewritten (TypeScript policy § 14). A kind's
 * format admits only the shape it has now, so a stored read answers for the older ones: a field reads as absent, or a
 * row is set aside alone and the rest still read. Where old work must still finish, pass a schema that is a union of the
 * kind and its legacy kind (`storedRunIdSchema`), never a wider format.
 */

/**
 * Reads one stored value: the kind, or `undefined` for a value its schema refuses. It never throws, and it leaves what
 * is stored as it is.
 *
 * @param schema - The value's schema, usually an id kind's.
 * @param value - The stored value, unchecked.
 * @param onSetAside - Told a value the schema refuses, to count it or warn ({@link warnSetAsideOnce}). Not called when
 *   nothing is stored (`undefined` or `null`).
 * @returns The parsed value, or `undefined` when there is none or the schema refuses it.
 *
 * @example <caption>A stored id an earlier build may have written in another shape</caption>
 * ```typescript
 * import { idPrefix, idSchema, prefixedIdFormat, readStored } from '@taucad/ids';
 * import type { Id, IdSchema } from '@taucad/ids';
 *
 * type ProjectId = Id<'ProjectId'>;
 * const projectIdSchema: IdSchema<ProjectId> = idSchema(
 *   prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }),
 * );
 * const projectId = readStored(projectIdSchema, localStorage.getItem('last-project'));
 * ```
 *
 * @public
 */
export const readStored = <T>(
  schema: z.ZodType<T>,
  value: unknown,
  onSetAside?: (value: unknown) => void,
): T | undefined => {
  const parsed = schema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }
  if (value !== undefined && value !== null) {
    onSetAside?.(value);
  }
  return undefined;
};

/**
 * A stored row its schema refuses, kept whole so the caller can count it, show it or name why.
 *
 * @public
 */
export type SetAsideRow = {
  /** The row's place in the values read. */
  readonly index: number;
  /** The row as it is stored. */
  readonly value: unknown;
  /** Why the schema refused it. */
  readonly issues: readonly z.core.$ZodIssue[];
};

/**
 * Reads stored rows one at a time: each that parses, and each that does not set aside alone. The read never fails whole,
 * so one older row cannot hide the others.
 *
 * The rows are a view: a plain `z.object` drops the fields it does not name, so never write a parsed row back.
 *
 * @param rowSchema - One row's schema. Give a field the row can do without {@link absentIfRefused}.
 * @param values - The stored rows, unchecked. A store that may hold no list is the caller's to check first.
 * @returns The parsed rows in their stored order, and the rows set aside.
 *
 * @example <caption>List what reads, and say how much did not</caption>
 * ```typescript
 * import { absentIfRefused, idPrefix, idSchema, prefixedIdFormat, readStoredRows, warnSetAsideOnce } from '@taucad/ids';
 * import type { Id, IdSchema } from '@taucad/ids';
 * import { z } from 'zod';
 *
 * type ProjectId = Id<'ProjectId'>;
 * const projectIdSchema: IdSchema<ProjectId> = idSchema(
 *   prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }),
 * );
 * type RunId = Id<'RunId'>;
 * const runIdSchema: IdSchema<RunId> = idSchema(prefixedIdFormat({ prefix: idPrefix.run, noun: 'run id' }));
 * const jobRowSchema = z.object({
 *   projectId: projectIdSchema,
 *   runId: absentIfRefused(runIdSchema, warnSetAsideOnce("[jobs] a job row's run id is not one, so it is set aside")),
 * });
 * const { rows, setAside } = readStoredRows(jobRowSchema, JSON.parse(localStorage.getItem('jobs') ?? '[]'));
 * ```
 *
 * @public
 */
export const readStoredRows = <Row>(
  rowSchema: z.ZodType<Row>,
  values: readonly unknown[],
): { readonly rows: readonly Row[]; readonly setAside: readonly SetAsideRow[] } => {
  const rows: Row[] = [];
  const setAside: SetAsideRow[] = [];
  for (const [index, value] of values.entries()) {
    const parsed = rowSchema.safeParse(value);
    if (parsed.success) {
      rows.push(parsed.data);
    } else {
      setAside.push({ index, value, issues: parsed.error.issues });
    }
  }
  return { rows, setAside };
};

/**
 * The schema of a stored record's field the record can do without: a value `schema` refuses reads as absent, so the rest
 * of the record still reads. The key is optional in the record's type.
 *
 * For a view of stored data only. What it reads no longer holds the refused value, so never put it in a schema whose
 * output is written back, hashed or compared: that would lose or change what is stored. There, use a union with a legacy
 * kind, or keep the stored record beside the parsed one. On a wire it would hide a caller's mistake; use the kind's
 * schema there. `z.toJSONSchema` cannot describe its output.
 *
 * @param schema - The field's schema, usually an id kind's.
 * @param onSetAside - Told each value that is set aside, so the loss is seen: count it, or {@link warnSetAsideOnce}. Not
 *   called for a field that is absent or `null`.
 * @returns The field's schema.
 *
 * @public
 */
export const absentIfRefused = <T>(
  schema: z.ZodType<T>,
  onSetAside: (value: unknown) => void,
): z.ZodOptional<z.ZodType<T | undefined>> =>
  z
    .unknown()
    .transform((value) => readStored(schema, value, onSetAside))
    .optional();

/** The most refused values one reporter remembers; then it starts again, so a long-lived process stays bounded. */
const warnedLimit = 256;

/**
 * A text that tells one refused value from another. A store can hold values JSON cannot write (IndexedDB keeps a BigInt
 * and a cycle); those share one key per type, so the read they are part of still answers.
 *
 * @param value - The refused value.
 * @returns The key.
 */
const keyOf = (value: unknown): string => {
  try {
    return JSON.stringify(value);
  } catch {
    return typeof value;
  }
};

/**
 * An `onSetAside` that warns once per refused value, since a store is read again and again. Make it once, at module
 * scope, for each field it names. The message names the field, never the value: a stored value may be private.
 *
 * @param message - What was set aside, e.g. `"[revisions] a revision row's turn id is not one, so it is set aside"`.
 * @returns The reporter to pass to {@link absentIfRefused} or {@link readStored}.
 *
 * @public
 */
export const warnSetAsideOnce = (message: string): ((value: unknown) => void) => {
  const warned = new Set<string>();
  return (value) => {
    const key = keyOf(value);
    if (warned.has(key)) {
      return;
    }
    if (warned.size >= warnedLimit) {
      warned.clear();
    }
    warned.add(key);
    console.warn(message);
  };
};
