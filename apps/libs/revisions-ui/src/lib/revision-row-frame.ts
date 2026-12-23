/**
 * History rows as they cross into the page (branded ids ID3): a host answers a `log` or `graph` read as JSON, so a
 * row's ids arrive as text. {@link parseRevisionRow} gives each its kind, one field and one row at a time: a field its
 * kind refuses is set aside with a warning and the rest of the row is kept; only a row whose own revision id is refused
 * is set aside, since nothing could address it.
 */
import { readStored, warnSetAsideOnce } from '@taucad/ids';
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

/**
 * Warn that a field's value is set aside: once per field and value, since every read repeats the history.
 *
 * @param field - The field, for the warning.
 * @returns The reporter for that field.
 */
const setAsideAs = (field: string): ((value: unknown) => void) =>
  warnSetAsideOnce(`[revisions] a revision row's ${field} is not one, so it is set aside`);
const onSetAside = {
  revisionId: setAsideAs('revision id'),
  treeId: setAsideAs('tree id'),
  turnId: setAsideAs('turn id'),
  restoredFrom: setAsideAs('restore source'),
  parent: setAsideAs('parent'),
  otherParent: setAsideAs('other parent'),
  otherParents: setAsideAs('other parents'),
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
    onSetAside.otherParents(value);
    return undefined;
  }
  return value.flatMap((other: unknown) => {
    const id = readStored(revisionIdSchema, other, onSetAside.otherParent);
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
  const revisionId = readStored(revisionIdSchema, revisionText, onSetAside.revisionId);
  if (revisionId === undefined) {
    return undefined;
  }
  const tree = readStored(treeIdSchema, treeId, onSetAside.treeId);
  const source = readStored(revisionIdSchema, restoredFrom, onSetAside.restoredFrom);
  const first = readStored(revisionIdSchema, parent, onSetAside.parent);
  const others = otherParentsOf(otherParents);
  return {
    ...rest,
    revisionId,
    turnId: readStored(turnIdSchema, turnId, onSetAside.turnId),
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
