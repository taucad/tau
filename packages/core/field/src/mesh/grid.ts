/** A point or extent in model units. @public */
export type FieldMeshVector = readonly [number, number, number];

/**
 * The sampling grid of one mesher job. Node `(i, j, k)` sits at `origin + cell * (i, j, k)`; its flat index is
 * `i + nodes[0] * (j + nodes[1] * k)`.
 * @public
 */
export type FieldGrid = Readonly<{
  /** Model units; position of node (0, 0, 0). */
  origin: FieldMeshVector;
  /** Edge of one cubic cell, in model units. */
  cell: number;
  /** Node count along each axis. */
  nodes: FieldMeshVector;
}>;

/** Options of {@link planFieldGrid}. @public */
export type FieldGridOptions = Readonly<{
  /** Cells along the longest side of the box: 128 by default, 256 for a fine export. */
  cells?: number;
  /** Cells of padding outside the box on each side, 2 by default. */
  padding?: number;
}>;

/**
 * The job ceiling of the mesher (blueprint WP-11, spike S-06): 20 million grid nodes, 80 MB of samples, and
 * 2.5 million triangles. A job above either is refused with {@link FieldMeshError}.
 * @public
 */
export const fieldMeshLimits = Object.freeze({
  nodes: 20_000_000,
  triangles: 2_500_000,
});

/** Why a mesher job is refused. @public */
export type FieldMeshErrorCode = 'RESOURCE_LIMIT';

/** One reason a mesher job is refused, at a pointer into the job (`/nodes` or `/triangles`). @public */
export type FieldMeshIssue = Readonly<{
  code: FieldMeshErrorCode;
  path: string;
  message: string;
}>;

/** Thrown by `planFieldGrid` and `extractFieldMesh` when a job exceeds {@link fieldMeshLimits}. @public */
export class FieldMeshError extends RangeError {
  public readonly code: FieldMeshErrorCode;
  public readonly issues: readonly FieldMeshIssue[];

  public constructor(issues: readonly [FieldMeshIssue, ...FieldMeshIssue[]]) {
    super(`Field mesh refused: ${issues.map((issue) => `${issue.path} ${issue.message}`).join('; ')}`);
    this.name = 'FieldMeshError';
    this.code = issues[0].code;
    this.issues = issues;
  }
}

/** Refuses a job whose grid holds more than `fieldMeshLimits.nodes` nodes. */
export const checkFieldGridNodes = (nodes: FieldMeshVector): number => {
  const count = nodes[0] * nodes[1] * nodes[2];
  if (count > fieldMeshLimits.nodes) {
    throw new FieldMeshError([
      {
        code: 'RESOURCE_LIMIT',
        path: '/nodes',
        message: `${String(count)} grid nodes exceed the ceiling of ${String(fieldMeshLimits.nodes)}`,
      },
    ]);
  }
  return count;
};

/** Refuses a job that would write more than `fieldMeshLimits.triangles` triangles. */
export const checkFieldMeshTriangles = (triangles: number): void => {
  if (triangles > fieldMeshLimits.triangles) {
    throw new FieldMeshError([
      {
        code: 'RESOURCE_LIMIT',
        path: '/triangles',
        message: `${String(triangles)} triangles exceed the ceiling of ${String(fieldMeshLimits.triangles)}`,
      },
    ]);
  }
};

const isWholeNumber = (value: number, minimum: number): boolean => Number.isInteger(value) && value >= minimum;

/**
 * The grid rule: cubic cells, the cell is the longest side of `bounds` divided by `cells`, and `padding` cells of
 * margin on each side. Throws a `RangeError` for an empty or non-finite box and {@link FieldMeshError} above the
 * node ceiling.
 * @public
 */
export const planFieldGrid = (
  bounds: Readonly<{ min: FieldMeshVector; max: FieldMeshVector }>,
  options: FieldGridOptions = {},
): FieldGrid => {
  const { cells = 128, padding = 2 } = options;
  if (!isWholeNumber(cells, 1)) {
    throw new RangeError(`cells must be a positive integer, got ${String(cells)}`);
  }
  if (!isWholeNumber(padding, 0)) {
    throw new RangeError(`padding must be a non-negative integer, got ${String(padding)}`);
  }
  const extent = [0, 1, 2].map((axis) => bounds.max[axis]! - bounds.min[axis]!) as [number, number, number];
  const longest = Math.max(...extent);
  if (!extent.every((length) => Number.isFinite(length) && length >= 0) || !(longest > 0)) {
    throw new RangeError('bounds must be finite with min not above max and a nonzero longest side');
  }
  const cell = longest / cells;
  const nodes = extent.map((length) => Math.ceil(length / cell - 1e-9) + 2 * padding + 1) as [number, number, number];
  checkFieldGridNodes(nodes);
  return {
    origin: [0, 1, 2].map((axis) => bounds.min[axis]! - padding * cell) as [number, number, number],
    cell,
    nodes,
  };
};
