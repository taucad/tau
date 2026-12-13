import { z } from 'zod';
import { rootedFilePathSchema } from '#schemas/rooted-path.schema.js';
import { modelRenderSchema } from '#schemas/tools/export-model.tool.schema.js';
import { screenshotStoredImageSchema } from '#schemas/tools/screenshot.tool.schema.js';

/** The most files one hand-over carries: the largest set one card shows without becoming a file browser. @public */
export const sendFilesMaxFiles = 12;

/** The most labelled views one hand-over carries; views are pictures, not files, and have their own limit. @public */
export const sendFilesMaxViews = 12;

/**
 * A capture's stored reference, `attachments/<sha256>.<png|webp>`: the exact form `screenshot` stores and returns to an
 * external agent as `path`. Reused, not restated, so the two cannot drift.
 * @public
 */
export const captureReferenceSchema = screenshotStoredImageSchema.shape.path;

/**
 * Whether a delivered path is a capture's stored reference rather than a project path. The capture form wins: a
 * project file at a top-level `attachments/<64 hex>.png|webp` cannot be sent by that path.
 *
 * @param path - A `files[].path` or `views[].path` of a `send_files` call.
 * @returns True for a capture reference.
 * @public
 */
export const isCaptureReference = (path: string): boolean => captureReferenceSchema.safeParse(path).success;

/**
 * A path `send_files` takes, in `files` and in `views`: a capture's stored reference or a project-relative path, read
 * by its form.
 * @public
 */
export const deliveredPathSchema = z.union([captureReferenceSchema, rootedFilePathSchema]);

/** Person-visible: the line the person reads above the files (agent prose policy, rule 16). */
const captionSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .describe(
    'What the person is getting, in their words; the person reads it above the files. One line of plain text: never a path, a tool or a format the file name already shows.',
  );

/**
 * The part a file or a view belongs to: the model source it came from. A grouping key, never shown. It places a view
 * over its part's files when views show more than one part, and two files of different sources are never one part.
 */
const partSourceSchema = rootedFilePathSchema.describe(
  'The model source file this belongs to, the targetFile given to export_model or screenshot. It places views over their part when views show several parts; files of different sources are never shown as one part.',
);

/** Person-visible: what one labelled view shows (agent prose policy, rule 16). */
const viewLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .describe('What this view shows, in the person’s words, such as "Magnet pocket, underside". Plain text.');

/**
 * A labelled view: a picture on the card that points at one feature, a capture or a project image. Not a delivered
 * file: not in "Download all" and not counted against the files' twelve.
 * @public
 */
export const sendFilesViewSchema = z
  .object({
    path: deliveredPathSchema.describe(
      'A capture reference, attachments/<sha256>.png, from screenshot, or a project image such as a drawing.',
    ),
    label: viewLabelSchema,
    source: partSourceSchema.optional(),
  })
  .strict();

/** @public */
export const sendFilesInputSchema = z
  .object({
    caption: captionSchema,
    files: z
      .array(
        z
          .object({
            path: deliveredPathSchema.describe(
              'A project-relative file path, such as an artifactPath from export_model, or a capture reference, attachments/<sha256>.png, from screenshot.',
            ),
            source: partSourceSchema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(sendFilesMaxFiles)
      .describe('Every file of one hand-over, in the order the person should read them.'),
    views: z
      .array(sendFilesViewSchema)
      .min(1)
      .max(sendFilesMaxViews)
      .optional()
      .describe('Captures or project images that point out features, in the order the person should see them.'),
  })
  .strict();

/**
 * A project file's receipt entry: an `export_model` file entry with `artifactPath` as `path`, and the model's render
 * when one exists or was made on send.
 * @public
 */
export const sentProjectFileSchema = z
  .object({
    path: rootedFilePathSchema,
    name: z.string().min(1),
    mimeType: z.string().min(1),
    byteLength: z.number().int().nonnegative(),
    render: modelRenderSchema.optional(),
  })
  .strict();

/** A capture's receipt entry: its form is checked, its bytes are not, so it carries no size. @public */
export const sentCaptureSchema = z
  .object({
    path: captureReferenceSchema,
    name: z.string().min(1),
    mimeType: z.enum(['image/png', 'image/webp']),
  })
  .strict();

/**
 * The receipt: what the handler found for each file, in call order. The caption, views, labels and sources are not
 * echoed; the card reads them from the call's input.
 * @public
 */
export const sendFilesOutputSchema = z
  .object({ files: z.array(z.union([sentProjectFileSchema, sentCaptureSchema])).min(1) })
  .strict();

/** @public */
export type SendFilesInput = z.infer<typeof sendFilesInputSchema>;
/** @public */
export type SendFilesView = z.infer<typeof sendFilesViewSchema>;
/** @public */
export type SentProjectFile = z.infer<typeof sentProjectFileSchema>;
/** @public */
export type SentCapture = z.infer<typeof sentCaptureSchema>;
/** @public */
export type SendFilesOutput = z.infer<typeof sendFilesOutputSchema>;
