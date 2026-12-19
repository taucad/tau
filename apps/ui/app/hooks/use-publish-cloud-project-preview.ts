import { usePublishCloudProjectPreview as usePublishCloudProjectPreviewWith } from '@taucad/publish-ui/hooks/use-publish-cloud-project-preview';
import type { CloudProjectPreviewEncoder } from '@taucad/publish-ui/hooks/use-publish-cloud-project-preview';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import { useRevisionSessionUser } from '@taucad/revisions-ui/lib/revision-actor';
import { ENV } from '#environment.config.js';
import { useProject } from '#hooks/use-project.js';
import { useProjectThumbnail } from '#hooks/use-project-thumbnail.js';

/* Read when an upload is sent, as before the hook moved. */
const apiBaseUrl = (): string => ENV.TAU_API_URL;

/**
 * Safari's canvas cannot encode WebP, so there the saved preview is re-encoded by the image runtime's libwebp in the
 * composer's conversion worker. The service is imported on first use: Chromium and Firefox never load it.
 */
const encodeWebp: CloudProjectPreviewEncoder = async (source, { maxEdge, maxBytes, quality }) => {
  const { attachmentImageService } = await loadCode(async () => {
    const { attachmentImageService } = await import('#services/attachment-image.service.js');
    return { attachmentImageService };
  });
  return attachmentImageService().convert({
    from: 'webp',
    to: 'webp',
    files: [{ name: 'thumbnail.webp', mimeType: 'image/webp', bytes: source }],
    options: { maxEdge, maxBytes, quality },
  });
};

/**
 * `@taucad/publish-ui`'s saved-preview producer with this app's session user, project thumbnail and API base. Mount
 * inside the project file-manager scope.
 *
 * The thumbnail is read by the open project's route key; the preview is saved under the cloud project it holds
 * (route-key cloud identity S7), and nothing is uploaded while that is not known.
 *
 * @param options - The project's route key, whether publication may begin, whether fresh captures are remembered, and
 *   whether this consumer backfills.
 * @returns The capture callback: hand it the bytes of a fresh local capture.
 */
export const usePublishCloudProjectPreview = (
  options: Readonly<{ routeKey: string; enabled: boolean; captureEnabled?: boolean; backfill?: boolean }>,
): ((bytes: Uint8Array<ArrayBuffer>) => void) => {
  const thumbnail = useProjectThumbnail(options.routeKey);
  const userId = useRevisionSessionUser()?.id;
  const { cloudProjectId } = useProject();

  const { routeKey: _routeKey, ...rest } = options;
  return usePublishCloudProjectPreviewWith({
    ...rest,
    projectId: cloudProjectId,
    userId,
    thumbnail,
    apiBaseUrl,
    encodeWebp,
  });
};
