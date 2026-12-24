import { checkBrepTableBytes } from '#graphics/three/materials/brep-table-check-bytes.js';
import { brepTableEdgeAnchorSteps } from '#graphics/three/materials/brep-table-edge-anchors.js';
import { isLikeTable, packBrepTableSteps, readBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTableRead } from '#graphics/three/materials/brep-table-pack.js';
import type {
  BrepTableReadMessage,
  BrepTableWorkerMessage,
  BrepTableWorkerRequest,
} from '#graphics/three/materials/brep-table-worker-client.js';

type BrepTableWorkerGlobal = Readonly<{
  addEventListener(type: 'message', listener: (event: MessageEvent<BrepTableWorkerRequest>) => void): void;
  postMessage(message: BrepTableWorkerMessage, transfer?: Transferable[]): void;
}>;
type Job = Extract<BrepTableWorkerRequest, Readonly<{ type: 'load' | 'check' | 'edges' }>>;
type LoadJob = Extract<Job, Readonly<{ type: 'load' }>>;
type EdgesJob = Extract<Job, Readonly<{ type: 'edges' }>>;

const context = globalThis as unknown as BrepTableWorkerGlobal;

/** How long a job works before the worker reads its messages, where a cancel may wait, in milliseconds. */
const sliceMilliseconds = 32;

/** How often a worker that has work says so, in milliseconds: well within the silence after which the page gives it up. */
const lifeSignMilliseconds = 1000;

/** The loads and the checks: someone waits for a table. */
const urgent: Array<Exclude<Job, EdgesJob>> = [];
/** The searches, which stop between two slices for whatever is urgent. */
const searches: EdgesJob[] = [];
/** The jobs the page still wants. */
const wanted = new Set<number>();
/** The load that waits for the page to compare its table with the one on screen. */
let asking: Readonly<{ id: number; resume: () => void }> | undefined;
let isBusy = false;

/** Lets the messages that wait be read. */
const turn = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

const messageOf = ({ table, artifact }: BrepTableRead): BrepTableReadMessage => {
  const { header, bodyOffset } = table;
  if (artifact === undefined) {
    return { header, bodyOffset };
  }
  const { table: _, ...rest } = artifact;
  return { header, bodyOffset, artifact: rest };
};

/** Runs steps in slices with a pause between two, and answers `undefined` for a job that was cancelled in one. */
const inSlices = async <Result>(
  id: number,
  steps: Generator<void, Result, void>,
  pause = turn,
): Promise<Result | undefined> => {
  while (wanted.has(id)) {
    const end = performance.now() + sliceMilliseconds;
    let step = steps.next();
    while (step.done !== true && performance.now() < end) {
      step = steps.next();
    }
    if (step.done === true) {
      return step.value;
    }
    // oxlint-disable-next-line no-await-in-loop -- One slice after another.
    await pause();
  }
  return undefined;
};

const load = async ({ id, bytes, budgetBytes, limits, shown }: LoadJob): Promise<void> => {
  if (!wanted.has(id)) {
    return;
  }
  const read = readBrepTable(bytes);
  if ('refusal' in read) {
    context.postMessage({ type: 'refused', id, refusal: read.refusal });
    return;
  }
  const message = messageOf(read);
  if (shown !== undefined && isLikeTable(shown, read.table)) {
    context.postMessage({ type: 'like', id, read: message });
    await new Promise<void>((resolve) => {
      asking = { id, resume: resolve };
    });
    asking = undefined;
  } else {
    await turn();
  }
  const packed = await inSlices(id, packBrepTableSteps(read.table, { budgetBytes, limits }));
  if (packed === undefined) {
    return;
  }
  if ('refusal' in packed) {
    context.postMessage({ type: 'refused', id, refusal: packed.refusal });
    return;
  }
  const { table: _, ...pack } = packed.pack;
  const transfer: Transferable[] = [pack.words.buffer, pack.host.buffer];
  if (read.artifact?.capability === 'traced') {
    const { ops, args, constants } = read.artifact.program;
    transfer.push(ops.buffer, args.buffer, constants.buffer);
  }
  context.postMessage({ type: 'loaded', id, read: message, pack }, transfer);
};

/** Runs a job, and says how it ended. */
const perform = async <Work extends Job>(job: Work, work: (job: Work) => Promise<void>): Promise<void> => {
  const { id } = job;
  try {
    await work(job);
  } catch (error) {
    context.postMessage({ type: 'failed', id, message: error instanceof Error ? error.message : String(error) });
  }
  if (!wanted.delete(id)) {
    context.postMessage({ type: 'dropped', id });
  }
};

/** Runs what is urgent, one job at a time: two tables of 40 MB at once would double the memory, and gain nothing. */
const runUrgent = async (): Promise<void> => {
  for (let job = urgent.shift(); job !== undefined; job = urgent.shift()) {
    // oxlint-disable-next-line no-await-in-loop -- One job after another.
    await perform(job, async (next) => {
      if (next.type === 'load') {
        await load(next);
      } else {
        context.postMessage({ type: 'checked', id: next.id, check: checkBrepTableBytes(next) });
      }
    });
    if (urgent.length > 0) {
      // The next job may have been cancelled while this one ran.
      // oxlint-disable-next-line no-await-in-loop -- As above.
      await turn();
    }
  }
};

/** Between two slices of a search: a table that has come meanwhile goes first. */
const giveWay = async (): Promise<void> => {
  await turn();
  await runUrgent();
};

const findEdges = async ({ id, bytes }: EdgesJob): Promise<void> => {
  // Its cancel, or a load, may have come with it.
  await giveWay();
  if (!wanted.has(id)) {
    return;
  }
  const read = readBrepTable(bytes);
  if ('refusal' in read) {
    throw new TypeError(`the content is no table: ${read.refusal.detail}`);
  }
  const anchors = await inSlices(id, brepTableEdgeAnchorSteps(read.table), giveWay);
  if (anchors !== undefined) {
    const transfer = anchors.flatMap((part) => Object.values(part).map(({ buffer }) => buffer));
    context.postMessage({ type: 'edges', id, anchors }, transfer);
  }
};

/** Runs the jobs, the urgent ones first. */
const run = async (): Promise<void> => {
  if (isBusy) {
    return;
  }
  isBusy = true;
  // A step that never ends holds this up too, so a worker that hangs is silent.
  const lifeSigns = setInterval(() => {
    context.postMessage({ type: 'working' });
  }, lifeSignMilliseconds);
  await runUrgent();
  for (let search = searches.shift(); search !== undefined; search = searches.shift()) {
    // It lets the messages that wait be read before it starts, and runs what is urgent then.
    // oxlint-disable-next-line no-await-in-loop -- One search after another.
    await perform(search, findEdges);
    // oxlint-disable-next-line no-await-in-loop -- What came with its last slice.
    await runUrgent();
  }
  clearInterval(lifeSigns);
  isBusy = false;
};

/*
 * Validates, plans and packs a table from the copy of its bytes it was sent and transfers the blocks back; checks a
 * program against an arrived table; finds where a table's edges run. Nothing outlives a job.
 */
context.addEventListener('message', (event) => {
  const request = event.data;
  switch (request.type) {
    case 'load':
    case 'edges':
    case 'check': {
      wanted.add(request.id);
      if (request.type === 'edges') {
        searches.push(request);
      } else {
        urgent.push(request);
      }
      void run();
      break;
    }
    case 'cancel':
    case 'continue': {
      if (request.type === 'cancel') {
        wanted.delete(request.id);
      }
      if (asking?.id === request.id) {
        asking.resume();
      }
      break;
    }
  }
});
context.postMessage({ type: 'ready' });
