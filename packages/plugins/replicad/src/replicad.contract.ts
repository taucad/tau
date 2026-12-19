/**
 * The Replicad kernel's static contract: its pinned packages, views and exports. It imports no OpenCascade code, so a
 * Replicad dialect can declare the same surface while it loads the kernel itself lazily.
 */

import { replicadExportSchemas, replicadRenderSchema } from '#replicad.schemas.js';

/**
 * The installed `replicad` dependency's own `name` and `version`: Tau runs the `@taulabs/replicad`
 * fork under the `replicad` import name. The fork exports no `./package.json`, and a built kernel
 * cannot read an unexported manifest, so this pins it; `replicad-package-identity.test.ts` fails
 * when it differs from the installed package.
 * @public
 */
export const replicadPackage = { name: '@taulabs/replicad', version: '1.2.1-taulabs.2' } as const;

/** The npm packages behind Replicad's builtin modules, shared by every Replicad-backed kernel. @public */
export const replicadBuiltinPackages = {
  replicad: replicadPackage,
  'replicad-opencascadejs': { name: '@taulabs/replicad-opencascadejs', version: '1.2.1-taulabs.3' },
} as const;

/** The views every Replicad-backed kernel offers. @public */
export const replicadViews = {
  model: {
    title: 'Model',
    mimeType: 'model/gltf-binary',
    optionsSchema: replicadRenderSchema,
    content: ['includeEdges', 'includeTopology'],
  },
  drawing: { title: 'Drawing', mimeType: 'image/svg+xml', instances: true },
  // The face table at capability `table` (W30). Its options pick the edge polylines' deflection, as the model's do.
  brep: { title: 'BRep', mimeType: 'model/vnd.tau.brep-table', optionsSchema: replicadRenderSchema },
} as const;

/** The exports every Replicad-backed kernel offers. @public */
export const replicadExports = {
  stl: {
    title: 'STL',
    mimeType: 'model/stl',
    extension: 'stl',
    optionsSchema: replicadExportSchemas.stl,
  },
  step: {
    title: 'STEP',
    mimeType: 'application/step',
    extension: 'step',
    optionsSchema: replicadExportSchemas.step,
  },
  glb: {
    title: 'glTF binary',
    mimeType: 'model/gltf-binary',
    extension: 'glb',
    optionsSchema: replicadExportSchemas.glb,
    content: ['includeEdges', 'includeTopology'],
  },
  gltf: {
    title: 'glTF JSON',
    mimeType: 'model/gltf+json',
    extension: 'gltf',
    optionsSchema: replicadExportSchemas.gltf,
    content: ['includeEdges', 'includeTopology'],
  },
} as const;
