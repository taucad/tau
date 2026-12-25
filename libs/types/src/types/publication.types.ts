import type { ProjectId } from '@taucad/project-core/project-id';
import type { ProjectShareAccessId, ProjectShareId, PublicationId } from '@taucad/project-core/publication-id';
import type { RevisionId } from '@taucad/project-core/revision-id';
import type { UserId } from '@taucad/project-core/user-id';
import type { InviteEmailOutcome } from '#constants/invite-email.constants.js';

/**
 * Denormalized creator snapshot persisted on publication rows for viewer reads (JSONB).
 *
 * @public
 */
export type PublicationOwnerSnapshot = {
  id: UserId;
  name: string;
  /** Avatar URL — omitted when absent. */
  image?: string;
};

/**
 * Stored publication visibility tier (`TEXT`).
 */
/** @public */
export type VisibilityTier = 'private' | 'public';

/** @public */
export type PublicationVisibility = VisibilityTier;

/** @public */
export type PublicationRecord = {
  id: PublicationId;
  projectId: ProjectId;
  ownerId: UserId;
  parentPublicationId?: PublicationId;
  visibility: PublicationVisibility;
  manifestKey: string;
  ogImageKey?: string;
  thumbnailKey?: string;
  runtimePin: string;
  /** The runtime kernels the publish found, by the id each kernel's author gave it (`KernelPlugin.id`). */
  kernels: string[];
  entryPath: string;
  title: string;
  description?: string;
  forkCount: number;
  viewCount: number;
  ownerSnapshot?: PublicationOwnerSnapshot;
  createdAt: Date;
  unpublishedAt?: Date;
};

/* oxlint-disable typescript-eslint/no-restricted-types -- the cloud link wire format uses null */

/**
 * One invited address on a private cloud link (`project_share_access`).
 *
 * @public
 */
export type ProjectShareAccessGrant = {
  /** `sga_<21>`. */
  id: ProjectShareAccessId;
  recipientEmail: string;
  status: 'active' | 'revoked';
  createdAt: string;
  revokedAt: string | null;
  /** Mail to this recipient cannot be delivered; the reason is not disclosed. */
  notDelivered?: boolean;
};

/**
 * A project's one stable cloud link as its owner sees it: the `share` of
 * `GET /v1/projects/:id/share`, and the answer of `PATCH /v1/projects/:id/share`.
 *
 * @public
 */
export type ProjectShare = {
  /** `shr_<21>`, the reference in `/s/tau~shr_…`. */
  id: ProjectShareId;
  /** The link to copy, the same across publishes. */
  url: string;
  /** Who can open the link. */
  visibility: PublicationVisibility;
  /** `stopped` after Stop sharing; the next publish turns the same link back on. */
  status: 'active' | 'stopped';
  stoppedAt: string | null;
  /** When the link last changed what it shows. */
  publishedAt: string | null;
  /**
   * The version the link shows. Compare `revisionId` with the head to tell whether there are unpublished changes; it is
   * empty when the stored version names no commit.
   */
  currentVersion: { publicationId: PublicationId; tag: string; revisionId: RevisionId | '' } | null;
  access: { grants: ProjectShareAccessGrant[] };
};

/**
 * `GET /v1/projects/:id/share`: the project and its link, `null` before its first publish.
 *
 * @public
 */
export type ProjectShareEnvelope = {
  project: { id: ProjectId; name: string | null; description: string | null };
  share: ProjectShare | null;
};

/**
 * `POST /v1/publications` answer: the version's id and links, the project's cloud link and the version's tag.
 *
 * @public
 */
export type PublishResponseBody = {
  id: PublicationId;
  urls: { view: string; share: string; og: string; thumbnail: string };
  share: { id: ProjectShareId; url: string; visibility: PublicationVisibility };
  version: { tag: string };
};

/**
 * `POST /v1/projects/:id/share/access` answer: the grant and what happened to its email.
 *
 * @public
 */
export type ProjectShareAccessInviteResponse = ProjectShareAccessGrant & { email: InviteEmailOutcome };

/* oxlint-enable typescript-eslint/no-restricted-types -- end of the cloud link wire types */
