import { describe, expect, it } from 'vitest';
import * as nanoraster from 'nanoraster';
import type { FieldRender } from '@taucad/field-core';
import { createFieldProgram } from '@taucad/field-core';
import { resolveRuntimePluginDefinition } from '@taucad/runtime/plugin';
import type { TranscoderServices } from '@taucad/runtime/transcoder';
import { fieldToImplicitSurface } from '#field-implicit.js';
import { fieldCallerWorld, estimateFieldMilliseconds, probeField } from '#field-probe.js';
import { prepareField, readFieldProgram } from '#field-render.js';
import { fieldTranscoder } from '#image.transcoder.js';
import { fieldImageEdgeSchemas } from '#image-export-options.js';

/*
 * These rows draw with NanoRaster's native addon on the host's adapter. CI runs them on lavapipe (Mesa's Vulkan CPU
 * driver), as the field mesher's sampler rows; a host with no adapter fails here rather than skipping.
 */

/** A sphere of radius `m_radius` at `m_centre`, red, in a declared box much larger than the sphere. */
const sphere: FieldRender = {
  code: [
    'var<private> m_radius: f32;',
    'var<private> m_centre: vec3f;',
    'struct m_Material { color: vec3f, roughness: f32, metallic: f32 }',
    'fn m_field(p: vec3f) -> f32 { return length(p - m_centre) - m_radius; }',
    'fn m_material(p: vec3f) -> m_Material { return m_Material(vec3f(0.9, 0.05, 0.05), 0.5, 0.0); }',
  ].join('\n'),
  entries: { field: 'm_field', material: 'm_material' },
  uniforms: [
    { name: 'm_radius', type: 'f32', pointer: '/radius', value: 10 },
    { name: 'm_centre', type: 'vec3f', pointer: '/centre', value: [5, -5, 10] },
  ],
  bounds: { min: [-100, -100, -100], max: [100, 100, 100] },
  part: { id: 'sphere', name: 'Sphere' },
  sources: [{ file: '/main.wgsl', at: 1, line: 3, count: 5 }],
};

/** A slab whose height comes from a 2D texture and moves with the clock. */
const clocked: FieldRender = {
  code: [
    'var<private> m_time: f32;',
    'fn m_field(p: vec3f, height: texture_2d<f32>, height_sampler: sampler) -> f32 {',
    '  let h = textureSampleLevel(height, height_sampler, vec2f(0.5, 0.5), 0.0).r;',
    '  return max(max(abs(p.x), abs(p.y)) - 20.0, abs(p.z) - (2.0 + 10.0 * h + m_time));',
    '}',
  ].join('\n'),
  entries: { field: 'm_field' },
  uniforms: [],
  bounds: { min: [-30, -30, -30], max: [30, 30, 30] },
  part: { id: 'slab', name: 'Slab' },
  textures: [
    {
      name: 'height',
      dimension: '2d',
      format: 'r8unorm',
      size: [2, 2, 1],
      filter: 'nearest',
      address: 'clamp',
      texels: new Uint8Array([255, 255, 255, 255]),
    },
  ],
  time: { name: 'm_time', default: 1 },
};

const services = (): TranscoderServices =>
  ({
    logger: {
      log: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    },
    tracer: { startSpan: () => ({ end: () => undefined }) },
  }) as unknown as TranscoderServices;

const envelope = (render: FieldRender) => new TextEncoder().encode(JSON.stringify(createFieldProgram(render)));

/* The first row also acquires the adapter and compiles three pipeline sets, which takes over 5 s on lavapipe in CI. */
describe('field pictures through NanoRaster', { timeout: 30_000 }, () => {
  it('should find a tight box for the current values inside the declared box', async () => {
    const program = createFieldProgram(sphere);
    const probe = await probeField(nanoraster.renderImages, fieldToImplicitSurface(program), program.bounds);
    const box = probe.box!;
    // One probe pixel is 200 * 1.04 / 64 = 3.25 mm: an antialiased edge pixel and one pixel of padding per side.
    for (const [axis, centre] of [5, -5, 10].entries()) {
      expect(box.min[axis]).toBeGreaterThan(centre - 10 - 2.5 * 3.25);
      expect(box.min[axis]).toBeLessThanOrEqual(centre - 10);
      expect(box.max[axis]).toBeLessThan(centre + 10 + 2.5 * 3.25);
      expect(box.max[axis]).toBeGreaterThanOrEqual(centre + 10);
    }
    expect(probe.pixelMilliseconds).toBeGreaterThanOrEqual(0);
  });

  it("should shade with the module's own material and frame the tight box", async () => {
    const read = readFieldProgram(envelope(sphere));
    if ('issue' in read) {
      throw new Error(read.issue.message);
    }
    const outcome = await prepareField({
      program: read.program,
      renderImages: nanoraster.renderImages,
      time: undefined,
      route: 'auto',
      views: [[64, 64]],
      world: { up: '+z', forward: '-y', metersPerUnit: 1 },
    });
    if ('issue' in outcome) {
      throw new Error(outcome.issue.message);
    }
    // The sphere spans 20 mm of a 200 mm box; the camera frames the sphere, so it fills most of the picture.
    const size = outcome.prepared.cameraBounds.max[0] - outcome.prepared.cameraBounds.min[0];
    expect(size).toBeGreaterThan(0.02);
    expect(size).toBeLessThan(0.04);
    const [image] = await nanoraster.renderImages(outcome.prepared.source, {
      format: 'raw',
      width: 32,
      height: 32,
      world: fieldCallerWorld,
      ao: { intensity: 0 },
      views: [
        {
          id: 'top',
          camera: {
            framing: 'fixed',
            position: [5, -5, 200],
            target: [5, -5, 10],
            up: [0, 1, 0],
          },
        },
      ],
    });
    const centre = (16 * 32 + 16) * 4;
    const pixel = image.file.bytes.subarray(centre, centre + 4);
    expect(pixel[3]).toBe(255);
    expect(pixel[0]).toBeGreaterThan(2 * pixel[1]!);
    expect(pixel[0]).toBeGreaterThan(2 * pixel[2]!);
  });

  it('should bind textures in order and draw the clock at its default unless a time is named', async () => {
    const program = createFieldProgram(clocked);
    const heightAt = async (time: number | undefined): Promise<number> => {
      const probe = await probeField(
        nanoraster.renderImages,
        fieldToImplicitSurface(program, time === undefined ? {} : { time }),
        program.bounds,
      );
      return probe.box!.max[2];
    };
    // Half height 2 + 10 * 1 + time: 13 mm at the default clock of 1 s, 17 mm at 5 s, within a probe pixel.
    expect(await heightAt(undefined)).toBeCloseTo(13, -0.6);
    expect(await heightAt(5)).toBeCloseTo(17, -0.6);
  });

  it('should declare the field edges with the field option schemas', async () => {
    const definition = await resolveRuntimePluginDefinition('transcoder', fieldTranscoder());
    expect(definition.edges.map((edge) => `${edge.from}:${edge.to}`)).toEqual([
      'field:png',
      'field:webp',
      'field:jpeg',
    ]);
    for (const edge of definition.edges) {
      expect(edge.optionsSchema).toBe(fieldImageEdgeSchemas[edge.to as keyof typeof fieldImageEdgeSchemas]);
    }
    expect(fieldImageEdgeSchemas.webp.parse({})).toMatchObject({
      route: 'auto',
    });
    expect(fieldImageEdgeSchemas.webp.safeParse({ route: 'mesh' }).success).toBe(false);
  });

  it('should draw a field through the transcoder edge as a PNG', async () => {
    const definition = await resolveRuntimePluginDefinition('transcoder', fieldTranscoder());
    const context = await definition.initialize({}, services());
    const result = await definition.transcode(
      {
        from: 'field',
        to: 'png',
        files: [
          {
            name: 'field.json',
            bytes: envelope(sphere),
            mimeType: 'model/vnd.tau.field+json',
          },
        ],
        options: {
          ...fieldImageEdgeSchemas.png.parse({ width: 64, height: 64 }),
        },
      },
      services(),
      context,
    );
    expect(result.issues).toEqual([]);
    expect(result.success).toBe(true);
    const file = (result as { data: Array<{ mimeType: string; bytes: Uint8Array<ArrayBuffer> }> }).data[0]!;
    expect(file.mimeType).toBe('image/png');
    expect([...file.bytes.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
  });

  it('should report WGSL NanoRaster refuses as SHADER_INVALID at the authored line', async () => {
    const broken = {
      ...sphere,
      code: sphere.code.replace('- m_radius; }', '- m_radius }'),
    };
    const definition = await resolveRuntimePluginDefinition('transcoder', fieldTranscoder());
    const context = await definition.initialize({}, services());
    const result = await definition.transcode(
      {
        from: 'field',
        to: 'png',
        files: [
          {
            name: 'field.json',
            bytes: envelope(broken),
            mimeType: 'model/vnd.tau.field+json',
          },
        ],
        options: fieldImageEdgeSchemas.png.parse({ width: 64, height: 64 }),
      },
      services(),
      context,
    );
    expect(result.success).toBe(false);
    const [issue] = result.issues;
    expect(issue).toMatchObject({
      code: 'SHADER_INVALID',
      type: 'compilation',
      details: { type: 'render', code: 'shader' },
      location: { fileName: '/main.wgsl', startLineNumber: 6 },
    });
  });

  it('should refuse an envelope that does not parse as FIELD_PROGRAM_INVALID', () => {
    const read = readFieldProgram(new TextEncoder().encode('{"version":1}'));
    expect('issue' in read && read.issue.code).toBe('FIELD_PROGRAM_INVALID');
  });

  it('should estimate a job from the probe, twice per view for the occlusion pass', () => {
    expect(
      estimateFieldMilliseconds({ viewMilliseconds: 10, pixelMilliseconds: 0.001 }, [
        [100, 100],
        [200, 100],
      ]),
    ).toBe(2 * (10 + 10) + 2 * (10 + 20));
  });
});
