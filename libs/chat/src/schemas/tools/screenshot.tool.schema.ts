import { z } from 'zod';
import { workbenchViewIdSchema } from '@taucad/workbench';
import { rootedFilePathSchema } from '#schemas/rooted-path.schema.js';
import { sourceRevisionSchema } from '#schemas/tools/source-revision.schema.js';
import { parameterOverridesSchema } from '#schemas/tools/parameter.tool.schema.js';
import { capturePoseSchema } from '#schemas/tools/pose-model.tool.schema.js';

/** The axis-aligned planes a screenshot section can cut along, named as `arrange_workbench` names them. @public */
export const screenshotSectionPlanes = ['xy', 'xz', 'yz'] as const;

const sectionPlane = z
  .enum(screenshotSectionPlanes)
  .describe('xy is a horizontal cut (normal Z); xz has normal Y; yz has normal X.');
const sectionOffset = z
  .number()
  .describe("The plane's position along its normal axis. Metres in tau:root: 0.006 is 6 mm.");
const sectionKeep = z
  .enum(['negative', 'positive'])
  .describe(
    'The side to retain along the normal axis: negative keeps coordinates at or below offset. Defaults to the side whose cut face looks at the isometric camera.',
  );

/**
 * One axis-aligned section cut through a 3D view, in metres in `tau:root` (Z-up), the frame `arrange_workbench`
 * writes its cuts in. The renderer clips surfaces and lines and caps the cut. `offsetMm`, the deprecated millimetre
 * spelling, was removed in 0.1.0-beta.9 and is refused.
 * @public
 */
export const screenshotSectionSchema = z
  .object({ plane: sectionPlane, offset: sectionOffset, keep: sectionKeep.optional() })
  .strict();
/** A section: its offset is metres. @public */
export type ScreenshotSection = z.infer<typeof screenshotSectionSchema>;

/** Canonical camera angles produced by screenshot capture of a 3D view. @public */
export const screenshotAngleSchema = z.enum(['isometric', 'front', 'back', 'right', 'left', 'top', 'bottom']);
/** @public */
export type ScreenshotAngle = z.infer<typeof screenshotAngleSchema>;

/**
 * Whether a capture asks only for the default isometric image.
 *
 * @param angles - The parsed `angles` of a screenshot input.
 * @returns `true` for `['isometric']`.
 * @public
 */
export const isDefaultCaptureAngles = (angles: readonly ScreenshotAngle[]): boolean =>
  angles.length === 1 && angles[0] === 'isometric';

/**
 * The camera angles one capture of a 3D view draws, each once, as one batch in the order given. `['isometric']` is the
 * default; the six orthographic angles are named when all are wanted. It replaced `mode` with no alias (chat file
 * delivery blueprint, R14 and R17): `single` is `['isometric']`, `multi_angle` the six orthographic angles.
 * @public
 */
export const screenshotAnglesSchema = z
  .array(screenshotAngleSchema)
  .min(1)
  .max(screenshotAngleSchema.options.length)
  .refine((angles) => new Set(angles).size === angles.length, 'Name each angle once.')
  .default(['isometric'])
  .describe('Camera angles for a 3D view, one image each in this order. Default ["isometric"].');

/**
 * Input schema for screenshot tool.
 * @public
 */
export const screenshotInputSchema = z
  .object({
    angles: screenshotAnglesSchema,
    targetFile: rootedFilePathSchema
      .optional()
      .describe(
        'Source file path of the geometry unit to screenshot (e.g. "main.ts", "lib/bracket.scad"). Required unless workbenchView names a view.',
      ),
    workbenchView: workbenchViewIdSchema
      .optional()
      .describe(
        'A view id arrange_workbench wrote (.tau/workbench/views/<id>.json): capture its file, kernel view, camera, field of view, section cuts and display, as the viewer shows them.',
      ),
    view: z.string().optional().describe('A view ID offered by evaluate_model; omit for the default view.'),
    instance: z.string().optional().describe('A sheet or drawing ID offered under that view; omit for the first.'),
    options: z
      .any()
      .describe('JSON object of options declared by the selected view.')
      .pipe(z.record(z.string(), z.json()))
      .optional(),
    section: screenshotSectionSchema.optional().describe('Cut a 3D view open along one axis plane.'),
    includeEdges: z
      .boolean()
      .optional()
      .describe('true draws edge lines over a 3D view, false leaves them out; a view without edge lines refuses true.'),
    parameters: parameterOverridesSchema.optional(),
    pose: capturePoseSchema.optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.workbenchView === undefined) {
      if (input.targetFile === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['targetFile'],
          message: 'Give targetFile, or workbenchView to capture a view arrange_workbench saved.',
        });
      }
      return;
    }
    const conflicting = (['view', 'instance', 'options', 'section'] as const).filter((key) => input[key] !== undefined);
    for (const key of conflicting) {
      context.addIssue({
        code: 'custom',
        path: [key],
        message: `workbenchView carries its own ${key === 'section' ? 'section cuts' : 'kernel view, instance and options'}; omit ${key}, or capture without workbenchView.`,
      });
    }
    if (!isDefaultCaptureAngles(input.angles)) {
      context.addIssue({
        code: 'custom',
        path: ['angles'],
        message: "workbenchView captures the view's own camera; omit angles, or capture angles without workbenchView.",
      });
    }
  });
/** @public */
export type ScreenshotInput = z.infer<typeof screenshotInputSchema>;

/** A capture's stored reference in its chat, `attachments/<sha256>.<png|webp>`. */
const captureReferencePathSchema = z
  .string()
  .regex(/^attachments\/[\da-f]{64}\.(?:png|webp)$/u)
  .describe('Chat attachment reference');

/**
 * Screenshot image entry, with its bytes inline. `path` is the reference the agent host names the capture by once it
 * has the bytes, before it stores them. `cardPicture` is the same view drawn in the delivery card's look, which the
 * host stores beside the capture and never shows the model.
 * @public
 */
export const screenshotImageSchema = z
  .object({
    view: z.string().describe('Kernel view ID captured.'),
    instance: z.string().optional().describe('Captured sheet or drawing ID.'),
    angle: screenshotAngleSchema.optional().describe('Camera angle for a 3D view only.'),
    dataUrl: z.string().describe('Base64 data URL of the captured image'),
    path: captureReferencePathSchema.optional(),
    cardPicture: z
      .object({ dataUrl: z.string().describe('Base64 data URL of the card picture') })
      .strict()
      .optional(),
  })
  .strict();

/** A persisted image returned to an external agent without inline image bytes. @public */
export const screenshotArtifactImageSchema = z
  .object({
    view: z.string().describe('Kernel view ID captured.'),
    instance: z.string().optional().describe('Captured sheet or drawing ID.'),
    angle: screenshotAngleSchema.optional().describe('Camera angle for a 3D view only.'),
    path: captureReferencePathSchema,
    absolutePath: z.string().min(1).describe('Local image path readable by the agent image viewer'),
    mimeType: z.enum(['image/png', 'image/webp']),
    byteLength: z.number().int().positive(),
    sha256: z.string().regex(/^[\da-f]{64}$/u),
  })
  .strict();

/**
 * A capture the agent host stored as a chat attachment; a model request restores its bytes and names `path`.
 * `cardPicture` names the card picture stored beside it: the same view, cuts, pose and display in the delivery card's
 * look. It is never restored into a model request and never in the MCP result; it is absent for a 2D view, a capture
 * stored before it existed, or a card picture that failed or ran past its budget.
 * @public
 */
export const screenshotStoredImageSchema = screenshotArtifactImageSchema
  .omit({ absolutePath: true })
  .extend({ cardPicture: z.object({ path: captureReferencePathSchema }).strict().optional() })
  .strict();

/** MCP screenshot result: full bytes live in the chat attachment, not the tool response. @public */
export const screenshotMcpOutputSchema = z
  .object({
    images: z.array(screenshotArtifactImageSchema).min(1),
    sourceRevision: sourceRevisionSchema.optional(),
    message: z.string().optional(),
    projectRoot: z.string().min(1).optional(),
  })
  .strict();

/**
 * Output schema for screenshot tool.
 * @public
 */
export const screenshotOutputSchema = z
  .object({
    images: z
      .array(z.union([screenshotImageSchema, screenshotArtifactImageSchema, screenshotStoredImageSchema]))
      .min(1)
      .describe('Array of captured screenshot images'),
    sourceRevision: sourceRevisionSchema
      .optional()
      .describe('Digests of the source the captured geometry was computed from (R4).'),
    message: z.string().optional().describe('What the images leave out of the viewer, such as a section cut.'),
    projectRoot: z.string().min(1).optional().describe('Absolute project root targetFile resolved against.'),
  })
  .strict();
/** @public */
export type ScreenshotOutput = z.infer<typeof screenshotOutputSchema>;
