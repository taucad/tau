// @vitest-environment node
/* oxlint-disable eslint/no-await-in-loop -- examples build one at a time: each trace replays its own build's tier. */
/**
 * What is wrong with the sliders of Tau's Replicad examples, found by running them.
 *
 * - **A hidden length**: a number in the source that is a length and does not say so. The example is built again with
 *   every length twice as long (lengths by `unitsOfTrace`, or by what the author says); every edge must then be
 *   twice as long and every part twice as far out. When that fails, the trace names the bare numbers beside lengths.
 * - **A slider that does nothing**: its name stands nowhere else in the source; or the trace never sees it, no switch of
 *   the model wakes it, and a build with another value gives the same shapes, colours and names.
 *
 * `example-parameters.json` holds what was found for each example, with a digest of its source. An example whose source
 * has not changed is not built again, so the check costs nothing until someone adds or changes one: it then fails with
 * what is new. Mend the example, or keep the finding with
 * `EXAMPLE_PARAMETERS_UPDATE=1 vitest run src/tracer/example-parameters.conformance.test.ts`
 * and `oxfmt` after it (`EXAMPLE_PARAMETERS_ONLY=tray,vase` runs those alone, whatever their digest).
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as params from '@taucad/params';
import { paramsModule, readRunningTypeScript } from '@taucad/params/typescript';
import { units as unitFacts } from '@taucad/params/units';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AnyShape } from 'replicad';
import {
  buildPlain,
  buildWithTier,
  createProjectVm,
  exampleFiles,
  exampleNames,
  freshTier,
  initReplicad,
  traceLastBuild,
} from '#tracer/trace.test-utils.js';
import type { ModuleVm } from '#tracer/trace.test-utils.js';
import { isAnswered, unitsOfTrace } from '#tracer/trace-units.test-utils.js';
import type { TraceUnits } from '#tracer/trace-units.test-utils.js';

vi.setConfig({ testTimeout: 600_000 });

type Finding = Readonly<{ source: string; found: readonly string[] }>;
type Values = Record<string, unknown>;

const ledgerFile = fileURLToPath(new URL('example-parameters.json', import.meta.url));
const readLedger = (): Record<string, Finding> =>
  JSON.parse(readFileSync(ledgerFile, 'utf8')) as Record<string, Finding>;
const updating = process.env['EXAMPLE_PARAMETERS_UPDATE'] === '1';
const only = process.env['EXAMPLE_PARAMETERS_ONLY']?.split(',').filter(Boolean);
const entry = 'project/main.ts';
/** Twice, because a number doubles without rounding: a count such as `ceil(run / spacing)` then stays what it was. */
const growth = 2;

/** The parameters module as the kernel registers it, with every length longer and each number it was given noted. */
const authoring = { growth: 1, given: new Set<number>() };
const authoringGlobal = '__exampleParametersAuthoring';
const authoringExports: Record<string, unknown> = {
  ...params,
  ...Object.fromEntries(
    Object.entries(unitFacts).map(([name, { size, dimension }]) => [
      name,
      (value: number) => {
        const result = value * size * authoring.growth ** dimension[0];
        authoring.given.add(result);
        return result;
      },
    ]),
  ),
};

beforeAll(async () => {
  await initReplicad();
  (globalThis as Values)[authoringGlobal] = authoringExports;
}, 120_000);
afterAll(() => {
  Reflect.deleteProperty(globalThis, authoringGlobal);
});

const digestOf = (files: Readonly<Record<string, string | Uint8Array<ArrayBuffer>>>): string => {
  const hash = createHash('sha256');
  for (const [path, content] of Object.entries(files).toSorted(([a], [b]) => (a < b ? -1 : 1))) {
    if (path.startsWith('project/')) {
      hash.update(`${path}\0`).update(content).update('\0');
    }
  }
  return hash.digest('hex').slice(0, 16);
};

const open = async (example: string): Promise<ModuleVm> => {
  const vm = await createProjectVm(exampleFiles(example));
  vm.registerModule(paramsModule, {
    version: '0.0.0-test',
    registryExpression: `globalThis.${authoringGlobal}`,
    code: [
      `const authoring = globalThis.${authoringGlobal};`,
      ...Object.keys(authoringExports).map((name) => `export const ${name} = authoring.${name};`),
    ].join('\n'),
  });
  return vm;
};

type Part = Readonly<{ box: readonly number[]; edges: readonly number[] }>;
/** The parts of what `main` returned, and everything it says beside their shapes: names, colours, materials. */
const partsOf = (returned: unknown): Readonly<{ parts: readonly Part[]; said: string }> => {
  const parts: Part[] = [];
  const said = JSON.stringify(returned, (_key, value: unknown) => {
    if (typeof value !== 'object' || value === null) {
      return typeof value === 'function' ? String(value) : value;
    }
    if (!('boundingBox' in value)) {
      const prototype = Object.getPrototypeOf(value) as unknown;
      return Array.isArray(value) || prototype === Object.prototype || prototype === null ? value : '<object>';
    }
    const shape = value as Pick<AnyShape, 'boundingBox'> & Partial<Pick<AnyShape, 'edges'>>;
    const { bounds } = shape.boundingBox;
    const edges = (shape.edges ?? []).map(({ length }) => length).toSorted((a, b) => a - b);
    parts.push({ box: bounds.flat(), edges });
    return '<shape>';
  });
  return { parts, said };
};

/** How far a part is from the same part twice as large, as a share of the whole. */
const missOf = (before: Part, after: Part): number => {
  const size = Math.max(...before.box.map((value) => Math.abs(value))) * growth;
  const box = before.box.map((value, index) => Math.abs(after.box[index]! - value * growth) / size);
  if (before.edges.length !== after.edges.length) {
    return 1;
  }
  const edges = before.edges.map((value, index) =>
    Math.min(
      Math.abs(after.edges[index]! / (value * growth) - 1),
      Math.abs(after.edges[index]! - value * growth) / 1e-2,
    ),
  );
  return Math.max(0, ...box, ...edges);
};

const nameOf = (pointer: string): string => `\`${pointer.slice(1).replaceAll('/', '.')}\``;
const valueAt = (values: Values, keys: readonly string[]): unknown => {
  let value: unknown = values;
  for (const key of keys) {
    value = (value as Values)[key];
  }
  return value;
};
const keysOf = (pointer: string): string[] => pointer.slice(1).split('/');
const withValues = (values: Values, changes: ReadonlyArray<readonly [pointer: string, value: unknown]>): Values => {
  const copy = structuredClone(values);
  for (const [pointer, value] of changes) {
    const keys = keysOf(pointer);
    (valueAt(copy, keys.slice(0, -1)) as Values)[keys.at(-1)!] = value;
  }
  return copy;
};
/** Whether a parameter is written once in the example, where it gets its value. */
const isNeverRead = (example: string, pointer: string): boolean => {
  const name = pointer.split('/').at(-1)!;
  const words = Object.entries(exampleFiles(example)).flatMap(([path, content]) =>
    path.startsWith('project/') && /\.[cm]?[jt]sx?$/u.test(path) && typeof content === 'string'
      ? (content.match(/[$\w]+/gu) ?? [])
      : [],
  );
  return words.filter((word) => word === name).length === 1;
};
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split('\n')[0]!;

/** The units the author gives, by parameter. */
const saidUnits = (example: string, defaults: Values): ReadonlyMap<string, string> => {
  const source = exampleFiles(example)[entry] as string;
  const document = readRunningTypeScript(source, { file: 'main.ts', defaults, schema: { type: 'object' } });
  const properties = (document?.schema as { properties?: Record<string, Values> } | undefined)?.properties ?? {};
  return new Map(
    Object.entries(properties).flatMap(([name, property]) =>
      typeof property['x-ogc-unit'] === 'string' ? [[`/${name}`, property['x-ogc-unit']] as const] : [],
    ),
  );
};
/** The power of a length in a unit of either kind. */
const lengthPowers = new Map<string | undefined, number>(
  Object.values(unitFacts).map(({ ucum, dimension }) => [ucum, dimension[0]] as const),
);

/** What may be wrong when a model does not grow as a whole: the bare numbers, and the parameters of no known unit. */
const whyText = ({ bare }: TraceUnits, open: readonly string[]): string => {
  const rows = bare
    .slice(0, 5)
    .map(({ value, pointers }) => `${value} beside ${pointers.map((pointer) => nameOf(pointer)).join(', ')}`);
  const more = bare.length - rows.length;
  const reasons = [
    ...(rows.length > 0 ? [`Numbers without a unit: ${rows.join('; ')}${more > 0 ? `; and ${more} more` : ''}.`] : []),
    ...(open.length > 0
      ? [`No unit was found for ${open.map((pointer) => nameOf(pointer)).join(', ')}: if it is a length, say so.`]
      : []),
  ];
  return reasons.length > 0 ? reasons.join(' ') : 'A number in the source is a length and does not say so.';
};

const examine = async (example: string): Promise<string[]> => {
  authoring.growth = 1;
  authoring.given.clear();
  const vm = await open(example);
  const tier = freshTier();
  try {
    const build = await buildWithTier(vm, tier, { entry });
    const trace = await traceLastBuild(vm, tier, build);
    if (!isAnswered(trace)) {
      return [`Its sliders cannot be followed: ${trace.detail ?? trace.outcome}.`];
    }
    const { parameters } = build;
    const solved = unitsOfTrace(trace, authoring.given);
    const said = saidUnits(example, parameters);
    const numbers = trace.report.parameters.filter(({ kind }) => kind === 'number');
    const unitOf = (pointer: string): string | undefined => said.get(pointer) ?? solved.units.get(pointer);
    const found: string[] = [];

    for (const { pointer } of numbers) {
      const [declared, used] = [said.get(pointer), solved.units.get(pointer)];
      if (declared && used && lengthPowers.get(declared) !== lengthPowers.get(used)) {
        found.push(`${nameOf(pointer)} is said to be in ${declared}, and the model uses it in ${used}.`);
      }
    }

    const before = partsOf(build.value);
    const never = trace.report.parameters
      .map(({ pointer }) => pointer)
      .filter((pointer) => /^\/[$\w]+$/u.test(pointer) && isNeverRead(example, pointer));
    found.push(...never.map((pointer) => `${nameOf(pointer)} is never read.`));
    const unread = trace.slots
      .filter(({ reason, pointer }) => reason === 'unused-at-base' && !never.includes(pointer))
      .map(({ pointer }) => pointer);
    if (unread.length > 0) {
      const awake = new Set<string>();
      const switches = trace.report.parameters.filter(({ kind }) => kind === 'boolean');
      for (const { pointer, base } of switches) {
        try {
          const other = await buildWithTier(vm, tier, {
            entry,
            parameters: withValues(parameters, [[pointer, !base]]),
          });
          const { slots } = await traceLastBuild(vm, tier, other);
          for (const slot of slots) {
            if (slot.reason !== 'unused-at-base') {
              awake.add(slot.pointer);
            }
          }
        } catch {
          // A switch that cannot be thrown wakes nothing.
        }
      }
      for (const pointer of unread.filter((candidate) => !awake.has(candidate))) {
        const value = Number(valueAt(parameters, keysOf(pointer)));
        const after = partsOf(
          await buildPlain(vm, entry, withValues(parameters, [[pointer, value === 0 ? 1 : value * 2]])),
        );
        if (JSON.stringify(after) === JSON.stringify(before)) {
          found.push(`${nameOf(pointer)} changes nothing.`);
        }
      }
    }

    const lengths = numbers.flatMap(({ pointer, base }) => {
      const power = lengthPowers.get(unitOf(pointer)) ?? 0;
      return power === 0 ? [] : [[pointer, Number(base) * growth ** power] as const];
    });
    if (lengths.length > 0) {
      const unknown = numbers.filter(({ pointer, reached }) => reached && !unitOf(pointer));
      const why = whyText(
        solved,
        unknown.map(({ pointer }) => pointer),
      );
      try {
        authoring.growth = growth;
        const { parts } = partsOf(await buildPlain(vm, entry, withValues(parameters, lengths)));
        const misses = before.parts.map((part, index) => (parts[index] ? missOf(part, parts[index]) : 1));
        const off = misses.filter((miss) => miss > 1e-3).length;
        if (parts.length !== before.parts.length || off > 0) {
          found.push(
            `With every length twice as long, ${off} of ${misses.length} parts are not twice as large. ${why}`,
          );
        }
      } catch (error) {
        found.push(`It cannot be built with every length twice as long (${messageOf(error)}). ${why}`);
      }
    }
    return found;
  } finally {
    tier.dispose();
    vm.dispose();
  }
};

const [part, parts] = (process.env['EXAMPLE_PARAMETERS_PART'] ?? '0/1').split('/').map(Number) as [number, number];

describe('sliders of the Replicad examples', () => {
  const names = exampleNames();
  const ledger = readLedger();

  it('should keep no findings for an example that is gone', () => {
    expect(Object.keys(ledger).filter((name) => !names.includes(name))).toEqual([]);
  });

  for (const example of names.filter((name, index) => (only ? only.includes(name) : index % parts === part))) {
    const source = digestOf(exampleFiles(example));
    it.skipIf(!only && ledger[example]?.source === source)(`should know what is wrong with ${example}`, async () => {
      const found = await examine(example);
      if (updating) {
        const rows = { ...readLedger(), [example]: { source, found } };
        const sorted = Object.fromEntries(Object.entries(rows).toSorted(([a], [b]) => (a < b ? -1 : 1)));
        writeFileSync(ledgerFile, `${JSON.stringify(sorted, undefined, 2)}\n`);
      }

      const known = readLedger()[example]?.found ?? [];
      expect(found.filter((finding) => !known.includes(finding))).toEqual([]);
    });
  }
});
