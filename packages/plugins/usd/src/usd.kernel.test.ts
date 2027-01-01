/* eslint-disable @typescript-eslint/naming-convention -- keys are the names of prims. */
// @vitest-environment node

import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { NodeIO } from '@gltf-transform/core';
import { createMeshGlb } from '@taucad/geometry-core';
import { asKnownArtifact, createRuntimeClient } from '@taucad/runtime';
import { fromNodeFs } from '@taucad/runtime/filesystem/node';
import { createKernelParameterDeclaration, createKernelSuccess, defineKernel } from '@taucad/runtime/kernel';
import { createSqliteComputeEngine, fromSqlite } from '@taucad/runtime/node';
import { definePlugin } from '@taucad/runtime/plugin';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { defineRuntime } from '@taucad/runtime/worker';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { usd } from '#index.js';

type Block = Readonly<{ width: number; names?: string; include?: string; fail?: 'describe' | 'evaluate' }>;

/** What the block kernel was asked to build, as `file width`. */
let built: string[] = [];

const readBlock = (text: string): Block => JSON.parse(text) as Block;

/** Stands for any kernel of the host: a `.block` file is a box, and says each time that it is built. */
const blockKernel = defineKernel({
  id: 'block',
  extensions: ['block'],
  name: 'BlockKernel',
  version: '1.0.0',
  views: { model: { title: 'Model', mimeType: 'model/gltf-binary', content: ['includeEdges'] } },
  exports: {},
  async initialize() {
    return {};
  },
  async resolve({ entryPath }, { filesystem }) {
    const { include } = readBlock(await filesystem.readFile(entryPath, 'utf8'));
    return { resolved: include === undefined ? [entryPath] : [entryPath, include], unresolved: [] };
  },
  async describe({ entryPath }, { filesystem }) {
    const { width, names = 'width', fail } = readBlock(await filesystem.readFile(entryPath, 'utf8'));
    if (fail === 'describe') {
      throw new Error('This block says nothing.');
    }
    return createKernelSuccess({
      parameters: createKernelParameterDeclaration(
        { [names]: width },
        { type: 'object', properties: { [names]: { type: 'number', default: width } } },
        { id: 'urn:test:block', name: 'Block' },
      ),
    });
  },
  async evaluate({ entryPath, parameters }, { filesystem }) {
    const { names = 'width', fail } = readBlock(await filesystem.readFile(entryPath, 'utf8'));
    if (fail === 'evaluate') {
      throw new Error('This block falls apart.');
    }
    const width = Number(parameters[names]);
    built.push(`${entryPath} ${width}`);
    return { handle: { width } };
  },
  async render({ handle: { width } }) {
    const mesh = {
      positions: new Float32Array([0, 0, 0, width, 0, 0, 0, width, 0, 0, 0, width]),
      indices: new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]),
    };
    return { content: createMeshGlb([{ mesh }], { name: 'Block', includeEdges: false }) };
  },
});

const blocks = definePlugin({
  meta: { name: 'blocks' },
  kernels: { default: blockKernel },
  presets: { default: ['kernels.default'] },
});

const runtime = defineRuntime({ plugins: [blocks(), usd()] });

let project: string;
let store: string;

beforeEach(async () => {
  built = [];
  const root = await mkdtemp(join(tmpdir(), 'tau-usd-'));
  project = join(root, 'project');
  store = join(root, 'store');
  await mkdir(project);
});

afterEach(async () => {
  await rm(dirname(project), { recursive: true, force: true });
});

const write = async (files: Readonly<Record<string, string | Block>>): Promise<void> => {
  for (const [path, content] of Object.entries(files)) {
    // oxlint-disable-next-line no-await-in-loop -- a few small files
    await mkdir(dirname(join(project, path)), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- as above
    await writeFile(join(project, path), typeof content === 'string' ? content : JSON.stringify(content));
  }
};

type Shown = Readonly<{
  /** Each part by its name: its place and the size of its mesh, in metres with Y up. */
  parts: Readonly<Record<string, Readonly<{ at: readonly number[]; width: number }>>>;
  meshes: number;
  messages: readonly string[];
  /** What the block kernel built for it. */
  built: readonly string[];
}>;

/** Open an assembly as a new process would: another client and another connection to the same store on disk. */
const open = async (parameters: Record<string, unknown> = {}, path = 'main.usda'): Promise<Shown> => {
  built = [];
  const engine = createSqliteComputeEngine({ directory: store });
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime,
      fileSystem: fromNodeFs(project),
      compute: { mode: 'durable', store: fromSqlite({ store: engine, workspace: project }) },
    }),
  });
  try {
    const document = client.open({ source: { path }, parameters, watch: false });
    const evaluated = await document.evaluation();
    const rendered = await document.view('model').rendering();
    if (evaluated.superseded || rendered.superseded || !rendered.rendering.success) {
      throw new Error(`Not rendered: ${JSON.stringify([evaluated, rendered])}`);
    }
    const artifact = asKnownArtifact(rendered.rendering.artifact);
    if (artifact?.mimeType !== 'model/gltf-binary') {
      throw new TypeError('The assembly is not a GLB.');
    }
    const file = await new NodeIO().readBinary(artifact.content);
    const root = file.getRoot();
    const parts: Record<string, { at: readonly number[]; width: number }> = {};
    for (const node of root.listNodes()) {
      const position = node.getMesh()?.listPrimitives()[0]?.getAttribute('POSITION');
      if (position) {
        const world = node.getWorldTranslation().map((value) => Math.round(value * 1e6) / 1e6 + 0);
        const width = position.getMax([0, 0, 0])[0]! - position.getMin([0, 0, 0])[0]!;
        parts[node.getName()] = { at: world, width: Math.round(width * 1e6) / 1e6 };
      }
    }
    return {
      parts,
      meshes: root.listMeshes().length,
      messages: evaluated.evaluation.issues.map(({ message }) => message),
      built: [...built],
    };
  } finally {
    await client.shutdown();
    client.terminate();
    await engine.dispose();
  }
};

const assembly = (body: string): string => `#usda 1.0
(
    defaultPrim = "Main"
    metersPerUnit = 0.001
    upAxis = "Z"
)
def Xform "Main"
{
${body}
}
`;

// oxlint-disable-next-line max-params -- Most parts give only the first two.
const part = (name: string, file: string, x = 0, more = ''): string => `
    def "${name}" (prepend payload = @${file}@)
    {
        double3 xformOp:translate = (${x}, 0, 0)
        uniform token[] xformOpOrder = ["xformOp:translate"]
        ${more}
    }`;

describe('usdKernel', () => {
  it('places the models of another kernel, with the parameters that the assembly sets', async () => {
    await write({
      'main.usda': assembly(
        part('Left', './parts/a.block') +
          part('Right', './parts/a.block', 100, 'custom double tau:part:params:width = 30') +
          part('Twin', './parts/a.block', 200),
      ),
      'parts/a.block': { width: 10 },
    });

    const shown = await open();

    expect(shown.messages).toEqual([]);
    expect(shown.parts).toEqual({
      Left: { at: [0, 0, 0], width: 0.01 },
      Right: { at: [0.1, 0, 0], width: 0.03 },
      Twin: { at: [0.2, 0, 0], width: 0.01 },
    });
    // The twins are one mesh in two places.
    expect(shown.meshes).toBe(2);
    expect(shown.built).toEqual(['parts/a.block 10', 'parts/a.block 30']);
  });

  it('takes every mesh from the store when the project is opened again', async () => {
    await write({
      'main.usda': assembly(part('A', './a.block') + part('B', './b.block', 50)),
      'a.block': { width: 10 },
      'b.block': { width: 20 },
    });
    const first = await open();
    expect(first.built).toHaveLength(2);

    const again = await open();

    expect(again.built).toEqual([]);
    expect(again.parts).toEqual(first.parts);
  });

  it('builds only the part whose file, or a file that it reads, was edited', async () => {
    await write({
      'main.usda': assembly(part('A', './a.block') + part('B', './b.block', 50) + part('C', './c.block', 90)),
      'a.block': { width: 10 },
      'b.block': { width: 20 },
      'c.block': { width: 30, include: 'shared.txt' },
      'shared.txt': 'one',
    });
    await open();

    await write({ 'b.block': { width: 25 } });
    const edited = await open();
    expect(edited.built).toEqual(['b.block 25']);
    expect(edited.parts['B']?.width).toBe(0.025);

    await write({ 'shared.txt': 'two' });
    await expect(open()).resolves.toHaveProperty('built', ['c.block 30']);
  });

  it('stores the mesh of every part, however many the assembly has', async () => {
    const names = Array.from({ length: 30 }, (_, index) => `P${index}`);
    await write({
      'main.usda': assembly(names.map((name, index) => part(name, `./${name}.block`, index)).join('')),
      ...Object.fromEntries(names.map((name, index) => [`${name}.block`, { width: index + 1 }])),
    });
    await expect(open()).resolves.toMatchObject({ built: { length: 30 } });

    const again = await open();

    expect(again.built).toEqual([]);
    expect(Object.keys(again.parts)).toHaveLength(30);
  });

  it('builds nothing when only the assembly is edited', async () => {
    await write({ 'main.usda': assembly(part('A', './a.block')), 'a.block': { width: 10 } });
    await open();

    await write({ 'main.usda': assembly(part('A', './a.block', 40)) });
    const moved = await open();

    expect(moved.built).toEqual([]);
    expect(moved.parts['A']?.at).toEqual([0.04, 0, 0]);
  });

  it('shows the other parts when one is broken, and names the broken one', async () => {
    await write({
      'main.usda': assembly(
        part('Good', './good.block') +
          part('Mute', './mute.block') +
          part('Loose', './loose.block') +
          part('Torn', './torn.block') +
          part('Gone', './gone.block'),
      ),
      'good.block': { width: 10 },
      'mute.block': { width: 10, fail: 'describe' },
      'loose.block': { width: 10, fail: 'evaluate' },
      'torn.block': '{',
    });

    const shown = await open();

    expect(Object.keys(shown.parts)).toEqual(['Good']);
    const said = shown.messages.join('\n');
    expect(said).toContain('/Main/Mute: “mute.block”: This block says nothing.');
    expect(said).toContain('/Main/Loose: “loose.block”: This block falls apart.');
    expect(said).toMatch(/\/Main\/Torn: “torn\.block”/);
    expect(said).toContain('“gone.block” is not there');
  });

  it('builds a part again once the file that was missing is there', async () => {
    await write({ 'main.usda': assembly(part('A', './a.block')) });
    await expect(open()).resolves.toHaveProperty('parts', {});

    await write({ 'a.block': { width: 10 } });

    await expect(open()).resolves.toHaveProperty('parts', { A: { at: [0, 0, 0], width: 0.01 } });
  });

  it('says so when an assembly holds itself, and shows the rest', async () => {
    await write({
      'main.usda': assembly(part('A', './a.block') + part('Self', './main.usda', 10)),
      'a.block': { width: 10 },
    });

    const shown = await open();

    expect(shown.parts['A']).toBeDefined();
    expect(shown.messages.join('\n')).toMatch(/itself/);
  });

  it('changes a part from the parameters that the assembly offers', async () => {
    await write({
      'main.usda': `#usda 1.0
(
    defaultPrim = "Main"
    metersPerUnit = 0.001
    upAxis = "Z"
)
def Xform "Main" (
    variants = { string size = "small" }
    prepend variantSets = "size"
)
{
    variantSet "size" = {
        "small" { over "A" { custom double tau:part:params:width = 10 } }
        "large" { over "A" { custom double tau:part:params:width = 70 } }
    }
${part('A', './a.block')}
}
`,
      'a.block': { width: 5 },
    });

    await expect(open()).resolves.toHaveProperty('built', ['a.block 10']);
    const large = await open({ Main: { size: 'large' } });
    expect(large.parts['A']?.width).toBe(0.07);
    // Going back to a choice made before builds nothing.
    await expect(open()).resolves.toHaveProperty('built', []);
  });

  it('converts between the unit and up axis of the assembly and the parts’ millimetres', async () => {
    await write({
      'main.usda': assembly(part('A', './a.block', 2))
        .replace('0.001', '0.01')
        .replace('"Z"', '"Y"'),
      'a.block': { width: 10 },
    });

    await expect(open()).resolves.toHaveProperty('parts.A', { at: [0.02, 0, 0], width: 0.01 });
  });
});

describe('the example of the usd-assembly skill', () => {
  it('builds without a word, and moves, resizes and shares as it says', async () => {
    const doctrine = await readFile(new URL('../agent/doctrine.md', import.meta.url), 'utf8');
    const example = /```usda\n([\S\s]*?)```/u.exec(doctrine)![1]!;
    await write({
      'main.usda': example.replace('base.scad', 'base.block').replace('arm.ts', 'arm.block'),
      'base.block': { width: 1, names: 'hole' },
      'arm.block': { width: 1, names: 'length' },
    });

    const first = await open();
    expect(first.messages).toEqual([]);
    expect(first.parts['Base']?.width).toBe(0.0084);
    expect(first.parts['Arm']).toEqual({ at: [0, 0.02, 0], width: 0.08 });

    const changed = await open({ Lamp: { size: 'large', rod: 10 } });
    expect(changed.parts['Base']?.width).toBe(0.0104);
    expect(changed.parts['Arm']?.width).toBe(0.14);
  });
});
