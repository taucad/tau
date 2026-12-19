/**
 * Jumper-wire routing for the breadboard view.
 *
 * Wires are dressed the way a tidy builder lays jumpers: in straight runs along the rows and columns with rounded
 * bends, around bodies rather than over them, never over another leg or wire end, and never along another wire. Two
 * wires may only cross at right angles, so every wire's run and both its ends stay visible.
 *
 * The router searches a half-pitch grid over the boards: a shortest path over (cell, heading) states, with a cost per
 * step, per bend, per body or lead covered, per hole covered, per crossing and per step beside another wire, from every
 * free hole of one node to every free hole of the other. A step along a lane another wire already runs along is refused
 * outright unless no other route exists.
 */

/** A point in the drawing's frame, in millimetres. */
export type RoutePoint = { readonly x: number; readonly y: number };

/** The grid the router searches. */
export type RouteGrid = {
  readonly originX: number;
  readonly originY: number;
  readonly step: number;
  readonly columns: number;
  readonly rows: number;
  /** Cost of entering each cell from bodies, leads and the board's edge. */
  readonly body: Float32Array;
  /** Cost of entering each cell from holes: a hole in use (a leg or a wire end) and, a little, a free one. */
  readonly hole: Float32Array;
  /** How many laid wires run through each cell along its row, and along its column. */
  readonly along: readonly [Uint16Array, Uint16Array];
  /** Search buffers, reused between searches. */
  readonly best: Float64Array;
  readonly previous: Int32Array;
};

/** The cost of a step through a body or over a lead, per cell. */
const bodyCost = 120;
/**
 * The cost of a step off the boards: between stacked boards a little (the gap is a fair channel for wires from one
 * board to the next), beyond the boards' outer edges a lot.
 */
const offBoardCost = [4, 40] as const;
/** The cost of lying over a free hole: wires run between the rows of holes where they can. */
const freeHoleCost = 0.35;
/**
 * The cost of covering a hole in use, of brushing past one, and of squeezing through the half-pitch gap between two
 * holes in use side by side (the wire's insulation then lies over both).
 */
const holeCost = [1500, 8, 300] as const;
/** The cost of crossing a wire, of running beside one (their insulation touches), and of running along one. */
const wireCost = [12, 6, 1000] as const;
/** The cost of a bend. */
const bendCost = 2.5;
/** How much the search trusts its distance estimate over exactness: a little above 1 finds near-best routes fast. */
const estimateWeight = 2;

/** The four headings are east (0), south (1), west (2) and north (3): even ones run along a row, odd ones along a column. */

/** Heading index for "not yet moving": the first step costs no bend. */
const still = 4;
const states = 5;

/**
 * A grid of `step` cells over `width` × `height` millimetres, aligned so `(alignX, alignY)` (a hole) is a cell centre.
 *
 * @param extent - Width, height, and a point the grid passes through.
 * @param step - The cell size, in millimetres.
 * @returns An empty grid.
 */
export const createRouteGrid = (
  [width, height, alignX, alignY]: readonly [number, number, number, number],
  step: number,
): RouteGrid => {
  const originX = alignX - Math.floor(alignX / step) * step;
  const originY = alignY - Math.floor(alignY / step) * step;
  const columns = Math.floor((width - originX) / step) + 1;
  const rows = Math.floor((height - originY) / step) + 1;
  const size = columns * rows;
  return {
    originX,
    originY,
    step,
    columns,
    rows,
    body: new Float32Array(size),
    hole: new Float32Array(size),
    along: [new Uint16Array(size), new Uint16Array(size)],
    best: new Float64Array(size * states),
    previous: new Int32Array(size * states),
  };
};

const cellOf = (grid: RouteGrid, point: RoutePoint): number => {
  const column = Math.min(grid.columns - 1, Math.max(0, Math.round((point.x - grid.originX) / grid.step)));
  const row = Math.min(grid.rows - 1, Math.max(0, Math.round((point.y - grid.originY) / grid.step)));
  return row * grid.columns + column;
};

const centreOf = (grid: RouteGrid, cell: number): RoutePoint => ({
  x: grid.originX + (cell % grid.columns) * grid.step,
  y: grid.originY + Math.floor(cell / grid.columns) * grid.step,
});

/** The cell one step along a heading, or -1 off the grid. */
const stepFrom = (grid: RouteGrid, cell: number, heading: number): number => {
  const { columns, rows } = grid;
  const column = cell % columns;
  switch (heading) {
    case 0: {
      return column + 1 < columns ? cell + 1 : -1;
    }
    case 1: {
      return cell + columns < columns * rows ? cell + columns : -1;
    }
    case 2: {
      return column > 0 ? cell - 1 : -1;
    }
    default: {
      return cell >= columns ? cell - columns : -1;
    }
  }
};

type Box = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/**
 * Marks every cell outside the boards as off-board.
 *
 * @param grid - The grid.
 * @param boards - The boards' bodies, in millimetres.
 */
export const markBoards = (grid: RouteGrid, boards: readonly Box[]): void => {
  const [top, bottom] = [Math.min(...boards.map((box) => box.y)), Math.max(...boards.map((box) => box.y + box.height))];
  const [left, right] = [Math.min(...boards.map((box) => box.x)), Math.max(...boards.map((box) => box.x + box.width))];
  for (let cell = 0; cell < grid.body.length; cell++) {
    const { x, y } = centreOf(grid, cell);
    const inside = boards.some(
      (box) => x > box.x + 1 && x < box.x + box.width - 1 && y > box.y + 1 && y < box.y + box.height - 1,
    );
    if (!inside) {
      const between = x > left + 1 && x < right - 1 && y > top + 1 && y < bottom - 1;
      grid.body[cell] = Math.max(grid.body[cell]!, offBoardCost[between ? 0 : 1]);
    }
  }
};

/**
 * Marks a box (a part's body) as costly to cross.
 *
 * @param grid - The grid.
 * @param box - The box, in millimetres.
 */
export const markBox = (grid: RouteGrid, box: Box): void => {
  for (let cell = 0; cell < grid.body.length; cell++) {
    const { x, y } = centreOf(grid, cell);
    if (x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height) {
      grid.body[cell] = bodyCost;
    }
  }
};

/**
 * Marks a segment (a lead between a hole and its body, or a supply's lead) as costly to cross.
 *
 * @param grid - The grid.
 * @param segment - The segment's ends, in millimetres.
 */
export const markSegment = (grid: RouteGrid, [a, b]: readonly [RoutePoint, RoutePoint]): void => {
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (grid.step / 2)));
  for (let index = 0; index <= steps; index++) {
    const t = index / steps;
    const cell = cellOf(grid, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    grid.body[cell] = Math.max(grid.body[cell]!, bodyCost);
  }
};

/**
 * Marks a free hole: a wire may lie over it, but prefers the gaps between rows.
 *
 * @param grid - The grid.
 * @param point - The hole's centre.
 */
export const markFreeHole = (grid: RouteGrid, point: RoutePoint): void => {
  const cell = cellOf(grid, point);
  grid.hole[cell] = Math.max(grid.hole[cell]!, freeHoleCost);
};

/**
 * Marks a hole in use: covering it hides a leg or a wire end.
 *
 * @param grid - The grid.
 * @param point - The hole's centre.
 */
export const markHole = (grid: RouteGrid, point: RoutePoint): void => {
  const cell = cellOf(grid, point);
  grid.hole[cell] = Math.max(grid.hole[cell]!, holeCost[0]);
  for (let heading = 0; heading < 4; heading++) {
    const near = stepFrom(grid, cell, heading);
    if (near >= 0) {
      // The gap between this hole and the next one along: squeezed when that one is in use too.
      const far = stepFrom(grid, near, heading);
      const squeezed = far >= 0 && grid.hole[far]! >= holeCost[0];
      grid.hole[near] = Math.max(grid.hole[near]!, squeezed ? holeCost[2] : holeCost[1]);
    }
  }
};

/** A route: which source and target it joins, its corner points (ends exact), its cells, and its cost. */
export type Route = {
  readonly from: number;
  readonly to: number;
  readonly points: RoutePoint[];
  /** The cells the wire covers, each with whether the wire runs along its row and along its column there. */
  readonly cells: ReadonlyArray<readonly [number, readonly [boolean, boolean]]>;
  readonly cost: number;
  /** The part of the cost beyond length and bends: what the wire covers, crosses or runs beside. */
  readonly penalty: number;
};

/**
 * Lays a route's wire on the grid (`sign` 1), or lifts it again (`sign` -1) to route it afresh.
 *
 * @param grid - The grid.
 * @param route - The route.
 * @param sign - 1 to lay, -1 to lift.
 */
export const layRoute = (grid: RouteGrid, route: Route, sign: 1 | -1): void => {
  for (const [cell, axes] of route.cells) {
    for (const axis of [0, 1] as const) {
      if (axes[axis]) {
        const lanes = grid.along[axis];
        lanes[cell] = (lanes[cell] ?? 0) + sign;
      }
    }
  }
};

/** The cost of a wire running along `axis` through a cell: what it covers, crosses, or runs beside or along. */
const passCost = (grid: RouteGrid, cell: number, axis: 0 | 1): number => {
  const same = grid.along[axis];
  const other = grid.along[axis === 0 ? 1 : 0];
  let cost = grid.body[cell]! + grid.hole[cell]!;
  if (same[cell]! > 0) {
    cost += wireCost[2];
  } else if (other[cell]! > 0) {
    cost += wireCost[0];
  }
  // A wire in a lane beside this one, running the same way, touches it all along.
  const before = stepFrom(grid, cell, axis === 0 ? 1 : 0);
  const after = stepFrom(grid, cell, axis === 0 ? 3 : 2);
  if ((before >= 0 && same[before]! > 0) || (after >= 0 && same[after]! > 0)) {
    cost += wireCost[1];
  }
  return cost;
};

/**
 * The cost of a wire ending in a cell: whatever lies over the hole there (a body or a lead) and any wire already
 * running over it would hide the end.
 */
const endCost = (grid: RouteGrid, cell: number): number =>
  grid.body[cell]! + (grid.along[0][cell]! + grid.along[1][cell]! > 0 ? wireCost[2] : 0);

/**
 * What a laid route covers, crosses or runs beside on the grid as it stands now (lanes of free holes aside): the
 * penalty {@link findRoute} would charge it today, so wires laid later count against it.
 *
 * @param grid - The grid, with the route laid on it.
 * @param route - The route.
 * @returns The penalty.
 */
export const routePenalty = (grid: RouteGrid, route: Route): number => {
  layRoute(grid, route, -1);
  const { cells } = route;
  let penalty = 0;
  for (const [index, [cell, axes]] of cells.entries()) {
    if (index === 0 || index === cells.length - 1) {
      penalty += endCost(grid, cell);
      continue;
    }
    const covered = grid.body[cell]! + Math.max(0, grid.hole[cell]! - freeHoleCost);
    for (const axis of [0, 1] as const) {
      if (axes[axis]) {
        penalty += passCost(grid, cell, axis) - grid.body[cell]! - grid.hole[cell]!;
      }
    }
    penalty += covered;
  }
  layRoute(grid, route, 1);
  return penalty;
};

/** A binary min-heap of states by priority, in typed arrays that grow as needed. */
class Heap {
  private keys = new Float64Array(1024);
  private values = new Int32Array(1024);
  private count = 0;

  public get size(): number {
    return this.count;
  }

  public push(key: number, value: number): void {
    if (this.count === this.keys.length) {
      const keys = new Float64Array(this.count * 2);
      const values = new Int32Array(this.count * 2);
      keys.set(this.keys);
      values.set(this.values);
      this.keys = keys;
      this.values = values;
    }
    const { keys, values } = this;
    let index = this.count++;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (keys[parent]! <= key) {
        break;
      }
      keys[index] = keys[parent]!;
      values[index] = values[parent]!;
      index = parent;
    }
    keys[index] = key;
    values[index] = value;
  }

  /** The smallest key, before {@link pop} removes it. */
  public peekKey(): number {
    return this.keys[0]!;
  }

  public pop(): number {
    const { keys, values } = this;
    const top = values[0]!;
    this.count--;
    const [key, value] = [keys[this.count]!, values[this.count]!];
    let index = 0;
    for (;;) {
      let child = 2 * index + 1;
      if (child >= this.count) {
        break;
      }
      if (child + 1 < this.count && keys[child + 1]! < keys[child]!) {
        child++;
      }
      if (keys[child]! >= key) {
        break;
      }
      keys[index] = keys[child]!;
      values[index] = values[child]!;
      index = child;
    }
    keys[index] = key;
    values[index] = value;
    return top;
  }
}

/**
 * The cheapest route from any source to any target, or `undefined` when there is none. The route is not laid: see
 * {@link layRoute}.
 *
 * @param grid - The grid.
 * @param ends - The candidate holes at each end.
 * @returns The route, with the indexes of the source and target it uses.
 */
export const findRoute = (
  grid: RouteGrid,
  [sources, targets]: readonly [readonly RoutePoint[], readonly RoutePoint[]],
): Route | undefined => {
  const { best, previous } = grid;
  best.fill(Number.POSITIVE_INFINITY);
  previous.fill(-1);
  const heap = new Heap();
  const targetCells = new Map<number, number>();
  for (const [index, point] of targets.entries()) {
    const cell = cellOf(grid, point);
    if (!targetCells.has(cell)) {
      targetCells.set(cell, index);
    }
  }
  // A* on the distance to the nearest target: every step costs at least one.
  const targetCoordinates = [...targetCells.keys()].map(
    (cell) => [cell % grid.columns, Math.floor(cell / grid.columns)] as const,
  );
  const estimate = (cell: number): number => {
    const [column, row] = [cell % grid.columns, Math.floor(cell / grid.columns)];
    let nearest = Number.POSITIVE_INFINITY;
    for (const [x, y] of targetCoordinates) {
      nearest = Math.min(nearest, Math.abs(x - column) + Math.abs(y - row));
    }
    return nearest * estimateWeight;
  };
  const sourceCells = new Map<number, number>();
  for (const [index, point] of sources.entries()) {
    const cell = cellOf(grid, point);
    if (!sourceCells.has(cell)) {
      sourceCells.set(cell, index);
      const state = cell * states + still;
      best[state] = endCost(grid, cell);
      heap.push(best[state] + estimate(cell), state);
    }
  }
  let found = -1;
  while (heap.size > 0) {
    const priority = heap.peekKey();
    const state = heap.pop();
    const cell = Math.floor(state / states);
    const cost = best[state]!;
    if (priority > cost + estimate(cell) + 1e-9) {
      continue;
    }
    if (targetCells.has(cell)) {
      found = state;
      break;
    }
    const heading = state % states;
    for (let next = 0; next < 4; next++) {
      if (heading !== still && (heading + 2) % 4 === next) {
        continue;
      }
      const to = stepFrom(grid, cell, next);
      if (to < 0) {
        continue;
      }
      const axis = (next % 2) as 0 | 1;
      let stepCost = 1;
      if (heading !== still && heading !== next) {
        // A bend: the wire now runs both ways through this cell.
        stepCost +=
          bendCost + (sourceCells.has(cell) ? 0 : passCost(grid, cell, axis) - grid.body[cell]! - grid.hole[cell]!);
      }
      // The end hole pays only for what lies over it; every other cell pays for what the wire covers there.
      stepCost += targetCells.has(to) ? endCost(grid, to) : passCost(grid, to, axis);
      const nextState = to * states + next;
      const total = cost + stepCost;
      if (total < best[nextState]!) {
        best[nextState] = total;
        previous[nextState] = state;
        heap.push(total + estimate(to), nextState);
      }
    }
  }
  if (found < 0) {
    return undefined;
  }
  const path: Array<[number, number]> = [];
  for (let state = found; state >= 0; state = previous[state]!) {
    path.push([Math.floor(state / states), state % states]);
  }
  path.reverse();
  const from = sourceCells.get(path[0]![0])!;
  const to = targetCells.get(path.at(-1)![0])!;
  // Each cell's axes: the heading it was entered on and the heading it is left on.
  const cells = path.map(([cell, heading], index): [number, [boolean, boolean]] => {
    const runs = [heading, path[index + 1]?.[1]].filter((value) => value !== undefined && value !== still);
    return [cell, [runs.some((value) => value! % 2 === 0), runs.some((value) => value! % 2 === 1)]];
  });
  const corners: RoutePoint[] = [sources[from]!];
  let bends = 0;
  for (let index = 1; index < path.length - 1; index++) {
    if (path[index]![1] !== path[index + 1]![1]) {
      corners.push(centreOf(grid, path[index]![0]));
      bends++;
    }
  }
  corners.push(targets[to]!);
  const cost = best[found]!;
  return { from, to, points: corners, cells, cost, penalty: Math.max(0, cost - (path.length - 1) - bends * bendCost) };
};
