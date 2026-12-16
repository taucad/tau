/**
 * A field picture's preparation inside the image transcoder: read the envelope, build NanoRaster's implicit surface,
 * probe it for a tight box and a cost, and choose the route (blueprint section 4.6, WP-12). Failures become runtime
 * issues: an envelope that does not parse is `FIELD_PROGRAM_INVALID`, WGSL NanoRaster refuses is `SHADER_INVALID`
 * located through the envelope's `sources`, and a field the probe estimates too costly is a `cost` refusal that tells
 * the caller to draw the field's meshed `model` view instead.
 */

import type * as Nanoraster from 'nanoraster';
import type { KernelIssue } from '@taucad/runtime/types';
import type { FieldBox, FieldProgram } from '@taucad/field-core';
import { FieldProgramError, locateFieldSource, parseFieldProgram } from '@taucad/field-core';
import type { Bounds, MutableBounds, TargetWorld } from '#gltf-scene-bounds.js';
import { corners, expandBounds, toTargetWorld, transformPoint } from '#gltf-scene-bounds.js';
import {
  FieldImplicitNameError,
  decodeFieldImages,
  fieldFrameTransform,
  fieldToImplicitSurface,
  resolveFieldTime,
} from '#field-implicit.js';
import type { FieldProbe } from '#field-probe.js';
import { estimateFieldMilliseconds, fieldRouteBudgetMilliseconds, probeField } from '#field-probe.js';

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
  for (const corner of corners(box.min, box.max)) {
    expandBounds(bounds, toTargetWorld(transformPoint(fieldFrameTransform, corner), world));
  }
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
