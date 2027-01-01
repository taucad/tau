// @vitest-environment node
/** The formula kernel and the bundled libraries, through the runtime as a host uses them. */
import { asKnownArtifact } from '@taucad/runtime';
import { defineRuntime } from '@taucad/runtime/worker';
import { createTestRuntimeClient, getSignedVolumeFromGlb } from '@taucad/runtime-testing';
import { afterEach, describe, expect, it } from 'vitest';

import { openrscad } from '#openrscad.plugin.js';

const runtime = defineRuntime({ plugins: [openrscad()] });
const clients = new Set<{ shutdown(): Promise<unknown> }>();

afterEach(async () => {
  await Promise.all([...clients].map(async (client) => client.shutdown()));
  clients.clear();
});

const open = async (
  path: string,
  files: Readonly<Record<string, string>>,
  parameters: Readonly<Record<string, unknown>> = {},
) => {
  const client = createTestRuntimeClient({ runtime, files });
  clients.add(client);
  const document = client.open({ source: { path }, parameters, watch: false });
  const evaluated = await document.evaluation();
  const outcome = await document.view('model').rendering();
  if (evaluated.superseded || outcome.superseded) {
    throw new Error('Nothing else was asked for, so nothing can be superseded.');
  }
  const { rendering } = outcome;
  const artifact = rendering.success ? asKnownArtifact(rendering.artifact) : undefined;
  return {
    messages: evaluated.evaluation.issues.map(({ message }) => message),
    lines: evaluated.evaluation.issues.map(({ location }) => location?.startLineNumber),
    /** In cubic millimetres; positive only for a surface that faces outwards. */
    volume:
      artifact?.mimeType === 'model/gltf-binary' ? (await getSignedVolumeFromGlb(artifact.content)) * 1e9 : undefined,
  };
};

const ball = `
include <size.scad>
bounds = [[-30, -30, -30], [30, 30, 30]];
step = 1;
function field(p) = norm(p) - radius;
`;

describe('field kernel', () => {
  it('makes the solid that a formula describes, with included files and parameters', async () => {
    const files = { 'main.field': `radius = 20; // [5:25]\n${ball}`, 'size.scad': 'unused = 1;\n' };

    const first = await open('main.field', files);
    expect(first.messages).toEqual([]);
    expect(first.volume! / ((4 / 3) * Math.PI * 20 ** 3)).toBeCloseTo(1, 2);

    const smaller = await open('main.field', files, { radius: 10 });
    expect(smaller.volume! / ((4 / 3) * Math.PI * 10 ** 3)).toBeCloseTo(1, 1);
  });

  it('closes a solid that its bounds cut off', async () => {
    const { messages, volume } = await open('main.field', {
      'main.field': 'bounds = [[0, 0, 0], [10, 10, 10]];\nstep = 0.5;\nfunction field(p) = -1;\n',
    });
    expect(messages).toEqual([]);
    expect(volume).toBeCloseTo(1000, 0);
  });

  it('names the line that it cannot read', async () => {
    const { lines, volume } = await open('main.field', {
      'main.field': 'bounds = [[0, 0, 0], [1, 1, 1]];\nstep = 0.5;\nfunction field(p) = p.x +;\n',
    });
    expect(volume).toBeUndefined();
    expect(lines).toEqual([3]);
  });
});

describe('bundled OpenSCAD libraries', () => {
  it('finds BOSL2 in a project that does not hold it', async () => {
    const { messages, volume } = await open('main.scad', {
      'main.scad': 'include <BOSL2/std.scad>\ncuboid([10, 20, 30]);\n',
    });
    expect(messages).toEqual([]);
    expect(volume).toBeCloseTo(6000, 3);
  });

  it('takes the project’s own copy first', async () => {
    const { volume } = await open('main.scad', {
      'main.scad': 'use <BOSL2/std.scad>\ncuboid();\n',
      'BOSL2/std.scad': 'module cuboid() { cube(2); }\n',
    });
    expect(volume).toBeCloseTo(8, 3);
  });

  it('cuts with a BOSL2 thread, whose two ends meet only to the last digit', async () => {
    const { messages, volume } = await open('main.scad', {
      'main.scad': `
include <BOSL2/std.scad>
include <BOSL2/threading.scad>
difference() {
  cuboid([20, 20, 8]);
  threaded_rod(d = 10, l = 12, pitch = 2, internal = true, $fn = 32);
}
`,
    });
    expect(messages).toEqual([]);
    expect(volume).toBeGreaterThan(20 * 20 * 8 - Math.PI * 5.5 ** 2 * 8);
    expect(volume).toBeLessThan(20 * 20 * 8 - Math.PI * 4 ** 2 * 8);
  });
});
