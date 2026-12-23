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
  /** In the adapter's memory, and in rows taken from there: the commit and browser it ended in. */
  run?: string | undefined;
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
 * What the bench remembers of one adapter whatever the commit or browser: the rows that ended in a crash or a lost
 * device, and the one being drawn. {@link blockerOf} finds them by fixture and technique.
 */
export type BenchMemory = {
  schema: typeof memorySchema;
  version: typeof memoryVersion;
  /** The adapter, as the browser describes it. */
  adapter: string;
  rows: RowRecords;
};

const isRemembered = ({ state }: RowRecord): boolean => state === 'crashed' || state === 'device-lost';

/**
 * The adapter's memory as a new run finds it: what an earlier run was drawing has crashed, and only what still keeps
 * something from being drawn stays.
 *
 * @param memory - The rows as saved.
 * @returns The rows to go on with.
 */
export const settleMemory = (memory: RowRecords): RowRecords => {
  const rows = structuredClone(memory);
  endDrawing(rows, 'crash');
  return Object.fromEntries(Object.entries(rows).filter(([, row]) => isRemembered(row)));
};

/**
 * Takes a row's new state into the adapter's memory: a row being drawn, crashed or lost stays; any other end clears it.
 *
 * @param memory - The adapter's rows.
 * @param id - The row.
 * @param row - Its record in the results file.
 * @param run - The commit and browser of this run.
 * @returns The adapter's rows with it.
 */
// oxlint-disable-next-line max-params -- The memory, and the row by name, record and run.
export const remember = (memory: RowRecords, id: string, row: RowRecord, run: string): RowRecords => {
  const { [id]: held, ...others } = memory;
  if (row.state === 'drawing') {
    const { state, fixture, step, techniques } = row;
    return { ...others, [id]: { fixture, step, techniques, run, ...held, state, from: stateOf(memory, id) } };
  }
  return isRemembered(row) ? { ...others, [id]: { ...row, run } } : others;
};

/**
 * A results file's rows with what the memory holds of other runs beside them, so that those block, are listed and are
 * asked for again as the file's own do. Those taken earlier are replaced.
 *
 * @param rows - The file's rows.
 * @param memory - The adapter's rows.
 * @returns The file's own rows, then the others, each named with its run and marked by `run`.
 */
export const withMemory = (rows: RowRecords, memory: RowRecords): RowRecords => {
  const own = Object.fromEntries(Object.entries(rows).filter(([, { run }]) => run === undefined));
  const others = Object.entries(memory)
    .filter(([id, row]) => isRemembered(row) && stateOf(own, id) !== row.state)
    .map(([id, row]) => [`${id} (${row.run})`, structuredClone(row)] as const);
  return { ...own, ...Object.fromEntries(others) };
};

/** The results file's `schema` and the version this bench writes; an older file is never gone on in. */
export const resultsSchema = 'tau.brep-gh-bench';
export const resultsVersion = 9;
export const memorySchema = 'tau.brep-gh-memory';
export const memoryVersion = 1;

/**
 * Whether a saved file is one this bench cannot go on in, in words.
 *
 * @param text - As it was saved, whatever wrote it.
 * @returns What it is, or undefined for a file of this version.
 */
export const foreignFile = (text: string): string | undefined => {
  let file: { schema?: unknown; version?: unknown } | undefined;
  try {
    file = JSON.parse(text) as typeof file;
  } catch {
    return 'not readable as JSON';
  }
  const versions: Record<string, number> = { [resultsSchema]: resultsVersion, [memorySchema]: memoryVersion };
  const expected = versions[String(file?.schema)];
  if (expected === undefined) {
    return "not one of the bench's";
  }
  return file?.version === expected
    ? undefined
    : `from another version of the bench (file version ${String(file?.version)}; this one writes ${expected})`;
};

/**
 * The warning for results files of an older bench beside this run's: their rows are not read.
 *
 * @param files - Every saved file, by name.
 * @returns One line, or nothing.
 */
export const olderFilesWarning = (files: ReadonlyArray<readonly [name: string, text: string]>): string[] => {
  const older = files.filter(([, text]) => foreignFile(text)?.startsWith('from another version')).map(([name]) => name);
  return older.length === 0
    ? []
    : [
        `${older.length} saved file(s) are from another version of the bench and are not read: a row that crashed or lost the device in one is drawn again. They are left as they are; move them away to end this warning (${older.join(', ')})`,
      ];
};

/**
 * A results file, or the adapter's memory, as Ctrl-C leaves it.
 *
 * @param text - What this run saved last.
 * @returns Its text with the row under way stopped by hand.
 */
export const stoppedByHand = (text: string): string => {
  const results = JSON.parse(text) as { rows: RowRecords };
  endDrawing(results.rows, 'stop');
  return `${JSON.stringify(results, undefined, 2)}\n`;
};
