import { z } from 'zod';
import { defineRuntime } from '@taucad/runtime/worker';
import { resolveRuntimePluginDefinition } from '@taucad/runtime/plugin';
import { assimp } from '@taucad/assimp';
import { brep } from '@taucad/brep';
import { build123d } from '@taucad/build123d';
import { cadmpeg } from '@taucad/cadmpeg';
import { esbuild } from '@taucad/esbuild';
import { gltf } from '@taucad/gltf';
import { heif } from '@taucad/heif';
import { image } from '@taucad/image';
import { jscad } from '@taucad/jscad';
import { manifold } from '@taucad/manifold';
import { geometryCache, gltfEdgeDetection, parameterFileResolver, parameterUnits } from '@taucad/middleware';
import { opencascade } from '@taucad/opencascade';
import { createOpenrscadKernel, fieldKernel } from '@taucad/openrscad';
import { picogk } from '@taucad/picogk';
import { picovoxel } from '@taucad/picovoxel';
import { replicad } from '@taucad/replicad';
import { smlib } from '@taucad/smlib';
import { smlibpy } from '@taucad/smlibpy';
import { slicer } from '@taucad/slicer';
import { solidcraft } from '@taucad/solidcraft';
import { tscircuit } from '@taucad/tscircuit';
import { usd } from '@taucad/usd';
import { createWgslKernel } from '@taucad/wgsl';
import { zoo } from '@taucad/zoo';

import { awaitNativeKernels, desktopNativeBounds, installDesktopNativeKernels } from '#native-kernels.js';
import type { NativeKernelsFrame } from '#native-kernels-frame.js';
import { desktopZooCloseErrors } from '#zoo-close-errors.js';
import { openDiagnosticsLog } from '#diagnostics.js';
import { kernelEngineEvent, kernelEngineRecord } from '#kernel-diagnostics.js';
import { desktopWgslValidation } from '#wgsl-validation-port.js';
import { desktopFieldSampler } from '#field-sampler-port.js';

export const desktopRuntimeConfigSchema = z.object({
  tauApiUrl: z.url(),
  tauWebSocketUrl: z.url(),
});

export type DesktopRuntimeOptions = {
  readonly withSourceMapping?: boolean;
  /**
   * The native closures main posts once it has read the dependency store (W6); default the frame this utility receives.
   * The runtime composes only once it arrives, and its native kernels bind to the closures it names.
   */
  readonly nativeKernels?: () => Promise<NativeKernelsFrame>;
};

let engineIdentityRecorded = false;

/** Load the engine only when OpenRSCAD is selected, and record the bound payload once per utility. */
export const desktopOpenrscadKernel = createOpenrscadKernel({
  loadBackend: async () => {
    const backend = await import('@taulabs/openrscad-engine');
    const directory = process.env['TAU_DESKTOP_LOG_DIR'];
    if (directory && !engineIdentityRecorded) {
      engineIdentityRecorded = true;
      try {
        const definition = await resolveRuntimePluginDefinition('kernel', desktopOpenrscadKernel);
        const engineLog = openDiagnosticsLog({ directory, producer: 'kernel' });
        engineLog?.log(
          'info',
          kernelEngineEvent,
          kernelEngineRecord({
            kernelId: desktopOpenrscadKernel.id,
            version: definition.version,
            backend: backend.backend,
            versions: process.versions,
          }),
        );
        /* The record is the e2e's only witness of the engine that loaded: on disk before the kernel is. */
        await engineLog?.flush();
      } catch (error) {
        // oxlint-disable-next-line no-console -- diagnostics must not prevent kernel initialization
        console.error('[kernel] engine diagnostics failed', error);
      }
    }
    return backend;
  },
})();
/**
 * The bundler's acquisition profile from `TAU_ACQUISITION`: `locked` refuses every import it would download. Only
 * unset, empty or `open` is `open`, so a value the strict reader refuses never opens the network.
 */
const desktopBundlerAcquisition = (): 'open' | 'locked' => {
  const value = process.env['TAU_ACQUISITION']?.trim() ?? '';
  return value === '' || value === 'open' ? 'open' : 'locked';
};

/**
 * Raw WGSL fields (`.wgsl`, `.wesl`). This utility has no WebGPU, so the kernel validates each module with a window's
 * own Tint through main (`#wgsl-validation-port.js`), never naga-wasm, and its mesher (the `model` view and mesh
 * exports) samples each job on a window's GPU over a channel main brokers (`#field-sampler-port.js`); the viewer
 * ray-marches the field in the window.
 */
export const desktopWgslKernel = createWgslKernel({
  compileShader: desktopWgslValidation.compileShader,
  openFieldSampler: desktopFieldSampler.openFieldSampler,
})();

export const desktopAssimpBackend = process.arch === 'arm64' ? 'native' : 'wasm';

/** Construct the complete desktop recipe; native kernels run inside the shared sandbox. */
const createDesktopRuntimeImplementation = (options: DesktopRuntimeOptions = {}) =>
  defineRuntime({
    configSchema: desktopRuntimeConfigSchema,
    createRuntime: async (config) => {
      installDesktopNativeKernels(await (options.nativeKernels ?? awaitNativeKernels)());
      return {
        plugins: [
          esbuild(
            desktopBundlerAcquisition() === 'locked' ? { bundlers: { default: { acquisition: 'locked' } } } : undefined,
          ),
          opencascade(),
          jscad(),
          manifold(),
          // Kernels run in Node utility processes, where shared WebAssembly memory is available, so 'auto'
          // serves the fast lane multi-threaded.
          picovoxel(),
          smlib(),
          gltf(),
          brep(),
          cadmpeg(),
          image(),
          /* HEIC/HEIF stills for the composer's conversions in this utility; libheif (LGPL-3.0) loads only for a HEIC
           * source and its WASM file ships unpacked beside the ASAR (operator ruling O1). */
          heif(),
          slicer(),
          /* USD assemblies, whose parts are files of the other kernels. Before Assimp, which reads one layer by itself. */
          usd(),
          assimp({
            preset: 'all',
            transcoders: { export: { backend: desktopAssimpBackend } },
          }),
          /* Native kernels bind to the closures main's frame names when they initialize, and refuse with its reason
           * without one. `desktopNativeDeployments` mirrors these three for packaging; a parity test pins it. SMLibPy
           * precedes Build123d: it claims only a `.py` entry that imports smlibpy, and the rest falls through. */
          smlibpy({ kernels: { default: desktopNativeBounds } }),
          build123d({ kernels: { default: desktopNativeBounds } }),
          picogk({ kernels: { default: desktopNativeBounds } }),
          replicad({
            kernels: {
              default: {
                wasm: 'auto',
                withSourceMapping: options.withSourceMapping === true,
              },
            },
          }),
          /* Tau's proxy authenticates the upgrade; the kernel utility puts its
           * Zoo-scoped token there (`#tau/zoo-proxy-credential.ts`), never in these
           * options, which feed cache keys and every middleware's dependencies. */
          zoo({
            kernels: {
              default: {
                baseUrl: `${config.tauWebSocketUrl}/v1/kernels/zoo`,
                closeErrors: { ...desktopZooCloseErrors },
              },
            },
          }),
          /* SolidCraft Code (beta) claims `.tsx` files that import `solidcraft`, so it precedes tscircuit. */
          solidcraft(),
          /* The acquisition profile governs 3D models too: locked downloads none into the project's asset store. */
          tscircuit(
            desktopBundlerAcquisition() === 'locked' ? { kernels: { default: { parts: 'local' } } } : undefined,
          ),
        ],
        kernels: [desktopOpenrscadKernel, fieldKernel(), desktopWgslKernel],
        middleware: [parameterFileResolver(), parameterUnits(), geometryCache(), gltfEdgeDetection()],
      };
    },
  });

export const createDesktopRuntime: typeof createDesktopRuntimeImplementation = createDesktopRuntimeImplementation;
