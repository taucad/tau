import { readFileSync } from 'node:fs';

import { createFieldProgram } from '@taucad/field-core';
import { FieldGpuError } from '@taucad/field-core/gpu';
import type { FieldGpu } from '@taucad/field-core/gpu';
import { FieldMeshError } from '@taucad/field-core/mesh';
import { fieldNeedsWebGpuMessage } from '@taucad/field-core/webgl2';
import * as naga from 'naga-wasm';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { createWgslMeshSampler } from '#mesh-sampler.js';
import { webGl2MeshSampler } from '#mesh-webgl2.js';

// Node has neither WebGPU (unless given Dawn) nor WebGL2, so these rows pin the selection order and the refusal.
// The WebGL2 sampler itself runs in field-core's browser suite (headless Chromium).

const program = createFieldProgram({
  code: 'fn m_field(p: vec3f) -> f32 { return length(p) - 10.0; }',
  entries: { field: 'm_field' },
  uniforms: [],
  bounds: { min: [-12, -12, -12], max: [12, 12, 12], quality: 'proven' },
  part: { id: 'part', name: 'Part' },
});
const grid = { origin: [-12, -12, -12], cell: 6, nodes: [5, 5, 5] } as const;
const noAdapter: FieldGpu = { requestAdapter: async () => undefined };

beforeAll(async () => {
  await naga.init();
});

describe('createWgslMeshSampler', () => {
  it('falls back to WebGL2 where WebGPU has no adapter, and says the field needs WebGPU where WebGL2 has no float target', async () => {
    const result = createWgslMeshSampler(program, {
      grid,
      gpu: noAdapter,
      webgl2: webGl2MeshSampler(naga, { getContext: () => undefined }),
    });
    await expect(result).rejects.toBeInstanceOf(FieldGpuError);
    await expect(result).rejects.toMatchObject({ code: 'GPU_UNAVAILABLE' });
    await expect(result).rejects.toThrow(fieldNeedsWebGpuMessage);
  });

  it('tries WebGL2 with no WebGPU entry object at all', async () => {
    await expect(createWgslMeshSampler(program, { grid, webgl2: webGl2MeshSampler(naga) })).rejects.toThrow(
      fieldNeedsWebGpuMessage,
    );
  });

  it("refuses with WebGPU's own reason where there is no adapter and no WebGL2 fallback", async () => {
    const result = createWgslMeshSampler(program, { grid, gpu: noAdapter });
    await expect(result).rejects.toMatchObject({ code: 'GPU_UNAVAILABLE' });
    await expect(result).rejects.toThrow(/no adapter/u);
  });

  it('reports a refusal that is not about the GPU as it is, without trying WebGL2', async () => {
    const huge = {
      origin: [0, 0, 0],
      cell: 1,
      nodes: [1000, 1000, 1000],
    } as const;
    const webgl2 = vi.fn(webGl2MeshSampler(naga));
    await expect(createWgslMeshSampler(program, { grid: huge, gpu: noAdapter, webgl2 })).rejects.toBeInstanceOf(
      FieldMeshError,
    );
    expect(webgl2).not.toHaveBeenCalled();
  });
});

/**
 * The bare modules a source module reaches through its value imports, static and dynamic, following `#` imports.
 *
 * @param entry - The module to start from, under `src`.
 * @returns Every bare specifier reached.
 */
const reachedPackages = (entry: string): Set<string> => {
  const packages = new Set<string>();
  const visited = new Set<string>();
  const visit = (name: string): void => {
    if (visited.has(name)) {
      return;
    }
    visited.add(name);
    const source = readFileSync(new URL(name, import.meta.url), 'utf8');
    const specifiers = [
      ...source.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^'";]*?from\s+'([^']+)'/gmu),
      ...source.matchAll(/^\s*import\s+'([^']+)'/gmu),
      ...source.matchAll(/\bimport\(\s*'([^']+)'\s*\)/gu),
    ].map((match) => match[1]!);
    for (const specifier of specifiers) {
      if (specifier.startsWith('#')) {
        visit(specifier.slice(1).replace(/\.js$/u, '.ts'));
      } else {
        packages.add(specifier);
      }
    }
  };
  visit(entry);
  return packages;
};

describe('the WGSL kernel over a host compiler', () => {
  it('reaches neither naga nor the WebGL2 sampler, so a desktop bundle carries neither', () => {
    const reached = reachedPackages('wgsl.kernel.ts');

    // The walk does follow the lazy mesher.
    expect(reached).toContain('@taucad/field-core/gpu');
    expect(reached).not.toContain('naga-wasm');
    expect(reached).not.toContain('@taucad/field-core/webgl2');
  });

  it("is naga's kernel that wires both", () => {
    const reached = reachedPackages('naga.kernel.ts');

    expect(reached).toContain('naga-wasm');
    expect(reached).toContain('@taucad/field-core/webgl2');
  });
});
