import { uint8ArrayToBase64 } from 'uint8array-extras';
import { useCallback, useEffect, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { recordApiRequestId } from '@taucad/ui-core/lib/api-request-id';
import { cloudProjectUrl } from '@taucad/project-core/cloud-path';
import type { ProjectId } from '@taucad/project-core/project-id';

/** The project's local thumbnail as the app's thumbnail hook reports it; only a `ready` URL is backfilled. */
export type CloudProjectPreviewThumbnail = Readonly<{ status: string; url: string | undefined }>;

/**
 * Projects, per signed-in user, whose saved preview the server is known to hold this page session: a create-only
 * backfill answered (created, or 412 because one exists) or a capture replaced it. The backfill skips them, so a
 * reopen no longer re-encodes the thumbnail and re-sends a create-only upload that can only answer 412 (Tau #2012).
 */
const savedPreviews = new Set<string>();
const savedPreviewKey = (userId: string, projectId: ProjectId): string => `${userId}\u0000${projectId}`;

/** The saved preview's bounds, which the API checks again. */
const previewMaximumWidth = 768;
const previewMaximumHeight = 576;
const previewMaximumBytes = 256 * 1024;
const previewQuality = 0.8;

/**
 * Re-encodes the project's WebP thumbnail as a bounded WebP, off the main thread. The app supplies one for a browser
 * whose canvas cannot encode WebP: Safari, on macOS and iOS alike, answers a WebP request with a PNG (WebKit bug
 * 226950, closed WONTFIX), which the API refuses.
 */
export type CloudProjectPreviewEncoder = (
  source: Uint8Array<ArrayBuffer>,
  bounds: Readonly<{ maxEdge: number; maxBytes: number; quality: number }>,
) => Promise<Uint8Array<ArrayBuffer>>;

/** Reuse the existing saved capture; browsing cloud cards never starts a kernel. */
export const publishCloudProjectPreview = async (input: {
  /** The Tau API base, read when the upload is sent. */
  apiBaseUrl: () => string;
  /** The cloud project whose saved preview this is: never a working copy's route key. */
  projectId: ProjectId;
  source: string | Uint8Array<ArrayBuffer>;
  signal: AbortSignal;
  createOnly?: boolean;
  /** Encodes the derivative when the canvas cannot; without one such a browser saves no preview. */
  encodeWebp?: CloudProjectPreviewEncoder;
}): Promise<void> => {
  let source: Uint8Array<ArrayBuffer>;
  if (typeof input.source === 'string') {
    const local = await fetch(input.source, { signal: AbortSignal.any([input.signal, AbortSignal.timeout(10_000)]) });
    source = new Uint8Array(await local.arrayBuffer());
  } else {
    ({ source } = input);
  }
  const bitmap = await createImageBitmap(new Blob([source], { type: 'image/webp' }));
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const scale = Math.min(1, previewMaximumWidth / bitmap.width, previewMaximumHeight / bitmap.height);
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(bitmap.width * scale)),
      Math.max(1, Math.round(bitmap.height * scale)),
    );
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Preview image conversion is unavailable');
    }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const image = await canvas.convertToBlob({ type: 'image/webp', quality: previewQuality });
    /* A canvas that cannot encode WebP answers with a PNG instead of failing, so the type is checked, not assumed. */
    if (image.type === 'image/webp') {
      bytes = new Uint8Array(await image.arrayBuffer());
    } else {
      if (!input.encodeWebp) {
        throw new Error(`Preview image conversion to WebP is unavailable (the canvas produced ${image.type})`);
      }
      bytes = await input.encodeWebp(source, {
        maxEdge: Math.max(canvas.width, canvas.height),
        maxBytes: previewMaximumBytes,
        quality: previewQuality,
      });
    }
    if (bytes.length > previewMaximumBytes) {
      throw new Error('Preview image exceeds its transfer limit');
    }
  } finally {
    bitmap.close();
  }
  input.signal.throwIfAborted();
  /* The upload's own deadline: a fallback encode may first have to start its worker. */
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(10_000)]);
  const response = await fetch(cloudProjectUrl(input.apiBaseUrl(), input.projectId, 'preview'), {
    method: 'PUT',
    credentials: 'include',
    signal,
    headers: { 'Content-Type': 'application/json', ...(input.createOnly ? { 'If-None-Match': '*' } : {}) },
    body: JSON.stringify({ image: uint8ArrayToBase64(bytes) }),
  });
  if (input.createOnly && response.status === 412) {
    return;
  }
  if (!response.ok) {
    throw recordApiRequestId(new Error(`Saved preview upload failed (${String(response.status)})`), response);
  }
};

/**
 * Mount inside the project file-manager scope; connection and write access are supplied by the existing session owner.
 * The app supplies the signed-in user, the project's local thumbnail and the API base.
 */
export const usePublishCloudProjectPreview = ({
  projectId,
  enabled,
  captureEnabled = enabled,
  backfill = true,
  userId,
  thumbnail,
  apiBaseUrl,
  encodeWebp,
}: {
  /**
   * The cloud project the open copy holds (route-key cloud identity S7), or `undefined` while it is not known: nothing is
   * uploaded, and a capture taken meanwhile is not kept, as for any other scope change. The saved preview, its cache and the library card are all keyed by it.
   */
  projectId: ProjectId | undefined;
  /** Connected writable authored sync has settled, so publication may begin. */
  enabled: boolean;
  /** Authored data was applied; remember fresh local captures while a subsequent push settles. */
  captureEnabled?: boolean;
  /** The resident session backfills; a focused capture-only consumer disables duplicate backfill. */
  backfill?: boolean;
  /** The signed-in user; saved previews and pending captures belong to them. */
  userId: string | undefined;
  /** The project's local thumbnail, the source of the create-only backfill. */
  thumbnail: CloudProjectPreviewThumbnail;
  /** The Tau API base, read when an upload is sent. */
  apiBaseUrl: () => string;
  /** Encodes the preview where the canvas cannot encode WebP (Safari). */
  encodeWebp?: CloudProjectPreviewEncoder;
}): ((bytes: Uint8Array<ArrayBuffer>) => void) => {
  const queryClient = useQueryClient();
  const capture = useRef<AbortController | undefined>(undefined);
  const pendingCapture = useRef<Uint8Array<ArrayBuffer> | undefined>(undefined);
  const previousScope = useRef({ projectId, userId, captureEnabled, enabled });
  useEffect(() => {
    const previous = previousScope.current;
    const identityChanged = previous.projectId !== projectId || previous.userId !== userId;
    if (identityChanged || previous.captureEnabled !== captureEnabled) {
      pendingCapture.current = undefined;
    }
    if (identityChanged || previous.captureEnabled !== captureEnabled || previous.enabled !== enabled) {
      capture.current?.abort();
    }
    previousScope.current = { projectId, userId, captureEnabled, enabled };
  }, [captureEnabled, enabled, projectId, userId]);
  useEffect(
    () => () => {
      pendingCapture.current = undefined;
      capture.current?.abort();
    },
    [],
  );
  const { mutate } = useMutation({
    mutationFn: async (input: Omit<Parameters<typeof publishCloudProjectPreview>[0], 'apiBaseUrl' | 'encodeWebp'>) =>
      publishCloudProjectPreview({ ...input, apiBaseUrl, ...(encodeWebp ? { encodeWebp } : {}) }),
    // The user who started the upload, not whoever is signed in when it settles.
    onMutate: () => ({ userId }),
    onSuccess: async (_result, input, context) => {
      if (context.userId) {
        savedPreviews.add(savedPreviewKey(context.userId, input.projectId));
      }
      /* The library card reads the preview by the listing's id, the cloud project's, so this is the key it holds. */
      return queryClient.invalidateQueries({ queryKey: ['cloud-project-preview', userId ?? null, input.projectId] });
    },
    onError: (error) => {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        console.error('Could not save project preview:', error);
      }
    },
  });
  useEffect(() => {
    if (!backfill || !enabled || !userId || projectId === undefined || thumbnail.status !== 'ready' || !thumbnail.url) {
      return;
    }
    if (savedPreviews.has(savedPreviewKey(userId, projectId))) {
      return;
    }
    const controller = new AbortController();
    mutate({ projectId, source: thumbnail.url, signal: controller.signal, createOnly: true });
    return () => {
      controller.abort();
    };
  }, [backfill, enabled, mutate, projectId, thumbnail.status, thumbnail.url, userId]);
  const uploadCapture = useCallback(
    (bytes: Uint8Array<ArrayBuffer>) => {
      if (projectId === undefined) {
        return;
      }
      capture.current?.abort();
      const controller = new AbortController();
      capture.current = controller;
      mutate({ projectId, source: bytes, signal: controller.signal });
    },
    [mutate, projectId],
  );
  useEffect(() => {
    if (enabled && captureEnabled && userId && projectId !== undefined && pendingCapture.current) {
      const bytes = pendingCapture.current;
      pendingCapture.current = undefined;
      uploadCapture(bytes);
    }
  }, [captureEnabled, enabled, projectId, uploadCapture, userId]);
  return useCallback(
    (bytes: Uint8Array<ArrayBuffer>) => {
      if (!captureEnabled || !userId) {
        return;
      }
      if (enabled) {
        uploadCapture(bytes);
      } else {
        pendingCapture.current = bytes;
      }
    },
    [captureEnabled, enabled, uploadCapture, userId],
  );
};
