/**
 * History rows as they cross into the page (branded ids ID3): a host answers a `log` or `graph` read as JSON, so a
 * row's ids arrive as text. {@link parseRevisionRow} gives each its kind, one field and one row at a time: a field its
 * kind refuses is set aside with a warning and the rest of the row is kept; only a row whose own revision id is refused
 * is set aside, since nothing could address it.
 */
import { treeIdSchema } from '@taucad/project-core/checkout-id';
import { turnIdSchema } from '@taucad/project-core/chat-history-id';
import { revisionIdSchema } from '@taucad/project-core/revision-id';
import type { RevisionRow } from '@taucad/revisions';

/** The row fields that hold ids of a kind. */
type KindedField = 'revisionId' | 'treeId' | 'turnId' | 'restoredFrom' | 'parent' | 'otherParents';

/** `T` with each id kind a row carries as text. */
type Textual<T> = T extends RevisionRow[KindedField] & string
  ? string
  : T extends ReadonlyArray<infer Element>
    ? ReadonlyArray<Textual<Element>>
    : T;

/**
 * A history row with its ids as text: what a host answers, and what the page parses.
 *
 * @public
 */
export type RevisionRowFrame = Omit<RevisionRow, KindedField> & {
  readonly [Key in keyof Pick<RevisionRow, KindedField>]: Textual<RevisionRow[Key]>;
};

/** The refused values already warned about, by field; at most {@link warnedLimit}, then it starts again. */
const warned = new Set<string>();
const warnedLimit = 256;

/**
 * Warn that a field's value is set aside: once per field and value, since every read repeats the history.
 *
 * @param field - The field, for the warning.
 * @param value - The value it held.
 */
const warnSetAside = (field: string, value: unknown): void => {
  const key = `${field}\u0000${JSON.stringify(value)}`;
  if (warned.has(key)) {
    return;
  }
  if (warned.size >= warnedLimit) {
    warned.clear();
  }
  warned.add(key);
  console.warn(`[revisions] a revision row's ${field} is not one, so it is set aside`);
};

/**
 * Parse one id field: its kind, or `undefined` set aside with a warning (once per field and value).
 *
 * @param schema - The id's schema.
 * @param schema.safeParse - Parses a value.
 * @param value - The text the row held, or `undefined` when it held none.
 * @param field - The field, for the warning.
 * @returns The id, or `undefined` when there was none or its kind refused it.
 */
const idOf = <Kind>(
  schema: Readonly<{ safeParse: (value: unknown) => { success: true; data: Kind } | { success: false } }>,
  value: unknown,
  field: string,
): Kind | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    warnSetAside(field, value);
    return undefined;
  }
  return parsed.data;
};

/**
 * Parse a row's other parents: each its kind refuses is left out with a warning, and a value that is no list at all is
 * set aside whole, read as none.
 *
 * @param value - What the row held, or `undefined` when it held none.
 * @returns The other parents, or `undefined` when there were none or the value was no list.
 */
const otherParentsOf = (value: unknown): RevisionRow['otherParents'] => {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    warnSetAside('other parents', value);
    return undefined;
  }
  return value.flatMap((other: unknown) => {
    const id = idOf(revisionIdSchema, other, 'other parent');
    return id === undefined ? [] : [id];
  });
};

/**
 * Give one history row's ids their kinds (ID3). A tree id, turn id, restore source or parent its kind refuses reads as
 * none, and each other parent so refused is left out (other parents that are no list read as none), each with a warning; every other field is kept as it came.
 *
 * @param row - The row as it arrived, with whatever fields of its own a reader adds (`line`, `branch`).
 * @returns The row the page reads, or `undefined` when its own revision id is refused.
 * @public
 */
export const parseRevisionRow = <Row extends RevisionRowFrame>(
  row: Row,
): (Omit<Row, KindedField> & RevisionRow) | undefined => {
  const { revisionId: revisionText, treeId, turnId, restoredFrom, parent, otherParents, ...rest } = row;
  const revisionId = idOf(revisionIdSchema, revisionText, 'revision id');
  if (revisionId === undefined) {
    return undefined;
  }
  const tree = idOf(treeIdSchema, treeId, 'tree id');
  const source = idOf(revisionIdSchema, restoredFrom, 'restore source');
  const first = idOf(revisionIdSchema, parent, 'parent');
  const others = otherParentsOf(otherParents);
  return {
    ...rest,
    revisionId,
    turnId: idOf(turnIdSchema, turnId, 'turn id'),
    ...(tree === undefined ? {} : { treeId: tree }),
    ...(source === undefined ? {} : { restoredFrom: source }),
    ...(first === undefined ? {} : { parent: first }),
    ...(others === undefined ? {} : { otherParents: others }),
  };
};

/**
 * Give a history read's rows their kinds, one row at a time: a row that is not an object, or whose revision id is
 * refused, is set aside, and every other row is kept.
 *
 * @param rows - The rows as they arrived.
 * @returns The rows the page reads, in order.
 * @public
 */
export const parseRevisionRows = <Row extends RevisionRowFrame>(
  rows: readonly Row[],
): Array<Omit<Row, KindedField> & RevisionRow> =>
  rows.flatMap((row) => {
    /* A row is text from a host: one that is no object at all is set aside like one with no revision id. */
    const value: unknown = row;
    const parsed = typeof value === 'object' && value !== null ? parseRevisionRow(row) : undefined;
    return parsed === undefined ? [] : [parsed];
  });
