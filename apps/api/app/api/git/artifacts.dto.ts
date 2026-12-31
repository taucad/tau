import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { artifactIdSchema } from '@taucad/api-git-core/git-ids';
import type { ProjectRole } from '@taucad/api-projects/collaboration/project-access.service';
import type { ProjectId } from '@taucad/project-core/project-id';

/** An artifact as tau-git has it. The key stays in the API, which makes the link of it. */
export const heldArtifactSchema = z.object({
  id: artifactIdSchema,
  title: z.string(),
  path: z.string(),
  commit: z.string(),
  number: z.number().int(),
  publishedAt: z.string(),
  key: z
    .string()
    .regex(/^[0-9a-f]{32}$/u)
    .optional(),
});

const filesSchema = z.array(z.object({ path: z.string(), bytes: z.number().int() }));

export const heldArtifactsSchema = z.object({ artifacts: z.array(heldArtifactSchema) });

export const openArtifactSchema = heldArtifactSchema.extend({ files: filesSchema });

/** All that somebody with the link is told. Anything else tau-git might say is dropped here. */
export const visitedArtifactSchema = z.object({
  title: z.string(),
  number: z.number().int(),
  publishedAt: z.string(),
  files: filesSchema,
});

export const publishArtifactSchema = z.object({
  title: z.string().min(1).max(200),
  /** The file or folder, from the top of the project. */
  path: z.string().min(1).max(1024),
  /** The version, which must be in Tau already. */
  commit: z.string().regex(/^[0-9a-f]{40}$/u),
  /** The number it replaces. Absent for a new artifact. */
  replaces: z.number().int().positive().optional(),
});

export class PublishArtifactDto extends createZodDto(publishArtifactSchema) {}

/** An artifact as a member of the project sees it. */
export type ArtifactView = Omit<z.infer<typeof heldArtifactSchema>, 'key'> & {
  /** Where anyone can open it. Only while it is shared. */
  readonly link?: string;
};

/** An artifact among those of all projects. */
export type AccountArtifact = ArtifactView & {
  readonly project: { readonly id: ProjectId; readonly name: string; readonly role: ProjectRole };
};

/** All artifacts of all projects that somebody may read, and the projects of which that is not known now. */
export type AccountArtifacts = {
  readonly artifacts: readonly AccountArtifact[];
  readonly unread: ReadonlyArray<{ readonly id: ProjectId; readonly name: string }>;
};

export type ArtifactFiles = { readonly files: z.infer<typeof filesSchema> };

export type VisitedArtifact = z.infer<typeof visitedArtifactSchema>;
