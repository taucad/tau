import { z } from 'zod';
import { rootedFilePathSchema } from '#schemas/rooted-path.schema.js';
import { kernelIssueSchema } from '#schemas/tools/issue.schema.js';
import { parameterOverridesSchema } from '#schemas/tools/parameter.tool.schema.js';
import { sourceRevisionSchema } from '#schemas/tools/source-revision.schema.js';

/**
 * Person-visible: the name of a one-file export without its extension (agent prose policy, rule 16). It names the
 * file on every surface, so two exports of one source can be told apart (chat file send naming blueprint, N2).
 * @public
 */
export const exportNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((name) => !/[/\\:*?"<>|\p{Cc}]/u.test(name) && !name.startsWith('.'), {
    message: 'A name is plain words: no path, no leading dot and none of / \\ : * ? " < > |.',
  })
  .describe(
    "The file's name without its extension (the export adds it), in the person's words, such as roof or dollhouse-body. Give one whenever a source makes more than one file the person gets.",
  );

/** @public */
export const exportModelInputSchema = z
  .object({
    targetFile: rootedFilePathSchema.describe('Project-relative CAD source file to export.'),
    to: z.string().min(1).describe('A declared export ID or unambiguous reachable file extension without a dot.'),
    options: z
      .any()
      .describe('JSON object of options for the chosen export or route.')
      .pipe(z.record(z.string(), z.json()))
      .optional(),
    content: z
      .object({
        includeEdges: z.boolean().optional().describe('true adds the visible edge lines as line geometry.'),
        includeTopology: z
          .boolean()
          .optional()
          .describe('true embeds the CAD topology (components and mechanism) in a GLB or glTF.'),
      })
      .strict()
      .optional()
      .describe('What the export carries besides geometry; a route that cannot carry a key set to true refuses it.'),
    parameters: parameterOverridesSchema.optional(),
    name: exportNameSchema.optional(),
  })
  .strict();

/**
 * What the exported files say about themselves, read from their bytes: the facts a manufacturing deliverable is
 * checked against. A fact the format does not carry, or that could not be read, is absent.
 * @public
 */
export const exportValidationSchema = z
  .object({
    units: z
      .string()
      .max(16)
      .optional()
      .describe('Length unit the file declares: m for GLB, the STEP length unit such as mm or in; STL declares none.'),
    triangles: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe('Triangles in a GLB or in every STL file of the export, each mesh counted once.'),
    watertight: z
      .boolean()
      .optional()
      .describe(
        'GLB or STL: true when every mesh is closed, each edge shared by exactly two triangles once coincident vertices are merged.',
      ),
    solids: z.number().int().nonnegative().optional().describe('BRep solids in a STEP file.'),
  })
  .strict();

/**
 * A model's render: the WebP `export_model` writes beside its primary file, or `send_files` writes in its own call's
 * directory for a delivered model that had none. The card reads one shape from either.
 * @public
 */
export const modelRenderSchema = z
  .object({ path: rootedFilePathSchema.describe('Project-relative path of the WebP render, under .tau/artifacts/.') })
  .strict();

/** @public */
export const exportModelOutputSchema = z.object({
  to: z.string().describe('The requested export target.'),
  exportId: z.string().describe('The declared export ID resolved for this request.'),
  files: z
    .array(
      z.object({
        name: z
          .string()
          .describe("Relative file name: a one-file export takes its source's name, a set keeps the producer's names."),
        artifactPath: rootedFilePathSchema.describe('Project-relative persisted path under .tau/artifacts/.'),
        mimeType: z.string().describe('MIME type of the exported file.'),
        byteLength: z.number().int().nonnegative(),
      }),
    )
    .min(1)
    .describe('Ordered files, primary first, followed by required companions.'),
  render: modelRenderSchema.optional().describe('A WebP picture of the exported model, when one could be rendered.'),
  validation: exportValidationSchema.optional().describe('Facts read from the exported GLB, STL or STEP bytes.'),
  warnings: z.array(kernelIssueSchema).optional(),
  sourceRevision: sourceRevisionSchema.optional().describe('Digests of the pinned source exported.'),
  projectRoot: z
    .string()
    .min(1)
    .optional()
    .describe('Absolute project root targetFile and artifactPath resolve against.'),
});

/** @public */
export type ExportModelInput = z.infer<typeof exportModelInputSchema>;
/** @public */
export type ExportModelOutput = z.infer<typeof exportModelOutputSchema>;
/** @public */
export type ModelRender = z.infer<typeof modelRenderSchema>;
/** @public */
export type ExportValidation = z.infer<typeof exportValidationSchema>;
