// @vitest-environment node
/* eslint-disable @typescript-eslint/naming-convention -- WGSL names (`boss_height`, `m_width`) are snake_case. */
import { readFileSync } from 'node:fs';

import { createMockKernelRuntime, createTestGeometry, createTestRuntimeClient } from '@taucad/runtime-testing';
import { resolveRuntimePluginDefinition } from '@taucad/runtime/plugin';
import { asKnownArtifact, readFieldProgram } from '@taucad/runtime/types';
import { defineRuntime } from '@taucad/runtime/worker';
import { resolveKernel } from '@taucad/types/constants';
import { afterEach, describe, expect, it } from 'vitest';

import { wgslKernel } from '#naga.kernel.js';

const bracket = readFileSync(new URL('fixtures/bracket.wgsl', import.meta.url), 'utf8');
const terrain = readFileSync(new URL('fixtures/terrain.wgsl', import.meta.url), 'utf8');
/** The worked example of the agent skill's doctrine, which the agent copies. */
const doctrineExample = /```wgsl\n([\s\S]*?)```/u.exec(
  readFileSync(new URL('../agent/doctrine.md', import.meta.url), 'utf8'),
)?.[1];

const definition = await resolveRuntimePluginDefinition('kernel', wgslKernel());
/** The kernel's own context (naga loaded), made once for the hook-level tests. */
const kernelContext = await definition.initialize({}, createMockKernelRuntime());
const testRuntime = defineRuntime({ kernels: [wgslKernel()] });
const clients = new Set<ReturnType<typeof createTestRuntimeClient<typeof testRuntime>>>();

afterEach(async () => {
  await Promise.all([...clients].map(async (client) => client.shutdown()));
  clients.clear();
});

const render = async (
  files: Record<string, string | Uint8Array<ArrayBuffer>>,
  parameters: Record<string, unknown> = {},
  path = 'model.wgsl',
) =>
  createTestGeometry({
    runtime: testRuntime,
    files,
    open: { source: { path }, parameters },
    view: (document) => document.view('field'),
  });

type Rendered = Awaited<ReturnType<typeof render>>;

/** The checked program of a successful field render; throws with the issues of a failed one. */
const programOf = (result: Rendered) => {
  if (!result.success) {
    throw new Error(result.issues.map(({ message }) => message).join('\n'));
  }
  const artifact = asKnownArtifact(result.artifact);
  if (artifact?.mimeType !== 'model/vnd.tau.field+json') {
    throw new Error(`Expected a field artifact, received ${result.artifact.mimeType}`);
  }
  return readFieldProgram(artifact);
};

const describeModel = async (files: Record<string, string>, path = 'model.wgsl') => {
  const client = createTestRuntimeClient({ runtime: testRuntime, files });
  clients.add(client);
  return client.describe({ source: { path } });
};

describe('wgslKernel', () => {
  it('should render a model as a field artifact the runtime narrows', async () => {
    const program = programOf(await render({ 'model.wgsl': bracket }));

    expect(program.module.entries).toEqual({ field: 'm_field', material: 'm_material' });
    expect(program.uniforms.members.map(({ pointer }) => pointer)).toEqual([
      '/width',
      '/boss_height',
      '/hole_diameter',
      '/blend',
    ]);
  });

  it("should render the catalogue's starter file, the one a new WGSL project gets", async () => {
    const { mainFile, emptyCode } = resolveKernel('wgsl');
    const program = programOf(await render({ [mainFile]: emptyCode }, {}, mainFile));

    expect(program.module.entries).toEqual({ field: 'm_field' });
    expect(program.uniforms.members.map(({ pointer }) => pointer)).toEqual(['/radius']);
  });

  it("should render the agent skill's worked example", async () => {
    const program = programOf(await render({ 'main.wgsl': doctrineExample ?? '' }, {}, 'main.wgsl'));

    expect(program.module.entries).toEqual({ field: 'm_field', material: 'm_material' });
    expect(program.uniforms.members.map(({ pointer }) => pointer)).toEqual(['/width']);
  });

  it('should carry parameter values into the uniform values', async () => {
    const program = programOf(await render({ 'model.wgsl': bracket }, { width: 72 }));

    expect(program.uniforms.values).toMatchObject({ m_width: 72 });
  });

  it('should describe each override as a parameter with its bounds and unit', async () => {
    const description = await describeModel({ 'model.wgsl': bracket });
    if (!description.success) {
      throw new Error(description.issues.map(({ message }) => message).join('\n'));
    }

    expect(description.parameters.defaults).toEqual({ width: 60, boss_height: 12, hole_diameter: 10, blend: 4 });
    expect(description.parameters.diagnostics).toEqual([]);
    expect(description.parameters.schema).toMatchObject({
      properties: { width: { type: 'double', minimum: 30, maximum: 90, ucumUnit: 'mm', description: 'Plate width.' } },
    });
  });

  it('should report a WGSL error as SHADER_INVALID at the authored line', async () => {
    const broken = bracket.replace('override blend: f32 = 4.0;', 'override blend: f32 = 4.0 +;');
    const result = await render({ 'model.wgsl': broken });

    expect(result.success).toBe(false);
    expect(result.issues[0]).toMatchObject({
      code: 'SHADER_INVALID',
      location: { fileName: 'model.wgsl', startLineNumber: 22 },
    });
  });

  it('should load a project texture and keep the model clock', async () => {
    const noise = new Uint8Array(64).map((_, index) => (index * 37) % 256);
    const program = programOf(
      await render({ 'scenes/terrain.wgsl': terrain, 'scenes/noise.r8': noise }, {}, 'scenes/terrain.wgsl'),
    );

    expect(program.textures).toHaveLength(1);
    expect(program.textures?.[0]).toMatchObject({ name: 'noise', format: 'r8unorm', size: [4, 4, 4] });
    expect(program.time).toEqual({ name: 'm_time', default: 0, loop: 8 });
  });

  it('should render each of two sibling models with parameters in one folder', async () => {
    const noise = new Uint8Array(64).map((_, index) => (index * 37) % 256);
    const files = { 'models/bracket.wgsl': bracket, 'models/terrain.wgsl': terrain, 'models/noise.r8': noise };

    const first = programOf(await render(files, {}, 'models/bracket.wgsl'));
    const second = programOf(await render(files, {}, 'models/terrain.wgsl'));

    expect(first.uniforms.members.map(({ pointer }) => pointer)).toContain('/width');
    expect(second.uniforms.members.map(({ pointer }) => pointer)).toEqual(['/radius']);
  });
});

describe('wgslKernel resolve', () => {
  const shared = 'fn g(p: vec3f) -> f32 { return length(p) - 1.0; }';
  const entry = [
    'import package::lib::shared::g;',
    'const bounds_min = vec3f(-1.0, -1.0, -1.0);',
    'const bounds_max = vec3f(1.0, 1.0, 1.0);',
    'fn field(p: vec3f) -> f32 { return g(p); }',
  ].join('\n');

  /** Resolve `models/main.wgsl` over a mocked filesystem holding `files`. */
  const resolve = async (files: Readonly<Record<string, string>>) => {
    const services = createMockKernelRuntime();
    services.filesystem.mocks.readFile.mockImplementation(async (path: string) => {
      const text = files[path];
      if (text === undefined) {
        throw new Error(`missing ${path}`);
      }
      return new TextEncoder().encode(text);
    });
    services.filesystem.mocks.readdirStat.mockImplementation(async (directory: string) => {
      const names = new Map<string, 'file' | 'dir'>();
      for (const path of Object.keys(files)) {
        if (path.startsWith(`${directory}/`)) {
          const [name, ...rest] = path.slice(directory.length + 1).split('/');
          names.set(name!, rest.length > 0 ? 'dir' : 'file');
        }
      }
      return [...names].map(([name, type]) => ({ name, type, path: `${directory}/${name}`, size: 0, mtimeMs: 0 }));
    });
    return definition.resolve({ entryPath: 'models/main.wgsl' }, services, kernelContext);
  };

  it('should list the entry and the files it imports, not its sibling models', async () => {
    const result = await resolve({
      'models/main.wgsl': entry,
      'models/lib/shared.wgsl': shared,
      'models/bracket.wgsl': bracket,
      'models/terrain.wgsl': terrain,
    });

    expect(result).toEqual({ resolved: ['models/main.wgsl', 'models/lib/shared.wgsl'], unresolved: [] });
  });

  it('should list every candidate while the entry does not link, so the fixing edit renders it', async () => {
    const result = await resolve({ 'models/main.wgsl': entry, 'models/bracket.wgsl': bracket });

    expect(result).toEqual({ resolved: ['models/main.wgsl', 'models/bracket.wgsl'], unresolved: [] });
  });
});
