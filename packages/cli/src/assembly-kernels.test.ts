// @vitest-environment node
/**
 * One USD assembly with a part from each kernel that runs without another toolchain, account or GPU. Each part takes the
 * size that the assembly sets, so this fails when a kernel cannot be described, given a value or built as a part.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getBounds, NodeIO } from '@gltf-transform/core';
import { asKnownArtifact } from '@taucad/runtime';
import { createNodeClient } from '@taucad/runtime/node';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { createCliRuntime } from '#cli-runtime.js';

const model = (imported: string, body: string): string =>
  `${imported}\nexport const defaultParams = { size: 10 };\nexport default function main(p = defaultParams) { return ${body}; }\n`;

/** Boxes with a `size`, 10 unless the assembly says otherwise. */
const boxes: Readonly<Record<string, string>> = {
  'replicad.ts': model("import { makeBaseBox } from 'replicad';", 'makeBaseBox(p.size, p.size, p.size)'),
  'manifold.ts': model(
    "import { Manifold } from 'manifold-3d/manifoldCAD';",
    'Manifold.cube([p.size, p.size, p.size])',
  ),
  'jscad.ts': model("import { primitives } from '@jscad/modeling';", 'primitives.cube({ size: p.size })'),
  'opencascade.ts': model(
    "import { BRepPrimAPI_MakeBox, gp_Pnt } from 'libcascade';",
    'new BRepPrimAPI_MakeBox(new gp_Pnt(0, 0, 0), p.size, p.size, p.size).Shape()',
  ),
  'smlib.ts': model("import { Box } from '@classcad/smlibwasm';", 'Box(p.size, p.size, p.size)'),
  'picovoxel.ts': `
import type { Pico } from 'picovoxel';
import { BaseBox, localFrame } from 'picovoxel/shapekernel';
export const defaultParams = { voxelSize: 0.5, size: 10 };
export default (pico: Pico, p = defaultParams) =>
  new BaseBox(localFrame.create([0, 0, 0]), p.size, p.size, p.size).voxConstruct(pico);
`,
  'openscad.scad': 'size = 10; // [5:50]\ncube(size);\n',
  'formula.field': `
size = 10;
bounds = [[-size, -size, -size], [size, size, size]];
step = 0.5;
function field(p) = max(abs(p.x), abs(p.y), abs(p.z)) - size / 2;
`,
};

const facets = ['0 0 0,0 7 0,7 0 0', '0 0 0,7 0 0,0 0 7', '7 0 0,0 7 0,0 0 7', '0 7 0,0 0 0,0 0 7'].map(
  (corners) =>
    `facet normal 0 0 0\nouter loop\n${corners
      .split(',')
      .map((corner) => `vertex ${corner}`)
      .join('\n')}\nendloop\nendfacet`,
);

/** Models that take no value, with what they measure along x. */
const fixed: Readonly<Record<string, readonly [source: string, width: number]>> = {
  'board.tsx': ['export default () => <board width="10mm" height="10mm" />;\n', 10],
  'mesh.stl': [`solid t\n${facets.join('\n')}\nendsolid t\n`, 7],
};

const nameOf = (file: string): string => file.replace(/\..*$/, '');

let project: string;

beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), 'tau-assembly-'));
});

afterEach(async () => {
  await rm(project, { recursive: true, force: true });
});

it('places a part from every portable kernel, at the size that the assembly sets', async () => {
  const files: Record<string, string> = { ...boxes };
  for (const [name, [source]] of Object.entries(fixed)) {
    files[name] = source;
  }
  const names = Object.keys(files);
  await mkdir(join(project, 'parts'));
  await Promise.all(Object.entries(files).map(async ([name, text]) => writeFile(join(project, 'parts', name), text)));
  const parts = names.map(
    (file, index) => `
    def "${nameOf(file)}" (prepend payload = @./parts/${file}@)
    {
        ${file in boxes ? 'custom double tau:part:params:size = 12' : ''}
        double3 xformOp:translate = (${index * 30}, 0, 0)
        uniform token[] xformOpOrder = ["xformOp:translate"]
    }`,
  );
  await writeFile(
    join(project, 'every.usda'),
    `#usda 1.0\n(\n    defaultPrim = "Every"\n    metersPerUnit = 0.001\n    upAxis = "Z"\n)\ndef Xform "Every"\n{${parts.join('')}\n}\n`,
  );

  const client = await createNodeClient({ projectPath: project, runtime: await createCliRuntime() });
  try {
    const document = client.open({ source: { path: 'every.usda' }, parameters: {}, watch: false });
    const evaluated = await document.evaluation();
    const outcome = await document.view('model').rendering();
    if (evaluated.superseded || outcome.superseded || !outcome.rendering.success) {
      throw new Error(`Not rendered: ${JSON.stringify([evaluated, outcome])}`);
    }
    expect(evaluated.evaluation.issues.map(({ message }) => message)).toEqual([]);
    const artifact = asKnownArtifact(outcome.rendering.artifact);
    if (artifact?.mimeType !== 'model/gltf-binary') {
      throw new TypeError('The assembly is not a GLB.');
    }
    const glb = await new NodeIO().readBinary(artifact.content);
    const placed = glb.getRoot().listScenes()[0]!.listChildren();
    for (const file of names) {
      const node = placed.find((one) => one.getName() === nameOf(file));
      expect(node, file).toBeDefined();
      const { min, max } = getBounds(node!);
      const expected = file in boxes ? 12 : fixed[file]![1];
      // A voxel or a sampled surface is off by less than its step.
      expect(Math.abs((max[0] - min[0]) * 1000 - expected), file).toBeLessThan(0.6);
    }
  } finally {
    client.terminate();
  }
}, 120_000);
