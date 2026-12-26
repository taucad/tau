import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';
import { z } from 'zod';

/** The digest a file carries until its bytes exist. A listed model may not hold one. */
const placeholderDigest = '0'.repeat(64);

const wrapSchema = z.tuple([z.string(), z.string()]);

const deviceModelFileSchema = z.object({
  path: z
    .string()
    .regex(/^\w[\w.-]*$/u)
    .describe('The file name on the device; it has no folders'),
  bytes: z.int().positive().describe('The exact length'),
  sha256: z
    .string()
    .regex(/^[\da-f]{64}$/u)
    .describe('The digest, which is also its name in the dependency buckets: `blobs/sha256/<sha256>`'),
});

/** One language model that a device can download and run. */
export const deviceModelSchema = z
  .object({
    id: modelRouteIdSchema
      .refine((id) => /^device-[a-z\d]+(?:[.-][a-z\d]+)*$/u.test(id), 'A device model id begins `device-`')
      .describe('Never reused for different weights'),
    name: z.string().min(1).describe('The name people see'),
    description: z.string().min(1).describe('One sentence for people: what the model is good for'),
    maker: z.string().min(1).describe('Who trained the model'),
    revision: z.int().positive().describe('Rises by one whenever `files` change'),
    runtime: z.string().min(1).describe('What runs the model; an app offers only the runtimes it has'),
    tokenizer: z.string().min(1).describe('The kind of tokenizer; an app offers only the kinds it has'),
    context: z.int().positive().describe('Tokens for the prompt and the reply together'),
    chat: z
      .object({
        system: wrapSchema,
        user: wrapSchema,
        assistant: wrapSchema,
        stop: z.array(z.string().min(1)).min(1).describe('What ends a reply'),
      })
      .describe('The opening and closing text of each role'),
    files: z.array(deviceModelFileSchema).min(1).describe('In download order, small files first'),
    needs: z.object({
      memory: z.int().positive().describe('Bytes the model needs while it answers at full `context`'),
      build: z.int().nonnegative().describe('The lowest app build number that can run it'),
      system: z
        .string()
        .regex(/^\d+\.\d+$/u)
        .describe('The lowest iOS version'),
    }),
    licence: z.object({
      name: z.string().min(1),
      file: z.string().min(1).describe('The path of the licence text in `files`'),
      notice: z.string().min(1).describe('Who made and who converted the model'),
    }),
    source: z.string().min(1).describe('Where the weights came from, at a fixed commit'),
    listed: z.boolean().describe('False hides the model from people who do not have it'),
  })
  .refine(({ files }) => new Set(files.map(({ path }) => path)).size === files.length, {
    error: 'A model names each file once',
    path: ['files'],
  })
  .refine(({ files, licence }) => files.some(({ path }) => path === licence.file), {
    error: 'The licence text is one of the files',
    path: ['licence', 'file'],
  })
  .refine(({ files, listed }) => !listed || files.every(({ sha256 }) => sha256 !== placeholderDigest), {
    error: 'A listed model has the real digest of every file',
    path: ['listed'],
  });

/** What `GET /v1/device-models` answers. */
export const deviceModelCatalogueSchema = z.object({
  schema: z.literal(1).describe('An app ignores a list whose number it does not know'),
  models: z
    .array(deviceModelSchema)
    .refine((models) => new Set(models.map(({ id }) => id)).size === models.length, 'Each model is listed once'),
});

export type DeviceModelCatalogue = z.infer<typeof deviceModelCatalogueSchema>;
