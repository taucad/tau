/**
 * A program-lane drag with no kernel: `planPreview`, `applyOutputs` and the host check on three example
 * models and on artifacts of the real runtime, against the kernel's fresh tables.
 *
 * `TAU_LIFT_BUILDS=<dir>` also runs the first test over every `<model>.json` manifest of builds there: the lane's
 * evidence uses 100 builds a model.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

import { applyOutputs, faceKind } from '@taucad/brep-table-core';
import type { FaceTable, TracedArtifact } from '@taucad/brep-table-core';
import { createScalarEvaluator, planPreview } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { changedBy, corrupted, faceOfKind, loadChecked, loadLifted, readBuilds, tableOf } from '#check.test-support.js';
import type { CheckedModel } from '#check.test-support.js';
import { liftWordTolerance } from '#check.js';
import { addDemotions, applyDemotions, checkArrivedTable } from '#surface-check.js';
import type { DemotionMask } from '#surface-check.js';

const examples = ['hollow-box', 'ibeam', 'drinking-glass'] as const;
const lifted = new Map<string, CheckedModel>(examples.map((model) => [model, loadLifted(model)]));

/** The artifact with a table of its own: a test that writes takes one, so no test starts from another's words. */
const withOwnTable = (artifact: TracedArtifact): TracedArtifact => ({
  ...artifact,
  table: tableOf(artifact.table.bytes),
});

/** The largest difference of any output's word or component between two tables of one structure. */
const largestError = ({ outputs }: TracedArtifact, a: FaceTable, b: FaceTable): number => {
  let worst = 0;
  for (const output of outputs) {
    const [part, section, word] =
      output.instance === undefined
        ? ([output.part, output.section, output.word] as const)
        : ([-1, 'instances', output.instance * 16 + 4 + output.component] as const);
    const error = Math.abs(a.floats(part, section)[word]! - b.floats(part, section)[word]!);
    worst = Math.max(worst, output.angle ? Math.min(error, Math.abs(2 * Math.PI - error)) : error);
  }
  return worst;
};

/** Drags through every build in turn on one table: the words left by a step are the next one's start. */
const dragThrough = ({ artifact: shared, builds }: CheckedModel): { points: number; worst: number } => {
  const artifact = withOwnTable(shared);
  let points = 0;
  let worst = 0;
  for (const { values, table } of builds) {
    const plan = planPreview(artifact, changedBy(values));
    if (plan.lane !== 'program') {
      continue;
    }
    const mirror = Uint32Array.from(artifact.table.surfaceBlock);
    const { ranges } = applyOutputs({ table: artifact.table, outputs: artifact.outputs, values: plan });
    for (const { start, words } of ranges) {
      mirror.set(words, start);
    }
    expect(mirror).toEqual(artifact.table.surfaceBlock);
    worst = Math.max(worst, largestError(artifact, artifact.table, table));
    points += 1;
    // Strict reading recomputes every box and refuses one that does not contain it (V8), and every other rule with it.
    tableOf(artifact.table.bytes);
    const check = checkArrivedTable(artifact, changedBy(values), table);
    expect(check, JSON.stringify(values)).toMatchObject({ outcome: 'agrees', demoted: [] });
  }
  return { points, worst };
};

describe('a drag on the program lane', () => {
  const hasNaN = (table: FaceTable): boolean => table.floats(0, 'faces').some((value) => Number.isNaN(value));

  it('starts from sample tables that hold every count and index of the base', () => {
    const { artifact, builds } = lifted.get('hollow-box')!;
    for (const { table } of builds) {
      // Header words: kind, record, first loop, loop count, flags.
      for (const [word, value] of artifact.table.words(0, 'faces').entries()) {
        if (word % 16 < 5) {
          expect(table.words(0, 'faces')[word]).toBe(value);
        }
      }
      expect(hasNaN(table)).toBe(hasNaN(artifact.table));
    }
  });

  it.each(examples)("%s: equals the kernel's fresh table within 1e-4 mm, with boxes that contain (V8)", (model) => {
    const { points, worst } = dragThrough(lifted.get(model)!);
    expect(points).toBeGreaterThanOrEqual(60);
    expect(worst).toBeLessThan(liftWordTolerance);
  });

  const directory = process.env['TAU_LIFT_BUILDS'];
  it.runIf(directory !== undefined && existsSync(directory))('stored builds outside this repository', () => {
    const models = readdirSync(directory!).filter((name) => name.endsWith('.json'));
    for (const name of models) {
      const model = name.replace('.json', '');
      const builds = JSON.parse(readFileSync(join(directory!, name), 'utf8')) as Parameters<typeof readBuilds>[2];
      const result = dragThrough(readBuilds(pathToFileURL(`${directory!}/`), model, builds));
      // oxlint-disable-next-line no-console -- the lane's evidence.
      console.log(model, result);
      // Its raw words may differ by millimetres where the kernel moved a frame: the check inside the drag is what holds.
      expect(result.points, model).toBeGreaterThan(0);
    }
  });
});

describe('the check of an arriving table', () => {
  it('accepts a cap plane whose origin the kernel moved inside the plane (an L-bracket)', () => {
    const { artifact, builds } = loadChecked('l-bracket');
    let moved = 0;
    for (const { values, table } of builds) {
      const plan = planPreview(artifact, changedBy(values));
      if (plan.lane !== 'program') {
        throw new Error('the bracket is inside its guards');
      }
      const drawn = withOwnTable(artifact);
      applyOutputs({ table: drawn.table, outputs: drawn.outputs, values: plan });
      moved = Math.max(moved, largestError(drawn, drawn.table, table));
      expect(checkArrivedTable(artifact, changedBy(values), table)).toMatchObject({ outcome: 'agrees', demoted: [] });
    }
    // Raw words differ by millimetres: this is the difference that used to demote the width.
    expect(moved).toBeGreaterThan(1);
  });

  it('accepts a posed part, whose pose the kernel bakes into its records', () => {
    for (const name of ['posed-cylinder', 'posed-bracket'] as const) {
      const { artifact, builds } = loadChecked(name);
      for (const { values, table } of builds) {
        const check = checkArrivedTable(artifact, changedBy(values), table);
        expect(check, `${name} ${JSON.stringify(values)}`).toMatchObject({ outcome: 'agrees', demoted: [] });
      }
    }
  });

  it('catches a wrong program and names only the parameter behind it', () => {
    const { artifact, builds } = lifted.get('hollow-box')!;
    const both = builds.find(({ values }) => 'width' in values && 'height' in values)!;
    const height = artifact.slots.findIndex((slot) => slot.name === 'height');
    const evaluator = createScalarEvaluator({
      program: artifact.program,
      slots: artifact.slots.map(({ base }) => base),
    });
    // Every origin that only the height moves, off by a thousandth of what the height moved by.
    const wrong = corrupted(
      artifact,
      ({ reg, section }) =>
        section === 'surfaces' &&
        artifact.slots.every((_, slot) => evaluator.dependsOn(reg, slot) === (slot === height)),
      { slot: height, error: 1e-3 },
    );
    const check = checkArrivedTable(wrong, changedBy(both.values), both.table);
    expect(check.outcome).toBe('differs');
    expect(check.demoted).toEqual(['/height']);
    expect(check.structure).toBe(artifact.structure);
  });

  it('blames no other parameter for what a masked one may explain', () => {
    const { artifact, builds } = lifted.get('hollow-box')!;
    const both = builds.find(({ values }) => 'width' in values && 'height' in values)!;
    const [width, height] = ['width', 'height'].map((name) => artifact.slots.findIndex((slot) => slot.name === name));
    const { dependsOn } = createScalarEvaluator({
      program: artifact.program,
      slots: artifact.slots.map(({ base }) => base),
    });
    const mask: DemotionMask = { [artifact.structure]: ['/height'] };
    const checked = (wrong: TracedArtifact) =>
      checkArrivedTable(applyDemotions(wrong, mask), changedBy(both.values), both.table);
    // Every trim the height reaches is wrong, those the width reaches too among them.
    const tall = corrupted(artifact, ({ reg, section }) => section === 'curves' && dependsOn(reg, height!), {
      slot: height!,
      error: 1e-2,
    });
    expect(checkArrivedTable(tall, changedBy(both.values), both.table).demoted).toContain('/width');
    expect(checked(tall)).toMatchObject({ outcome: 'no-claim', demoted: [] });
    // A word only the width reaches is the width's.
    const wide = corrupted(
      artifact,
      ({ reg, section }) => section === 'curves' && dependsOn(reg, width!) && !dependsOn(reg, height!),
      { slot: width!, error: 1e-2 },
    );
    const { outcome, demoted } = checked(wide);
    expect(outcome).toBe('differs');
    expect(demoted).toContain('/width');
    expect(demoted).not.toContain('/height');
  });

  it('catches a wrong trim on a plane whose frame moved', () => {
    const { artifact, builds } = loadChecked('l-bracket');
    const { values, table } = builds[0]!;
    const wrong = corrupted(artifact, ({ section }) => section === 'curves', { slot: 0, error: 1e-3 });
    expect(wrong.slots[0]!.pointer).toBe('/d');
    expect(checkArrivedTable(wrong, { ...changedBy(values), '/d': 20 }, table).outcome).toBe('agrees');
    const width = artifact.slots.findIndex((slot) => slot.pointer === '/w');
    const wrongWidth = corrupted(artifact, ({ section }) => section === 'curves', { slot: width, error: 1e-3 });
    expect(checkArrivedTable(wrongWidth, changedBy(values), table)).toMatchObject({
      outcome: 'differs',
      demoted: ['/w'],
    });
  });

  it('catches a wrong pose', () => {
    const { artifact, builds } = loadChecked('posed-cylinder');
    const { values, table } = builds.find((build) => !('r' in build.values))!;
    const frozen = corrupted(artifact, (output) => output.instance !== undefined);
    expect(checkArrivedTable(frozen, changedBy(values), table)).toMatchObject({ outcome: 'differs', demoted: ['/s'] });
    const slot = artifact.slots.findIndex(({ pointer }) => pointer === '/s');
    const off = corrupted(artifact, ({ component }) => component === 9, { slot, error: 1e-3 });
    expect(checkArrivedTable(off, changedBy(values), table)).toMatchObject({ outcome: 'differs', demoted: ['/s'] });
  });

  it('catches a radius that did not follow, posed or not', () => {
    const { artifact, builds } = loadChecked('posed-cylinder');
    const { record } = faceOfKind(artifact.table, faceKind.cylinder);
    const frozen = corrupted(artifact, ({ section, word }) => section === 'surfaces' && word === record + 12);
    for (const { values, table } of builds.filter((build) => 'r' in build.values)) {
      const check = checkArrivedTable(frozen, changedBy(values), table);
      expect(check.outcome, JSON.stringify(values)).toBe('differs');
      expect(check.demoted).toContain('/r');
    }
  });

  it('catches a word the program left out and still promised', () => {
    const { artifact, builds } = loadChecked('posed-cylinder');
    const { record } = faceOfKind(artifact.table, faceKind.cylinder);
    const outputs = artifact.outputs.filter(({ section, word }) => section !== 'surfaces' || word !== record + 12);
    const { values, table } = builds.find((build) => !('s' in build.values))!;
    expect(checkArrivedTable({ ...artifact, outputs }, changedBy(values), table)).toMatchObject({
      outcome: 'differs',
      demoted: ['/r'],
    });
  });

  it('gives the same answer after a drag wrote the previous table', () => {
    const { artifact, builds } = lifted.get('ibeam')!;
    const [first, last] = [builds[0]!, builds.at(-1)!];
    const own = withOwnTable(artifact);
    const before = checkArrivedTable(own, changedBy(last.values), last.table);
    const plan = planPreview(own, changedBy(first.values));
    if (plan.lane !== 'program') {
      throw new Error('inside its guards');
    }
    applyOutputs({ table: own.table, outputs: own.outputs, values: plan });
    expect(checkArrivedTable(own, changedBy(last.values), last.table)).toEqual(before);
  });

  it('claims nothing outside the guards, with nothing changed, or for a structural parameter', () => {
    const { artifact, builds } = lifted.get('drinking-glass')!;
    const { table } = builds[0]!;
    for (const changed of [{}, { '/wallThickness': 500 }, { '/filletRim': false }]) {
      expect(checkArrivedTable(artifact, changed, table)).toMatchObject({ outcome: 'no-claim', demoted: [] });
    }
  });

  it('demotes what moved when the structure changed under an exact parameter, and nothing under a first-order one', () => {
    const { artifact } = lifted.get('hollow-box')!;
    const other = lifted.get('ibeam')!.artifact.table;
    const changed = { '/width': 101 };
    const { base } = artifact.slots.find(({ pointer }) => pointer === '/width')!;
    // A value given at its base did not move.
    expect(checkArrivedTable(artifact, { '/width': base }, other).outcome).toBe('no-claim');
    expect(checkArrivedTable(artifact, { ...changed, '/height': 50 }, other).demoted).toEqual(['/width']);
    expect(checkArrivedTable(artifact, changed, other)).toMatchObject({ outcome: 'differs', demoted: ['/width'] });
    const mask = addDemotions({}, { structure: artifact.structure, demoted: ['/width'] });
    const masked = applyDemotions(artifact, mask);
    expect(checkArrivedTable(masked, changed, other).outcome).toBe('no-claim');
    // A masked parameter given at its base takes no promise back.
    expect(checkArrivedTable(masked, { '/width': base, '/height': 51 }, other).demoted).toEqual(['/height']);
  });
});

describe('the demotion mask', () => {
  const { artifact } = lifted.get('hollow-box')!;
  const failed = { structure: artifact.structure, demoted: ['/width'] };

  it('takes a parameter off the program lane for the life of its structure', () => {
    const mask = addDemotions({}, failed);
    const planned = applyDemotions(artifact, mask);
    expect(planned.slots.find((slot) => slot.pointer === '/width')).toMatchObject({
      level: 'first-order',
      reason: 'check-failed',
    });
    expect(planPreview(planned, { '/width': 101 }).lane).toBe('anchors');
    expect(planPreview(planned, { '/height': 51 }).lane).toBe('program');
    expect(planPreview(artifact, { '/width': 101 }).lane).toBe('program');
    expect(applyDemotions({ ...artifact, structure: 'sha256:other' }, mask).slots).toBe(artifact.slots);
  });

  it('answers one object for one artifact and mask, and the artifact itself when nothing is masked', () => {
    const mask: DemotionMask = addDemotions({}, failed);
    expect(applyDemotions(artifact, mask)).toBe(applyDemotions(artifact, mask));
    expect(applyDemotions(artifact, mask).table).toBe(artifact.table);
    expect(applyDemotions(artifact, {})).toBe(artifact);
    expect(addDemotions(mask, failed)).toBe(mask);
    const more = addDemotions(mask, { ...failed, demoted: ['/height', '/width'] });
    expect(more).toEqual({ [artifact.structure]: ['/width', '/height'] });
    const first = applyDemotions(artifact, mask);
    expect(applyDemotions(artifact, more)).not.toBe(first);
    expect(applyDemotions(artifact, mask)).toBe(first);
  });
});

const p95 = (times: readonly number[]): number =>
  times.toSorted((a, b) => a - b)[Math.floor(times.length * 0.95)] ?? Number.NaN;

describe('cost', () => {
  it('allocates and answers for what a step changed, not for the table', () => {
    const { artifact: shared, builds } = lifted.get('ibeam')!;
    const artifact = withOwnTable(shared);
    const plan = planPreview(artifact, changedBy(builds[0]!.values));
    if (plan.lane !== 'program') {
      throw new Error('inside its guards');
    }
    applyOutputs({ table: artifact.table, outputs: artifact.outputs, values: plan });
    expect(applyOutputs({ table: artifact.table, outputs: artifact.outputs, values: plan })).toEqual({
      ranges: [],
      faces: [],
      instances: [],
    });
  });

  it.runIf(process.env['TAU_LIFT_TIMES'] === '1')('times a step and a check (evidence)', () => {
    for (const [model, { artifact: shared, builds }] of lifted) {
      const artifact = withOwnTable(shared);
      const evaluate: number[] = [];
      const apply: number[] = [];
      const step: number[] = [];
      const check: number[] = [];
      for (let round = 0; round < 20; round++) {
        for (const { values, table } of builds) {
          const changed = changedBy(values);
          const start = performance.now();
          const plan = planPreview(artifact, changed);
          const planned = performance.now();
          if (plan.lane !== 'program') {
            continue;
          }
          applyOutputs({ table: artifact.table, outputs: artifact.outputs, values: plan });
          const applied = performance.now();
          checkArrivedTable(artifact, changed, table);
          check.push(performance.now() - applied);
          evaluate.push(planned - start);
          apply.push(applied - planned);
          step.push(applied - start);
        }
      }
      // oxlint-disable-next-line no-console -- the lane's evidence.
      console.log(model, {
        evaluate: p95(evaluate),
        apply: p95(apply),
        step: p95(step),
        check: p95(check),
        samples: step.length,
      });
    }
  });
});
