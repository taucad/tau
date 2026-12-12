import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { gpuAdapterIdentity, isSoftwareGpuAdapter } from '@taucad/viewer/graphics/graphics-backend';
import type { GpuAdapterIdentity } from '@taucad/viewer/graphics/graphics-backend';
import type { imageRuntime } from '#runtime/image-runtime.definition.js';
import type { HeadlessImageBackend } from '#services/headless-image.service.js';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import { createModuleWorker } from '@taucad/ui-core/lib/worker-factory';
import { parseRenderTierQueryOverride, renderTierOverrideAllowed } from '#components/geometry/render-tier-override.js';

type GpuAdapterProbe = { requestAdapter(): Promise<unknown> };

/**
 * Automatic previews are a hardware-tier feature, like the viewer's costly passes, so the test-only render tier
 * override that runs those passes on a software GPU admits them too (and `software` defers them on any GPU). The
 * override reaches only an undeployed debug build; anywhere else the adapter decides.
 */
const automaticAdapterAvailable = async (): Promise<boolean> => {
  const override = parseRenderTierQueryOverride(
    (globalThis as { location?: Location }).location?.search ?? '',
    renderTierOverrideAllowed,
  );
  if (override) {
    return override.features === 'hardware';
  }
  const gpu = (globalThis.navigator as (Navigator & { gpu?: GpuAdapterProbe }) | undefined)?.gpu;
  if (!gpu) {
    return false;
  }
  try {
    const adapter = ((await gpu.requestAdapter()) ?? undefined) as GpuAdapterIdentity | undefined;
    // An adapter that reports no identity cannot be shown to be hardware.
    return adapter !== undefined && !isSoftwareGpuAdapter(adapter) && gpuAdapterIdentity(adapter).length > 0;
  } catch {
    return false;
  }
};

/** WebGL capability says nothing about the WebGPU adapter used by headless GLB capture. */
const hasGpuAdapter = async (): Promise<boolean> => {
  const gpu = (globalThis.navigator as (Navigator & { gpu?: GpuAdapterProbe }) | undefined)?.gpu;
  if (!gpu) {
    return false;
  }
  try {
    return (await gpu.requestAdapter()) !== null;
  } catch {
    return false;
  }
};

/** Browser-only implementations; replaced at module resolution in desktop builds. */
export const headlessImageBackend: HeadlessImageBackend = {
  isGpuAvailable: hasGpuAdapter,
  isAutomaticGpuAvailable: automaticAdapterAvailable,
  renderSvg: async (content, format, options) => {
    const { renderSvgPng, renderSvgWebp } = await loadCode(async () => {
      const { renderSvgPng, renderSvgWebp } = await import('@taucad/image/svg');
      return { renderSvgPng, renderSvgWebp };
    });
    return format === 'webp' ? renderSvgWebp(content, options) : renderSvgPng(content, options);
  },
  async createImageClient() {
    const [{ createRuntimeClient }, { webWorkerTransport }, { observeRuntimeClient }] = await Promise.all([
      loadCode(async () => import('@taucad/runtime/client')),
      loadCode(async () => import('@taucad/runtime/transport/web')),
      loadCode(async () => import('#telemetry/runtime-telemetry.js')),
    ]);
    const client = createRuntimeClient<typeof imageRuntime>({
      transport: webWorkerTransport({
        createWorker: () =>
          createModuleWorker(
            () =>
              new Worker(new URL('../runtime/image-runtime.worker.ts', import.meta.url), {
                name: 'tau-headless-image-transcoder-worker',
                type: 'module',
              }),
            { name: 'image-runtime' },
          ),
        fileSystem: fromMemoryFs(),
      }),
    });
    /* Runtime observability (FR-14): capture attempts, attached before `connect()`. */
    const stopObserving = observeRuntimeClient(client, 'capture');
    // M8DIAG: a longer deadline so the diagnostic run measures a capture to its end; removed before merge.
    client.setTranscodeTimeout(300_000);
    const adapter: Awaited<ReturnType<HeadlessImageBackend['createImageClient']>> = {
      connect: async () => client.connect(),
      terminate: () => {
        client.terminate();
        stopObserving();
      },
      on: (event, handler) => client.on(event, handler),
      transcode: async (input) => {
        if (input.from !== 'glb') {
          throw new Error(`Image worker cannot transcode ${input.from}; SVG uses the direct renderer`);
        }
        return client.transcode(input);
      },
    };
    return adapter;
  },
};
