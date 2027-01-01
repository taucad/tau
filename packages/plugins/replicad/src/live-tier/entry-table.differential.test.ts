// @vitest-environment node
/**
 * Differential test of the tier's entry table against the Lean model `specs/lean/EntryTable.lean`.
 *
 * The corpus is regenerated from its seed and byte-compared with the committed `specs/lean/corpus/<corpus>.trace`; the
 * table then replays every history, and its lines must equal the Lean goldens `<corpus>.expected`.
 * `replicad:formal:lean` regenerates the goldens with the oracle and fails on stale ones, so this test needs no Lean.
 * `FORMAL_UPDATE=1` rewrites the traces; the oracle's header is the line-format reference.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createEntryTable, isOwn, sweepLineages } from '#live-tier/entry-table.js';
import type { Answers, EntryTable } from '#live-tier/entry-table.js';

const corpusDirectory = fileURLToPath(new URL('../../specs/lean/corpus/', import.meta.url));
const updating = process.env['FORMAL_UPDATE'] === '1';

// ponytail: mulberry32; a new generator rewrites the corpus.

/* oxlint-disable eslint/no-bitwise -- mulberry32 is bit mixing */
const randomOf = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};
/* oxlint-enable eslint/no-bitwise -- end of mulberry32 */

type Replay = {
  /** Ids freed so far. */
  readonly freed: readonly number[];
  readonly made: number;
  readonly used: number;
  /** Runs one line of a trace and returns what it prints. */
  run(line: string): string;
  /** Whether the table has an entry for the key. */
  has(key: number): boolean;
  clear(): void;
};

/** Replays trace lines on the real table. A kept answer is the number of entries made before it. */
const createReplay = (): Replay => {
  let table: EntryTable<number> | undefined;
  let budget = { limit: 0, used: 0 };
  let live = new Map<string, number>();
  let builds: Array<Answers<number>> = [];
  let freed: number[] = [];
  let made = 0;
  const tableLine = (): string => {
    const now = table!;
    // The table has no order to read, so it is read from the answers to every key made, by when each was last used.
    const kept = [...live].filter(([key]) => now.get(key) !== undefined);
    return ['E', ...kept.map(([key]) => `${key}:${String(now.get(key)!.retained)}`)].join(' ');
  };
  const touch = (key: string): void => {
    live.delete(key);
    live.set(key, made);
  };
  return {
    run(line) {
      const [command, ...rest] = line.split(' ');
      switch (command) {
        case 'T': {
          const [name, window, cap, limit] = rest;
          budget = { limit: Number(limit), used: 0 };
          live = new Map();
          builds = [];
          freed = [];
          made = 0;
          table = createEntryTable<number>({
            decayGenerations: Number(window),
            entryCap: Number(cap),
            byteBudget: budget,
            release: ({ retained }) => freed.push(retained),
          });
          return `T ${name!}`;
        }
        case 'U': {
          const [key] = rest;
          touch(key!);
          table!.use(key!, table!.get(key!)!);
          return tableLine();
        }
        case 'A': {
          const [key, cost, ...parents] = rest;
          touch(key!);
          table!.admit(key!, { retained: made++, bytes: Number(cost) }, new Set(parents));
          return tableLine();
        }
        case 'D': {
          table!.decay();
          return tableLine();
        }
        case 'R': {
          table!.relieve();
          return tableLine();
        }
        case 'Y': {
          table!.yieldSpare(Number(rest[0]));
          return tableLine();
        }
        case 'H': {
          const answers = table!.answersOf(rest);
          builds.push(answers);
          table!.hold(answers);
          return tableLine();
        }
        case 'X': {
          table!.drop(builds[Number(rest[0])]!);
          return tableLine();
        }
        case 'Q': {
          const [build, key] = rest;
          const entry = table!.get(key!);
          return `Q ${isOwn(builds[Number(build)]!, key!, entry) ? String(entry.retained) : '-'}`;
        }
        case 'S': {
          const bar = rest.indexOf('|');
          const lineages = new Map(rest.slice(0, bar).map((entry) => entry.split(':') as [string, string]));
          sweepLineages(lineages, [rest.slice(bar + 1).map((key) => key.replace(/@0$/u, ''))]);
          return ['S', ...[...lineages].map(([recipe, token]) => `${recipe}:${token}`)].join(' ');
        }
        default: {
          throw new Error(`Unknown line: ${line}`);
        }
      }
    },
    has: (key) => table!.get(String(key)) !== undefined,
    get freed() {
      return freed;
    },
    get made() {
      return made;
    },
    get used() {
      return budget.used;
    },
    clear() {
      table!.clear();
    },
  };
};

const keyCount = 12;

/** One history: builds that use and make entries, holders that come and go, and pressure in every third case. */
const historyOf = (random: () => number, index: number): string[] => {
  const below = (n: number): number => Math.floor(random() * n);
  const pressed = index % 3 === 2;
  const lines = [`T c${index} ${1 + below(4)} ${pressed ? 3 + below(6) : 1000} ${pressed ? 20 + below(40) : 100_000}`];
  const replay = createReplay();
  const push = (line: string): void => {
    lines.push(line);
    replay.run(line);
  };
  replay.run(lines[0]!);
  const held: number[] = [];
  let builds = 0;
  for (let build = 0; build < 9; build += 1) {
    const asked = new Set<number>();
    for (let operation = 0; operation < 4; operation += 1) {
      const key = below(keyCount);
      if (asked.has(key)) {
        continue;
      }
      if (replay.has(key)) {
        push(`U ${key}`);
      } else {
        const parents = [...asked].filter(() => random() < 0.5);
        push(['A', key, 1 + below(9), ...parents].join(' '));
      }
      asked.add(key);
    }
    push('D');
    if (random() < 0.6) {
      push(['H', ...asked].join(' '));
      held.push(builds);
      builds += 1;
    }
    if (held.length > 0 && random() < 0.35) {
      push(`X ${held.splice(below(held.length), 1)[0]!}`);
    }
    if (pressed && random() < 0.3) {
      push('R');
    }
    if (random() < 0.2) {
      push(`Y ${below(60)}`);
    }
    if (builds > 0) {
      push(`Q ${below(builds)} ${below(keyCount)}`);
      push(`Q ${below(builds)} ${[...asked][0]!}`);
    }
  }
  const lineages = Array.from({ length: 8 }, (_, recipe) => `${recipe}:${recipe * 3 + below(3)}`);
  const named = Array.from({ length: below(6) }, () => `${below(24)}@${below(3)}`);
  push(['S', ...lineages, '|', ...named].join(' '));
  return lines;
};

const corpora = [{ name: 'base', seed: 20_270_101, count: 240 }] as const;

describe('EntryTable differential (Lean goldens)', () => {
  for (const corpus of corpora) {
    const random = randomOf(corpus.seed);
    const cases = Array.from({ length: corpus.count }, (_, index) => historyOf(random, index));
    const traceFile = `${corpusDirectory}${corpus.name}.trace`;

    it(`should regenerate the committed ${corpus.name} corpus from seed ${corpus.seed}`, () => {
      const lines = `${cases.flat().join('\n')}\n`;
      if (updating) {
        writeFileSync(traceFile, lines);
      }

      expect(lines).toBe(readFileSync(traceFile, 'utf8'));
    });

    it.skipIf(updating)(`should match the Lean goldens on the ${corpus.name} corpus`, () => {
      const lean = readFileSync(`${corpusDirectory}${corpus.name}.expected`, 'utf8').split('\n').filter(Boolean);
      const replay = createReplay();
      const typescript = cases.flat().map((line) => replay.run(line));
      const first = typescript.findIndex((line, index) => line !== lean[index]);

      expect(first === -1 ? undefined : { line: first + 1, typescript: typescript[first], lean: lean[first] }).toBe(
        undefined,
      );
      expect(typescript).toHaveLength(lean.length);
    });

    it(`should free every entry of the ${corpus.name} corpus once and give its bytes back`, () => {
      for (const lines of cases) {
        const replay = createReplay();
        for (const line of lines) {
          replay.run(line);
        }
        replay.clear();

        expect(replay.freed.toSorted((a, b) => a - b)).toEqual(Array.from({ length: replay.made }, (_, id) => id));
        expect(replay.used).toBe(0);
      }
    });
  }
});
