/**
 * How the table view loads (BRep WGSL blueprint, W41b): no step on the main thread is longer than a frame, whatever the
 * table's size. A small table is read, packed and shown in the commit that brought it. A larger one is read and packed in
 * a worker (`brep-table-worker-client.ts`), or in slices on the page where no worker can start or the worker falls
 * silent, and a large pack is uploaded in slices before it is shown.
 */
import type { FaceTable } from '@taucad/brep-table-core';
import { brepTableEdgeAnchorSteps } from '#graphics/three/materials/brep-table-edge-anchors.js';
import type { BrepTableEdgeAnchors } from '#graphics/three/materials/brep-table-edge-anchors.js';
import { loadBrepTableInSlices, loadFailure, runInSlices } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTableLoad, LoadBrepTableOptions } from '#graphics/three/materials/brep-table-pack.js';
import { brepTableUploadSteps, isUploadedInSteps } from '#graphics/three/materials/brep-table-upload.js';
import type { BrepTableUpload, BrepTableUploadBackend } from '#graphics/three/materials/brep-table-upload.js';
import { brepTableWorkerClient } from '#graphics/three/materials/brep-table-worker-client.js';
import type { BrepTableWorkerClient } from '#graphics/three/materials/brep-table-worker-client.js';

/** Contents of at most this many bytes are read and packed on the page, sooner than a worker answers. */
export const brepTablePageBytes = 2 ** 18;

/** What a load needs of the viewer. */
export type BrepTableLoadInput = Readonly<{
  content: Uint8Array<ArrayBuffer>;
  options: LoadBrepTableOptions;
  /** The backend of the renderer that will draw the table. */
  backend?: Partial<BrepTableUploadBackend>;
  client?: BrepTableWorkerClient;
}>;

/**
 * Loads a table.
 *
 * @param input - The content, the host's limits and the renderer's backend.
 * @param onLoad - Called once with the result, unless cancelled first, and with the upload of a large pack, which the
 *   caller then owns.
 * @returns Cancels the load.
 */
export const startBrepTableLoad = (
  { content, options, backend, client = brepTableWorkerClient }: BrepTableLoadInput,
  onLoad: (load: BrepTableLoad, upload?: BrepTableUpload) => void,
): (() => void) => {
  const stops: Array<() => void> = [];
  let isCancelled = false;
  const upload = (load: BrepTableLoad): void => {
    if (!load.ok || load.pack === options.shown || !isUploadedInSteps(load.pack, backend)) {
      onLoad(load);
      return;
    }
    const steps = brepTableUploadSteps(load.pack, backend);
    const failed = (error: unknown): void => {
      onLoad({ ok: false, refusal: loadFailure(error), loadMilliseconds: load.loadMilliseconds });
    };
    /** Reports the upload once the device has said that it has the memory: until then the table on screen stays. */
    const settle = async (uploaded: BrepTableUpload): Promise<void> => {
      const failure = await uploaded.failure;
      if (isCancelled || failure !== undefined) {
        uploaded.dispose();
      }
      if (isCancelled) {
        return;
      }
      if (failure === undefined) {
        onLoad(load, uploaded);
      } else {
        failed(new Error(`the device has no memory for it: ${failure}`));
      }
    };
    stops.push(
      runInSlices(steps, {
        done(uploaded) {
          void settle(uploaded);
        },
        failed,
      }),
      // Frees the buffers of an upload that did not end.
      () => {
        steps.return(undefined as unknown as BrepTableUpload);
      },
    );
  };
  const loadOnPage = (): void => {
    stops.push(loadBrepTableInSlices(content, options, upload));
  };
  if (content.byteLength <= brepTablePageBytes) {
    loadOnPage();
  } else {
    stops.push(client.load(content, options, { load: upload, unavailable: loadOnPage }));
  }
  return () => {
    isCancelled = true;
    for (const stop of stops) {
      stop();
    }
  };
};

/**
 * Finds where a table's edges run on its faces, for the edge lines of a parameter preview: in slices on the page for a
 * small table, and in the worker for a larger one, where v8-engine takes seconds.
 *
 * @param table - A validated table.
 * @param onAnchors - Called once with the anchors of each part, unless cancelled first or the search fails.
 * @param client - The worker's client.
 * @returns Cancels the search.
 */
export const startBrepTableEdgeAnchors = (
  table: FaceTable,
  onAnchors: (anchors: readonly BrepTableEdgeAnchors[]) => void,
  client: BrepTableWorkerClient = brepTableWorkerClient,
): (() => void) => {
  const failed = (error: unknown): void => {
    console.error("The table's edges were not found on its faces: they stay hidden in a preview", error);
  };
  let stop = (): void => undefined;
  const findOnPage = (): void => {
    stop = runInSlices(brepTableEdgeAnchorSteps(table), { done: onAnchors, failed });
  };
  if (table.bytes.byteLength <= brepTablePageBytes) {
    findOnPage();
  } else {
    const cancel = client.edges(table.bytes, { anchors: onAnchors, failed, unavailable: findOnPage });
    // Without a worker the page has begun already.
    const stopPage = stop;
    stop = () => {
      cancel();
      stopPage();
    };
  }
  return () => {
    stop();
  };
};
