/**
 * Evaluates a circuit's board without drawing its schematic, and its schematic without routing its board.
 *
 * Core settles both in one pass, and arranging and wiring the schematic is most of that time on a dense board, though
 * the board, PCB, assembly and breadboard views never show it. Core runs its phases in one fixed order in which every
 * schematic phase comes before the first board phase, so neither half reads what the other draws. A circuit's parts,
 * ports, sheets and symbols are made in phases both halves run, so both number them alike; only the arrangement, the
 * wires and net labels, and the checks of those wait for a view or export that shows them. The settled circuit then
 * draws them itself ({@link LimitedCircuit.drawSchematic}), or, where it is no longer held, the circuit's code runs again
 * for that half alone and the two are joined if they are of one circuit ({@link joinHalves}).
 */

import type { RenderPhase, RootCircuit } from '@tscircuit/core';

type CircuitElement = { type: string };

const isSchematic = ({ type }: CircuitElement): boolean => type.startsWith('schematic_');
const isDiagnostic = ({ type }: CircuitElement): boolean => type.endsWith('_error') || type.endsWith('_warning');

/** Arranging, wiring and labelling the schematic. */
const schematicPhases: ReadonlySet<RenderPhase> = new Set<RenderPhase>([
  'SchematicLayout',
  'SchematicSectionRender',
  'SchematicGroupPortLayout',
  'SchematicTraceRender',
  'SchematicReplaceNetLabelsWithSymbols',
  'SchematicLabelNetsWithConflictingNames',
]);

/** The first phase that lays out the board; every one from here on is the board's, except the checks. */
const firstBoardPhase: RenderPhase = 'PanelBoardLayout';
/** The first of them that waits for every footprint, as the schematic phases do. */
const firstPlacedPhase: RenderPhase = 'ValidatePcbCoordinates';
/** Checks both halves, each when it is enabled. */
const checksPhase: RenderPhase = 'PcbDesignRuleChecks';

/** The components that make a `pcb_board`. */
const boardComponents = new Set(['Board', 'MountedBoard', 'Panel']);

/** A circuit restricted to one half of its phases. */
export type LimitedCircuit = {
  /** After settling, whether a half was left out. */
  readonly isLimited: () => boolean;
  /**
   * Runs the schematic phases a settled board half left out, on the circuit as it stands. No code of the author's runs
   * and the board is left as it was, so what this draws is the schematic of that board. It can run once.
   *
   * @returns The circuit JSON, its elements in the order core makes them in one pass.
   */
  readonly drawSchematic: () => Promise<CircuitElement[]>;
};

/**
 * Restricts a circuit, before it renders, to one half of its phases. A circuit without a board, or with an author's
 * own check (`<drccheck>`, whose code may read either half), settles whole.
 *
 * @param circuit - The circuit, with its root element added.
 * @param options - The half to settle, and core's phases in their order.
 * @returns What was left out, and how to draw it later.
 */
export const limitPhases = (
  circuit: RootCircuit,
  { scope, phases }: { readonly scope: 'board' | 'schematic'; readonly phases: readonly RenderPhase[] },
): LimitedCircuit => {
  circuit._guessRootComponent();
  const root = circuit.firstChild;
  if (!root) {
    return { isLimited: () => false, drawSchematic: async () => circuit.getCircuitJson() };
  }
  const boardPhases = new Set(phases.slice(phases.indexOf(firstBoardPhase)).filter((phase) => phase !== checksPhase));
  const omitted = scope === 'board' ? schematicPhases : boardPhases;
  let limited: boolean | undefined;
  // Asked at the first phase to leave out: the author's components have rendered their children by then.
  const isLimited = (): boolean => {
    if (limited === undefined) {
      const names = new Set([root, ...root.getDescendants()].map((component) => component.componentName));
      limited = !names.has('DrcCheck') && [...names].some((name) => boardComponents.has(name));
    }
    return limited;
  };
  /** Whether the board is settled and its schematic is being drawn. */
  let isDrawing = false;
  /** The last element made before each phase left out, after which core would have made that phase's own. */
  const lastBefore = new Map<RenderPhase, CircuitElement | undefined>();
  const limitedTo =
    (run: (phase: RenderPhase) => void) =>
    (phase: RenderPhase): void => {
      if (phase === checksPhase && isLimited()) {
        // The checks of the half left out would fail on what it lacks, and those of a settled board have run.
        const disabled = scope === 'board' && !isDrawing ? 'schematicDisabled' : 'pcbDisabled';
        const before = circuit[disabled];
        circuit[disabled] = true;
        try {
          run(phase);
        } finally {
          circuit[disabled] = before;
        }
      } else if (isDrawing ? omitted.has(phase) : !omitted.has(phase) || !isLimited()) {
        run(phase);
      } else if (!isDrawing && !root.renderPhaseStates[firstPlacedPhase].initialized) {
        lastBefore.set(phase, circuit.db.toArray().at(-1));
      }
    };
  root.runRenderPhase = limitedTo(root.runRenderPhase.bind(root));
  root.runRenderPhaseForChildren = limitedTo(root.runRenderPhaseForChildren.bind(root));
  return {
    isLimited: () => limited === true,
    async drawSchematic() {
      isDrawing = true;
      const settled = new Set<CircuitElement>(circuit.db.toArray());
      const seen = new Set(settled);
      /** What each phase made, by the element it follows. */
      const following = new Map<CircuitElement | undefined, CircuitElement[]>();
      const { runRenderPhase } = root;
      root.runRenderPhase = (phase) => {
        runRenderPhase(phase);
        const before = lastBefore.get(phase);
        const made = circuit.db.toArray().filter((element) => !seen.has(element));
        for (const element of made) {
          seen.add(element);
        }
        if (lastBefore.has(phase)) {
          following.set(before, [...(following.get(before) ?? []), ...made]);
        }
      };
      // A board keeps that its checks have run; those of its schematic have not.
      for (const component of [root, ...root.getDescendants()]) {
        if (Reflect.get(component, '_drcChecksComplete') === true) {
          Reflect.set(component, '_drcChecksComplete', false);
          component.renderPhaseStates[checksPhase].dirty = true;
        }
      }
      await circuit.renderUntilSettled();
      const placed = new Set([...following.values()].flat());
      const all: CircuitElement[] = circuit.db.toArray();
      return [
        ...(following.get(undefined) ?? []),
        ...all.flatMap((element) => (settled.has(element) ? [element, ...(following.get(element) ?? [])] : [])),
        // The findings of its checks.
        ...all.filter((element) => !settled.has(element) && !placed.has(element)),
      ];
    },
  };
};

/**
 * The props that place a part, a trace or an edge on the board and do nothing else: no phase before the board's reads
 * them. Every other prop, known or not, is taken to shape the schematic.
 */
const boardOnlyProps: ReadonlySet<string> = new Set([
  'pcbX',
  'pcbY',
  'pcbRotation',
  'pcbOffsetX',
  'pcbOffsetY',
  'pcbPath',
  'pcbLeftEdgeX',
  'pcbRightEdgeX',
  'pcbTopEdgeY',
  'pcbBottomEdgeY',
  'shouldBeOnEdgeOfBoard',
  'pcbMarginTop',
  'pcbMarginRight',
  'pcbMarginBottom',
  'pcbMarginLeft',
  'pcbMarginX',
  'pcbMarginY',
]);
/** Those of a board, whose size and outline the schematic does not know. */
const boardShapeProps: ReadonlySet<string> = new Set(['width', 'height', 'outline', 'solderMaskColor']);

/** Thrown for a prop whose value cannot be told from another by its data. */
class OpaqueValueError extends Error {}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** How deep a prop's value may go; a deeper one, or one that holds itself, is not read. */
const deepestValue = 32;

/** A prop's value as JSON data that is equal for equal values alone. */
const dataOf = (value: unknown, depth = 0): unknown => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : { number: String(value) };
  }
  if (value === undefined) {
    return { undefined: true };
  }
  if (depth < deepestValue && Array.isArray(value)) {
    return value.map((entry) => dataOf(entry, depth + 1));
  }
  if (depth < deepestValue && isPlainObject(value)) {
    // An element (`footprint`, `symbol`) is its type and props; a component of the author's is code.
    const entries = '$$typeof' in value ? { type: value['type'], props: value['props'] } : value;
    return Object.entries(entries).map(([name, entry]) => [name, dataOf(entry, depth + 1)]);
  }
  throw new OpaqueValueError();
};

type CircuitComponent = Pick<NonNullable<RootCircuit['firstChild']>, 'componentName' | 'props' | 'children'>;

/**
 * All that arranging and wiring a circuit's schematic reads: its parts, ports and connections, and its components with
 * their props, but for those that only place something on the board. Two circuits that read alike here have one
 * schematic, so a part that was moved on the board need not have its schematic drawn again.
 *
 * @param root - The settled circuit's root component.
 * @param circuitJson - The circuit JSON of its board half.
 * @returns The input as text, in which a prop whose value no text tells apart (a function) is only named, and whether
 *   there is such a prop. Texts that differ are always of two schematics; equal ones are of one unless `isOpaque`.
 */
export const schematicInputOf = (
  root: CircuitComponent | undefined,
  circuitJson: readonly CircuitElement[],
): { readonly text: string; readonly isOpaque: boolean } => {
  let isOpaque = false;
  const valueOf = (value: unknown): unknown => {
    try {
      return dataOf(value);
    } catch (error) {
      if (error instanceof OpaqueValueError) {
        isOpaque = true;
        return { opaque: true };
      }
      throw error;
    }
  };
  const describe = ({ componentName, props, children }: CircuitComponent, isPlaced: boolean): unknown => {
    // What a footprint holds is placed in the part, whose pins the schematic may take from there.
    const inFootprint = !isPlaced || componentName === 'Footprint';
    const own = Object.entries(props as Record<string, unknown>).filter(
      ([name]) =>
        name !== 'children' &&
        (inFootprint || !(boardOnlyProps.has(name) || (componentName === 'Board' && boardShapeProps.has(name)))),
    );
    return [
      componentName,
      own.map(([name, value]) => [name, valueOf(value)]),
      children.map((child) => describe(child as CircuitComponent, !inFootprint)),
    ];
  };
  const text = JSON.stringify([
    root && describe(root, true),
    circuitJson.filter((element) => element.type.startsWith('source_') && !isDiagnostic(element)),
  ]);
  return { text, isOpaque };
};

/**
 * A settled board half's circuit JSON apart from the circuit that can still draw its schematic: drawing it moves the
 * parts and ports in place.
 */
export const boardHalfOf = (circuitJson: readonly CircuitElement[]): CircuitElement[] =>
  circuitJson.map((element) => (isSchematic(element) ? structuredClone(element) : element));

/** What {@link joinHalves} reads of a schematic half, which is all of it that need be held. */
export const schematicOf = (half: readonly CircuitElement[]): CircuitElement[] =>
  half.filter((element) => element.type.startsWith('source_') || isSchematic(element));

/**
 * Makes loads that are under way together settle together, in the order they were asked for. Core numbers a part's
 * ports, pads and warnings when its footprint arrives, so footprints that arrive as the host reads them would number
 * the same circuit differently on every evaluation, and its two halves differently from each other.
 *
 * @returns Runs a load, settling as it does once every load under way has settled.
 */
export const settleTogether = (): (<T>(load: () => Promise<T>) => Promise<T>) => {
  let batch: { readonly loads: Array<Promise<unknown>>; readonly settled: Promise<void> } | undefined;
  const settle = async (loads: ReadonlyArray<Promise<unknown>>): Promise<void> => {
    let count = 0;
    while (count < loads.length) {
      count = loads.length;
      // oxlint-disable-next-line no-await-in-loop -- loads that joined meanwhile are waited for in turn.
      await Promise.all(loads);
    }
    batch = undefined;
  };
  return async (load) => {
    const loading = load();
    // Observed from the start: a load that fails while others are under way is not an unhandled rejection.
    const ended = Promise.allSettled([loading]);
    if (batch) {
      batch.loads.push(ended);
    } else {
      const loads: Array<Promise<unknown>> = [ended];
      batch = { loads, settled: settle(loads) };
    }
    await batch.settled;
    return loading;
  };
};

/**
 * The elements by type and id: core numbers each type's elements in the order it makes them. Those of a type without
 * ids (`schematic_box`) count by their place among their like.
 */
const byKey = (half: readonly CircuitElement[]): Map<string, CircuitElement> => {
  const counts = new Map<string, number>();
  return new Map(
    half.map((element) => {
      const id: unknown = Reflect.get(element, `${element.type}_id`);
      const name = `${element.type} ${typeof id === 'string' ? id : ''}`;
      const count = counts.get(name) ?? 0;
      counts.set(name, count + 1);
      return [count === 0 ? name : `${name} ${count}`, element];
    }),
  );
};

/** Whether both halves made the same elements before they parted: equal ids that stand for equal parts and ports. */
const areHalvesOfOne = (
  board: ReadonlyMap<string, CircuitElement>,
  schematic: ReadonlyMap<string, CircuitElement>,
): boolean => {
  const countSources = (half: ReadonlyMap<string, CircuitElement>): number =>
    [...half.values()].filter((element) => element.type.startsWith('source_') && !isDiagnostic(element)).length;
  return (
    countSources(board) === countSources(schematic) &&
    [...schematic].every(([key, element]) => {
      const isSource = element.type.startsWith('source_');
      const counterpart = board.get(key);
      if (isDiagnostic(element) || (!isSource && !(isSchematic(element) && counterpart))) {
        return true;
      }
      // A drawn element was moved since, but still draws the same part or port.
      return (
        counterpart !== undefined &&
        Object.entries(element).every(
          ([name, value]) =>
            (!isSource && !/^source_\w+_id$/u.test(name)) ||
            JSON.stringify(value) === JSON.stringify(Reflect.get(counterpart, name)),
        )
      );
    })
  );
};

/**
 * Joins the two halves of one circuit into the circuit JSON core settles in one pass, in its order.
 *
 * @param board - The circuit JSON of the board half, which every view but the schematic was drawn from.
 * @param schematic - The circuit JSON of the schematic half.
 * @returns The whole circuit, or `undefined` when the halves are not of one circuit: the author's code made different
 *   parts or connections the second time it ran.
 */
export const joinHalves = (
  board: readonly CircuitElement[],
  schematic: readonly CircuitElement[],
): CircuitElement[] | undefined => {
  const own = byKey(board);
  const other = byKey(schematic);
  if (!areHalvesOfOne(own, other)) {
    return undefined;
  }
  // What only the schematic half made, by the element of both halves it was made after.
  const following = new Map<string, CircuitElement[]>();
  let previous = '';
  for (const [key, element] of other) {
    if (own.has(key)) {
      previous = key;
    } else if (isSchematic(element)) {
      following.set(previous, [...(following.get(previous) ?? []), element]);
    }
  }
  return [
    ...(following.get('') ?? []),
    ...[...own].flatMap(([key, element]) => [
      (isSchematic(element) ? other.get(key) : undefined) ?? element,
      ...(following.get(key) ?? []),
    ]),
  ];
};
