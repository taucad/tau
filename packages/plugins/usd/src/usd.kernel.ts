import {
  createKernelParameterDeclaration,
  createKernelSuccess,
  defineKernel,
  gltfExportConventionSchema,
} from '@taucad/runtime/kernel';
import type { KernelModels } from '@taucad/runtime/types';
import { createExportFile } from '@taucad/runtime/types';
import { transformGltfExportBytes } from '@taucad/geometry-core';

import { writeAssembly } from '#assembly-glb.js';
import { buildAssembly } from '#assembly.js';
import { allControls, controlSchema } from '#controls.js';
import { partFailed, ProjectFiles } from '#project-files.js';

const modelsOf = (models: KernelModels | undefined): KernelModels => {
  if (!models) {
    throw new Error('This host has only one kernel, and an assembly needs those of its parts.');
  }
  return models;
};

/**
 * Assembly kernel for OpenUSD text files. A reference or payload can name a file of any kernel that the host has:
 * the part is described, built and stored by that kernel, and this one only places it.
 * @public
 */
export const usdKernel = defineKernel({
  id: 'usd',
  extensions: ['usda', 'usd'],
  name: 'UsdKernel',
  version: '1.0.0',
  views: {
    model: { title: 'Model', mimeType: 'model/gltf-binary', content: ['includeEdges'] },
  },
  exports: {
    glb: {
      title: 'glTF binary',
      mimeType: 'model/gltf-binary',
      extension: 'glb',
      optionsSchema: gltfExportConventionSchema,
      content: ['includeEdges'],
    },
  },

  async initialize() {
    return {};
  },

  async resolve({ entryPath }, { filesystem, models }) {
    const kernels = modelsOf(models);
    const files = await ProjectFiles.load(entryPath, { filesystem, models: kernels }).catch((): undefined => undefined);
    if (!files) {
      // What is wrong with it is said when it is built.
      return { resolved: [entryPath], unresolved: [] };
    }
    const resolved = new Set(files.found);
    const unresolved = new Set(files.absent);
    for (const path of files.models) {
      // oxlint-disable-next-line no-await-in-loop -- model calls run one after another in the caller's operation
      const read = await kernels.resolve({ entryPath: path }).catch(partFailed);
      for (const one of [path, ...(read?.resolved ?? [])]) {
        resolved.add(one);
      }
      for (const one of read?.unresolved ?? []) {
        unresolved.add(one);
      }
    }
    return { resolved: [...resolved], unresolved: [...unresolved].filter((path) => !resolved.has(path)) };
  },

  async describe({ entryPath }, { filesystem, models }) {
    const files = await ProjectFiles.load(entryPath, { filesystem, models: modelsOf(models) });
    const { schema, defaults } = controlSchema(await allControls(files));
    return createKernelSuccess({
      parameters: createKernelParameterDeclaration(defaults, schema, {
        id: 'urn:taucad:usd:parameters',
        name: 'UsdParameters',
      }),
    });
  },

  async evaluate({ entryPath, parameters }, { filesystem, models }) {
    const { assembly, issues } = await buildAssembly({
      entryPath,
      parameters,
      filesystem,
      models: modelsOf(models),
    });
    return { handle: assembly, issues };
  },

  async render({ handle, content }) {
    return {
      content: writeAssembly({ ...handle, includeEdges: content?.includeEdges === true }),
      // Each part is stored by itself. The assembly takes no time to put together, and is never older than its parts.
      reusable: false,
    };
  },

  async export({ handle, options, content }) {
    if (handle.placements.length === 0) {
      throw new Error('The assembly has no part to export.');
    }
    const bytes = await transformGltfExportBytes(
      writeAssembly({ ...handle, includeEdges: content?.includeEdges === true }),
      {
        format: 'glb',
        coordinateSystem: options.coordinateSystem,
        unit: options.unit,
      },
    );
    return { files: [createExportFile('glb', 'model.glb', bytes)] };
  },
});
