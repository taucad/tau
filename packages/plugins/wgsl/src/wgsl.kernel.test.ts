// @vitest-environment node
/* eslint-disable @typescript-eslint/naming-convention -- WGSL names (`boss_height`, `m_width`) are snake_case. */
import { readFileSync } from 'node:fs';

import { createTestGeometry, createTestRuntimeClient } from '@taucad/runtime-testing';
import { asKnownArtifact, readFieldProgram } from '@taucad/runtime/types';
import { defineRuntime } from '@taucad/runtime/worker';
import { afterEach, describe, expect, it } from 'vitest';

import { wgslKernel } from '#wgsl.kernel.js';

const bracket = readFileSync(new URL('fixtures/bracket.wgsl', import.meta.url), 'utf8');
const terrain = readFileSync(new URL('fixtures/terrain.wgsl', import.meta.url), 'utf8');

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
});
