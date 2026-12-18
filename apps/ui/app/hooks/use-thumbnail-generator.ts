import { useCallback, useEffect, useRef } from 'react';
import { awaitGeometryPresentation } from '@taucad/viewer/graphics/three/utils/geometry-presentation-admission';
import { useActorRef } from '@xstate/react';
import { asKnownArtifact, isGpuPresentedArtifact } from '@taucad/runtime/types';
import { buildViewerCaptureImageOptions, createIsometricCaptureCamera } from '@taucad/agent-tools/capture';
import { useMainGraphics, useProject } from '#hooks/use-project.js';
import { awaitViewportPresented } from '#lib/await-viewport-presented.js';
import { useFileManager } from '#hooks/use-file-manager.js';
import { thumbnailMachine } from '#machines/thumbnail.machine.js';
import type { ThumbnailResult } from '#machines/thumbnail.machine.js';
import { useHeadlessImageService } from '#providers/headless-image-provider.js';
import { getProjectFileSystemConfig } from '@taucad/files-ui/filesystem/handle-store';
import type { ProjectFileSystemConfig } from '@taucad/files-ui/filesystem/handle-store';
import { isEmptyGlb } from '@taucad/viewer/utils/inspect-glb';
import { isFieldCostRefusal, renderFieldMeshView } from '#services/field-picture.js';

/** Project-relative path for the generated thumbnail. */
const thumbnailPath = 'thumbnail.webp';
// Twice the largest card slot so 2× displays and share previews stay sharp.
const thumbnailWidth = 1536;
const thumbnailHeight = 1152;
const thumbnailQuality = 0.95;
// The light-scheme viewer at the thumbnail's pixel ratio: edges, ambient occlusion, tone mapping and lights. Captures
// use the light scheme's look, chosen by the operator on 2026-11-05 for black edges.
const thumbnailLook = buildViewerCaptureImageOptions({
  width: thumbnailWidth,
  height: thumbnailHeight,
  colorScheme: 'light',
  // The card shows the thumbnail over its own page.
  backdrop: false,
});

const validateThumbnailWebp = async (bytes: Uint8Array<ArrayBuffer>): Promise<void> => {
  if (
    bytes.length < 12 ||
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    throw new Error('Thumbnail export returned bytes without a WebP signature');
  }
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/webp' }));
  try {
    if (bitmap.width !== thumbnailWidth || bitmap.height !== thumbnailHeight) {
      throw new Error(
        `Thumbnail export expected ${thumbnailWidth}×${thumbnailHeight} pixels, received ${bitmap.width}×${bitmap.height}`,
      );
    }
  } finally {
    bitmap.close();
  }
};

const locatorIdentity = (config: ProjectFileSystemConfig | undefined): string =>
  config
    ? JSON.stringify([
        config.backend,
        config.providerBasePath,
        config.backend === 'webaccess' ? config.workspaceId : undefined,
      ])
    : 'unconfigured';

/**
 * Keep the project's `thumbnail.webp` fresh from the main file's geometry.
 *
 * Mounts the {@link thumbnailMachine} and subscribes to the main geometry
 * unit's `defaultRendered` events, debouncing + deduping regeneration off the
 * main thread. The shared headless image service owns the lazy runtime worker,
 * and the bytes are written to the project filesystem.
 *
 * @returns `regenerate` — force a thumbnail render now (manual command),
 *   bypassing the geometry-hash dedupe.
 */
export function useThumbnailGenerator(options?: { onStored?: (bytes: Uint8Array<ArrayBuffer>) => void }): {
  regenerate: () => Promise<ThumbnailResult>;
} {
  const { geometryUnits, mainEntryPath, routeKey } = useProject();
  const { writeFile, deleteFile } = useFileManager();
  const imageService = useHeadlessImageService();
  const mainGraphics = useMainGraphics();

  const mainCadActor = geometryUnits.get(mainEntryPath);

  // Read the live collaborators through refs so the machine's injected effects
  // stay current without re-instantiating the actor when they change.
  const cadActorRef = useRef(mainCadActor);
  const writeFileRef = useRef(writeFile);
  const deleteFileRef = useRef(deleteFile);
  const onStoredRef = useRef(options?.onStored);
  const mainGraphicsRef = useRef(mainGraphics);

  useEffect(() => {
    cadActorRef.current = mainCadActor;
    writeFileRef.current = writeFile;
    deleteFileRef.current = deleteFile;
    onStoredRef.current = options?.onStored;
    mainGraphicsRef.current = mainGraphics;
  }, [mainCadActor, writeFile, deleteFile, options?.onStored, mainGraphics]);
  const generationRef = useRef(0);
  const identityRef = useRef(`${routeKey}:unsettled`);
  const manualResultResolversRef = useRef<Array<(result: ThumbnailResult) => void>>([]);
  const thumbnailActor = useActorRef(thumbnailMachine, {
    input: {
      render: async (request) => {
        const snapshot = cadActorRef.current?.getSnapshot();
        const rendering = snapshot?.context.rendering;
        const artifact = rendering?.success ? asKnownArtifact(rendering.artifact) : undefined;
        const identity = request.identity ?? identityRef.current;
        if (
          !snapshot?.context.entryPath ||
          !rendering?.success ||
          rendering.transient ||
          !artifact ||
          // A GPU-presented kind other than a field (a BRep table) has no thumbnail route of its own (D25).
          (isGpuPresentedArtifact(artifact) && artifact.mimeType !== 'model/vnd.tau.field+json') ||
          (snapshot.context.evaluation?.success === true && snapshot.context.evaluation.views.length === 0) ||
          (artifact.mimeType === 'model/gltf-binary' && isEmptyGlb(artifact.content))
        ) {
          throw new Error('source-unavailable: committed rendering not ready');
        }
        const generation = generationRef.current;
        if (request.kind === 'automatic-thumbnail' && artifact.mimeType !== 'image/svg+xml') {
          if (artifact.mimeType === 'model/gltf-binary') {
            await awaitGeometryPresentation(artifact.content, request.signal);
          }
          // The first frame of the person's view comes before a background capture on the same GPU.
          await awaitViewportPresented(mainGraphicsRef.current, request.signal);
          if (generation !== generationRef.current) {
            throw new DOMException('Thumbnail source was superseded.', 'AbortError');
          }
        }
        const renderedLocatorIdentity = locatorIdentity(await getProjectFileSystemConfig(routeKey));
        const { entryPath } = snapshot.context;
        const glbExportOptions = {
          mode: 'single',
          width: thumbnailWidth,
          height: thumbnailHeight,
          ...thumbnailLook,
          camera: createIsometricCaptureCamera(),
          quality: thumbnailQuality,
        } as const;
        const glbJob = (content: Uint8Array<ArrayBuffer>, geometryHash: string) =>
          ({
            kind: request.kind,
            identity,
            projectId: routeKey,
            signal: request.signal,
            sourceFormat: 'glb',
            sourcePath: entryPath,
            geometryHash,
            content,
            format: 'webp',
            exportOptions: glbExportOptions,
          }) as const;
        /* A field draws through the field edges at its default clock (WP-12); one too costly to march, from its mesh. */
        const drawField = async (content: string) => {
          try {
            return await imageService.export({
              kind: request.kind,
              identity,
              projectId: routeKey,
              signal: request.signal,
              sourceFormat: 'field',
              sourcePath: entryPath,
              geometryHash: rendering.hash,
              content,
              format: 'webp',
              exportOptions: { ...glbExportOptions, lines: false, route: 'auto' },
            });
          } catch (error) {
            if (!isFieldCostRefusal(error)) {
              throw error;
            }
            const mesh = await renderFieldMeshView(snapshot.context.document, snapshot.context.evaluation, {
              fieldRendering: rendering,
              signal: request.signal,
            });
            return imageService.export(glbJob(mesh.content, mesh.hash));
          }
        };
        const files = await (artifact.mimeType === 'model/vnd.tau.field+json'
          ? drawField(artifact.content)
          : imageService.export(
              artifact.mimeType === 'image/svg+xml'
                ? {
                    kind: request.kind,
                    identity,
                    projectId: routeKey,
                    signal: request.signal,
                    sourceFormat: 'svg',
                    sourcePath: snapshot.context.entryPath,
                    content: artifact.content,
                    format: 'webp',
                    exportOptions: { width: thumbnailWidth, height: thumbnailHeight, quality: thumbnailQuality },
                  }
                : glbJob(artifact.content, rendering.hash),
            ));
        if (!files) {
          throw new Error('thumbnail request was coalesced or suppressed after an unchanged failure');
        }
        const file = files[0];
        if (files.length !== 1 || file?.mimeType !== 'image/webp' || file.bytes.length === 0) {
          throw new Error(
            `Thumbnail export expected exactly one non-empty image/webp artifact, received ${files.length}: ${files.map((candidate) => `${candidate.mimeType} ${candidate.bytes.length}B`).join(', ')}`,
          );
        }
        await validateThumbnailWebp(file.bytes);
        return { bytes: file.bytes, identity, generation, locatorIdentity: renderedLocatorIdentity };
      },
      store: async (artifact) => {
        if (artifact.generation !== generationRef.current || artifact.identity !== identityRef.current) {
          return { status: 'skipped', reason: 'superseded' };
        }
        const currentLocatorIdentity = locatorIdentity(await getProjectFileSystemConfig(routeKey));
        if (artifact.generation !== generationRef.current || artifact.identity !== identityRef.current) {
          return { status: 'skipped', reason: 'superseded' };
        }
        if (artifact.locatorIdentity !== currentLocatorIdentity) {
          return { status: 'skipped', reason: 'locator-changed' };
        }
        try {
          await writeFileRef.current(thumbnailPath, artifact.bytes, { source: 'machine' });
        } catch (error) {
          console.warn('Thumbnail write failed', {
            projectId: routeKey,
            identity: artifact.identity,
            path: thumbnailPath,
            message: error instanceof Error ? error.message : String(error),
          });
          throw error;
        }
        // Only a fresh locally rendered capture may replace a cloud preview. Saved-image backfill is create-only.
        if (artifact.generation === generationRef.current && artifact.identity === identityRef.current) {
          onStoredRef.current?.(artifact.bytes);
        }
        return { status: 'stored' };
      },
      onManualResult: (result) => {
        manualResultResolversRef.current.shift()?.(result);
      },
    },
  });

  useEffect(
    () => () => {
      generationRef.current += 1;
      identityRef.current = `${routeKey}:disposed`;
      const error = new DOMException('Thumbnail generator was disposed.', 'AbortError');
      for (const resolve of manualResultResolversRef.current.splice(0)) {
        resolve({ status: 'failed', kind: 'manual-thumbnail', error });
      }
    },
    [routeKey],
  );

  useEffect(() => {
    if (!mainCadActor) {
      return;
    }
    let clearedEvaluationId: string | undefined;
    const clearThumbnail = (evaluationId: string): void => {
      if (clearedEvaluationId === evaluationId) {
        return;
      }
      clearedEvaluationId = evaluationId;
      generationRef.current += 1;
      identityRef.current = `${routeKey}:${mainEntryPath}:${evaluationId}:empty`;
      const remove = async (): Promise<void> => {
        try {
          await deleteFileRef.current(thumbnailPath, { source: 'machine' });
        } catch (error) {
          console.warn('Thumbnail clear failed', error);
        }
      };
      // async-iife: bootstrap -- the actor event cannot await filesystem deletion; errors are reported here.
      void remove();
    };
    const subscription = mainCadActor.on('defaultRendered', (event) => {
      if (!event.rendering.success || event.rendering.transient) {
        return;
      }
      const artifact = asKnownArtifact(event.rendering.artifact);
      if (artifact?.mimeType === 'model/gltf-binary' && isEmptyGlb(artifact.content)) {
        clearThumbnail(event.rendering.evaluationId);
        return;
      }
      const identity = `${routeKey}:${mainEntryPath}:${event.rendering.hash}:webp:q${thumbnailQuality}:${thumbnailWidth}x${thumbnailHeight}:m0.1:lw${thumbnailLook.lineWidth}:camera-bounds-v1:edges:viewer-profile-v3`;
      if (identityRef.current !== identity) {
        generationRef.current += 1;
        identityRef.current = identity;
      }

      thumbnailActor.send({ type: 'settled', hash: identityRef.current });
    });
    const initialSnapshot = mainCadActor.getSnapshot();
    let requestId = initialSnapshot.context.openAttempt;
    let rendering = initialSnapshot.matches('rendering');
    const requests = mainCadActor.subscribe((snapshot) => {
      const nextRendering = snapshot.matches('rendering');
      if (snapshot.context.openAttempt !== requestId || (nextRendering && !rendering)) {
        requestId = snapshot.context.openAttempt;
        generationRef.current += 1;
        thumbnailActor.send({ type: 'renderRequested' });
      }
      rendering = nextRendering;
      const { evaluation } = snapshot.context;
      if (evaluation?.success && evaluation.views.length === 0) {
        clearThumbnail(evaluation.id);
      }
    });
    return () => {
      subscription.unsubscribe();
      requests.unsubscribe();
    };
  }, [mainCadActor, mainEntryPath, routeKey, thumbnailActor]);

  const regenerate = useCallback(async (): Promise<ThumbnailResult> => {
    const result = await new Promise<ThumbnailResult>((resolve) => {
      manualResultResolversRef.current.push(resolve);
      thumbnailActor.send({ type: 'regenerate' });
    });
    return result;
  }, [thumbnailActor]);

  return { regenerate };
}
