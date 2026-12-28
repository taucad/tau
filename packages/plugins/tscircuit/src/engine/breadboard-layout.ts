/**
 * The breadboard layout: where each part of a circuit goes on solderless breadboards, and the jumper wires that join
 * what the board's own contacts do not.
 *
 * - The board is a real one: the BB830 (830 tie points, 165.1 × 54.6 mm, 63 columns of two 5-hole strips either side
 *   of a 7.62 mm channel, and four power rails of 50 holes in groups of five), or its 400-point half (30 columns, rails
 *   of 25) when the circuit fits on one. Everything sits on the 2.54 mm grid. A circuit too big for one BB830 continues
 *   on more, stacked one under another.
 * - Each part takes its through-hole twin, whatever its footprint: an 0402 resistor is a quarter-watt axial resistor,
 *   a chip of up to 40 pins is its DIP, straddling the channel, and a bigger one sits on a breakout board with the
 *   same two rows of pins.
 * - The supply (a battery, power or voltage source) stays off the board and feeds the top rails; a second supply feeds
 *   the bottom rails. Without a supply, a ground net and one power net take the rails by name.
 * - A net lives in one or more 5-hole strips (or on a rail). Parts are placed where their legs reach a strip of each
 *   of their nets; when a leg cannot, it takes a new strip, and wires then join every net's strips and rails.
 *
 * The layout is plain data. {@link breadboardConnectivity} reads it back as a netlist, so a test (and the view's
 * issues) can show the board wires exactly the circuit's nets.
 */

import {
  createRouteGrid,
  findRoute,
  layRoute,
  routePenalty,
  markBoards,
  markBox,
  markFreeHole,
  markHole,
  markSegment,
} from '#engine/breadboard-route.js';
import type { Route, RouteGrid, RoutePoint } from '#engine/breadboard-route.js';

/** The breadboard grid's pitch, in millimetres (0.1 in). */
export const pitch = 2.54;

/** One breadboard model: its tie-point columns, rails and body. Dimensions in millimetres. */
export type BreadboardSpec = {
  readonly name: 'BB830' | 'BB400';
  readonly columns: number;
  /** The terminal-strip column (1-based, fractional for a half-pitch offset) under each rail hole, left to right. */
  readonly railColumns: readonly number[];
  readonly width: number;
  readonly height: number;
};

/** Rail holes in groups of five with one pitch between groups, centred over the strips. */
const railColumnsFor = (columns: number, holes: number): number[] => {
  const span = holes + holes / 5 - 1;
  const first = (columns - span) / 2 + 1;
  const result: number[] = [];
  for (let index = 0; index < holes; index++) {
    result.push(first + index + Math.floor(index / 5));
  }
  return result;
};

/** The 830-point board (BusBoard BB830: 165.1 × 54.6 × 8.5 mm). */
export const bb830: BreadboardSpec = {
  name: 'BB830',
  columns: 63,
  railColumns: railColumnsFor(63, 50),
  width: 165.1,
  height: 54.6,
};

/** The 400-point half board (30 columns, rails of 25: 82.6 × 54.6 mm). */
export const bb400: BreadboardSpec = {
  name: 'BB400',
  columns: 30,
  railColumns: railColumnsFor(30, 25),
  width: 82.6,
  height: 54.6,
};

/**
 * Rows from the top edge, in pitches from the first rail row: the top rails (+ outer, − inner), strip rows a–e, the
 * channel (three pitches from e to f), rows f–j, and the bottom rails (+ inner, − outer).
 */
const railRowOffset = [0, 1, 18, 19] as const;
const stripRowOffset = [4, 5, 6, 7, 8, 11, 12, 13, 14, 15] as const;

/** The polarity each rail carries: top outer +, top inner −, bottom inner +, bottom outer −. */
export const railPolarity = ['+', '-', '+', '-'] as const;

/**
 * The vertical distance between stacked boards, in millimetres: about 12, so that the boards' stride (54.6 + 12.71 =
 * 53 half pitches) keeps every hole of a lower board on the same half-pitch grid as the first board's, for the wire router.
 */
export const boardGap = 12.71;

/** The margin from a board's top edge to its first rail row: the rows' span centred on the body. */
const topMargin = (spec: BreadboardSpec): number => (spec.height - 19 * pitch) / 2;

/** A hole: a strip hole (row 0–9 is a–j) or a rail hole (rail 0–3, `column` from the spec's rail columns). */
export type Hole =
  | {
      readonly board: number;
      readonly kind: 'strip';
      readonly column: number;
      readonly row: number;
    }
  | {
      readonly board: number;
      readonly kind: 'rail';
      readonly rail: number;
      readonly column: number;
    };

/** A hole's centre in the drawing's frame: millimetres from the first board's top-left corner, y down. */
export const holePosition = (spec: BreadboardSpec, hole: Hole): { x: number; y: number } => {
  const left = (spec.width - (spec.columns - 1) * pitch) / 2;
  const x = left + (hole.column - 1) * pitch;
  const offset = hole.kind === 'strip' ? stripRowOffset[hole.row]! : railRowOffset[hole.rail]!;
  const y = hole.board * (spec.height + boardGap) + topMargin(spec) + offset * pitch;
  return { x, y };
};

/** The top-left corner of a board's body in the drawing's frame. */
export const boardOrigin = (spec: BreadboardSpec, board: number): { x: number; y: number } => ({
  x: 0,
  y: board * (spec.height + boardGap),
});

/** The electrically common node a hole belongs to: a 5-hole strip or a whole rail. */
export const nodeOf = (hole: Hole): string =>
  hole.kind === 'strip' ? `${hole.board}:${hole.column}:${hole.row < 5 ? 't' : 'b'}` : `${hole.board}:rail${hole.rail}`;

export const holeKey = (hole: Hole): string =>
  hole.kind === 'strip' ? `${hole.board}:${hole.column}:${hole.row}` : `${hole.board}:r${hole.rail}:${hole.column}`;

/** What a part looks like on the board: the drawing picks its body by this. */
export type PartKind =
  | 'resistor'
  | 'capacitor'
  | 'electrolytic'
  | 'inductor'
  | 'diode'
  | 'led'
  | 'crystal'
  | 'fuse'
  | 'two-terminal'
  | 'transistor'
  | 'three-terminal'
  | 'potentiometer'
  | 'push-button'
  | 'header'
  | 'dip'
  | 'breakout';

/** A leg in a hole, with the circuit port it is. */
export type Leg = {
  readonly hole: Hole;
  /** The `source_port_id` of the circuit port. */
  readonly sourcePort: string;
  readonly label: string;
};

/** A part on the board. */
export type PlacedPart = {
  readonly componentId: string;
  readonly name: string;
  readonly kind: PartKind;
  readonly legs: readonly Leg[];
  /** A short value for the label and body print: `470Ω`, `100nF`, `NE555`. */
  readonly value?: string | undefined;
  readonly resistance?: number | undefined;
  readonly capacitance?: number | undefined;
  readonly color?: string | undefined;
  /** For a DIP or breakout, the pin count drawn (an odd count is padded with a dummy pin). */
  readonly pinCount?: number | undefined;
  /**
   * For a radial part (LED, disc or electrolytic capacitor, crystal), the side its body is bent over to, so both legs
   * show in their holes: 1 is the left of the line from the first leg to the second, -1 the right.
   */
  readonly lean?: 1 | -1 | undefined;
};

/** A jumper wire between two holes. */
export type Wire = {
  readonly from: Hole;
  readonly to: Hole;
  readonly net: string;
  readonly color: WireColor;
  /** The wire's run as corner points, from `from` to `to`, in millimetres in the drawing's frame. */
  readonly path: readonly RoutePoint[];
};

export type WireColor = 'red' | 'black' | 'yellow' | 'green' | 'orange' | 'blue' | 'purple' | 'brown';

/** An off-board supply and the two holes its leads go into. */
export type Supply = {
  readonly componentId: string;
  readonly name: string;
  readonly voltage?: number | undefined;
  /** A battery (tscircuit's `<battery>`, drawn with the battery symbol) or a bench supply's output. */
  readonly style: 'battery' | 'bench';
  readonly positive: Leg;
  readonly negative: Leg;
};

/** A rail's net, for the rails' labels. */
export type RailNet = {
  readonly board: number;
  readonly rail: number;
  readonly net: string;
  readonly label: string;
};

export type BreadboardLayout = {
  readonly spec: BreadboardSpec;
  readonly boards: number;
  readonly parts: readonly PlacedPart[];
  readonly wires: readonly Wire[];
  readonly supplies: readonly Supply[];
  readonly rails: readonly RailNet[];
  /** Parts with no physical body on a breadboard (test points, fiducials, ground symbols) or none that fits. */
  readonly skipped: ReadonlyArray<{
    readonly componentId: string;
    readonly name: string;
    readonly reason: string;
  }>;
  /** Every circuit port's net, by port id, for {@link breadboardConnectivity}. */
  readonly portNets: ReadonlyMap<string, string>;
  /** Each named net's name, by net id, for the view's titles. */
  readonly netNames: ReadonlyMap<string, string>;
};

type Element = { type: string } & Record<string, unknown>;

type Port = {
  id: string;
  componentId: string;
  pin: number;
  name: string;
  hints: readonly string[];
  net: string;
};

type Component = {
  id: string;
  name: string;
  ftype: string;
  element: Element;
  ports: Port[];
};

const stringField = (element: Element, key: string): string | undefined => {
  const value = element[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
};

const numberField = (element: Element, key: string): number | undefined => {
  const value = element[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

/** Union-find over port and net ids. */
const unionFind = (): {
  root: (id: string) => string;
  join: (a: string, b: string) => void;
} => {
  const parent = new Map<string, string>();
  const root = (id: string): string => {
    let current = id;
    while (parent.has(current) && parent.get(current) !== current) {
      current = parent.get(current)!;
    }
    parent.set(id, current);
    return current;
  };
  return {
    root,
    join: (a, b) => {
      const [rootA, rootB] = [root(a), root(b)];
      if (rootA !== rootB) {
        parent.set(rootB, rootA);
      }
    },
  };
};

/** The circuit's components with their ports and each port's net (a stable id), and each net's display name. */
const readCircuit = (
  circuitJson: readonly Element[],
): {
  components: Component[];
  netNames: Map<string, string>;
  netRoles: Map<string, 'ground' | 'power'>;
} => {
  const sets = unionFind();
  for (const element of circuitJson) {
    if (element.type === 'source_trace') {
      const ids = [
        ...((element['connected_source_port_ids'] as string[] | undefined) ?? []),
        ...((element['connected_source_net_ids'] as string[] | undefined) ?? []),
      ];
      for (const id of ids.slice(1)) {
        sets.join(ids[0]!, id);
      }
    }
  }
  // Core's connectivity key joins ports of one net even where no trace element names both.
  const byKey = new Map<string, string>();
  for (const element of circuitJson) {
    const key = stringField(element, 'subcircuit_connectivity_map_key');
    const id = stringField(element, 'source_port_id') ?? stringField(element, 'source_net_id');
    if (key !== undefined && id !== undefined && (element.type === 'source_port' || element.type === 'source_net')) {
      const first = byKey.get(key);
      if (first === undefined) {
        byKey.set(key, id);
      } else {
        sets.join(first, id);
      }
    }
  }
  const netNames = new Map<string, string>();
  const netRoles = new Map<string, 'ground' | 'power'>();
  for (const element of circuitJson) {
    if (element.type === 'source_net') {
      const name = stringField(element, 'name');
      const id = stringField(element, 'source_net_id');
      if (name !== undefined && id !== undefined) {
        netNames.set(sets.root(id), name);
      }
      if (id !== undefined && (element['is_ground'] === true || element['is_power'] === true)) {
        netRoles.set(sets.root(id), element['is_ground'] === true ? 'ground' : 'power');
      }
    }
  }
  const components = new Map<string, Component>();
  for (const element of circuitJson) {
    if (element.type === 'source_component') {
      const id = stringField(element, 'source_component_id')!;
      components.set(id, {
        id,
        name: stringField(element, 'name') ?? id,
        ftype: stringField(element, 'ftype') ?? '',
        element,
        ports: [],
      });
    }
  }
  for (const element of circuitJson) {
    if (element.type === 'source_port') {
      const component = components.get(stringField(element, 'source_component_id') ?? '');
      const id = stringField(element, 'source_port_id');
      if (component && id !== undefined) {
        component.ports.push({
          id,
          componentId: component.id,
          pin: numberField(element, 'pin_number') ?? component.ports.length + 1,
          name: stringField(element, 'name') ?? id,
          hints: ((element['port_hints'] as string[] | undefined) ?? []).map((hint) => hint.toLowerCase()),
          net: sets.root(id),
        });
      }
    }
  }
  for (const component of components.values()) {
    component.ports.sort((a, b) => a.pin - b.pin);
  }
  return { components: [...components.values()], netNames, netRoles };
};

const supplyTypes = new Set(['simple_battery', 'simple_power_source', 'simple_voltage_source']);
const symbolOnlyTypes = new Set([
  'simple_ground',
  'simple_fiducial',
  'simple_test_point',
  'simple_voltage_probe',
  'simple_ammeter',
  'simple_current_source',
  'sticker',
  'printedpart',
  'interconnect',
  'simple_pinout',
]);

const positivePort = (ports: readonly Port[]): Port | undefined =>
  ports.find((port) => port.hints.some((hint) => ['pos', 'positive', '+', 'vcc', 'anode'].includes(hint))) ?? ports[0];

const groundName = /^(?:gnd|ground|vss|0v|agnd|dgnd|v-|vee)$/iu;
const powerName = /^(?:vcc|vdd|vin|vbat|vbus|v\+|\+?\d+(?:v\d*|\.\d+v)|\d+v\d+|3v3|5v)$/iu;

/**
 * A chip's breadboard twin: its DIP up to 40 pins (the largest common DIP), else a breakout board with the same two
 * rows of pins. The footprint does not decide it: a SOIC or QFN die of up to 40 pins is breadboarded as its DIP.
 */
const chipKind = (pins: number): 'dip' | 'breakout' => (pins > 40 ? 'breakout' : 'dip');

/** The span, in pitches, a two-terminal part's legs take lying flat: its lead spacing with bent leads. */
const twoTerminalSpan: Record<string, { min: number; best: number; max: number }> = {
  resistor: { min: 3, best: 4, max: 8 },
  diode: { min: 3, best: 4, max: 8 },
  inductor: { min: 3, best: 4, max: 8 },
  fuse: { min: 3, best: 4, max: 8 },
  'two-terminal': { min: 2, best: 3, max: 8 },
  led: { min: 1, best: 1, max: 3 },
  capacitor: { min: 1, best: 2, max: 4 },
  electrolytic: { min: 1, best: 1, max: 3 },
  crystal: { min: 2, best: 2, max: 3 },
  // A 3362 trimmer's outer legs, its body bent over beside them.
  potentiometer: { min: 2, best: 2, max: 2 },
};

const twoTerminalKind = (component: Component): PartKind => {
  switch (component.ftype) {
    case 'simple_resistor': {
      return 'resistor';
    }
    case 'simple_capacitor': {
      const capacitance = numberField(component.element, 'capacitance') ?? 0;
      return component.element['polarized'] === true || capacitance >= 1e-6 ? 'electrolytic' : 'capacitor';
    }
    case 'simple_inductor': {
      return 'inductor';
    }
    case 'simple_diode': {
      return 'diode';
    }
    case 'simple_led': {
      return 'led';
    }
    case 'simple_crystal':
    case 'simple_resonator': {
      return 'crystal';
    }
    case 'simple_fuse': {
      return 'fuse';
    }
    case 'simple_potentiometer': {
      return 'potentiometer';
    }
    default: {
      return 'two-terminal';
    }
  }
};

const siValue = (value: number, unit: string): string => {
  const prefixes: Array<[number, string]> = [
    [1e9, 'G'],
    [1e6, 'M'],
    [1e3, 'k'],
    [1, ''],
    [1e-3, 'm'],
    [1e-6, 'µ'],
    [1e-9, 'n'],
    [1e-12, 'p'],
  ];
  const [scale, prefix] = prefixes.find(([threshold]) => Math.abs(value) >= threshold * 0.9999) ?? [1e-12, 'p'];
  const scaled = Math.round((value / scale) * 100) / 100;
  return `${scaled}${prefix}${unit}`;
};

const valueOf = (component: Component): string | undefined => {
  const { element } = component;
  const display =
    stringField(element, 'display_value') ??
    stringField(element, 'display_resistance') ??
    stringField(element, 'display_capacitance');
  if (display !== undefined) {
    return display;
  }
  const resistance = numberField(element, 'resistance');
  if (resistance !== undefined) {
    return siValue(resistance, 'Ω');
  }
  const capacitance = numberField(element, 'capacitance');
  if (capacitance !== undefined) {
    return siValue(capacitance, 'F');
  }
  const inductance = numberField(element, 'inductance');
  if (inductance !== undefined) {
    return siValue(inductance, 'H');
  }
  const frequency = numberField(element, 'frequency');
  if (frequency !== undefined) {
    return siValue(frequency, 'Hz');
  }
  const maxResistance = numberField(element, 'max_resistance');
  if (maxResistance !== undefined) {
    return siValue(maxResistance, 'Ω');
  }
  return stringField(element, 'manufacturer_part_number') ?? stringField(element, 'color');
};

/**
 * The order wires take colours in for signal nets; power is red, ground black. No white (or grey): it vanishes against
 * the board's white plastic.
 */
const signalColors: readonly WireColor[] = ['yellow', 'green', 'orange', 'blue', 'purple', 'brown'];

/** The most holes of a strip parts may use, keeping room for the net's wires. */
const partHolesPerStrip = 3;

type Half = 't' | 'b';

type Planner = {
  readonly spec: BreadboardSpec;
  /** The net of each strip or rail node in use. */
  readonly nodeNet: Map<string, string>;
  /** The holes in use. */
  readonly used: Set<string>;
  /** The holes parts use, per node. */
  readonly partHoles: Map<string, number>;
  /** The next free column per half, as a global column index (0-based across stacked boards). */
  readonly cursor: { t: number; b: number };
  /** The rails' nets per board: index by rail. */
  railNets: Array<string | undefined>;
  maxBoard: number;
  /** Strips (by node) that already have a part standing from them into a rail: a second would hide behind it. */
  readonly railLegStrips: Set<string>;
  /** Placed bodies, kept clear of each other and of legs. */
  readonly bodies: Box[];
  /** The position of every hole in use, by hole key. */
  readonly usedPositions: Map<string, { x: number; y: number }>;
  /** Nodes a part joins inside itself (a push button's legs across the channel), which need no wire. */
  readonly joins: Map<string, string[]>;
  /** Holes under an axial part's bare leads, by hole key: a leg or wire end there would be hidden or read as joined. */
  readonly spans: Set<string>;
};

/** The first column parts take: the columns before it are left for the supply's leads. */
const firstPartColumn = 4;

/** Thrown when a layout needs a column past a half board's last, or a part wider than it; the caller retries on BB830s. */
class Overflow extends Error {}

const toHole = (planner: Planner, globalColumn: number, row: number): Hole => {
  const board = Math.floor(globalColumn / planner.spec.columns);
  if (board > 0 && planner.spec.name === 'BB400') {
    throw new Overflow('BB400 overflow');
  }
  planner.maxBoard = Math.max(planner.maxBoard, board);
  return {
    board,
    kind: 'strip',
    column: (globalColumn % planner.spec.columns) + 1,
    row,
  };
};

const halfRows = (half: Half): number[] => (half === 't' ? [0, 1, 2, 3, 4] : [5, 6, 7, 8, 9]);

const stripNode = (planner: Planner, globalColumn: number, half: Half): string =>
  nodeOf(toHole(planner, globalColumn, half === 't' ? 0 : 5));

/** Reserves `width` consecutive free columns in the given halves, all on one board, from the halves' cursors. */
const reserveColumns = (planner: Planner, width: number, halves: readonly Half[]): number => {
  const { columns } = planner.spec;
  if (width > columns) {
    // No board of this kind holds it, so no start column would ever fit.
    throw new Overflow(`${width} columns do not fit ${planner.spec.name}`);
  }
  let start = Math.max(...halves.map((half) => planner.cursor[half]));
  for (;;) {
    const board = Math.floor(start / columns);
    if (Math.floor((start + width - 1) / columns) !== board) {
      start = (board + 1) * columns;
      continue;
    }
    let free = true;
    for (let column = start; column < start + width && free; column++) {
      free = halves.every((half) => !planner.nodeNet.has(stripNode(planner, column, half)));
    }
    if (free) {
      break;
    }
    start++;
  }
  for (const half of halves) {
    planner.cursor[half] = Math.max(planner.cursor[half], start + width + 2);
  }
  toHole(planner, start + width - 1, 0);
  return start;
};

const claim = (planner: Planner, hole: Hole, [net, forPart]: readonly [string, boolean]): void => {
  const node = nodeOf(hole);
  planner.used.add(holeKey(hole));
  planner.usedPositions.set(holeKey(hole), holePosition(planner.spec, hole));
  planner.nodeNet.set(node, net);
  if (forPart) {
    planner.partHoles.set(node, (planner.partHoles.get(node) ?? 0) + 1);
  }
};

/** The strips (board, column, half) that carry a net and have room for another part leg. */
const netStrips = (planner: Planner, net: string): Array<{ board: number; column: number; half: Half }> => {
  const strips: Array<{ board: number; column: number; half: Half }> = [];
  for (const [node, nodeNetId] of planner.nodeNet) {
    if (nodeNetId !== net || node.includes('rail')) {
      continue;
    }
    if ((planner.partHoles.get(node) ?? 0) >= partHolesPerStrip) {
      continue;
    }
    const [board, column, half] = node.split(':');
    strips.push({
      board: Number(board),
      column: Number(column),
      half: half as Half,
    });
  }
  return strips;
};

/** The rail (index) on a board a net rides, preferring the given half's side. */
const railFor = (planner: Planner, net: string, half: Half): number | undefined => {
  const candidates = planner.railNets
    .map((railNet, rail) => ({ railNet, rail }))
    .filter(({ railNet }) => railNet === net)
    .map(({ rail }) => rail);
  return candidates.find((rail) => (half === 't' ? rail < 2 : rail >= 2)) ?? candidates[0];
};

/** The free hole of a rail nearest a column. */
const freeRailHole = (
  planner: Planner,
  [board, rail]: readonly [number, number],
  nearColumn: number,
): Hole | undefined => {
  planner.maxBoard = Math.max(planner.maxBoard, board);
  return planner.spec.railColumns
    .map((column): Hole => ({ board, kind: 'rail', rail, column }))
    .filter((hole) => isFree(planner, hole))
    .toSorted((a, b) => Math.abs(a.column - nearColumn) - Math.abs(b.column - nearColumn))[0];
};

/** The row of a half nearest the given rail side: row a (0) for the top rails, row j (9) for the bottom. */
const edgeRow = (half: Half): number => (half === 't' ? 0 : 9);

type Form = 'chip' | 'three-leg' | 'push-button' | 'header' | 'two-leg' | 'none';

/** The one breadboard form a part takes, by its kind and pin count. */
const formOf = (component: Component): Form => {
  const pins = component.ports.length;
  if (component.ftype === 'simple_push_button') {
    return 'push-button';
  }
  if (['simple_pin_header', 'simple_connector'].includes(component.ftype)) {
    return pins >= 1 ? 'header' : 'none';
  }
  if ((['simple_chip', 'simple_op_amp'].includes(component.ftype) && pins >= 1) || pins > 4) {
    return 'chip';
  }
  return pins === 4 ? 'header' : pins === 3 ? 'three-leg' : pins === 2 ? 'two-leg' : 'none';
};

/** The consecutive columns a part's rows of legs take: a chip's pins stand in two rows, a header's in one. */
const columnsOf = (component: Component): number => {
  const pins = component.ports.length;
  const form = formOf(component);
  return form === 'chip' ? Math.ceil(pins / 2) : form === 'header' ? pins : 1;
};

type PlaceResult = {
  parts: PlacedPart[];
  skipped: BreadboardLayout['skipped'];
};

const plan = (
  spec: BreadboardSpec,
  components: readonly Component[],
  rails: { positive: string[]; ground: string | undefined },
): PlaceResult & { planner: Planner } => {
  const planner: Planner = {
    spec,
    nodeNet: new Map(),
    used: new Set(),
    partHoles: new Map(),
    // The first columns stay free for the supply's leads into the rails.
    cursor: { t: firstPartColumn - 1, b: firstPartColumn - 1 },
    railNets: [rails.positive[0], rails.ground, rails.positive[1] ?? rails.positive[0], rails.ground],
    maxBoard: 0,
    railLegStrips: new Set(),
    bodies: [],
    usedPositions: new Map(),
    joins: new Map(),
    spans: new Set(),
  };
  const parts: PlacedPart[] = [];
  const skipped: Array<{ componentId: string; name: string; reason: string }> = [];
  const isRail = (net: string): boolean => planner.railNets.includes(net);

  const base = (
    component: Component,
    kind: PartKind,
    [legs, extra = {}]: readonly [Leg[], Partial<PlacedPart>?],
  ): PlacedPart => ({
    componentId: component.id,
    name: component.name,
    kind,
    legs,
    value: valueOf(component),
    resistance: numberField(component.element, 'resistance'),
    capacitance: numberField(component.element, 'capacitance'),
    color: stringField(component.element, 'color'),
    ...extra,
  });

  const leg = (hole: Hole, port: Port): Leg => {
    claim(planner, hole, [port.net, true]);
    return { hole, sourcePort: port.id, label: port.name };
  };

  // Each part takes exactly one form. Chips go first: their pins anchor the most nets.
  const forms = new Map(components.map((component) => [component, formOf(component)]));
  const ofForm = (form: Form): Component[] => components.filter((component) => forms.get(component) === form);
  const chips = ofForm('chip');
  for (const component of chips) {
    const count = component.ports.length + (component.ports.length % 2);
    const halfCount = count / 2;
    const start = reserveColumns(planner, halfCount, ['t', 'b']);
    const legs: Leg[] = [];
    for (const [index, port] of component.ports.entries()) {
      // Pin 1 at the bottom left with the notch to the left, counting anticlockwise seen from above.
      const position = index + 1;
      const column = position <= halfCount ? start + position - 1 : start + count - position;
      const row = position <= halfCount ? 5 : 4;
      legs.push(leg(toHole(planner, column, row), port));
    }
    const kind = chipKind(count);
    if (kind === 'breakout') {
      // The breakout's board covers the row beside each row of pins.
      for (const { hole } of legs) {
        if (hole.kind === 'strip') {
          claim(planner, { ...hole, row: hole.row === 4 ? 3 : 6 }, [planner.nodeNet.get(nodeOf(hole))!, true]);
        }
      }
    }
    parts.push(
      base(component, kind, [
        legs,
        {
          pinCount: count,
          value:
            stringField(component.element, 'manufacturer_part_number') ?? (kind === 'dip' ? undefined : component.name),
        },
      ]),
    );
  }

  const others = components.filter((component) => !chips.includes(component));

  // Three-legged parts in a row on one half: transistors in TO-92, trimmer potentiometers, and any other three-pin
  // part (a slide switch, a regulator) as a plain block.
  for (const component of ofForm('three-leg')) {
    const kind: PartKind =
      component.ftype === 'simple_potentiometer'
        ? 'potentiometer'
        : ['simple_transistor', 'simple_mosfet'].includes(component.ftype)
          ? 'transistor'
          : 'three-terminal';
    const half: Half = planner.cursor.t <= planner.cursor.b ? 't' : 'b';
    const start = reserveColumns(planner, 3, [half]);
    const row = half === 't' ? 2 : 7;
    const legs = component.ports.map((port, index) => leg(toHole(planner, start + index, row), port));
    parts.push(
      base(component, kind, [
        legs,
        {
          value: stringField(component.element, 'manufacturer_part_number') ?? valueOf(component),
        },
      ]),
    );
  }

  // Push buttons straddle the channel: the legs facing each other across it are always joined, and a press joins the
  // two columns. Terminal A (pin 1's net) takes the left column and terminal B (the first pin on another connected net)
  // the right; a leg left unconnected fills whichever column has room, joined inside the switch.
  const netSize = new Map<string, number>();
  for (const component of components) {
    for (const port of component.ports) {
      netSize.set(port.net, (netSize.get(port.net) ?? 0) + 1);
    }
  }
  for (const component of ofForm('push-button')) {
    const start = reserveColumns(planner, 3, ['t', 'b']);
    const [first, ...rest] = component.ports;
    if (first === undefined) {
      continue;
    }
    const second =
      rest.find((port) => port.net !== first.net && (netSize.get(port.net) ?? 0) > 1) ??
      rest.find((port) => port.net !== first.net);
    const columns: Array<{ net: string; ports: Port[] }> = [
      { net: first.net, ports: [] },
      { net: second?.net ?? first.net, ports: [] },
    ];
    for (const port of component.ports) {
      const exact = columns.find((column) => column.net === port.net && column.ports.length < 2);
      const unconnected = (netSize.get(port.net) ?? 0) <= 1;
      const target = exact ?? (unconnected ? columns.find((column) => column.ports.length < 2) : undefined);
      target?.ports.push(port);
    }
    const legs: Leg[] = [];
    for (const [side, column] of columns.entries()) {
      for (const [index, port] of column.ports.entries()) {
        const hole = toHole(planner, start + side * 2, index === 0 ? 4 : 5);
        claim(planner, hole, [column.net, true]);
        legs.push({ hole, sourcePort: port.id, label: port.name });
      }
      const [top, bottom] = [toHole(planner, start + side * 2, 4), toHole(planner, start + side * 2, 5)];
      planner.joins.set(nodeOf(top), [nodeOf(bottom)]);
      planner.joins.set(nodeOf(bottom), [nodeOf(top)]);
    }
    parts.push(base(component, 'push-button', [legs]));
  }

  // Headers and connectors: a row of pins in one half.
  for (const component of ofForm('header')) {
    const half: Half = planner.cursor.t <= planner.cursor.b ? 't' : 'b';
    const start = reserveColumns(planner, component.ports.length, [half]);
    const row = half === 't' ? 1 : 8;
    const legs = component.ports.map((port, index) => leg(toHole(planner, start + index, row), port));
    parts.push(base(component, 'header', [legs, { pinCount: component.ports.length }]));
  }

  // The bodies of everything placed so far, so two-legged parts keep clear of them. A three-legged part's body stands
  // beside its row of legs, away from the channel, so all three legs show.
  for (const part of parts) {
    const points = part.legs.map((placedLeg) => holePosition(spec, placedLeg.hole));
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const [away, toward] = threeLegReach(part.kind) ?? [part.kind === 'breakout' ? breakoutMargin : 1.3, undefined];
    const upward = threeLegSide(part) < 0;
    const [above, below] = toward === undefined ? [away, away] : upward ? [away, toward] : [toward, away];
    addBody(planner, {
      x: minX - 1.4,
      y: minY - above,
      width: maxX - minX + 2.8,
      height: maxY - minY + above + below,
    });
  }

  // Two-terminal parts: placed between strips of their nets (or a strip and a rail), nets with homes first.
  const pending = ofForm('two-leg');
  while (pending.length > 0) {
    const anchored = (component: Component): number =>
      component.ports.filter((port) => isRail(port.net) || netStrips(planner, port.net).length > 0).length;
    pending.sort((a, b) => anchored(b) - anchored(a));
    const component = pending.shift()!;
    const kind = twoTerminalKind(component);
    const span = twoTerminalSpan[kind] ?? twoTerminalSpan['two-terminal']!;
    const [portA, portB] = component.ports as [Port, Port];
    const placed = placeTwoTerminal(
      planner,
      [portA, portB],
      [
        {
          kind,
          capacitance: numberField(component.element, 'capacitance'),
          span,
        },
        isRail,
      ],
    );
    if (placed === undefined) {
      skipped.push({
        componentId: component.id,
        name: component.name,
        reason: 'no free holes for its legs',
      });
      continue;
    }
    const { holes: legs, lean } = placed;
    for (const [index, hole] of legs.entries()) {
      const port = index === 0 ? portA : portB;
      claim(planner, hole, [port.net, true]);
      if (hole.kind === 'strip' && legs.some((other) => other.kind === 'rail')) {
        planner.railLegStrips.add(`${hole.board}:${hole.column}:${hole.row < 5 ? 't' : 'b'}`);
      }
    }
    if (axialKinds.has(kind)) {
      recordSpan(planner, legs);
    }
    addBody(planner, twoLegBody(planner.spec, kind, [legs, numberField(component.element, 'capacitance'), lean]));
    parts.push({
      ...base(component, kind, [
        legs.map((hole, index) => {
          const port = index === 0 ? portA : portB;
          return { hole, sourcePort: port.id, label: port.name };
        }),
      ]),
      ...(lean === undefined ? {} : { lean }),
    });
  }

  for (const component of others) {
    const placed = parts.some((part) => part.componentId === component.id);
    if (!placed && !skipped.some((entry) => entry.componentId === component.id)) {
      skipped.push({
        componentId: component.id,
        name: component.name,
        reason: component.ports.length < 2 ? 'it has fewer than two pins' : 'it has no breadboard form',
      });
    }
  }
  return { parts, skipped, planner };
};

/** An axis-aligned box in the drawing's frame, in millimetres. */
type Box = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

const boxesOverlap = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The bounding box of a rectangle of `length` × `thickness` centred between two points along their line. */
const alongBox = (
  [a, b]: readonly [{ x: number; y: number }, { x: number; y: number }],
  length: number,
  thickness: number,
): Box => {
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const [cos, sin] = [Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))];
  const width = length * cos + thickness * sin;
  const height = length * sin + thickness * cos;
  return {
    x: (a.x + b.x) / 2 - width / 2,
    y: (a.y + b.y) / 2 - height / 2,
    width,
    height,
  };
};

const squareBox = (center: { x: number; y: number }, half: number): Box => ({
  x: center.x - half,
  y: center.y - half,
  width: 2 * half,
  height: 2 * half,
});

/** How far a breakout's board reaches beyond each row of its pins, in millimetres: its pin names print there. */
export const breakoutMargin = 4;

/**
 * How far a three-legged part's body reaches from its row of legs, away from the channel and toward it, in
 * millimetres: a TO-92 or a plain three-pin block beside its legs, a 3362 trimmer's 6.6 mm square beside them.
 *
 * @param kind - The part's kind.
 * @returns The reach away from the channel and toward it, or `undefined` for a part that is not three-legged.
 */
export const threeLegReach = (kind: PartKind): readonly [number, number] | undefined =>
  kind === 'potentiometer' ? [8.6, 0.9] : kind === 'transistor' || kind === 'three-terminal' ? [4.2, 0.9] : undefined;

/**
 * The side a three-legged part's body stands on: -1 above its legs (in the top half, away from the channel), 1 below.
 *
 * @param part - The part.
 * @returns -1 or 1.
 */
export const threeLegSide = (part: { readonly legs: readonly Leg[] }): -1 | 1 => {
  const hole = part.legs[0]?.hole;
  return hole?.kind === 'strip' && hole.row >= 5 ? 1 : -1;
};

/** Parts whose bare leads lie flat along the board between their legs. */
const axialKinds: ReadonlySet<PartKind> = new Set(['resistor', 'diode', 'inductor', 'fuse', 'two-terminal']);

/** How close to a lying lead a hole's centre may be before the lead hides it, in millimetres. */
const leadClearance = 0.9;

const segmentDistance = (
  point: { x: number; y: number },
  [a, b]: readonly [{ x: number; y: number }, { x: number; y: number }],
): number => {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared));
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
};

/** Records the holes under an axial part's leads: no later leg or wire end goes there. */
const recordSpan = (planner: Planner, [holeA, holeB]: readonly [Hole, Hole]): void => {
  const { spec } = planner;
  const ends = [holePosition(spec, holeA), holePosition(spec, holeB)] as const;
  const { board } = holeA;
  const holes: Hole[] = [
    ...Array.from(
      { length: spec.columns * 10 },
      (_, index): Hole => ({
        board,
        kind: 'strip',
        column: Math.floor(index / 10) + 1,
        row: index % 10,
      }),
    ),
    ...[0, 1, 2, 3].flatMap((rail) => spec.railColumns.map((column): Hole => ({ board, kind: 'rail', rail, column }))),
  ];
  for (const hole of holes) {
    const key = holeKey(hole);
    if (
      key !== holeKey(holeA) &&
      key !== holeKey(holeB) &&
      segmentDistance(holePosition(spec, hole), ends) < leadClearance
    ) {
      planner.spans.add(key);
    }
  }
};

/** Whether a wire or supply lead may end in a hole: free, and under no body or lead. */
const isFree = (planner: Planner, hole: Hole): boolean =>
  !planner.used.has(holeKey(hole)) && !planner.spans.has(holeKey(hole)) && !underBody(planner, hole);

/** An electrolytic's can diameter by capacitance, in millimetres (common 16 V series). */
export const electrolyticDiameter = (capacitance = 10e-6): number =>
  capacitance <= 10e-6 ? 5 : capacitance <= 100e-6 ? 6.3 : capacitance <= 470e-6 ? 8 : 10;

/** Radial parts stand on their legs; bent over to one side, their legs show in the holes. */
const radialKinds: ReadonlySet<PartKind> = new Set(['led', 'capacitor', 'electrolytic', 'crystal', 'potentiometer']);

/** Whether a part's body is bent over beside its legs. */
export const isRadial = (kind: PartKind): boolean => radialKinds.has(kind);

/** Half a radial body's depth across its legs, in millimetres: the LED flange, the disc, the can, the trimmer. */
export const radialHalfDepth = (kind: PartKind, capacitance: number | undefined): number =>
  kind === 'led'
    ? 2.9
    : kind === 'electrolytic'
      ? electrolyticDiameter(capacitance) / 2
      : kind === 'crystal'
        ? 2.05
        : kind === 'potentiometer'
          ? 3.3
          : 2.6;

/** The gap between a bent-over body's edge and its legs' holes, so each leg shows in its hole. */
const leanGap = 1.15;

/**
 * The centre of a two-legged part's body: between its legs, or for a radial part bent over to its side.
 *
 * @param points - The two legs' holes.
 * @param body - The part's kind, capacitance and lean.
 * @returns The body's centre, in millimetres.
 */
export const bodyCentre = (
  [a, b]: readonly [{ x: number; y: number }, { x: number; y: number }],
  [kind, capacitance, lean]: readonly [PartKind, number | undefined, 1 | -1 | undefined],
): { x: number; y: number } => {
  const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  if (lean === undefined || !isRadial(kind)) {
    return middle;
  }
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const offset = (radialHalfDepth(kind, capacitance) + leanGap) * lean;
  // The left normal of a→b in a y-down frame.
  return { x: middle.x + ((b.y - a.y) / length) * offset, y: middle.y - ((b.x - a.x) / length) * offset };
};

/** The body of a two-legged part between its two holes, as the drawing draws it. */
const twoLegBody = (
  spec: BreadboardSpec,
  kind: PartKind,
  [[holeA, holeB], capacitance, lean]: readonly [readonly [Hole, Hole], number | undefined, (1 | -1)?],
): Box => {
  const [a, b] = [holePosition(spec, holeA), holePosition(spec, holeB)];
  const middle = bodyCentre([a, b], [kind, capacitance, lean]);
  switch (kind) {
    case 'led': {
      return squareBox(middle, 2.9);
    }
    case 'capacitor': {
      return squareBox(middle, 2.7);
    }
    case 'potentiometer': {
      return squareBox(middle, 3.3);
    }
    case 'electrolytic': {
      return squareBox(middle, electrolyticDiameter(capacitance) / 2);
    }
    case 'crystal': {
      const box = alongBox([a, b], 10.5, 4.1);
      return { ...box, x: middle.x - box.width / 2, y: middle.y - box.height / 2 };
    }
    case 'diode': {
      return alongBox([a, b], 5.2, 2.7);
    }
    default: {
      return alongBox([a, b], 6.6, 2.6);
    }
  }
};

/** The clearance kept between bodies, in millimetres. */
const bodyClearance = 0.5;

/** Whether a hole is under a part's body (a leg could not go in). */
const underBody = (planner: Planner, hole: Hole): boolean => {
  const { x, y } = holePosition(planner.spec, hole);
  return planner.bodies.some((body) => x > body.x && x < body.x + body.width && y > body.y && y < body.y + body.height);
};

/** Records a body; holes beneath it are no longer offered to legs or wires. */
const addBody = (planner: Planner, body: Box): void => {
  planner.bodies.push(body);
};

/** Whether a two-legged placement is free: its holes, its strips' nets, and its body clear of others and of legs. */
const fits = (
  planner: Planner,
  holes: readonly [Hole, Hole],
  [nets, body, axial]: readonly [readonly [string, string], Box, boolean],
): boolean => {
  if (holes.some((hole) => !isFree(planner, hole))) {
    return false;
  }
  if (nodeOf(holes[0]) === nodeOf(holes[1])) {
    return false;
  }
  for (const [index, hole] of holes.entries()) {
    const net = planner.nodeNet.get(nodeOf(hole));
    if (net !== undefined && net !== nets[index]) {
      return false;
    }
    if (hole.kind === 'strip' && (planner.partHoles.get(nodeOf(hole)) ?? 0) >= partHolesPerStrip) {
      return false;
    }
  }
  const padded = {
    x: body.x - bodyClearance,
    y: body.y - bodyClearance,
    width: body.width + 2 * bodyClearance,
    height: body.height + 2 * bodyClearance,
  };
  if (planner.bodies.some((other) => boxesOverlap(padded, other))) {
    return false;
  }
  // Every strip in use keeps a free hole outside every body, for its net's wire.
  const own = new Set(holes.map((hole) => holeKey(hole)));
  const outside = (hole: Hole): boolean => {
    const { x, y } = holePosition(planner.spec, hole);
    return (
      !(x > body.x && x < body.x + body.width && y > body.y && y < body.y + body.height) && !underBody(planner, hole)
    );
  };
  const strips = new Set([...planner.nodeNet.keys()].filter((node) => !node.includes('rail')));
  for (const hole of holes) {
    if (hole.kind === 'strip') {
      strips.add(nodeOf(hole));
    }
  }
  for (const node of strips) {
    const [board, column, half] = node.split(':');
    const { x } = holePosition(planner.spec, {
      board: 0,
      kind: 'strip',
      column: Number(column),
      row: 0,
    });
    if (x < body.x - pitch || x > body.x + body.width + pitch) {
      continue;
    }
    const free = halfRows(half as Half).filter((row) => {
      const hole: Hole = {
        board: Number(board),
        kind: 'strip',
        column: Number(column),
        row,
      };
      return !planner.used.has(holeKey(hole)) && !own.has(holeKey(hole)) && outside(hole);
    });
    if (free.length < 2) {
      return false;
    }
  }
  // No other leg may stand under the body, nor under an axial part's bare leads.
  const ends = [holePosition(planner.spec, holes[0]), holePosition(planner.spec, holes[1])] as const;
  for (const [key, point] of planner.usedPositions) {
    if (own.has(key)) {
      continue;
    }
    const { x, y } = point;
    if (x > body.x + 0.3 && x < body.x + body.width - 0.3 && y > body.y + 0.3 && y < body.y + body.height - 0.3) {
      return false;
    }
    if (axial && segmentDistance(point, ends) < leadClearance) {
      return false;
    }
  }
  return true;
};

/**
 * The two holes for a two-terminal part's legs, or `undefined` when none are free. Candidates are tried in a builder's
 * order, and the first whose holes, nets and body fit wins:
 *
 * - Both nets on rails: across the two rails of one side (a decoupling capacitor between + and −).
 * - One net on a rail: standing from a strip of the other net into the rail, one part per strip.
 * - Lying flat along a row between strips of the two nets at a span the part's leads reach: existing strips first,
 *   then a new strip for one net beside the other's, then two new strips; a rail net may take a strip, which a wire
 *   joins to its rail.
 */
const placeTwoTerminal = (
  planner: Planner,
  [portA, portB]: readonly [Port, Port],
  [{ kind, capacitance, span }, isRail]: readonly [
    {
      kind: PartKind;
      capacitance: number | undefined;
      span: { min: number; best: number; max: number };
    },
    (net: string) => boolean,
  ],
): { holes: [Hole, Hole]; lean: 1 | -1 | undefined } | undefined => {
  const { spec } = planner;
  const nets = [portA.net, portB.net] as const;
  let lean: 1 | -1 | undefined;
  // A radial part bends over to whichever side is clear, the channel side first.
  const attempt = (holes: [Hole, Hole]): [Hole, Hole] | undefined => {
    const sides: ReadonlyArray<1 | -1 | undefined> = isRadial(kind) ? leanOrder(spec, holes) : [undefined];
    for (const side of sides) {
      if (fits(planner, holes, [nets, twoLegBody(spec, kind, [holes, capacitance, side]), axialKinds.has(kind)])) {
        lean = side;
        return holes;
      }
    }
    return undefined;
  };
  const holes = searchTwoTerminal(planner, [portA, portB], [{ span, attempt }, isRail]);
  return holes === undefined ? undefined : { holes, lean };
};

/** The sides a radial part may bend to, toward the board's middle first. */
const leanOrder = (spec: BreadboardSpec, [holeA, holeB]: readonly [Hole, Hole]): Array<1 | -1> => {
  const [a, b] = [holePosition(spec, holeA), holePosition(spec, holeB)];
  const left = bodyCentre([a, b], ['capacitor', undefined, 1]);
  const middleY = holeA.board * (spec.height + boardGap) + spec.height / 2;
  return Math.abs(left.y - middleY) <= Math.abs(a.y + b.y - left.y - middleY) ? [1, -1] : [-1, 1];
};

/** The holes of the first candidate placement `attempt` accepts, in a builder's order (see {@link placeTwoTerminal}). */
const searchTwoTerminal = (
  planner: Planner,
  [portA, portB]: readonly [Port, Port],
  [{ span, attempt }, isRail]: readonly [
    {
      span: { min: number; best: number; max: number };
      attempt: (holes: [Hole, Hole]) => [Hole, Hole] | undefined;
    },
    (net: string) => boolean,
  ],
): [Hole, Hole] | undefined => {
  const { spec } = planner;
  const { columns } = spec;
  const boards = Array.from({ length: planner.maxBoard + 2 }, (_, board) => board).filter(
    (board) => spec.name === 'BB830' || board === 0,
  );

  if (isRail(portA.net) && isRail(portB.net)) {
    for (const half of ['t', 'b'] as const) {
      const railA = railFor(planner, portA.net, half);
      const railB = railFor(planner, portB.net, half);
      if (railA === undefined || railB === undefined || Math.abs(railA - railB) !== 1) {
        continue;
      }
      for (const board of boards) {
        for (const column of spec.railColumns.slice(2)) {
          const found = attempt([
            { board, kind: 'rail', rail: railA, column },
            { board, kind: 'rail', rail: railB, column },
          ]);
          if (found) {
            return found;
          }
        }
      }
    }
  }

  for (const [railPort, signalPort, flip] of [
    [portA, portB, false],
    [portB, portA, true],
  ] as const) {
    if (!isRail(railPort.net) || isRail(signalPort.net)) {
      continue;
    }
    const standing = (board: number, column: number, half: Half): [Hole, Hole] | undefined => {
      const rail = railFor(planner, railPort.net, half);
      if (
        rail === undefined ||
        (half === 't') !== rail < 2 ||
        planner.railLegStrips.has(`${board}:${column}:${half}`)
      ) {
        return undefined;
      }
      const row = edgeRow(half);
      const railColumns = spec.railColumns.toSorted((x, y) => Math.abs(x - column) - Math.abs(y - column)).slice(0, 2);
      for (const railColumn of railColumns) {
        const signalHole: Hole = { board, kind: 'strip', column, row };
        const railHole: Hole = {
          board,
          kind: 'rail',
          rail,
          column: railColumn,
        };
        const found = attempt(flip ? [signalHole, railHole] : [railHole, signalHole]);
        if (found) {
          return found;
        }
      }
      return undefined;
    };
    for (const strip of netStrips(planner, signalPort.net)) {
      const found = standing(strip.board, strip.column, strip.half);
      if (found) {
        return found;
      }
    }
  }

  // Lying flat between strips (a rail net takes a strip of its own here).
  const stripsA = netStrips(planner, portA.net);
  const stripsB = netStrips(planner, portB.net);
  const distances = [
    span.best,
    ...Array.from({ length: span.max - span.best }, (_, index) => span.best + index + 1),
    ...Array.from({ length: span.best - span.min }, (_, index) => span.best - index - 1),
  ];
  for (const a of stripsA) {
    for (const b of stripsB) {
      const distance = Math.abs(a.column - b.column);
      if (a.board !== b.board || a.half !== b.half || distance < span.min || distance > span.max) {
        continue;
      }
      for (const row of halfRows(a.half)) {
        const found = attempt([
          { board: a.board, kind: 'strip', column: a.column, row },
          { board: b.board, kind: 'strip', column: b.column, row },
        ]);
        if (found) {
          return found;
        }
      }
    }
  }
  for (const [homes, flip] of [
    [stripsA, false],
    [stripsB, true],
  ] as const) {
    for (const home of homes) {
      for (const distance of distances) {
        for (const direction of [1, -1]) {
          const column = home.column + direction * distance;
          if (column < 1 || column > columns) {
            continue;
          }
          for (const row of halfRows(home.half)) {
            const homeHole: Hole = {
              board: home.board,
              kind: 'strip',
              column: home.column,
              row,
            };
            const otherHole: Hole = {
              board: home.board,
              kind: 'strip',
              column,
              row,
            };
            const found = attempt(flip ? [otherHole, homeHole] : [homeHole, otherHole]);
            if (found) {
              return found;
            }
          }
        }
      }
    }
  }
  // A new strip for the signal net standing into the rail.
  for (const [railPort, signalPort, flip] of [
    [portA, portB, false],
    [portB, portA, true],
  ] as const) {
    if (!isRail(railPort.net) || isRail(signalPort.net) || netStrips(planner, signalPort.net).length > 0) {
      continue;
    }
    for (const board of boards) {
      for (let column = firstPartColumn; column <= columns; column++) {
        for (const half of ['t', 'b'] as const) {
          const rail = railFor(planner, railPort.net, half);
          if (rail === undefined || (half === 't') !== rail < 2) {
            continue;
          }
          const signalHole: Hole = {
            board,
            kind: 'strip',
            column,
            row: edgeRow(half),
          };
          const railColumn = spec.railColumns.toSorted((x, y) => Math.abs(x - column) - Math.abs(y - column))[0]!;
          const railHole: Hole = {
            board,
            kind: 'rail',
            rail,
            column: railColumn,
          };
          const found = attempt(flip ? [signalHole, railHole] : [railHole, signalHole]);
          if (found) {
            return found;
          }
        }
      }
    }
  }
  // Two new strips.
  for (const board of boards) {
    for (let column = firstPartColumn; column + span.best <= columns; column++) {
      for (const half of ['t', 'b'] as const) {
        for (const row of half === 't' ? [2, 1, 3, 0, 4] : [7, 8, 6, 9, 5]) {
          const found = attempt([
            { board, kind: 'strip', column, row },
            { board, kind: 'strip', column: column + span.best, row },
          ]);
          if (found) {
            return found;
          }
        }
      }
    }
  }
  return undefined;
};

/** The rails' nets: the supplies' positive nets and ground, else a ground net and a power net by name. */
const railNetsOf = (
  components: readonly Component[],
  {
    netNames,
    netRoles,
  }: {
    netNames: ReadonlyMap<string, string>;
    netRoles: ReadonlyMap<string, 'ground' | 'power'>;
  },
): {
  positive: string[];
  ground: string | undefined;
  supplies: Component[];
} => {
  const supplies = components.filter((component) => supplyTypes.has(component.ftype) && component.ports.length >= 2);
  const positive: string[] = [];
  let ground: string | undefined;
  for (const supply of supplies.slice(0, 2)) {
    const plus = positivePort(supply.ports)!;
    const minus = supply.ports.find((port) => port !== plus)!;
    if (!positive.includes(plus.net)) {
      positive.push(plus.net);
    }
    ground ??= minus.net;
  }
  ground ??=
    [...netRoles].find(([, role]) => role === 'ground')?.[0] ??
    [...netNames].find(([, name]) => groundName.test(name))?.[0];
  if (positive.length === 0) {
    const power =
      [...netRoles].find(([net, role]) => role === 'power' && net !== ground)?.[0] ??
      [...netNames].find(([net, name]) => powerName.test(name) && net !== ground)?.[0];
    if (power !== undefined) {
      positive.push(power);
    }
  }
  return { positive, ground, supplies: supplies.slice(0, 2) };
};

/** Wires joining every net's strips and rails, nearest first (Prim's tree over hole distance). */
const wireNets = (
  planner: Planner,
  portNets: ReadonlyMap<string, string>,
  { colorOf, grid }: { colorOf: (net: string) => WireColor; grid: RouteGrid },
): Wire[] => {
  const laid: Array<{ from: Hole; to: Hole; net: string; route: Route }> = [];
  const nodesByNet = new Map<string, Set<string>>();
  for (const [node, net] of planner.nodeNet) {
    if (!nodesByNet.has(net)) {
      nodesByNet.set(net, new Set());
    }
    nodesByNet.get(net)!.add(node);
  }
  // Every board's rails carry their nets: link a used rail to the same rail of each other board in use.
  for (let board = 0; board <= planner.maxBoard; board++) {
    for (const [rail, net] of planner.railNets.entries()) {
      if (net !== undefined) {
        nodesByNet.get(net)?.add(`${board}:rail${rail}`);
      }
    }
  }
  const nets = new Set(portNets.values());
  for (const [net, nodes] of nodesByNet) {
    if (!nets.has(net) && !planner.railNets.includes(net)) {
      continue;
    }
    // Only rails that something plugs into, or that link boards, need joining; drop idle rails.
    const live = [...nodes].filter((node) => {
      if (!node.includes('rail')) {
        return true;
      }
      const [board, rest] = node.split(':');
      const rail = Number(rest!.slice(4));
      return planner.spec.railColumns.some((column) =>
        planner.used.has(holeKey({ board: Number(board), kind: 'rail', rail, column })),
      );
    });
    if (live.length < 2) {
      continue;
    }
    const anchor = (node: string): { board: number; column: number; y: number } => {
      const [board, column, half] = node.split(':');
      if (column!.startsWith('rail')) {
        const rail = Number(column!.slice(4));
        return {
          board: Number(board),
          column: planner.spec.columns / 2,
          y: railRowOffset[rail]!,
        };
      }
      return {
        board: Number(board),
        column: Number(column),
        y: half === 't' ? 6 : 13,
      };
    };
    const distance = (a: string, b: string): number => {
      const [pa, pb] = [anchor(a), anchor(b)];
      return Math.abs(pa.column - pb.column) + Math.abs(pa.y + pa.board * 25 - (pb.y + pb.board * 25));
    };
    const position = (hole: Hole): RoutePoint => holePosition(planner.spec, hole);
    const inTree = new Set<string>();
    const enter = (node: string): void => {
      inTree.add(node);
      for (const joined of planner.joins.get(node) ?? []) {
        if (live.includes(joined)) {
          inTree.add(joined);
        }
      }
    };
    enter(live[0]!);
    const failed = new Set<string>();
    while (inTree.size < live.length) {
      // The nearest feasible edge into the tree: a node whose holes are all taken is joined from another.
      const edges: Array<[string, string, number]> = [];
      for (const from of inTree) {
        for (const to of live) {
          if (!inTree.has(to) && !failed.has(`${from}|${to}`)) {
            edges.push([from, to, distance(from, to)]);
          }
        }
      }
      edges.sort((x, y) => x[2] - y[2]);
      // Of the nearest few edges with free holes at both ends, the one whose route is cheapest.
      let chosen: { to: string; ends: [Hole[], Hole[]]; route: Route } | undefined;
      let tried = 0;
      for (const [from, to] of edges) {
        if (tried >= 4) {
          break;
        }
        const ends = wireEnds(planner, from, to);
        if (ends === undefined) {
          failed.add(`${from}|${to}`);
          continue;
        }
        tried++;
        const route = findRoute(grid, [ends[0].map(position), ends[1].map(position)]);
        if (route !== undefined && (chosen === undefined || route.cost < chosen.route.cost)) {
          chosen = { to, ends, route };
        }
      }
      if (chosen === undefined) {
        break;
      }
      const { route } = chosen;
      const holes = [chosen.ends[0][route.from]!, chosen.ends[1][route.to]!] as const;
      for (const hole of holes) {
        claim(planner, hole, [net, false]);
        markHole(grid, position(hole));
      }
      layRoute(grid, route, 1);
      laid.push({ from: holes[0], to: holes[1], net, route });
      enter(chosen.to);
    }
  }
  const routed = rerouted(planner, [grid, laid]);
  const colours = colourNets(
    routed.map(({ net, route }) => ({ net, points: route.points })),
    colorOf,
  );
  return routed.map(({ from, to, net, route }) => ({
    from,
    to,
    net,
    color: colours.get(net) ?? colorOf(net),
    path: route.points,
  }));
};

/** How much two routed wires of different nets would be confused if they shared a colour. */
const confusion = (a: readonly RoutePoint[], b: readonly RoutePoint[]): number => {
  let weight = 0;
  for (const end of [a[0]!, a.at(-1)!]) {
    for (const other of [b[0]!, b.at(-1)!]) {
      // Ends in neighbouring holes, side by side or diagonally.
      if (Math.hypot(end.x - other.x, end.y - other.y) < pitch * 1.5) {
        weight += 2;
      }
    }
  }
  for (let i = 1; i < a.length; i++) {
    const [p, q] = [a[i - 1]!, a[i]!];
    for (let j = 1; j < b.length; j++) {
      const [r, t] = [b[j - 1]!, b[j]!];
      const [first, second] = [Math.abs(p.y - q.y) < 1e-6, Math.abs(r.y - t.y) < 1e-6];
      if (first === second) {
        // Parallel runs in neighbouring lanes, for as long as they run side by side.
        const across = first ? Math.abs(p.y - r.y) : Math.abs(p.x - r.x);
        const [lowA, highA] = first
          ? [Math.min(p.x, q.x), Math.max(p.x, q.x)]
          : [Math.min(p.y, q.y), Math.max(p.y, q.y)];
        const [lowB, highB] = first
          ? [Math.min(r.x, t.x), Math.max(r.x, t.x)]
          : [Math.min(r.y, t.y), Math.max(r.y, t.y)];
        const overlap = Math.min(highA, highB) - Math.max(lowA, lowB);
        if (across > 0.5 && across < 2 && overlap > 0) {
          weight += overlap / pitch;
        }
        continue;
      }
      // A crossing.
      const [row, column] = first
        ? [
            [p, q],
            [r, t],
          ]
        : [
            [r, t],
            [p, q],
          ];
      const [y, x] = [row[0]!.y, column[0]!.x];
      if (
        x >= Math.min(row[0]!.x, row[1]!.x) &&
        x <= Math.max(row[0]!.x, row[1]!.x) &&
        y >= Math.min(column[0]!.y, column[1]!.y) &&
        y <= Math.max(column[0]!.y, column[1]!.y)
      ) {
        weight += 1;
      }
    }
  }
  return weight;
};

/**
 * Colours for the signal nets, once their wires are routed: greedily, most entangled net first, each takes the colour
 * least confused with the nets near it that already have one (crossing it, running beside it, ending beside it), so two
 * nets that meet differ. Power and ground keep red and black.
 */
const colourNets = (
  wires: ReadonlyArray<{ net: string; points: readonly RoutePoint[] }>,
  colorOf: (net: string) => WireColor,
): Map<string, WireColor> => {
  const signal = wires.filter(({ net }) => !['red', 'black'].includes(colorOf(net)));
  const weights = new Map<string, Map<string, number>>();
  const add = ([a, b]: readonly [string, string], weight: number): void => {
    const row = weights.get(a) ?? new Map<string, number>();
    row.set(b, (row.get(b) ?? 0) + weight);
    weights.set(a, row);
  };
  for (const [index, wire] of signal.entries()) {
    for (const other of signal.slice(index + 1)) {
      if (other.net !== wire.net) {
        const weight = confusion(wire.points, other.points);
        if (weight > 0) {
          add([wire.net, other.net], weight);
          add([other.net, wire.net], weight);
        }
      }
    }
  }
  const total = (net: string): number => {
    let sum = 0;
    for (const weight of weights.get(net)?.values() ?? []) {
      sum += weight;
    }
    return sum;
  };
  const nets = [...new Set(signal.map(({ net }) => net))];
  const order = nets.toSorted((a, b) => total(b) - total(a) || nets.indexOf(a) - nets.indexOf(b));
  const colours = new Map<string, WireColor>();
  const uses = new Map<WireColor, number>();
  for (const net of order) {
    const cost = (colour: WireColor): number => {
      let sum = 0;
      for (const [other, weight] of weights.get(net) ?? []) {
        if (colours.get(other) === colour) {
          sum += weight;
        }
      }
      return sum;
    };
    const colour = signalColors.toSorted(
      (a, b) =>
        cost(a) - cost(b) ||
        (uses.get(a) ?? 0) - (uses.get(b) ?? 0) ||
        signalColors.indexOf(a) - signalColors.indexOf(b),
    )[0]!;
    colours.set(net, colour);
    uses.set(colour, (uses.get(colour) ?? 0) + 1);
  }
  return colours;
};

/**
 * The penalty past which a wire is routed again: more than brushing the holes beside its own ends and a crossing or two.
 */
const rerouteThreshold = 40;

/**
 * Rip-up and reroute: each wire that covers something (a body, a hole in use, another wire) is lifted and routed again
 * between its holes around every other wire, worst first, for a few passes. A wire laid early no longer blocks one
 * laid after it.
 */
const rerouted = <T extends { from: Hole; to: Hole; route: Route }>(
  planner: Planner,
  [grid, laid]: readonly [RouteGrid, T[]],
): T[] => {
  const position = (hole: Hole): RoutePoint => holePosition(planner.spec, hole);
  for (let pass = 0; pass < 4; pass++) {
    // Penalties against the grid as it stands: a wire laid later may have taken an end this one runs over.
    const order = laid
      .map((wire, index) => ({ index, penalty: routePenalty(grid, wire.route) }))
      .filter(({ penalty }) => penalty > rerouteThreshold)
      .toSorted((x, y) => y.penalty - x.penalty);
    if (order.length === 0) {
      break;
    }
    for (const { index } of order) {
      const wire = laid[index]!;
      layRoute(grid, wire.route, -1);
      const route = findRoute(grid, [[position(wire.from)], [position(wire.to)]]) ?? wire.route;
      layRoute(grid, route, 1);
      laid[index] = { ...wire, route };
    }
  }
  return laid;
};

/** The holes of a node a wire may take: a strip's free holes, or a rail's free holes nearest a column. */
const wireCandidates = (planner: Planner, node: string, nearColumn: number): Hole[] => {
  const [board, second, half] = node.split(':');
  if (second!.startsWith('rail')) {
    const rail = Number(second!.slice(4));
    return planner.spec.railColumns
      .map(
        (column): Hole => ({
          board: Number(board),
          kind: 'rail',
          rail,
          column,
        }),
      )
      .filter((hole) => isFree(planner, hole))
      .toSorted((x, y) => Math.abs(x.column - nearColumn) - Math.abs(y.column - nearColumn))
      .slice(0, 4);
  }
  return halfRows(half as Half)
    .map(
      (row): Hole => ({
        board: Number(board),
        kind: 'strip',
        column: Number(second),
        row,
      }),
    )
    .filter((hole) => isFree(planner, hole));
};

/** The free holes at each end a wire between two nodes may take, or `undefined` when one end has none. */
const wireEnds = (planner: Planner, from: string, to: string): [Hole[], Hole[]] | undefined => {
  const columnOf = (node: string): number => {
    const second = node.split(':')[1]!;
    return second.startsWith('rail') ? planner.spec.railColumns[0]! : Number(second);
  };
  const candidatesA = wireCandidates(planner, from, to.includes('rail') ? columnOf(from) : columnOf(to));
  const candidatesB = wireCandidates(planner, to, from.includes('rail') ? columnOf(to) : columnOf(from));
  return candidatesA.length === 0 || candidatesB.length === 0 ? undefined : [candidatesA, candidatesB];
};

/**
 * The routing grid over the boards in use, at half pitch, with every body, lead, supply lead and hole in use marked.
 *
 * @param spec - The board.
 * @param placed - The planner, the parts and the supplies.
 * @returns The grid, ready for wires.
 */
const routeGrid = (
  spec: BreadboardSpec,
  [planner, parts, supplies]: readonly [Planner, readonly PlacedPart[], readonly Supply[]],
): RouteGrid => {
  const first = holePosition(spec, { board: 0, kind: 'strip', column: 1, row: 0 });
  const height = (planner.maxBoard + 1) * (spec.height + boardGap) - boardGap;
  const grid = createRouteGrid([spec.width, height, first.x, first.y], pitch / 2);
  markBoards(
    grid,
    Array.from({ length: planner.maxBoard + 1 }, (_, board) => ({
      ...boardOrigin(spec, board),
      width: spec.width,
      height: spec.height,
    })),
  );
  for (let board = 0; board <= planner.maxBoard; board++) {
    for (let column = 1; column <= spec.columns; column++) {
      for (let row = 0; row < 10; row++) {
        markFreeHole(grid, holePosition(spec, { board, kind: 'strip', column, row }));
      }
    }
    for (let rail = 0; rail < 4; rail++) {
      for (const column of spec.railColumns) {
        markFreeHole(grid, holePosition(spec, { board, kind: 'rail', rail, column }));
      }
    }
  }
  for (const body of planner.bodies) {
    markBox(grid, body);
  }
  for (const part of parts) {
    const points = part.legs.map((leg) => holePosition(spec, leg.hole));
    const centre =
      points.length === 2
        ? bodyCentre([points[0]!, points[1]!], [part.kind, part.capacitance, part.lean])
        : {
            x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
            y: points.reduce((sum, point) => sum + point.y, 0) / points.length,
          };
    for (const point of points) {
      markSegment(grid, [point, centre]);
    }
  }
  for (const supply of supplies) {
    for (const leg of [supply.positive, supply.negative]) {
      const point = holePosition(spec, leg.hole);
      markSegment(grid, [point, { x: 0, y: point.y }]);
    }
  }
  for (const point of planner.usedPositions.values()) {
    markHole(grid, point);
  }
  return grid;
};

/**
 * Moves a one-board build to the board's middle, by whole groups of rail holes (six columns) so every rail hole stays a
 * rail hole; the supply's leads stay at the left end.
 */
const centre = (
  spec: BreadboardSpec,
  boards: number,
  [parts, wires]: readonly [readonly PlacedPart[], readonly Wire[]],
): { parts: PlacedPart[]; wires: Wire[] } => {
  const holes = [
    ...parts.flatMap((part) => part.legs.map((placed) => placed.hole)),
    ...wires.flatMap((wire) => [wire.from, wire.to]),
  ];
  const strip = holes.filter((hole) => hole.kind === 'strip').map((hole) => hole.column);
  const rail = holes.filter((hole) => hole.kind === 'rail').map((hole) => hole.column);
  if (boards > 1 || strip.length === 0) {
    return { parts: [...parts], wires: [...wires] };
  }
  const left = Math.min(...strip) - firstPartColumn;
  const right = spec.columns - Math.max(...strip);
  let shift = Math.floor((right - left) / 2 / 6) * 6;
  while (shift > 0 && rail.length > 0 && Math.max(...rail) + shift > spec.railColumns.at(-1)!) {
    shift -= 6;
  }
  if (shift <= 0) {
    return { parts: [...parts], wires: [...wires] };
  }
  const move = (hole: Hole): Hole => ({ ...hole, column: hole.column + shift });
  return {
    parts: parts.map((part) => ({
      ...part,
      legs: part.legs.map((placed) => ({ ...placed, hole: move(placed.hole) })),
    })),
    wires: wires.map((wire) => ({
      ...wire,
      from: move(wire.from),
      to: move(wire.to),
      path: wire.path.map((point) => ({ x: point.x + shift * pitch, y: point.y })),
    })),
  };
};

/**
 * Lays a circuit out on breadboards.
 *
 * @param circuitJson - The settled circuit JSON.
 * @returns The boards, parts, wires and supplies.
 */
export const layoutBreadboard = (circuitJson: ReadonlyArray<{ type: string }>): BreadboardLayout => {
  const elements = circuitJson as readonly Element[];
  const circuit = readCircuit(elements);
  const { components, netNames } = circuit;
  const rails = railNetsOf(components, circuit);
  const physical = components.filter(
    (component) => !supplyTypes.has(component.ftype) && !symbolOnlyTypes.has(component.ftype),
  );
  // A part wider than the largest board stands on none.
  const placeable = physical.filter((component) => columnsOf(component) <= bb830.columns);
  const tooWide = physical.filter((component) => columnsOf(component) > bb830.columns);
  const symbolOnly = components.filter((component) => symbolOnlyTypes.has(component.ftype));
  const extraSupplies = components.filter(
    (component) => supplyTypes.has(component.ftype) && !rails.supplies.includes(component),
  );

  let attempt: ReturnType<typeof plan> | undefined;
  let spec = bb400;
  try {
    attempt = plan(spec, placeable, rails);
  } catch (error) {
    if (!(error instanceof Overflow)) {
      throw error;
    }
  }
  if (attempt === undefined) {
    spec = bb830;
    attempt = plan(spec, placeable, rails);
  }
  const { planner, parts } = attempt;

  // Core emits `<battery>` as a power source; its schematic symbol tells it apart.
  const batteryIds = new Set(
    elements
      .filter(
        (element) =>
          element.type === 'schematic_component' && (stringField(element, 'symbol_name') ?? '').startsWith('battery'),
      )
      .map((element) => stringField(element, 'source_component_id')),
  );
  // Supplies: leads into the left end of the top rails (the first supply) or the bottom rails (a second).
  const supplies: Supply[] = [];
  for (const [index, supply] of rails.supplies.entries()) {
    const plus = positivePort(supply.ports)!;
    const minus = supply.ports.find((port) => port !== plus)!;
    const plusRail = index === 0 ? 0 : 2;
    const minusRail = index === 0 ? 1 : 3;
    const firstColumn = spec.railColumns[0]!;
    const plusHole = freeRailHole(planner, [0, plusRail], firstColumn)!;
    const minusHole = freeRailHole(planner, [0, minusRail], firstColumn)!;
    claim(planner, plusHole, [plus.net, false]);
    claim(planner, minusHole, [minus.net, false]);
    supplies.push({
      componentId: supply.id,
      name: supply.name,
      voltage: numberField(supply.element, 'voltage'),
      style: batteryIds.has(supply.id) || supply.ftype === 'simple_battery' ? 'battery' : 'bench',
      positive: { hole: plusHole, sourcePort: plus.id, label: plus.name },
      negative: { hole: minusHole, sourcePort: minus.id, label: minus.name },
    });
  }

  const portNets = new Map<string, string>();
  for (const component of [...placeable, ...rails.supplies]) {
    for (const port of component.ports) {
      portNets.set(port.id, port.net);
    }
  }

  // Wire colours: power red, ground black, then one colour per signal net in order.
  const signalColor = new Map<string, WireColor>();
  const colorOf = (net: string): WireColor => {
    if (net === rails.ground) {
      return 'black';
    }
    if (rails.positive.includes(net)) {
      return 'red';
    }
    if (!signalColor.has(net)) {
      signalColor.set(net, signalColors[signalColor.size % signalColors.length]!);
    }
    return signalColor.get(net)!;
  };
  const wires = wireNets(planner, portNets, { colorOf, grid: routeGrid(spec, [planner, parts, supplies]) });

  const centred = centre(spec, planner.maxBoard + 1, [parts, wires]);

  const railLabels: RailNet[] = [];
  for (let board = 0; board <= planner.maxBoard; board++) {
    for (const [rail, net] of planner.railNets.entries()) {
      const live = spec.railColumns.some((column) => planner.used.has(holeKey({ board, kind: 'rail', rail, column })));
      if (net !== undefined && live) {
        railLabels.push({
          board,
          rail,
          net,
          label: netNames.get(net) ?? (railPolarity[rail] === '+' ? 'V+' : 'GND'),
        });
      }
    }
  }

  return {
    spec,
    boards: planner.maxBoard + 1,
    parts: centred.parts,
    wires: centred.wires,
    supplies,
    rails: railLabels,
    skipped: [
      ...attempt.skipped,
      ...tooWide.map((component) => ({
        componentId: component.id,
        name: component.name,
        reason: `its ${component.ports.length} pins need ${columnsOf(component)} columns and a breadboard has ${bb830.columns}`,
      })),
      ...symbolOnly.map((component) => ({
        componentId: component.id,
        name: component.name,
        reason: 'it has no physical part',
      })),
      ...extraSupplies.map((component) => ({
        componentId: component.id,
        name: component.name,
        reason: 'only two supplies feed the rails',
      })),
    ],
    portNets,
    netNames,
  };
};

/** Ports whose net reaches another port: an unconnected pin asks nothing of the board. */
const connectedPorts = (layout: BreadboardLayout): Set<string> => {
  const sizes = new Map<string, number>();
  for (const net of layout.portNets.values()) {
    sizes.set(net, (sizes.get(net) ?? 0) + 1);
  }
  return new Set([...layout.portNets].filter(([, net]) => (sizes.get(net) ?? 0) > 1).map(([port]) => port));
};

/**
 * The netlist the breadboard wires: groups of circuit ports joined through strips, rails and wires.
 *
 * @param layout - A layout from {@link layoutBreadboard}.
 * @returns Each group of port ids that the board joins, as sorted arrays.
 */
export const breadboardConnectivity = (layout: BreadboardLayout): string[][] => {
  const sets = unionFind();
  const portsAt = new Map<string, string[]>();
  const add = (leg: Leg): void => {
    const node = nodeOf(leg.hole);
    sets.join(node, `port:${leg.sourcePort}`);
    portsAt.set(holeKey(leg.hole), [...(portsAt.get(holeKey(leg.hole)) ?? []), leg.sourcePort]);
  };
  for (const part of layout.parts) {
    for (const leg of part.legs) {
      add(leg);
    }
    // A push button's legs on one side of it are always joined inside it.
    if (part.kind === 'push-button') {
      const byColumn = new Map<number, string>();
      for (const leg of part.legs) {
        const first = byColumn.get(leg.hole.column);
        if (first === undefined) {
          byColumn.set(leg.hole.column, nodeOf(leg.hole));
        } else {
          sets.join(first, nodeOf(leg.hole));
        }
      }
    }
  }
  for (const supply of layout.supplies) {
    add(supply.positive);
    add(supply.negative);
  }
  for (const wire of layout.wires) {
    sets.join(nodeOf(wire.from), nodeOf(wire.to));
  }
  const groups = new Map<string, string[]>();
  const connected = connectedPorts(layout);
  for (const portId of layout.portNets.keys()) {
    const placed = [...portsAt.values()].some((ports) => ports.includes(portId));
    if (!placed || !connected.has(portId)) {
      continue;
    }
    const root = sets.root(`port:${portId}`);
    groups.set(root, [...(groups.get(root) ?? []), portId]);
  }
  return [...groups.values()].map((group) => group.toSorted()).toSorted((a, b) => a[0]!.localeCompare(b[0]!));
};

/**
 * The circuit's own netlist over the ports the layout placed, in {@link breadboardConnectivity}'s form, so the two can
 * be compared.
 */
export const expectedConnectivity = (layout: BreadboardLayout): string[][] => {
  const placed = new Set<string>();
  for (const part of layout.parts) {
    for (const leg of part.legs) {
      placed.add(leg.sourcePort);
    }
  }
  for (const supply of layout.supplies) {
    placed.add(supply.positive.sourcePort);
    placed.add(supply.negative.sourcePort);
  }
  const groups = new Map<string, string[]>();
  const connected = connectedPorts(layout);
  for (const [portId, net] of layout.portNets) {
    if (placed.has(portId) && connected.has(portId)) {
      groups.set(net, [...(groups.get(net) ?? []), portId]);
    }
  }
  return [...groups.values()].map((group) => group.toSorted()).toSorted((a, b) => a[0]!.localeCompare(b[0]!));
};
