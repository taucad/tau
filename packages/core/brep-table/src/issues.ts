/**
 * Issue codes of face-table-v1.md § 14 and their report order (G2 ruling 3). Codes are append-only.
 */

/**
 * Every code the table validator reports, in the order face-table-v1.md § 14 lists them. Append-only.
 *
 * @public
 */
export const tableIssueCodes = [
  'TABLE_MAGIC_INVALID',
  'TABLE_VERSION_UNSUPPORTED',
  'TABLE_HEADER_INVALID',
  'TABLE_SECTION_OUT_OF_RANGE',
  'TABLE_SECTION_MISALIGNED',
  'TABLE_SECTION_LENGTH',
  'TABLE_SECTION_MISSING',
  'TABLE_SECTION_PADDING',
  'TABLE_DIRECTORY_MISMATCH',
  'TABLE_FACE_RECORD_INVALID',
  'TABLE_REFERENCE_OUT_OF_RANGE',
  'TABLE_LIMIT_EXCEEDED',
  'TABLE_STRUCTURE_MISMATCH',
  'TABLE_LOOP_EMPTY',
  'TABLE_LOOP_OPEN',
  'TABLE_CURVE_DEGENERATE',
  'TABLE_IDS_MISSING',
  'TABLE_IDS_INVALID',
  'TABLE_FRAME_INVALID',
  'TABLE_DERIVED_INVALID',
  'TABLE_FACE_KIND_UNKNOWN',
  'TABLE_FACE_KIND_RETIRED',
  'TABLE_FACE_KIND_RESERVED',
  'TABLE_SURFACE_RECORD_INVALID',
  'TABLE_RESERVED_NONZERO',
  'TABLE_OFFSET_BASE_INVALID',
  'TABLE_NONFINITE',
  'TABLE_FACE_NO_RECORD',
  'TABLE_CURVE_TYPE_UNKNOWN',
  'TABLE_CURVE_INVALID',
  'TABLE_BUILD_MISSING',
  'TABLE_TOLERANCE_INVALID',
  'TABLE_INSTANCE_INVALID',
  'TABLE_MATERIAL_INVALID',
  'TABLE_COMPONENT_INVALID',
  'TABLE_BOOLEAN_TREE_INVALID',
  'TABLE_BOOLEAN_LIMIT',
  'TABLE_TRIM_OUTSIDE_FACE',
] as const;

/**
 * A code the table validator reports.
 *
 * @public
 */
export type TableIssueCode = (typeof tableIssueCodes)[number];

/**
 * Host-level codes (face-table-v1.md § 11, § 7.4): a host reports them for a valid table it will not present. The
 * validator never does. `TABLE_FACE_KIND_UNSUPPORTED`: a drawn face has a kind no program the host has draws, so the
 * view is refused rather than shown with faces missing (invariant I7). Append-only.
 *
 * @public
 */
export const hostTableIssueCodes = [
  'TABLE_OVER_BUDGET',
  'TABLE_CURVE_TYPE_UNSUPPORTED',
  'TABLE_FACE_KIND_UNSUPPORTED',
] as const;

/**
 * One finding of a contract validator. `Code` is open so the artifact validator can add its own families
 * (`ARTIFACT_`, `PROGRAM_`, `OUTPUT_`, `GUARD_`, `SLOT_`, G2 ruling 3) on the same shape; codes are append-only.
 * `rule` is the number of the rule that raised it (face-table-v1.md § 14 for table codes); the locators are set where
 * they apply.
 *
 * @public
 */
export type ContractIssue<Code extends string = TableIssueCode> = Readonly<{
  code: Code;
  rule: number;
  message: string;
  part?: number;
  face?: number;
  loop?: number;
  curve?: number;
  section?: string;
  word?: number;
}>;

/**
 * A finding of the table validator.
 *
 * @public
 */
export type TableIssue = ContractIssue;

/**
 * The outcome of a read or a write: a value with no issue, or at least one issue in report order.
 *
 * @public
 */
export type Read<T, Code extends string = TableIssueCode> =
  // oxlint-disable-next-line typescript/no-restricted-types -- An accepted read carries no issue, by type.
  | Readonly<{ ok: true; value: T; issues: readonly [] }>
  | Readonly<{ ok: false; issues: readonly [ContractIssue<Code>, ...Array<ContractIssue<Code>>] }>;

const locator = (value: number | undefined): number => value ?? -1;

/**
 * Sorts issues into the report order of G2 ruling 3: rule, part, face, loop, curve, word. Stable, so issues that tie
 * keep the order the rule raised them in.
 *
 * @param issues - Issues in any order.
 * @returns A new array in report order.
 * @public
 */
export function sortIssues<Code extends string>(
  issues: ReadonlyArray<ContractIssue<Code>>,
): Array<ContractIssue<Code>> {
  return issues
    .map((issue, index) => ({ issue, index }))
    .toSorted(
      (a, b) =>
        a.issue.rule - b.issue.rule ||
        locator(a.issue.part) - locator(b.issue.part) ||
        locator(a.issue.face) - locator(b.issue.face) ||
        locator(a.issue.loop) - locator(b.issue.loop) ||
        locator(a.issue.curve) - locator(b.issue.curve) ||
        locator(a.issue.word) - locator(b.issue.word) ||
        a.index - b.index,
    )
    .map(({ issue }) => issue);
}

/**
 * Wraps a value, or issues, as a {@link Read}.
 *
 * @param value - The value to return when there is no issue.
 * @param issues - Issues in any order.
 * @returns The read outcome.
 * @public
 */
export function toRead<T, Code extends string>(value: T, issues: ReadonlyArray<ContractIssue<Code>>): Read<T, Code> {
  const [first, ...rest] = sortIssues(issues);
  if (first === undefined) {
    return { ok: true, value, issues: [] };
  }
  return { ok: false, issues: [first, ...rest] };
}
