// @vitest-environment node
/*
 * The adapter on real `compile` results (omega-compilations.fixture.json, captured from the pinned worker for the
 * sources in omega-models.fixture.ts). No worker runs here.
 */
/* eslint-disable @typescript-eslint/naming-convention -- uniform slot names (omega_p_<slider>) are WGSL identifiers. */
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { adaptOmega, lintFieldModule, OmegaAdapterRefusal, omegaFieldLimits, omegaParameters } from '#omega-adapter.js';
import compilations from '#omega-compilations.fixture.json' with { type: 'json' };
import { omegaCompilationSchema } from '#omega.protocol.js';
import type { OmegaCompilation } from '#omega.protocol.js';

const blend = omegaCompilationSchema.parse(compilations.blend);
const parts = omegaCompilationSchema.parse(compilations.parts);
const clock = omegaCompilationSchema.parse(compilations.time);
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

const refusal = (run: () => unknown): OmegaAdapterRefusal => {
  try {
    run();
  } catch (error) {
    if (error instanceof OmegaAdapterRefusal) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected a refusal.');
};

describe('omegaParameters', () => {
  it('should give one bounded number per slider, in authored order', () => {
    expect(omegaParameters(blend.sliders)).toEqual([
      { name: 'blend', default: 0.35, minimum: 0.05, maximum: 0.8, step: 0.01, line: 4 },
      { name: 'radius', default: 1.3, minimum: 0.8, maximum: 2, step: 0.1, line: 5 },
    ]);
  });
});

describe('adaptOmega', () => {
  it('should rename position-derived slots to slider names, so an edit above a slider keeps the hash', () => {
    const { envelope } = adaptOmega(blend);
    const shifted: OmegaCompilation = {
      ...blend,
      wgsl: blend.wgsl.replaceAll('gsl_param_4_27', 'gsl_param_9_27').replaceAll('gsl_param_5_27', 'gsl_param_10_27'),
      args: [
        { name: 'gsl_param_9_27', type: 'f32' },
        { name: 'gsl_param_10_27', type: 'f32' },
      ],
      sliders: blend.sliders.map((slider, index) => ({
        ...slider,
        paramName: index === 0 ? 'gsl_param_9_27' : 'gsl_param_10_27',
      })),
    };

    expect(blend.wgsl).toMatch(/gsl_param_4_27/u);
    expect(envelope.module.code).not.toMatch(/gsl_param_/u);
    expect(envelope.uniforms.members).toEqual([
      { name: 'omega_p_blend', type: 'f32', offset: 0, size: 4, pointer: '/blend', scale: 1 },
      { name: 'omega_p_radius', type: 'f32', offset: 4, size: 4, pointer: '/radius', scale: 1 },
    ]);
    expect(adaptOmega(shifted).envelope.module.hash).toBe(envelope.module.hash);
  });

  it('should compute the module hash by the contract recipe and the uniform hash over values', () => {
    const { envelope } = adaptOmega(blend, { values: { blend: 0.5 } });

    expect(envelope.module.hash).toBe(
      `sha256:${sha256(
        [
          'tau.field/0',
          envelope.module.code,
          JSON.stringify(envelope.module.entries),
          JSON.stringify(envelope.uniforms.members),
        ].join('\0'),
      )}`,
    );
    expect(envelope.uniforms.values).toEqual({ omega_p_blend: 0.5, omega_p_radius: 1.3 });
    expect(envelope.uniforms.hash).toBe(`sha256:${sha256(JSON.stringify(envelope.uniforms.values))}`);
    expect(envelope.uniforms.byteLength).toBe(8);
  });

  it('should clamp a value to the authored range and refuse one that is not a finite number', () => {
    expect(adaptOmega(blend, { values: { radius: 99 } }).envelope.uniforms.values).toMatchObject({ omega_p_radius: 2 });
    expect(refusal(() => adaptOmega(blend, { values: { radius: Number.NaN } })).reason).toBe('parameter-invalid');
    expect(refusal(() => adaptOmega(blend, { values: { radius: '1' } })).reason).toBe('parameter-invalid');
  });

  it('should emit a module that keeps every contract rule', () => {
    for (const compiled of [blend, parts]) {
      const { envelope, stats } = adaptOmega(compiled);

      expect(lintFieldModule(envelope.module.code)).toEqual([]);
      expect(stats.moduleBytes).toBeLessThan(omegaFieldLimits.codeBytes);
      expect(envelope.module.code).toMatch(/fn omega_field\(p: vec3f\) -> f32/u);
      expect(envelope.requires).toEqual([]);
    }
  });

  it('should frame by the @scene cube and declared boxes, and say that is not a proof', () => {
    const adapted = adaptOmega(parts);

    expect(adapted.boundsSource).toBe('scene');
    expect(adapted.envelope.bounds).toEqual({ min: [-40, -40, -40], max: [40, 40, 40] });
    expect(adapted.notes.map(({ reason }) => reason)).toEqual(
      expect.arrayContaining(['bounds-framing', 'bodies-folded', 'distance-unknown']),
    );
  });

  it('should take a proven box as it is and grow a fitted box by one cell', () => {
    const proven = adaptOmega(blend, { bounds: { source: 'proven', min: [-2, -2, -2], max: [2, 2, 2], ms: 1 } });
    const fit = adaptOmega(blend, {
      bounds: { source: 'fit', min: [-2, -2, -2], max: [2, 2, 2], cellSize: [0.5, 0.5, 0.25], reason: 'budget', ms: 1 },
    });

    expect(proven.envelope.bounds).toEqual({ min: [-2, -2, -2], max: [2, 2, 2] });
    expect(proven.notes.map(({ reason }) => reason)).not.toContain('bounds-framing');
    expect(fit.envelope.bounds).toEqual({ min: [-2.5, -2.5, -2.25], max: [2.5, 2.5, 2.25] });
    expect(fit.notes.map(({ reason }) => reason)).toContain('bounds-fit');
  });

  it('should refuse a document with nothing to frame it', () => {
    const unframed: OmegaCompilation = { ...blend, scene: undefined, parts: [] };

    expect(refusal(() => adaptOmega(unframed)).reason).toBe('bounds-missing');
  });

  it('should refuse the clock and textures as reserved features', () => {
    const textured: OmegaCompilation = {
      ...blend,
      args: [...blend.args, { name: 'gsl_tex_0', type: 'texture_2d<f32>' }],
    };

    expect(refusal(() => adaptOmega(clock))).toMatchObject({ reason: 'reserved-feature', requires: ['time'] });
    expect(refusal(() => adaptOmega(textured))).toMatchObject({ reason: 'reserved-feature', requires: ['textures'] });
  });

  it('should always declare the distance quality unknown, with the configured step scale', () => {
    expect(adaptOmega(blend).envelope.distance).toEqual({ quality: 'unknown', stepScale: 0.7 });
    expect(adaptOmega(blend, { stepScale: 0.4 }).envelope.distance).toEqual({ quality: 'unknown', stepScale: 0.4 });
  });

  it('should fold bodies by the nearest surface unless asked for a union', () => {
    const nearest = adaptOmega(parts).envelope.module;
    const union = adaptOmega(parts, { multiBody: 'union' }).envelope.module;

    expect(nearest.code).toMatch(/abs\(a\.distance\) < abs\(b\.distance\)/u);
    expect(union.code).toMatch(/a\.distance < b\.distance/u);
    expect(union.hash).not.toBe(nearest.hash);
  });
});

describe('lintFieldModule', () => {
  it('should name what the contract forbids and ignore comments', () => {
    expect(lintFieldModule('// @fragment\nfn f() -> f32 { return 1.0; }')).toEqual([]);
    expect(lintFieldModule('@group(0) @binding(0) var<uniform> u: f32;')).toEqual(['a resource binding']);
    expect(lintFieldModule('fn tau_field() {}')).toEqual(['an identifier starting with tau_']);
  });
});
