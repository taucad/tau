/**
 * Hardware bench kit (W20): what a results file remembers of each row, so a run that goes on in it never draws first
 * what may have taken the machine down. {@link rowStates} is the whole rule. Plain data in and out: the page keeps the
 * rows, and on Ctrl-C the command changes them in the saved text without waiting for the page.
 */

/** The ordinary pass takes the steps in order; the retry pass, only on `BREP_GH_RETRY=1`, takes what was left out, last. */
export type Pass = 'ordinary' | 'retry';

const never: readonly Pass[] = [];
const onlyRetry: readonly Pass[] = ['retry'];
const both: readonly Pass[] = ['ordinary', 'retry'];

/**
 * The states between two draws. A row starts from any state its pass may draw, is `drawing` while the GPU works on it,
 * and leaves that state by one of these ends, in either pass:
 *
 * | End                                                      | State after it                         |
 * | -------------------------------------------------------- | -------------------------------------- |
 * | its work finished                                        | `done`                                 |
 * | the GPU device was lost                                  | `device-lost`                          |
 * | the device reported a WebGPU error                       | `gpu-error`                            |
 * | the time limit                                           | `over-time`                            |
 * | nothing: the next run finds it still `drawing`           | `crashed`                              |
 * | Ctrl-C                                                   | `afterStop` of the state it started in |
 * | the bench stopped before its work (budget, machine line) | the state it started in                |
 *
 * `blocked` is a row that did not start, because another row's end keeps its technique from being drawn.
 */
export const rowStates = {
  new: { drawnIn: both, blocksIn: never, afterStop: 'stopped' },
  stopped: { drawnIn: both, blocksIn: never, afterStop: 'stopped-twice' },
  'stopped-twice': { drawnIn: onlyRetry, blocksIn: ['ordinary'], afterStop: 'stopped-twice' },
  crashed: { drawnIn: onlyRetry, blocksIn: ['ordinary'], afterStop: 'crashed' },
  'gpu-error': { drawnIn: onlyRetry, blocksIn: never, afterStop: 'gpu-error' },
  'over-time': { drawnIn: onlyRetry, blocksIn: never, afterStop: 'over-time' },
  blocked: { drawnIn: onlyRetry, blocksIn: never, afterStop: 'blocked' },
  'device-lost': { drawnIn: never, blocksIn: both, afterStop: 'device-lost' },
  done: { drawnIn: never, blocksIn: never, afterStop: 'done' },
} as const satisfies Record<
  string,
  {
    /** The passes that draw the row. */
    drawnIn: readonly Pass[];
    /** The passes in which no other row draws its technique on its fixture. */
    blocksIn: readonly Pass[];
    afterStop: string;
  }
>;

/** Where a row stands between two draws. */
export type RowState = keyof typeof rowStates;

/** What a row draws: every technique, by its name without caps, on one fixture. */
export type RowUse = Readonly<{ fixture: string; techniques: readonly string[] }>;

/** A row of the results file. */
export type RowRecord = {
  state: RowState | 'drawing';
  /** While `drawing`: the state it started in. */
  from?: RowState | undefined;
  step: string;
  fixture: string;
  /** What it draws; for a lost device, what it drew then. */
  techniques: string[];
  /** Why it is left out. */
  reason?: string | undefined;
  /** For a `blocked` row: the row whose end keeps it from being drawn. */
  by?: string | undefined;
};

/** The rows of a results file, by name. One not in it is `new`. */
export type RowRecords = Record<string, RowRecord>;

/**
 * Where a row stands; one being drawn stands where it started.
 *
 * @param rows - The file's rows.
 * @param id - The row.
 * @returns Its state.
 */
export const stateOf = (rows: RowRecords, id: string): RowState => {
  const row = rows[id];
  return row?.state === 'drawing' ? row.from! : (row?.state ?? 'new');
};

const mayDraw = (state: RowState, pass: Pass): boolean => rowStates[state].drawnIn.includes(pass);

/**
 * Whether a row may be drawn, going by itself alone ({@link blockerOf} looks at the others).
 *
 * @param rows - The file's rows.
 * @param id - The row.
 * @param pass - Which pass is under way.
 * @returns True where its state allows it.
 */
export const isDrawnIn = (rows: RowRecords, id: string, pass: Pass): boolean => mayDraw(stateOf(rows, id), pass);

/**
 * The row whose end keeps what another row draws from being drawn.
 *
 * @param rows - The file's rows.
 * @param uses - What the other row draws.
 * @param pass - Which pass is under way.
 * @returns Its name and the technique, or undefined.
 */
export const blockerOf = (
  rows: RowRecords,
  uses: RowUse,
  pass: Pass,
): { by: string; technique: string; state: RowState } | undefined => {
  for (const [by, { fixture, techniques }] of Object.entries(rows)) {
    const state = stateOf(rows, by);
    const technique = techniques.find((name) => uses.techniques.includes(name));
    if (
      technique !== undefined &&
      fixture === uses.fixture &&
      (rowStates[state].blocksIn as readonly Pass[]).includes(pass)
    ) {
      return { by, technique, state };
    }
  }
  return undefined;
};

/**
 * The rows no ordinary run draws again though they are not done.
 *
 * @param rows - The file's rows.
 * @returns Each with its name, and whether the retry pass may draw it.
 */
export const leftOutRows = (rows: RowRecords): Array<RowRecord & { id: string; isRetried: boolean }> =>
  Object.entries(rows).flatMap(([id, row]) => {
    const state = stateOf(rows, id);
    const isLost = row.by !== undefined && stateOf(rows, row.by) === 'device-lost';
    return state === 'done' || mayDraw(state, 'ordinary')
      ? []
      : [{ ...row, id, isRetried: mayDraw(state, 'retry') && !isLost }];
  });

/**
 * Ends every row still being drawn from outside its run: `stop` for Ctrl-C, `crash` for a run that ended without a
 * word, `undo` for one the bench stopped before the row's work.
 *
 * @param rows - The file's rows, changed in place.
 * @param how - What ended them.
 * @returns The names of the rows it ended.
 */
export const endDrawing = (rows: RowRecords, how: 'stop' | 'crash' | 'undo'): string[] => {
  const open = Object.keys(rows).filter((id) => rows[id]!.state === 'drawing');
  for (const id of open) {
    const { from = 'new', ...row } = rows[id]!;
    const state = { stop: rowStates[from].afterStop, crash: 'crashed', undo: from }[how] as RowState;
    const reasons: Partial<Record<RowState, string>> = {
      crashed: 'a run ended in this row without a word (a crash, a power cut, a closed terminal or a kill)',
      'stopped-twice': 'stopped by hand twice in this row',
    };
    rows[id] = { ...row, state, ...(state === from ? {} : { reason: reasons[state], by: undefined }) };
  }
  return open;
};

/**
 * A results file as Ctrl-C leaves it.
 *
 * @param text - The file as last saved.
 * @returns Its text with the row under way stopped by hand.
 */
export const stoppedByHand = (text: string): string => {
  const results = JSON.parse(text) as { rows: RowRecords };
  endDrawing(results.rows, 'stop');
  return `${JSON.stringify(results, undefined, 2)}\n`;
};
