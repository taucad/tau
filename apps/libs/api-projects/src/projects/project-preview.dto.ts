import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { projectPreviewMaximumBytes } from '@taucad/api-git-core/project-preview-key';

/** The media type of a preview upload whose body is the image itself. */
export const projectPreviewContentType = 'image/webp';

/**
 * `PUT /v1/projects/:projectId/preview`. The body is the WebP itself, which the route's parser hands over as `image`.
 * An app from before that sends JSON with the same bytes in base64; installed desktop apps outlive a deploy.
 */
export const projectPreviewSchema = z.object({
  image: z.union([
    z.instanceof(Uint8Array<ArrayBuffer>),
    z
      .string()
      .min(1)
      .max(Math.ceil(projectPreviewMaximumBytes / 3) * 4)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/u)
      .refine((image) => Buffer.from(image, 'base64').toString('base64') === image, 'Invalid preview encoding')
      .transform((image) => new Uint8Array(Buffer.from(image, 'base64'))),
  ]),
});
export class ProjectPreviewDto extends createZodDto(projectPreviewSchema) {}
