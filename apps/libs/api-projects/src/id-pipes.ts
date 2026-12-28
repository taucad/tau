/*
 * Route params that hold an id are parsed where they enter (TypeScript policy § 14): a handler receives the kind, and
 * a value that is not one is refused before any lookup. A project id that is not one is a client error; a link or
 * publication id that is not one is answered exactly as an unknown one is, so a malformed address reveals nothing.
 *
 * Deletion deliberately does not use `projectIdPipe`: `projectRepositoryIdPipe` parses the lenient repository id,
 * so a project stored under an older id format can still be deleted. It is the recovery path for those rows; do
 * not tighten it in a later sweep.
 */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { HttpException, PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { publicationApiCode } from '@taucad/types/constants';
import { projectRepositoryIdSchema } from '@taucad/api-git-core/project-repository-id';
import type { ProjectRepositoryId } from '@taucad/api-git-core/project-repository-id';
import { projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import {
  projectShareAccessIdSchema,
  projectShareIdSchema,
  publicationIdSchema,
} from '@taucad/project-core/publication-id';
import type { ProjectShareAccessId, ProjectShareId, PublicationId } from '@taucad/project-core/publication-id';

/** A pipe that parses a route param into its kind; a test calls `transform` with the value alone. */
type IdPipe<Kind> = PipeTransform<string, Kind> & { readonly transform: (value: string) => Kind };

const idPipe = <Kind extends string>(schema: z.ZodType<Kind, string>, refuse: () => HttpException): IdPipe<Kind> => ({
  transform: (value: string): Kind => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw refuse();
    }
    return parsed.data;
  },
});

/** A route's project id; anything else is `400 PROJECT_ID_INVALID`. */
export const projectIdPipe: IdPipe<ProjectId> = idPipe(
  projectIdSchema,
  () => new BadRequestException({ code: 'PROJECT_ID_INVALID', message: 'Not a project id' }),
);

/** The project and invited address a collaborator route names. */
export type ProjectInvitee = Readonly<{ projectId: ProjectId; email: string }>;

/** A collaborator route's whole path: its project id as {@link projectIdPipe} parses it, and the address as sent. */
export const projectInviteePipe: PipeTransform<Readonly<Record<'projectId' | 'email', string>>, ProjectInvitee> = {
  transform: ({ projectId, email }) => ({ projectId: projectIdPipe.transform(projectId), email }),
};

/**
 * The deletion routes' project id: a repository id, so a project stored under an older id format can still be deleted.
 * Anything else is the same `400 PROJECT_ID_INVALID`.
 */
export const projectRepositoryIdPipe: IdPipe<ProjectRepositoryId> = idPipe(
  projectRepositoryIdSchema,
  () => new BadRequestException({ code: 'PROJECT_ID_INVALID', message: 'Not a project id' }),
);

/** A route's link id (`/v1/shares/:shareId`); anything else is the unknown link's `404`. */
export const shareIdPipe: IdPipe<ProjectShareId> = idPipe(
  projectShareIdSchema,
  () => new NotFoundException({ code: publicationApiCode.NOT_FOUND, message: 'Link not found' }),
);

/** A route's publication id (`/v1/publications/:id/…`); anything else is the unknown publication's `404`. */
export const publicationIdPipe: IdPipe<PublicationId> = idPipe(
  publicationIdSchema,
  () => new NotFoundException({ code: publicationApiCode.NOT_FOUND, message: 'Publication not found' }),
);

/**
 * A route's link access grant id (`/v1/projects/:id/share/access/:accessId`); anything else is the unknown grant's
 * `404`, with the body `revokeProjectShareAccess` answers for one.
 */
export const accessIdPipe: IdPipe<ProjectShareAccessId> = idPipe(
  projectShareAccessIdSchema,
  () => new NotFoundException({ code: publicationApiCode.NOT_FOUND, message: 'Link access grant not found' }),
);
