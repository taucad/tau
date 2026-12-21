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
 * @returns The parsed value, or `undefined` when there is none or the schema refuses it.
 *
 * @example <caption>A stored id an earlier build may have written in another shape</caption>
 * ```typescript
 * import { readStored } from '@taucad/ids';
 *
 * const projectId = readStored(projectIdSchema, localStorage.getItem('last-project'));
 * ```
 *
 * @public
 */
export const readStored = <T>(schema: z.ZodType<T>, value: unknown): T | undefined => {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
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
 * @param rowSchema - One row's schema. Give a field the row can do without {@link absentIfRefused}.
 * @param values - The stored rows, unchecked.
 * @returns The parsed rows in their stored order, and the rows set aside.
 *
 * @example <caption>List what reads, and say how much did not</caption>
 * ```typescript
 * import { absentIfRefused, readStoredRows } from '@taucad/ids';
 *
 * const jobRowSchema = z.object({ projectId: projectIdSchema, runId: absentIfRefused(runIdSchema) });
 * const { rows, setAside } = readStoredRows(jobRowSchema, stored);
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
 * For a stored read only. On a wire it would hide a caller's mistake; use the kind's schema there.
 *
 * @param schema - The field's schema, usually an id kind's.
 * @param onSetAside - Told each value that is set aside, to count it or warn. Not called for a field that is absent.
 * @returns The field's schema.
 *
 * @public
 */
export const absentIfRefused = <T>(
  schema: z.ZodType<T>,
  onSetAside?: (value: unknown) => void,
): z.ZodOptional<z.ZodType<T | undefined>> =>
  z
    .unknown()
    .transform((value) => {
      const parsed = schema.safeParse(value);
      if (parsed.success) {
        return parsed.data;
      }
      onSetAside?.(value);
      return undefined;
    })
    .optional();
