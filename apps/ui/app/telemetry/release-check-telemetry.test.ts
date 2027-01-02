// @vitest-environment node
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { liftRuleFamilies, liftRuleNames } from '@taucad/brep-lift-core/rules';
import { checkArrivedTable, liftAngleTolerance } from '@taucad/brep-lift-core/check';
import { readParametricArtifact } from '@taucad/brep-table-core';
import type { TracedArtifact } from '@taucad/brep-table-core';
import type { Analytics } from '#hooks/use-analytics.js';
import { allowanceLimit, allowanceWindow } from '#utils/release-check-rules.js';
import {
  angleTolerance,
  countedRulesOf,
  recordReleaseCheck,
  releaseCheckEventName,
  releaseCheckProperties,
} from '#telemetry/release-check-telemetry.js';

const core = '../../../../packages/core/brep-lift/src/fixtures/check/';
const examples = '../../../../packages/viewer/src/graphics/three/materials/brep-table-fixtures/';

const programOf = (path: string): TracedArtifact => {
  const bytes = gunzipSync(readFileSync(new URL(`${path}.tpa0.gz`, import.meta.url)));
  const read = readParametricArtifact(new Uint8Array(bytes));
  if (!read.ok || read.value.capability !== 'traced') {
    throw new Error('The fixture is a traced artifact.');
  }
  return read.value;
};

const paths = [
  `${core}l-bracket`,
  `${core}posed-bracket`,
  `${core}posed-cylinder`,
  `${examples}drinking-glass`,
  `${examples}hollow-box`,
  `${examples}ibeam`,
];

const agrees = { outcome: 'agrees', maxError: 2e-7 } as const;
const source = 'drag';

describe('release check count', () => {
  // One clock for every test: a new one would start again, before the allowances that earlier tests drew on.
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['performance'] });
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    // Past the allowances the test before drew on.
    vi.advanceTimersByTime(allowanceWindow);
  });

  it('should send eight closed fields and nothing of the model', () => {
    const capture = vi.fn<Analytics['capture']>();
    const glass = programOf(`${examples}drinking-glass`);
    // A guard that quotes the script, as its producer may name one.
    const quoting = { reg: 0, margin: 0, slots: [], source: 'script', name: 'p.wallThickness <= 0 is false' } as const;
    const program = {
      ...glass,
      guards: [...glass.guards, quoting],
      producer: { ...glass.producer, kernelVersion: '1.12.0', lift: 'brep-lift/1' },
    };
    recordReleaseCheck(
      { capture },
      { source, check: { outcome: 'differs', maxError: 0.02 }, program, slowestStep: 40, slowestWarmStep: 9 },
    );
    /* eslint-disable @typescript-eslint/naming-convention -- the expected properties are analytics wire names. */
    expect(capture.mock.calls).toEqual([
      [
        releaseCheckEventName,
        {
          outcome: 'differs',
          source: 'drag',
          rules: ['profile', 'revolve', 'shell', 'fillet-revolved', 'finder', 'faces.inPlane', 'edges.inPlane'],
          difference: 'to-0.1',
          slowest_step_ms: 'over-33',
          slowest_step_after_30_ms: 'to-16',
          kernel_version: '1.12.0',
          lift_version: 'brep-lift/1',
        },
      ],
    ]);
    /* eslint-enable @typescript-eslint/naming-convention -- restore application naming rules. */
    const sent = JSON.stringify(capture.mock.calls);
    for (const { pointer } of program.slots) {
      expect(sent).not.toContain(pointer.slice(1));
    }
  });

  it('should name every rule whose guard a real program holds, from the lift’s own list', () => {
    const known = new Set<string>([...Object.keys(liftRuleFamilies), ...liftRuleNames]);
    for (const path of paths) {
      const { guards } = programOf(path);
      expect(countedRulesOf(guards).filter((rule) => !known.has(rule))).toEqual([]);
      // The table's own faces, edges and vertices have guards too, whatever rule made them.
      const unnamed = guards.filter(
        (guard) =>
          (guard.source === 'rule' || guard.source === 'topology') &&
          !/^(?:part \d+ |a side that keeps its direction: |folded products )/.test(guard.name!) &&
          countedRulesOf([guard]).length === 0,
      );
      expect(unnamed.map(({ name }) => name)).toEqual([]);
    }
    // Each family but the sphere's and the booleans' is in one of them, and those two are named as the lift writes them.
    expect([...new Set(paths.flatMap((path) => countedRulesOf(programOf(path).guards)))]).toEqual(
      expect.arrayContaining(['profile', 'extrude', 'revolve', 'shell', 'fillet-revolved', 'finder']),
    );
    const rulesNamed = (name: string) => countedRulesOf([{ reg: 0, margin: 0, slots: [], source: 'topology', name }]);
    expect(rulesNamed('sphere: radius > 0')).toEqual(['sphere']);
    expect(rulesNamed('a 2D boolean 3: faces stay apart')).toEqual(['boolean']);
    expect(rulesNamed('_3DShape.cut 4: an end stays buried')).toEqual(['boolean']);
  });

  it('should take no name from a guard of the script, whatever it says', () => {
    const guard = { reg: 0, margin: 0, slots: [] };
    expect(countedRulesOf([{ ...guard, source: 'script', name: 'shell: p.secret > 0 is true' }])).toEqual([]);
    expect(
      countedRulesOf([
        { ...guard, source: 'rule', name: 'secret' },
        { ...guard, source: 'rule' },
      ]),
    ).toEqual([]);
  });

  it('should send a version only where it looks like one', () => {
    const versionsOf = (kernelVersion: string, lift?: string) => {
      const sent = releaseCheckProperties({
        source,
        program: {
          guards: [],
          producer: { kernel: 'replicad', kernelVersion, ...(lift === undefined ? {} : { lift }) },
        },
      });
      return [sent.kernel_version, sent.lift_version];
    };
    expect(versionsOf('1.12.0-beta.4', 'brep-lift/1')).toEqual(['1.12.0-beta.4', 'brep-lift/1']);
    expect(versionsOf('/home/ada/kernel', 'bracket')).toEqual(['other', 'other']);
    expect(versionsOf('1.2.3-ada@example.com')).toEqual(['other', 'none']);
  });

  it('should say what was not compared and what was not drawn', () => {
    /* eslint-disable @typescript-eslint/naming-convention -- the expected properties are analytics wire names. */
    const none = {
      source: 'typed',
      rules: [],
      difference: 'none',
      slowest_step_ms: 'none',
      slowest_step_after_30_ms: 'none',
      kernel_version: 'none',
      lift_version: 'none',
    };
    /* eslint-enable @typescript-eslint/naming-convention -- restore application naming rules. */
    expect(releaseCheckProperties({ source: 'typed' })).toEqual({ outcome: 'unchecked', ...none });
    expect(releaseCheckProperties({ source: 'typed', check: { outcome: 'no-claim', maxError: 0 } })).toEqual({
      outcome: 'no-claim',
      ...none,
    });
  });

  it('should name faces that do not pair off, and never give them a size', () => {
    const differenceOf = (maxError: number, hasOtherFaces?: boolean) =>
      releaseCheckProperties({
        source,
        check: { outcome: 'differs', maxError },
        ...(hasOtherFaces === undefined ? {} : { hasOtherFaces }),
      }).difference;
    // The program of a bracket against a table of another solid, as where a hole appears that it does not know.
    const bracket = programOf(`${core}l-bracket`);
    const { table } = programOf(`${examples}hollow-box`);
    const check = checkArrivedTable(bracket, { '/w': 45 }, table);
    expect(check).toMatchObject({ outcome: 'differs', maxError: 0 });
    expect(releaseCheckProperties({ source, check }).difference).toBe('faces');
    // The faces that do pair off may be a little off themselves, or much.
    expect([differenceOf(5e-5, true), differenceOf(3, true)]).toEqual(['faces', 'faces']);
    // An angle over its line has a size, if a small one.
    expect(angleTolerance).toBe(liftAngleTolerance);
    expect([differenceOf(5e-6), differenceOf(5e-4, false)]).toEqual(['to-0.0001', 'to-0.001']);
    expect(differenceOf(Number.POSITIVE_INFINITY)).toBe('over-1');
    expect(releaseCheckProperties({ source, check: agrees, hasOtherFaces: true }).difference).toBe('to-0.0001');
  });

  it('should limit the events of a page that loops, and hold back no difference for the others', () => {
    const capture = vi.fn<Analytics['capture']>();
    for (let index = 0; index < 100; index++) {
      recordReleaseCheck({ capture }, { source, check: agrees });
    }
    expect(capture).toHaveBeenCalledTimes(allowanceLimit);
    recordReleaseCheck({ capture }, { source, check: { outcome: 'differs', maxError: 1 } });
    expect(capture).toHaveBeenCalledTimes(allowanceLimit + 1);
    expect(capture.mock.lastCall?.[1]).toMatchObject({ outcome: 'differs' });
    vi.advanceTimersByTime(allowanceWindow);
    recordReleaseCheck({ capture }, { source, check: agrees });
    expect(capture).toHaveBeenCalledTimes(allowanceLimit + 2);
  });

  it('should never let a failing capture break an edit', () => {
    const capture = (): never => {
      throw new Error('analytics down');
    };
    expect(() => {
      recordReleaseCheck({ capture }, { source, check: agrees });
    }).not.toThrow();
  });
});
