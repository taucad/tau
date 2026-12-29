/**
 * The app's side of a study in TypeScript. It is the first module that runs, and hands plain data over as lines of text,
 * because lines are what a script can give besides shapes. A line of ours starts with `=` and one of the script with `>`.
 */
/* oxlint-disable typescript/no-restricted-types -- JSON has null for a point without a value. */
import { measures } from 'rev0/study';
import type { Place, Point, Result, Study, Values } from 'rev0/study';

type Field = { readonly values: ReadonlyArray<number | null>; readonly moves: readonly number[] | null };
type Asked = {
  /** Three numbers for every point. */
  readonly points: readonly number[];
  readonly places: Readonly<Record<string, readonly number[]>>;
  readonly results: ReadonlyArray<Readonly<Record<string, Field>>>;
};

// The kernel keeps 200 lines of up to 2,000 bytes.
const mostLines = 50;
const mostPieces = 150;
const pieceLength = 1900;

const echo = console.log;
let lines = 0;
const said = (...given: readonly unknown[]): void => {
  lines += 1;
  if (lines <= mostLines) {
    echo(`>${given.map(String).join(' ')}`);
  }
};
for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const) {
  console[name] = said;
}

const tell = (value: unknown): readonly never[] => {
  // Only plain letters, so that a piece never ends inside of one.
  const text = JSON.stringify(value).replaceAll(
    /[^ -~]/g,
    (unit) => `\\u${unit.codePointAt(0)?.toString(16).padStart(4, '0')}`,
  );
  if (text.length > mostPieces * pieceLength) {
    throw new Error('The study is too long');
  }
  for (let at = 0; at < text.length; at += pieceLength) {
    echo(`=${text.slice(at, at + pieceLength)}`);
  }
  // No shapes.
  return [];
};

/** The study, and what the script can measure by itself. */
export const written = (study: Study | undefined): readonly never[] => {
  if (typeof study !== 'object') {
    throw new TypeError('The file has to say “export default study({ … })”');
  }
  return tell({ study, own: [...measures].map(([name, { unit }]) => ({ name, unit })) });
};

const placed = (asked: Asked, place: Place): ((index: number) => boolean) => {
  if (typeof place === 'string') {
    const found = asked.places[place];
    if (!found) {
      throw new Error(`There is no place “${place}”. There are: ${Object.keys(asked.places).join(', ') || 'none'}`);
    }
    const all = new Set(found);
    return (index) => all.has(index);
  }
  if ('side' in place) {
    throw new Error('A measure takes a name or “near”, not a side');
  }
  const { near, within } = place;
  return (index) => {
    const [x = 0, y = 0, z = 0] = [0, 1, 2].map((axis) => (asked.points[3 * index + axis] ?? 0) - (near[axis] ?? 0));
    return Math.hypot(x, y, z) <= within;
  };
};

const view = (asked: Asked, { values, moves }: Field, points: readonly number[]): Values => {
  const axis = (from: readonly number[] | null, at: number): readonly number[] =>
    from ? points.map((index) => from[3 * index + at] ?? 0) : [];
  return {
    get at() {
      const [x, y, z] = [axis(asked.points, 0), axis(asked.points, 1), axis(asked.points, 2)];
      return points.map((_, index): Point => [x[index] ?? 0, y[index] ?? 0, z[index] ?? 0]);
    },
    get values() {
      return points.map((index) => values[index] ?? 0);
    },
    get x() {
      return axis(moves, 0);
    },
    get y() {
      return axis(moves, 1);
    },
    get z() {
      return axis(moves, 2);
    },
    on(place) {
      const isThere = placed(asked, place);
      return view(
        asked,
        { values, moves },
        points.filter((index) => isThere(index)),
      );
    },
  };
};

/** What every measure of the script gives for every result, or why it gives nothing. */
export const measured = (asked: Asked): readonly never[] => {
  const results = asked.results.map((fields): Result => {
    const views = Object.entries(fields).map(([name, field]) => {
      const points: number[] = [];
      for (const [index, value] of field.values.entries()) {
        if (value !== null) {
          points.push(index);
        }
      }
      return [name, view(asked, field, points)] as const;
    });
    const proxy: unknown = new Proxy<Record<string, Values>>(Object.fromEntries(views), {
      get(target, name) {
        if (typeof name === 'string' && !Object.hasOwn(target, name)) {
          throw new Error(`This result has no “${name}”. It has: ${Object.keys(target).join(', ') || 'nothing'}`);
        }
        return Reflect.get(target, name) as unknown;
      },
    });
    return proxy as Result;
  });
  return tell(
    [...measures].map(([name, { of }]) => ({
      name,
      gave: results.map((result) => {
        try {
          const value: unknown = of(result);
          if (typeof value === 'number' && Number.isFinite(value)) {
            return { value };
          }
          return { problem: `“${name}” gave ${String(value)}, and it has to give a number` };
        } catch (error) {
          return { problem: `“${name}”: ${error instanceof Error ? error.message : String(error)}` };
        }
      }),
    })),
  );
};
