/** Strict per-target image transcoder export schemas. */

import { z } from 'zod';
import { quantity, quantityKinds } from '@taucad/runtime/transcoder';
import type { FileExtension } from '@taucad/runtime/types';
import {
  renderImageAnnotatedMinDimension,
  renderImageAmbientRange,
  renderImageBackgroundPattern,
  renderImageDimensionRange,
  renderImageEnvironmentIntensityRange,
  renderImageExposureRange,
  renderImageLabelMaxLength,
  renderImageLabelPattern,
  renderImageBloomRadiusRange,
  renderImageBloomStrengthRange,
  renderImageEmitterLightGainRange,
  renderImageEmitterThresholdRange,
  renderImageEnvironmentCardFeatherRange,
  renderImageEnvironmentCardRoundnessRange,
  renderImageEnvironmentCardSizeRange,
  renderImageLightColorRange,
  renderImageLineWidthRange,
  renderImageMarginRange,
  renderImageMaxEnvironmentCards,
  renderImageMaxGradientStops,
  renderImageMaxLights,
  renderImageMaxPositionalLights,
  renderImageMaxSections,
  renderImageQualityRange,
  renderImageRadianceRange,
  renderImageRigExtentRange,
  renderImageVerticalFieldOfViewRange,
  renderImageViewIdPattern,
  renderImageZoomRange,
} from 'nanoraster';

const minimumVectorLength = 1e-6;
const worldAxisSchema = z.enum(['+x', '-x', '+y', '-y', '+z', '-z']);
const worldSchema = z
  .object({
    up: worldAxisSchema.default('+z'),
    forward: worldAxisSchema.default('-y'),
    unit: z.enum(['meter', 'millimeter']).default('meter'),
  })
  .strict()
  .superRefine((world, context) => {
    const vector = (axis: z.output<typeof worldAxisSchema>): readonly [number, number, number] => {
      const sign = axis.startsWith('+') ? 1 : -1;
      return axis.endsWith('x') ? [sign, 0, 0] : axis.endsWith('y') ? [0, sign, 0] : [0, 0, sign];
    };
    if (world.up[1] === world.forward[1]) {
      context.addIssue({ code: 'custom', path: ['forward'], message: 'Up and forward must use distinct axes' });
      return;
    }
    const up = vector(world.up);
    const forward = vector(world.forward);
    const remaining = ['x', 'y', 'z'].find((axis) => axis !== world.up[1] && axis !== world.forward[1]);
    const remainingVector = vector(`+${remaining}` as z.output<typeof worldAxisSchema>);
    const determinant =
      remainingVector[0] * (up[1] * forward[2] - up[2] * forward[1]) +
      remainingVector[1] * (up[2] * forward[0] - up[0] * forward[2]) +
      remainingVector[2] * (up[0] * forward[1] - up[1] * forward[0]);
    if (determinant !== 1) {
      context.addIssue({
        code: 'custom',
        path: ['forward'],
        message: 'Up and forward must define a right-handed frame',
      });
    }
  });

// Output raster pixels: a dimensionless count Tau labels `px`.
const pixels = () => quantity({ unit: '1', space: 'linear', symbol: 'px' });
const ratio = () => quantity({ unit: '1', quantityKind: quantityKinds.dimensionlessRatio, space: 'linear' });

const hexColor = z.string().regex(renderImageBackgroundPattern, 'Expected #RRGGBB or #RRGGBBAA');
const finiteNumber = z.number();
const positiveNumber = finiteNumber.positive();
const cameraVectorSchema = z.tuple([finiteNumber, finiteNumber, finiteNumber]);
const nonZeroCameraVectorSchema = cameraVectorSchema.refine(
  (value) => Math.hypot(...value) >= minimumVectorLength,
  'Camera vector must have non-zero length',
);
const lightColorSchema = z.tuple([
  finiteNumber.min(renderImageLightColorRange[0]).max(renderImageLightColorRange[1]),
  finiteNumber.min(renderImageLightColorRange[0]).max(renderImageLightColorRange[1]),
  finiteNumber.min(renderImageLightColorRange[0]).max(renderImageLightColorRange[1]),
]);
// The viewer-parity rig of nanoraster (Tau charter W1): a camera-relative headlamp and an environment, bounded as
// nanoraster bounds them. Each field is required: a caller states every value rather than inheriting nanoraster's
// default (charter D4).
const headlampSchema = z
  .object({
    intensity: ratio()
      .min(renderImageLightColorRange[0])
      .max(renderImageLightColorRange[1])
      .describe('White linear radiance; 0 switches the headlamp off'),
    rightOffset: ratio()
      .min(renderImageRigExtentRange[0])
      .max(renderImageRigExtentRange[1])
      .describe('Camera-right offset in scene radii'),
    upOffset: ratio()
      .min(renderImageRigExtentRange[0])
      .max(renderImageRigExtentRange[1])
      .describe('Camera-up offset in scene radii'),
  })
  .strict()
  .describe('Camera-relative key light aimed two scene radii ahead of the camera: view direction [right, up, 2]');
const radianceSchema = ratio().min(renderImageRadianceRange[0]).max(renderImageRadianceRange[1]);
const cardSizeSchema = quantity({ unit: 'deg', quantityKind: quantityKinds.planeAngle, space: 'linear' })
  .min(renderImageEnvironmentCardSizeRange[0])
  .max(renderImageEnvironmentCardSizeRange[1]);
// The renderer (nanoraster) reads a card direction in single precision and normalizes it scale-safely, so, as its
// validator does, every component must be finite in single precision and only an all-zero vector is refused.
const cardDirectionSchema = cameraVectorSchema
  .refine(
    (value) => value.every((axis) => Number.isFinite(Math.fround(axis))),
    'Card direction components must be within single precision',
  )
  .refine((value) => value.some((axis) => Math.fround(axis) !== 0), 'Card direction must not be zero length');
const environmentCardSchema = z
  .object({
    direction: cardDirectionSchema.describe("View-space direction of the card's centre"),
    size: z.tuple([cardSizeSchema, cardSizeSchema]).describe('Angular width and height on the tangent plane'),
    radiance: radianceSchema.describe('Linear radiance the card adds over the surround and other cards'),
    roundness: ratio()
      .min(renderImageEnvironmentCardRoundnessRange[0])
      .max(renderImageEnvironmentCardRoundnessRange[1])
      .describe('Corner radius as a fraction of the smaller half extent: 0 sharp, 1 a stadium'),
    featherDegrees: quantity({ unit: 'deg', quantityKind: quantityKinds.planeAngle, space: 'linear' })
      .min(renderImageEnvironmentCardFeatherRange[0])
      .max(renderImageEnvironmentCardFeatherRange[1])
      .describe('Width of the soft edge inside the outline; 0 is a hard edge'),
    rollDegrees: quantity({ unit: 'deg', quantityKind: quantityKinds.planeAngle, space: 'linear' }).describe(
      'Turn about the direction, counter-clockwise as seen from the subject',
    ),
  })
  .strict();
const environmentIntensitySchema = ratio()
  .min(renderImageEnvironmentIntensityRange[0])
  .max(renderImageEnvironmentIntensityRange[1])
  .describe('Multiplier on environment radiance');
const environmentSchema = z.union([
  z.enum(['studio', 'room', 'none']),
  z
    .object({
      preset: z
        .enum(['studio', 'room'])
        .describe(
          "'room' is Three.js's neutral room; 'studio' is nanoraster's studio preset, the room in nanoraster 0.11",
        ),
      intensity: environmentIntensitySchema,
    })
    .strict(),
  z
    .object({
      surround: z
        .object({ zenith: radianceSchema, horizon: radianceSchema, nadir: radianceSchema })
        .strict()
        .describe('Radiance away from the cards, graded by elevation'),
      cards: z
        .array(environmentCardSchema)
        .max(renderImageMaxEnvironmentCards)
        .describe('Rounded, feathered cards added over the surround'),
      intensity: environmentIntensitySchema,
      space: z.literal('view').describe('The environment turns with the camera'),
    })
    .strict(),
]);
const lightingSchema = z.union([
  z.literal('studio').meta({ title: 'Studio' }),
  z
    .object({
      lights: z
        .array(
          z
            .object({
              direction: cameraVectorSchema.refine(
                (value) => Math.hypot(...value) >= minimumVectorLength,
                'Light direction must have non-zero length',
              ),
              color: lightColorSchema,
            })
            .strict(),
        )
        .max(renderImageMaxLights),
      headlamp: headlampSchema.optional(),
      ambient: ratio().min(renderImageAmbientRange[0]).max(renderImageAmbientRange[1]).optional(),
      environment: environmentSchema.optional(),
      space: z.enum(['view', 'world']).optional(),
      exposure: ratio().min(renderImageExposureRange[0]).max(renderImageExposureRange[1]).optional(),
    })
    .strict()
    .superRefine((rig, context) => {
      // A lit headlamp takes one of the rig's light slots, as nanoraster counts it.
      const capacity = renderImageMaxLights - (rig.headlamp && rig.headlamp.intensity > 0 ? 1 : 0);
      if (rig.lights.length > capacity) {
        context.addIssue({
          code: 'custom',
          path: ['lights'],
          message: `At most ${capacity} lights beside the headlamp`,
        });
      }
    })
    .meta({ title: 'Directional lights' }),
]);
// `falloffEndRatio`, `falloffRange`, `denoiseDepthTolerance`, `samples` and `resolutionScale` are nanoraster's viewer-parity GTAO
// controls (Tau charter W2), bounded as nanoraster bounds them.
const aoSchema = z
  .object({
    radiusPixels: pixels().min(1).max(128).optional(),
    intensity: ratio().min(0).max(8).optional(),
    distanceFalloff: ratio().min(0.01).max(1).optional(),
    falloffEndRatio: ratio()
      .min(0.1)
      .max(100)
      .optional()
      .describe('GTAO smooth-falloff end, by 3D sample distance, as a multiple of the world-space sampling radius'),
    falloffRange: ratio()
      .min(0.01)
      .max(1)
      .optional()
      .describe('Fraction of the falloff end over which a sample weight falls from 1 to 0'),
    denoiseDepthTolerance: ratio()
      .min(0.01)
      .max(10)
      .optional()
      .describe('Denoise and upsample plane-distance tolerance as a fraction of the sampling radius'),
    samples: z.number().int().min(1).max(64).optional().describe('Horizon samples per pixel'),
    resolutionScale: ratio()
      .min(0.25)
      .max(1)
      .optional()
      .describe('Estimate and denoise resolution as a fraction of the output size'),
  })
  .strict();
const toneMappingSchema = z.enum(['neutral', 'aces', 'linear', 'none']);
// Light sources, their glow and the lights derived from them, the Tau viewer's emitter rules (nanoraster 0.11).
const emittersSchema = z
  .object({
    threshold: ratio()
      .min(renderImageEmitterThresholdRange[0])
      .max(renderImageEmitterThresholdRange[1])
      .describe('A material is a light source when its peak emissive channel times strength reaches this'),
    lights: z
      .union([
        z.literal(false),
        z
          .object({
            gain: ratio()
              .min(renderImageEmitterLightGainRange[0])
              .max(renderImageEmitterLightGainRange[1])
              .describe('Multiplier on derived light intensity'),
            maxLights: z
              .number()
              .int()
              .min(0)
              .max(renderImageMaxPositionalLights)
              .describe('Most derived lights, strongest first'),
            patchDirectionality: ratio()
              .min(0)
              .max(1)
              .describe('Mean-normal fraction from which a source is a patch (spot) rather than a body (point)'),
          })
          .strict(),
      ])
      .describe('Point and spot lights derived from light sources; false derives none'),
  })
  .strict();
const bloomSchema = z.union([
  z.literal(false),
  z
    .object({
      strength: ratio().min(renderImageBloomStrengthRange[0]).max(renderImageBloomStrengthRange[1]),
      radius: ratio().min(renderImageBloomRadiusRange[0]).max(renderImageBloomRadiusRange[1]),
    })
    .strict(),
]);
const unitIntervalSchema = ratio().min(0).max(1);
// The Tau viewer's ground (nanoraster 0.11 `ground`), bounded as nanoraster validates it. Each part is `false` or every
// value stated.
const groundPartSchema = <const Shape extends z.ZodRawShape>(shape: Shape) =>
  z.union([z.literal(false), z.object(shape).strict()]);
const groundSchema = z.union([
  z.literal(false),
  z
    .object({
      color: hexColor.describe('Shadow and contact seam colour; its alpha scales both'),
      shadow: groundPartSchema({ opacity: unitIntervalSchema, gamma: ratio().min(0.1).max(10) }).describe(
        'The soft shadow of an overhead area light',
      ),
      contact: groundPartSchema({ opacity: unitIntervalSchema }).describe('The seam where the part meets the floor'),
      light: groundPartSchema({
        color: hexColor,
        opacity: unitIntervalSchema,
        falloff: ratio().min(0.01).max(100),
        minFalloff: ratio().min(0).max(10),
        extent: ratio().min(0).max(10),
      }).describe('A glow on the floor around the footprint'),
      occlusion: groundPartSchema({
        strength: unitIntervalSchema,
        falloff: ratio().min(0.001).max(10),
        upward: unitIntervalSchema,
      }).describe("Darkening of the model's surfaces near the floor"),
      pool: groundPartSchema({
        exposure: ratio().min(0).max(100),
        strength: ratio().min(0).max(4),
        extent: ratio().min(0.01).max(10),
      }).describe('Light from point and spot lights pooled on the floor'),
      grounded: ratio().min(0).max(1).describe("Diagonals from the origin's level within which a part stands on it"),
      floating: ratio().min(0).max(10).describe("Diagonals above the origin's level up to which it stays the floor"),
      horizonFade: quantity({ unit: 'deg', quantityKind: quantityKinds.planeAngle, space: 'linear' })
        .min(0.1)
        .max(90)
        .describe('Camera elevation either side of the floor over which it fades'),
    })
    .strict(),
]);
const gradientSchema = (color: z.ZodType<string>) =>
  z
    .object({
      kind: z.literal('linear'),
      angle: quantity({ unit: 'deg', quantityKind: quantityKinds.planeAngle, space: 'linear' }).describe(
        'Direction of the gradient line as CSS measures it: 180 runs top to bottom',
      ),
      stops: z
        .tuple(
          [
            z.object({ offset: unitIntervalSchema, color }).strict(),
            z.object({ offset: unitIntervalSchema, color }).strict(),
          ],
          z.object({ offset: unitIntervalSchema, color }).strict(),
        )
        .refine((stops) => stops.length <= renderImageMaxGradientStops, `At most ${renderImageMaxGradientStops} stops`)
        .refine(
          (stops) => stops.every((stop, index) => index === 0 || stop.offset >= stops[index - 1]!.offset),
          'Gradient stop offsets must not decrease',
        ),
    })
    .strict()
    .meta({ title: 'Linear gradient' });
const defaultImageLighting = {
  lights: [
    { direction: [1, 1, 1], color: [2.5, 2.5, 2.5] },
    { direction: [2.3, 0, 3], color: [1, 1, 1] },
  ],
  ambient: 0.13,
  environment: 'studio',
  space: 'view',
  exposure: 0.5,
} satisfies z.output<typeof lightingSchema>;
const imageExportModeSchema = z.enum(['single', 'batch']);
const imageLabelSchema = z
  .string()
  .min(1, 'Label must not be empty')
  .max(renderImageLabelMaxLength, `Label must contain at most ${renderImageLabelMaxLength} characters`)
  .refine((label) => label.trim().length > 0, 'Label must not contain only whitespace')
  .regex(renderImageLabelPattern, 'Label contains an unsupported character')
  .describe('Caller-authored view label rendered verbatim');
const imageDimensionSchema = pixels().int().min(renderImageDimensionRange[0]).max(renderImageDimensionRange[1]);
const imageQualitySchema = ratio().min(renderImageQualityRange[0]).max(renderImageQualityRange[1]);
const imageZoomSchema = ratio().min(renderImageZoomRange[0]).max(renderImageZoomRange[1]);
const imageVerticalFieldOfViewSchema = quantity({
  unit: 'deg',
  quantityKind: quantityKinds.planeAngle,
  space: 'linear',
})
  .min(renderImageVerticalFieldOfViewRange[0])
  .max(renderImageVerticalFieldOfViewRange[1]);
const primitiveReferenceSchema = z
  .object({
    nodeIndex: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
    meshIndex: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
    primitiveIndex: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
  })
  .strict()
  .default({ nodeIndex: 0, meshIndex: 0, primitiveIndex: 0 })
  .meta({
    default: { nodeIndex: 0, meshIndex: 0, primitiveIndex: 0 },
    required: ['nodeIndex', 'meshIndex', 'primitiveIndex'],
  });
const visiblePrimitivesSchema = z.array(primitiveReferenceSchema).superRefine((references, context) => {
  const seen = new Set<string>();
  for (const [index, reference] of references.entries()) {
    const key = `${reference.nodeIndex}/${reference.meshIndex}/${reference.primitiveIndex}`;
    if (seen.has(key)) {
      context.addIssue({ code: 'custom', path: [index], message: 'Duplicate primitive reference' });
    }
    seen.add(key);
  }
});
const sectionPlaneSchema = z
  .object({
    point: cameraVectorSchema.default([0, 0, 0]),
    normal: nonZeroCameraVectorSchema.default([0, 0, 1]),
  })
  .strict();
const sectionsSchema = z
  .object({
    planes: z.array(sectionPlaneSchema).min(1).max(renderImageMaxSections),
    clipSurfaces: z.boolean().default(true),
    clipLines: z.boolean().default(true),
  })
  .strict();

const perspectiveFitProjectionSchema = z
  .object({
    kind: z.literal('perspective'),
    verticalFieldOfView: imageVerticalFieldOfViewSchema.default(45),
  })
  .strict()
  .meta({ title: 'Perspective' });
const orthographicFitProjectionSchema = z
  .object({ kind: z.literal('orthographic') })
  .strict()
  .meta({ title: 'Orthographic' });
const perspectiveFixedProjectionSchema = perspectiveFitProjectionSchema
  .extend({ zoom: imageZoomSchema.default(1) })
  .meta({ title: 'Perspective' });
const orthographicFixedProjectionSchema = z
  .object({
    kind: z.literal('orthographic'),
    verticalSpan: positiveNumber,
    zoom: imageZoomSchema.default(1),
  })
  .strict()
  .meta({ title: 'Orthographic' });
const fitCameraSchema = z
  .object({
    framing: z.literal('fit'),
    direction: nonZeroCameraVectorSchema.default([0.6123724357, -0.6123724357, 0.5]),
    up: nonZeroCameraVectorSchema.default([0, 0, 1]),
    margin: ratio().min(renderImageMarginRange[0]).max(renderImageMarginRange[1]).default(0.1),
    projection: z
      .discriminatedUnion('kind', [perspectiveFitProjectionSchema, orthographicFitProjectionSchema])
      .default({ kind: 'perspective', verticalFieldOfView: 45 }),
  })
  .strict()
  .meta({ title: 'Fit' });
const boundsCameraSchema = fitCameraSchema.extend({ framing: z.literal('bounds') }).meta({ title: 'Bounds' });
const fixedCameraSchema = z
  .object({
    framing: z.literal('fixed'),
    position: cameraVectorSchema.default([3, -3, 2]),
    target: cameraVectorSchema.default([0, 0, 0]),
    up: nonZeroCameraVectorSchema.default([0, 0, 1]),
    projection: z
      .discriminatedUnion('kind', [perspectiveFixedProjectionSchema, orthographicFixedProjectionSchema])
      .default({ kind: 'perspective', verticalFieldOfView: 45, zoom: 1 }),
    clipping: z.object({ near: positiveNumber, far: positiveNumber }).strict().optional(),
  })
  .strict()
  .meta({ title: 'Fixed' });

const normalizedCrossLength = (left: readonly number[], right: readonly number[]): number =>
  Math.hypot(
    left[1]! * right[2]! - left[2]! * right[1]!,
    left[2]! * right[0]! - left[0]! * right[2]!,
    left[0]! * right[1]! - left[1]! * right[0]!,
  ) /
  (Math.hypot(...left) * Math.hypot(...right));

const imageCameraSchema = z
  .discriminatedUnion('framing', [fitCameraSchema, boundsCameraSchema, fixedCameraSchema])
  .superRefine((camera, context) => {
    const direction =
      camera.framing === 'fixed'
        ? ([
            camera.position[0] - camera.target[0],
            camera.position[1] - camera.target[1],
            camera.position[2] - camera.target[2],
          ] as const)
        : camera.direction;
    if (Math.hypot(...direction) < minimumVectorLength) {
      context.addIssue({ code: 'custom', path: ['position'], message: 'Camera position must differ from target' });
    } else if (normalizedCrossLength(direction, camera.up) < minimumVectorLength) {
      context.addIssue({ code: 'custom', path: ['up'], message: 'Camera direction and up must not be collinear' });
    }
    if (camera.framing === 'fixed' && camera.clipping && camera.clipping.far <= camera.clipping.near) {
      context.addIssue({
        code: 'custom',
        path: ['clipping', 'far'],
        message: 'Far clipping distance must exceed near',
      });
    }
  });

const defaultImageCamera = (): z.output<typeof fitCameraSchema> => ({
  framing: 'fit',
  direction: [0.6123724357, -0.6123724357, 0.5] as const,
  up: [0, 0, 1] as const,
  margin: 0.1,
  projection: { kind: 'perspective', verticalFieldOfView: 45 },
});

/** Fields shared by every image edge. */
const baseImageShape = {
  world: worldSchema.default({ up: '+z', forward: '-y', unit: 'meter' }).describe('Caller world coordinates'),
  width: imageDimensionSchema.default(768).describe('Output width in pixels'),
  height: imageDimensionSchema.default(432).describe('Output height in pixels'),
  lineWidth: pixels()
    .min(renderImageLineWidthRange[0])
    .max(renderImageLineWidthRange[1])
    .default(3)
    .describe('Edge line width in output pixels'),
  surfaces: z.boolean().default(true).describe('Draw triangle surfaces'),
  lines: z.boolean().default(true).describe('Draw authored line primitives'),
  visiblePrimitives: visiblePrimitivesSchema.optional().describe('Source glTF primitive instances to draw'),
  sections: sectionsSchema.optional().describe('World-space retained-half-space section planes'),
  axes: z.boolean().default(false).describe('Include a camera-aware XYZ orientation indicator'),
  scaleBar: z
    .boolean()
    .default(false)
    .describe('Include a physical scale bar at the fitted centre or fixed camera target plane'),
  lighting: lightingSchema
    .default(defaultImageLighting)
    .describe('Studio lighting or an explicit rig of directional lights, headlamp, ambient and environment'),
  ao: aoSchema
    .optional()
    .describe('Screen-space ambient occlusion for opaque contact shadows; on by default, intensity 0 disables it'),
  lineColor: hexColor.optional().describe('sRGB #RRGGBB or #RRGGBBAA colour replacing every authored line colour'),
  toneMapping: toneMappingSchema
    .optional()
    .describe('Display transform after exposure: Khronos PBR Neutral, ACES Filmic, linear or none'),
  emitters: emittersSchema.optional().describe('What counts as a light source, and the lights derived from them'),
  bloom: bloomSchema.optional().describe('Glow of light sources; false or omitted draws none'),
  ground: groundSchema.optional().describe("The Tau viewer's ground under the part; false or omitted draws none"),
} as const;

const validateAnnotatedDimensions = (
  options: {
    readonly width: number;
    readonly height: number;
    readonly annotated: boolean;
    readonly path?: ReadonlyArray<string | number>;
  },
  context: z.RefinementCtx,
): void => {
  if (!options.annotated) {
    return;
  }
  if (options.width < renderImageAnnotatedMinDimension) {
    context.addIssue({
      code: 'custom',
      path: [...(options.path ?? []), 'width'],
      message: `Annotated images require width ≥ ${renderImageAnnotatedMinDimension}`,
    });
  }
  if (options.height < renderImageAnnotatedMinDimension) {
    context.addIssue({
      code: 'custom',
      path: [...(options.path ?? []), 'height'],
      message: `Annotated images require height ≥ ${renderImageAnnotatedMinDimension}`,
    });
  }
};

const createImageSchema = <const SharedShape extends z.ZodRawShape, const ViewShape extends z.ZodRawShape>({
  sharedShape,
  viewShape,
}: {
  readonly sharedShape: SharedShape;
  readonly viewShape: ViewShape;
}) => {
  const commonShape = { ...baseImageShape, ...sharedShape };
  const imageViewSchema = z
    .object({
      id: z.string().regex(renderImageViewIdPattern, 'Expected 1–64 letters, digits, underscores, or hyphens'),
      visiblePrimitives: visiblePrimitivesSchema.optional().describe('Exact source primitive instances for this view'),
      label: imageLabelSchema.optional(),
      camera: imageCameraSchema.default(defaultImageCamera),
      width: imageDimensionSchema.optional().describe('Output width override for this view, pixels'),
      height: imageDimensionSchema.optional().describe('Output height override for this view, pixels'),
      ...viewShape,
    })
    .strict();
  const imageViewsSchema = z
    .array(imageViewSchema)
    .min(1)
    .superRefine((views, context) => {
      const ids = new Set<string>();
      for (const [index, view] of (views as ReadonlyArray<{ readonly id: string }>).entries()) {
        if (ids.has(view.id)) {
          context.addIssue({ code: 'custom', path: [index, 'id'], message: `Duplicate view id "${view.id}"` });
        }
        ids.add(view.id);
      }
    })
    .default(() => [imageViewSchema.parse({ id: 'view-1' })]);
  const single = z
    .object({
      ...commonShape,
      mode: imageExportModeSchema.extract(['single']).default('single').describe('Image export mode'),
      label: imageLabelSchema.optional(),
      camera: imageCameraSchema.default(defaultImageCamera),
    })
    .strict()
    .superRefine((value, context) => {
      const options = value as unknown as {
        readonly width: number;
        readonly height: number;
        readonly axes: boolean;
        readonly scaleBar: boolean;
        readonly label?: string;
      };
      validateAnnotatedDimensions(
        {
          width: options.width,
          height: options.height,
          annotated: options.axes || options.scaleBar || options.label !== undefined,
        },
        context,
      );
    })
    .meta({ title: 'Single' });
  const batch = z
    .object({
      ...commonShape,
      mode: imageExportModeSchema.extract(['batch']).describe('Image export mode'),
      views: imageViewsSchema.describe('Ordered camera views'),
    })
    .strict()
    .superRefine((value, context) => {
      const options = value as unknown as {
        readonly width: number;
        readonly height: number;
        readonly axes: boolean;
        readonly scaleBar: boolean;
        readonly sections?: unknown;
        readonly views: ReadonlyArray<{
          readonly visiblePrimitives?: readonly unknown[];
          readonly camera: { readonly framing: string };
          readonly label?: string;
          readonly width?: number;
          readonly height?: number;
        }>;
      };
      for (const [index, view] of options.views.entries()) {
        if (view.visiblePrimitives !== undefined && options.sections !== undefined) {
          context.addIssue({
            code: 'custom',
            path: ['views', index, 'visiblePrimitives'],
            message: 'Per-view primitive selection with sections is unsupported',
          });
        }
        if (view.visiblePrimitives?.length === 0 && view.camera.framing !== 'fixed') {
          context.addIssue({
            code: 'custom',
            path: ['views', index, 'visiblePrimitives'],
            message: 'Empty primitive selection has no bounds for a fitted camera',
          });
        }
        validateAnnotatedDimensions(
          {
            width: view.width ?? options.width,
            height: view.height ?? options.height,
            annotated: options.axes || options.scaleBar || view.label !== undefined,
            path: ['views', index],
          },
          context,
        );
      }
    })
    .meta({ title: 'Batch' });

  return z.union([single, batch]);
};

const transparentBackgroundShape = {
  background: z
    .union([hexColor, gradientSchema(hexColor)])
    .optional()
    .describe('sRGB #RRGGBB or #RRGGBBAA clear color or a linear gradient; omit for transparent'),
} as const;
const opaqueHexColor = hexColor.refine(
  (background) => background.length === 7,
  'JPEG background must be opaque #RRGGBB',
);

const webpSharedShape = {
  ...transparentBackgroundShape,
  quality: imageQualitySchema.default(1).describe('WebP quality 0–1; 1 is lossless and lower values are lossy'),
} as const;
const webpViewShape = {
  quality: imageQualitySchema.optional().describe('WebP quality override for this view'),
} as const;
const jpegSharedShape = {
  quality: imageQualitySchema.default(0.92).describe('JPEG encoder quality 0–1'),
  background: z
    .union([opaqueHexColor, gradientSchema(opaqueHexColor)])
    .default('#FFFFFF')
    .describe('sRGB #RRGGBB background or an opaque linear gradient (JPEG is always opaque)'),
} as const;
const jpegViewShape = {
  quality: imageQualitySchema.optional().describe('JPEG quality override for this view'),
} as const;

const pngImageSchema = createImageSchema({ sharedShape: transparentBackgroundShape, viewShape: {} });
const webpImageSchema = createImageSchema({ sharedShape: webpSharedShape, viewShape: webpViewShape });
const jpegImageSchema = createImageSchema({ sharedShape: jpegSharedShape, viewShape: jpegViewShape });

/**
 * What a field picture adds to the image options (blueprint section 4.11): the clock value, and which route draws it.
 */
const fieldShape = {
  time: z
    .number()
    .optional()
    .describe("Clock value in seconds for a field with a clock; omit for the field's default, which every still uses"),
  route: z
    .enum(['auto', 'field'])
    .default('auto')
    .describe(
      'auto: a field the probe estimates too costly to march is refused with the render code "cost", so the caller draws its mesh; field: always march it',
    ),
} as const;

const pngFieldSchema = createImageSchema({
  sharedShape: { ...transparentBackgroundShape, ...fieldShape },
  viewShape: {},
});
const webpFieldSchema = createImageSchema({
  sharedShape: { ...webpSharedShape, ...fieldShape },
  viewShape: webpViewShape,
});
const jpegFieldSchema = createImageSchema({
  sharedShape: { ...jpegSharedShape, ...fieldShape },
  viewShape: jpegViewShape,
});

/** Per-target option schemas for the image transcoder. @public */
export const imageEdgeSchemas = {
  png: pngImageSchema,
  webp: webpImageSchema,
  jpeg: jpegImageSchema,
} as const satisfies Partial<Record<FileExtension, z.ZodType>>;

/** Per-target option schemas of the `field → png | webp | jpeg` edges: the image options plus `time` and `route`. @public */
export const fieldImageEdgeSchemas = {
  png: pngFieldSchema,
  webp: webpFieldSchema,
  jpeg: jpegFieldSchema,
} as const satisfies Partial<Record<FileExtension, z.ZodType>>;
