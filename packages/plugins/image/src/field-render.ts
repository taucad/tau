/**
 * A field picture's preparation inside the image transcoder: read the envelope, build NanoRaster's implicit surface,
 * probe it for a tight box and a cost, and choose the route (blueprint section 4.6, WP-12). Failures become runtime
 * issues: an envelope that does not parse is `FIELD_PROGRAM_INVALID`, WGSL NanoRaster refuses is `SHADER_INVALID`
 * located through the envelope's `sources`, and a field the probe estimates too costly is a `cost` refusal that tells
 * the caller to draw the field's meshed `model` view instead.
 */

import type * as Nanoraster from 'nanoraster';
import type { z } from 'zod';
import type { TranscoderServices } from '@taucad/runtime/transcoder';
import type { KernelIssue, TranscodeResult } from '@taucad/runtime/types';
import type { FieldBox, FieldProgram } from '@taucad/field-core';
import { FieldProgramError, locateFieldSource, parseFieldProgram } from '@taucad/field-core';
import type { Bounds, MutableBounds, TargetWorld } from '#gltf-scene-bounds.js';
import { expandBoundsByBox } from '#gltf-scene-bounds.js';
import {
  FieldImplicitNameError,
  decodeFieldImages,
  fieldFrameTransform,
  fieldToImplicitSurface,
  resolveFieldTime,
} from '#field-implicit.js';
import type { FieldProbe } from '#field-probe.js';
import { estimateFieldMilliseconds, fieldRouteBudgetMilliseconds, probeField } from '#field-probe.js';
import type { fieldImageEdgeSchemas } from '#image-export-options.js';
import type { ImageContext, ImageJob, TranscodeImages } from '#image.transcoder.js';

/** A field job's options: the image options plus `time` and `route`. */
type FieldJobOptions = z.output<(typeof fieldImageEdgeSchemas)[keyof typeof fieldImageEdgeSchemas]>;

/** A field ready to draw: NanoRaster's source, the box its cameras frame, and what the probe found. */
export type PreparedField = Readonly<{
  source: Readonly<{ implicit: Nanoraster.RenderImplicitSurface }>;
  /** The tight box (or the envelope's, when the probe saw nothing) in the caller's world. */
  cameraBounds: Bounds;
  /** The clock value the picture draws, in seconds. */
  time: number;
  probe: FieldProbe | undefined;
  /** The probe's estimate of the job, in milliseconds. */
  estimate: number | undefined;
}>;

/**
 * The `field` transcode's refusals, as runtime issues the image service and the agent tools read.
 *
 * @param refusal - The message, the runtime issue code, the render code the image service reads, an optional
 *   location and optional details.
 * @returns The issue.
 */
export const fieldIssue = ({
  message,
  code,
  renderCode,
  location,
  details = {},
}: Readonly<{
  message: string;
  code: KernelIssue['code'];
  renderCode: string;
  location?: KernelIssue['location'];
  details?: Readonly<Record<string, unknown>>;
}>): KernelIssue => ({
  message,
  code,
  type: code === 'SHADER_INVALID' ? 'compilation' : 'runtime',
  severity: 'error',
  ...(location === undefined ? {} : { location }),
  details: { type: 'render', code: renderCode, ...details },
});

/**
 * The first `wgsl:<line>:<column>` naga or the browser names in a shader error.
 *
 * @param message - The shader error.
 * @returns The line and column, when the message names one.
 */
const shaderPosition = (message: string): { line: number; column: number } | undefined => {
  const match = /wgsl:(\d+):(\d+)/u.exec(message) ?? /:(\d+):(\d+)\b/u.exec(message);
  return match ? { line: Number(match[1]), column: Number(match[2]) } : undefined;
};

/**
 * NanoRaster's `shader` failure as a diagnostic: `SHADER_INVALID`, located in the author's file when the line is a
 * module line with a source span. The module goes first in NanoRaster's text, so its line numbers are the module's.
 *
 * @param program - The program drawn.
 * @param message - NanoRaster's message.
 * @returns The issue.
 */
export const shaderIssue = (program: FieldProgram, message: string): KernelIssue => {
  const position = shaderPosition(message);
  const located = position === undefined ? undefined : locateFieldSource(program, position);
  return fieldIssue({
    message: `The field's WGSL did not compile for the picture renderer: ${message.replace(/^shader:\s*/u, '').trim()}`,
    code: 'SHADER_INVALID',
    renderCode: 'shader',
    ...(located === undefined
      ? {}
      : {
          location: {
            fileName: located.file,
            startLineNumber: located.line,
            startColumn: located.column,
          },
        }),
  });
};

/**
 * A box in the field frame, in the caller's world.
 *
 * @param box - The box in the field frame (millimetres, +Z up).
 * @param world - The caller's world convention.
 * @returns The box's bounds in the caller's world.
 */
export const fieldBoxInWorld = (box: FieldBox, world: TargetWorld): Bounds => {
  const bounds: MutableBounds = {
    min: [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
    max: [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
  };
  expandBoundsByBox(bounds, { ...box, matrix: fieldFrameTransform }, world);
  return bounds;
};

/**
 * Read a field envelope, or say why it cannot be drawn.
 *
 * @param bytes - The envelope's UTF-8 JSON.
 * @returns The checked program, or the `FIELD_PROGRAM_INVALID` issue.
 */
export const readFieldProgram = (
  bytes: Uint8Array<ArrayBuffer>,
): Readonly<{ program: FieldProgram } | { issue: KernelIssue }> => {
  try {
    return { program: parseFieldProgram(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) };
  } catch (error) {
    return {
      issue: fieldIssue({
        message: error instanceof FieldProgramError ? error.message : `Invalid field program: ${String(error)}`,
        code: 'FIELD_PROGRAM_INVALID',
        renderCode: 'parse',
      }),
    };
  }
};

/**
 * Prepare a field picture: build the surface, probe it and choose the route. With `route: 'auto'` a job the probe
 * estimates over {@link fieldRouteBudgetMilliseconds} is refused with the render code `cost`.
 *
 * @returns The prepared field, or the issue that refuses it. NanoRaster's own failures throw.
 */
export const prepareField = async ({
  program,
  renderImages,
  time,
  route,
  views,
  occlusion,
  world,
}: Readonly<{
  program: FieldProgram;
  renderImages: (typeof Nanoraster)['renderImages'];
  time: number | undefined;
  route: 'auto' | 'field';
  /** Width and height of each view the job draws. */
  views: ReadonlyArray<readonly [number, number]>;
  /** Whether the job draws ambient occlusion, which marches each view again. */
  occlusion: boolean;
  world: TargetWorld;
}>): Promise<Readonly<{ prepared: PreparedField } | { issue: KernelIssue }>> => {
  let implicit: Nanoraster.RenderImplicitSurface;
  let resolvedTime: number;
  try {
    resolvedTime = resolveFieldTime(program, time);
    implicit = fieldToImplicitSurface(program, {
      time: resolvedTime,
      texels: decodeFieldImages(program),
    });
  } catch (error) {
    if (error instanceof FieldImplicitNameError) {
      return {
        issue: fieldIssue({
          message: error.message,
          code: 'SHADER_INVALID',
          renderCode: 'shader',
        }),
      };
    }
    return {
      issue: fieldIssue({
        message: error instanceof Error ? error.message : String(error),
        code: 'FIELD_PROGRAM_INVALID',
        renderCode: 'parse',
      }),
    };
  }
  const { min, max } = program.bounds;
  if (min.some((low, axis) => !(low < max[axis]!))) {
    return {
      issue: fieldIssue({
        message: `The field's box has no extent on every axis (min ${JSON.stringify(min)}, max ${JSON.stringify(max)}); a picture needs min below max on each.`,
        code: 'FIELD_PROGRAM_INVALID',
        renderCode: 'parse',
      }),
    };
  }
  const probe = await probeField(renderImages, implicit, program.bounds);
  const estimate = estimateFieldMilliseconds(probe, views, occlusion);
  if (route === 'auto' && estimate > fieldRouteBudgetMilliseconds) {
    return {
      issue: fieldIssue({
        message: `This field is estimated to take ${String(Math.round(estimate / 1000))} s to draw as a field, over the ${String(fieldRouteBudgetMilliseconds / 1000)} s budget; draw its meshed model view instead.`,
        code: 'RESOURCE_LIMIT',
        renderCode: 'cost',
        details: {
          estimateMilliseconds: Math.round(estimate),
          budgetMilliseconds: fieldRouteBudgetMilliseconds,
        },
      }),
    };
  }
  return {
    prepared: {
      source: { implicit },
      cameraBounds: fieldBoxInWorld(probe.box ?? program.bounds, world),
      time: resolvedTime,
      probe,
      estimate,
    },
  };
};

/** A field the preparation refuses, carried through the image transcode to its issue. */
class FieldRefusal extends Error {
  public readonly issue: KernelIssue;

  public constructor(issue: KernelIssue) {
    super(issue.message);
    this.name = 'FieldRefusal';
    this.issue = issue;
  }
}

/**
 * Transcode a field envelope to images: read it and check its options, then hand the image transcode a source that
 * prepares the field (probe, tight box, route) and locates the WGSL NanoRaster refuses. Loaded lazily, through
 * `@taucad/image/field`, by the field transcoder only.
 *
 * @param input - The field job.
 * @param services - The transcoder's services.
 * @param context - The renderer the transcoder initialized, and the shared image transcode.
 * @returns The images, or the issues that refuse the job.
 * @public
 */
export const transcodeField = async (
  input: ImageJob,
  services: TranscoderServices,
  { transcodeImages, ...context }: ImageContext & Readonly<{ transcodeImages: TranscodeImages }>,
): Promise<TranscodeResult> => {
  // The runtime validates each edge payload before invoking its transcoder.
  const { time, route, ...options } = input.options as FieldJobOptions;
  const read =
    input.files.length === 1
      ? readFieldProgram(input.files[0]!.bytes)
      : {
          issue: fieldIssue({
            message: `Image transcoding expected exactly one field source artifact, received ${input.files.length}`,
            code: 'RUNTIME',
            renderCode: 'parse',
          }),
        };
  if ('issue' in read) {
    return { success: false, issues: [read.issue] };
  }
  const { program } = read;
  if (
    options.visiblePrimitives !== undefined ||
    (options.mode === 'batch' && options.views.some((view) => view.visiblePrimitives !== undefined))
  ) {
    return {
      success: false,
      issues: [
        fieldIssue({
          message: 'A field has no primitives to select; omit visiblePrimitives.',
          code: 'RUNTIME',
          renderCode: 'parse',
        }),
      ],
    };
  }
  return transcodeImages({ ...input, options }, services, {
    ...context,
    imageSource: {
      async prepare(renderImages, world) {
        const outcome = await prepareField({
          program,
          renderImages,
          time,
          route,
          views:
            options.mode === 'batch'
              ? options.views.map((view) => [view.width ?? options.width, view.height ?? options.height] as const)
              : [[options.width, options.height]],
          occlusion: (options.ao?.intensity ?? 1) > 0,
          world,
        });
        // The probe may have run past a cancellation: never start the picture after one.
        services.signal.throwIfAborted();
        if ('issue' in outcome) {
          throw new FieldRefusal(outcome.issue);
        }
        const { source, cameraBounds, probe, estimate } = outcome.prepared;
        return {
          source,
          cameraBounds,
          /* oxlint-disable tau-lint/no-time-unit-suffix -- Public telemetry keys state the nanoraster native duration unit. */
          attributes: {
            route: 'field',
            fieldTime: outcome.prepared.time,
            ...(probe === undefined ? {} : { probeMs: probe.probeMilliseconds }),
            ...(estimate === undefined ? {} : { estimateMs: estimate }),
          },
          /* oxlint-enable tau-lint/no-time-unit-suffix */
        };
      },
      renderIssue: (error, renderError) =>
        error instanceof FieldRefusal
          ? error.issue
          : renderError.code === 'shader'
            ? shaderIssue(program, renderError.message)
            : undefined,
    },
  });
};
