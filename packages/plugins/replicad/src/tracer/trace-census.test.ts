// @vitest-environment node
/* oxlint-disable eslint/no-await-in-loop -- examples build one at a time: each trace replays its own build's tier. */
/**
 * Trace parity and the level census on Tau's Replicad examples (charter A11, A12; D33's reversal lines).
 *
 * A12 runs in CI on S5's ladder examples whose eight parameters change the operation structure: none may be traced
 * above `structural`. The corpus census (every example: answered share, parity of the delivered geometry, replay
 * time against the build, levels by reason) is long and runs with `W31_CENSUS=1`; `W31_CENSUS_OUT` names a JSON file
 * for its rows, and `W31_ONLY` narrows it to a comma-separated list.
 */
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Shape3D } from 'replicad';
import { extractFaceTableV1Bytes } from 'replicad/shape-functions';
import {
  buildWithTier,
  createProjectVm,
  exampleFiles,
  exampleNames,
  freshTier,
  initReplicad,
  traceLastBuild,
} from '#tracer/trace.test-utils.js';

vi.setConfig({ testTimeout: 600_000 });

beforeAll(async () => {
  await initReplicad();
}, 120_000);

/** S5's eight parameters that change the operation structure when moved alone (S5 report, "Parameter structure"). */
const structureChanging: Readonly<Record<string, readonly string[]>> = {
  'bench-vise': ['/jawWidth'],
  'gridfinity-box': ['/xSize', '/ySize'],
  'helical-gear': ['/toothCount'],
  lego: ['/length', '/width'],
  'wavy-vase': ['/holeMode', '/topFillet'],
};

describe('A12: level census', () => {
  it("keeps S5's eight structure-changing parameters structural", async () => {
    const levels: Record<string, string> = {};
    for (const [example, pointers] of Object.entries(structureChanging)) {
      const vm = await createProjectVm(exampleFiles(example));
      const tier = freshTier();
      const build = await buildWithTier(vm, tier, { entry: 'project/main.ts' });
      const trace = await traceLastBuild(vm, tier, build);
      for (const pointer of pointers) {
        const slot = trace.slots.find((entry) => entry.pointer === pointer);
        levels[`${example}${pointer}`] = `${slot?.level ?? 'missing'} ${slot?.reason ?? ''}`.trim();
      }
      tier.dispose();
      vm.dispose();
    }
    expect(Object.values(levels).every((level) => level.startsWith('structural '))).toBe(true);
  });
});

const digest = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

/** Mesh, edge mesh and face-table bytes of every delivered 3D shape: what a build's views read. */
const fingerprint = (shapes: readonly unknown[]): { mesh: string; table: string } => {
  const meshes: unknown[] = [];
  const tables: string[] = [];
  for (const shape of shapes) {
    const solid = shape as Partial<Shape3D>;
    if (typeof solid.mesh !== 'function' || typeof solid.meshEdges !== 'function') {
      continue;
    }
    const mesh = solid.mesh({ tolerance: 0.1, angularTolerance: 0.5 });
    const edges = solid.meshEdges({ tolerance: 0.1, angularTolerance: 0.5 });
    meshes.push([[...mesh.vertices], [...mesh.triangles], mesh.faceGroups, [...edges.lines], edges.edgeGroups]);
    try {
      const bytes = extractFaceTableV1Bytes(shape as Shape3D, {
        tolerance: 0.1,
        angularTolerance: 0.5,
      });
      tables.push(createHash('sha256').update(new Uint8Array(bytes)).digest('hex').slice(0, 16));
    } catch (error) {
      tables.push(`error:${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { mesh: digest(meshes), table: digest(tables) };
};

const deliveredOf = (value: unknown): unknown[] => {
  const unwrap = (entry: unknown): unknown =>
    entry !== null && typeof entry === 'object' && 'shape' in entry ? (entry as { shape: unknown }).shape : entry;
  if (Array.isArray(value)) {
    return value.map((entry) => unwrap(entry));
  }
  if (value !== null && typeof value === 'object' && 'shapes' in value && Array.isArray(value.shapes)) {
    return (value.shapes as unknown[]).map((entry) => unwrap(entry));
  }
  return value === undefined ? [] : [unwrap(value)];
};

const census = process.env['W31_CENSUS'] === '1';

describe.runIf(census)('A11 and D33: corpus census', () => {
  it('replays every example against its tier and reports the answered share and the replay time', async () => {
    const only = process.env['W31_ONLY']?.split(',').filter(Boolean);
    const rows: Array<Record<string, unknown>> = [];
    for (const example of exampleNames()) {
      if (only && !only.includes(example)) {
        continue;
      }
      const row: Record<string, unknown> = { example };
      rows.push(row);
      try {
        const vm = await createProjectVm(exampleFiles(example));
        const tier = freshTier();
        const build = await buildWithTier(vm, tier, {
          entry: 'project/main.ts',
        });
        row['buildTime'] = build.time;
        row['buildOps'] = tier.stats().calls;
        const buildPrint = fingerprint(deliveredOf(build.value));
        const trace = await traceLastBuild(vm, tier, build);
        row['outcome'] = trace.outcome;
        row['detail'] = trace.detail;
        row['replayTime'] = trace.replayTime;
        row['bundleTime'] = trace.bundleTime;
        row['replay'] = trace.replay;
        row['sites'] = trace.transform.sites.length;
        row['gaps'] = trace.transform.gaps;
        row['slots'] = trace.slots.map(({ pointer, level, reason, detail }) => ({
          pointer,
          level,
          reason,
          detail,
        }));
        row['structural'] = trace.structural;
        row['escapes'] = trace.escapes;
        row['pose'] = trace.pose
          ? {
              instructions: trace.pose.program.ops.length,
              outputs: trace.pose.outputs.length,
            }
          : undefined;
        if (trace.outcome === 'answered') {
          const replayPrint = fingerprint(trace.delivered ?? []);
          row['meshParity'] = replayPrint.mesh === buildPrint.mesh;
          row['tableParity'] = replayPrint.table === buildPrint.table;
        }
        tier.dispose();
        vm.dispose();
      } catch (error) {
        row['harnessError'] = error instanceof Error ? error.message.slice(0, 300) : String(error);
      }
      // oxlint-disable-next-line no-console -- census progress on a long run.
      console.log(
        JSON.stringify({
          example,
          outcome: row['outcome'],
          error: row['harnessError'],
        }),
      );
    }
    const out = process.env['W31_CENSUS_OUT'];
    if (out) {
      writeFileSync(out, JSON.stringify(rows, undefined, 1));
    }
    const answered = rows.filter((row) => row['outcome'] === 'answered');
    expect(answered.every((row) => row['meshParity'] === true && row['tableParity'] === true)).toBe(true);
  });
});
