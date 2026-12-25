import { usePublishCloudProjectPreview as usePublishCloudProjectPreviewWith } from '@taucad/publish-ui/hooks/use-publish-cloud-project-preview';
import { useRevisionSessionUser } from '@taucad/revisions-ui/lib/revision-actor';
import { ENV } from '#environment.config.js';
import { useProject } from '#hooks/use-project.js';
import { useProjectThumbnail } from '#hooks/use-project-thumbnail.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

/* Read when an upload is sent, as before the hook moved. */
const apiBaseUrl = (): string => ENV.TAU_API_URL;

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
  options: Readonly<{ routeKey: WorkingCopyId; enabled: boolean; captureEnabled?: boolean; backfill?: boolean }>,
): ((bytes: Uint8Array<ArrayBuffer>) => void) => {
  const thumbnail = useProjectThumbnail(options.routeKey);
  const userId = useRevisionSessionUser()?.id;
  const { cloudProjectId } = useProject();

  const { routeKey: _routeKey, ...rest } = options;
  return usePublishCloudProjectPreviewWith({ ...rest, projectId: cloudProjectId, userId, thumbnail, apiBaseUrl });
};
