// @vitest-environment node
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { liftRuleFamilies, liftRuleNames } from '@taucad/brep-lift-core/rules';
import { readParametricArtifact } from '@taucad/brep-table-core';
import type { TracedArtifact } from '@taucad/brep-table-core';
import { allowanceLimit, allowanceWindow } from '#utils/release-check-rules.js';
import {
  connectReleaseCheckTelemetry,
  countedRulesOf,
  disconnectReleaseCheckTelemetry,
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

describe('release check count', () => {
  // One clock for every test: a new one would start again, before the allowances that earlier tests drew on.
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['performance'] });
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    disconnectReleaseCheckTelemetry();
    // Past the allowances the test before drew on.
    vi.advanceTimersByTime(allowanceWindow);
  });

  it('should capture nothing until analytics connect a capture, nor after they let go of it', () => {
    const capture = vi.fn(() => true);
    recordReleaseCheck({ check: agrees });
    connectReleaseCheckTelemetry(capture);
    disconnectReleaseCheckTelemetry();
    recordReleaseCheck({ check: agrees });
    expect(capture).not.toHaveBeenCalled();
  });

  it('should send six closed fields and nothing of the model', () => {
    const capture = vi.fn((_event: string, _properties: Readonly<Record<string, unknown>>) => true);
    connectReleaseCheckTelemetry(capture);
    const glass = programOf(`${examples}drinking-glass`);
    const program = { ...glass, producer: { ...glass.producer, kernelVersion: '1.12.0', lift: 'brep-lift/0' } };
    recordReleaseCheck({ check: { outcome: 'differs', maxError: 0.02 }, program, slowestStep: 9 });
    /* eslint-disable @typescript-eslint/naming-convention -- the expected properties are analytics wire names. */
    expect(capture.mock.calls).toEqual([
      [
        releaseCheckEventName,
        {
          outcome: 'differs',
          rules: ['profile', 'revolve', 'shell', 'fillet-revolved', 'finder', 'faces.inPlane', 'edges.inPlane'],
          difference: 'to-0.1',
          slowest_step_ms: 'to-16',
          kernel_version: '1.12.0',
          lift_version: 'brep-lift/0',
        },
      ],
    ]);
    /* eslint-enable @typescript-eslint/naming-convention -- restore application naming rules. */
    // The program's guards do quote the script, so the promise is not an empty one.
    const sent = JSON.stringify(capture.mock.calls);
    expect(program.guards.some(({ name }) => name?.includes('wallThickness'))).toBe(true);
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
      rules: [],
      difference: 'none',
      slowest_step_ms: 'none',
      kernel_version: 'none',
      lift_version: 'none',
    };
    /* eslint-enable @typescript-eslint/naming-convention -- restore application naming rules. */
    expect(releaseCheckProperties({})).toEqual({ outcome: 'unchecked', ...none });
    expect(releaseCheckProperties({ check: { outcome: 'no-claim', maxError: 0 } })).toEqual({
      outcome: 'no-claim',
      ...none,
    });
    expect(releaseCheckProperties({ check: { outcome: 'differs', maxError: Number.POSITIVE_INFINITY } })).toMatchObject(
      {
        difference: 'over-1',
      },
    );
  });

  it('should limit the events of a page that loops, and hold back no difference for the others', () => {
    const capture = vi.fn((_event: string, _properties: Readonly<Record<string, unknown>>) => true);
    connectReleaseCheckTelemetry(capture);
    for (let index = 0; index < 100; index++) {
      recordReleaseCheck({ check: agrees });
    }
    expect(capture).toHaveBeenCalledTimes(allowanceLimit);
    recordReleaseCheck({ check: { outcome: 'differs', maxError: 1 } });
    expect(capture).toHaveBeenCalledTimes(allowanceLimit + 1);
    expect(capture.mock.lastCall?.[1]).toMatchObject({ outcome: 'differs' });
    vi.advanceTimersByTime(allowanceWindow);
    recordReleaseCheck({ check: agrees });
    expect(capture).toHaveBeenCalledTimes(allowanceLimit + 2);
  });

  it('should never let a failing capture break an edit', () => {
    connectReleaseCheckTelemetry(() => {
      throw new Error('analytics down');
    });
    expect(() => {
      recordReleaseCheck({ check: agrees });
    }).not.toThrow();
  });
});
