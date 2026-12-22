/**
 * Evaluates a circuit's board without drawing its schematic, and its schematic without routing its board.
 *
 * Core settles both in one pass, and arranging and wiring the schematic is most of that time on a dense board, though
 * the board, PCB, assembly and breadboard views never show it. Core runs its phases in one fixed order in which every
 * schematic phase comes before the first board phase, so neither half reads what the other draws. A circuit's parts,
 * ports, sheets and symbols are made in phases both halves run, so both number them alike; only the arrangement, the
 * wires and net labels, and the checks of those wait for a view or export that shows them.
 */

import type { RenderPhase, RootCircuit } from '@tscircuit/core';

type CircuitElement = { type: string };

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
/** Checks both halves, each when it is enabled. */
const checksPhase: RenderPhase = 'PcbDesignRuleChecks';

/** The components that make a `pcb_board`. */
const boardComponents = new Set(['Board', 'MountedBoard', 'Panel']);

/**
 * Restricts a circuit, before it renders, to one half of its phases. A circuit without a board, or with an author's
 * own check (`<drccheck>`, whose code may read either half), settles whole.
 *
 * @param circuit - The circuit, with its root element added.
 * @param options - The half to settle, and core's phases in their order.
 * @returns After settling, whether a half was left out.
 */
export const limitPhases = (
  circuit: RootCircuit,
  { scope, phases }: { readonly scope: 'board' | 'schematic'; readonly phases: readonly RenderPhase[] },
): (() => boolean) => {
  circuit._guessRootComponent();
  const root = circuit.firstChild;
  if (!root) {
    return () => false;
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
  const limitedTo =
    (run: (phase: RenderPhase) => void) =>
    (phase: RenderPhase): void => {
      if (phase === checksPhase && isLimited()) {
        // The checks of the half left out would fail on what it lacks.
        const disabled = scope === 'board' ? 'schematicDisabled' : 'pcbDisabled';
        const before = circuit[disabled];
        circuit[disabled] = true;
        try {
          run(phase);
        } finally {
          circuit[disabled] = before;
        }
      } else if (!omitted.has(phase) || !isLimited()) {
        run(phase);
      }
    };
  root.runRenderPhase = limitedTo(root.runRenderPhase.bind(root));
  root.runRenderPhaseForChildren = limitedTo(root.runRenderPhaseForChildren.bind(root));
  return () => limited === true;
};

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

const isSchematic = ({ type }: CircuitElement): boolean => type.startsWith('schematic_');
const isDiagnostic = ({ type }: CircuitElement): boolean => type.endsWith('_error') || type.endsWith('_warning');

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
