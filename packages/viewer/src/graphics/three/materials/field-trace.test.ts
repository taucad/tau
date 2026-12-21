import { describe, expect, it } from 'vitest';
import { createFieldProgram } from '@taucad/field-core';
import type { FieldRender } from '@taucad/field-core';
import {
  createFieldTraceSource,
  fieldBisections,
  fieldConeSamples,
  fieldRelaxation,
  fieldSearchSamples,
  fieldSettleSamples,
  fieldTraceKind,
} from '#graphics/three/materials/field-trace.js';

const ball: FieldRender = {
  code: 'var<private> m_radius: f32;\nvar<private> m_round: bool;\nfn m_field(p: vec3f) -> f32 { return length(p) - m_radius; }',
  entries: { field: 'm_field' },
  uniforms: [
    { name: 'm_radius', type: 'f32', pointer: '/radius', value: 10 },
    { name: 'm_round', type: 'bool', pointer: '/round', value: true },
  ],
  bounds: { min: [-30, -30, -30], max: [30, 30, 30] },
  part: { id: 'ball', name: 'Ball' },
};

const callSites = (code: string, name: string): string[] =>
  [...code.matchAll(new RegExp(`(?<!fn )\\b${name}\\(([^;]*?)\\)`, 'g'))].map((match) => match[1]!);

describe('createFieldTraceSource', () => {
  it('should assign each slot in tau_trace, a bool slot from a u32, and call the field from two sites', () => {
    const source = createFieldTraceSource(createFieldProgram(ball));
    const code = `${source.glue}\n${source.entry}`;

    expect(source.slotParameters).toEqual(['tau_slot_m_radius', 'tau_slot_m_round']);
    expect(source.entry).toContain('tau_slot_m_radius: f32, tau_slot_m_round: u32');
    expect(source.entry).toContain('m_radius = tau_slot_m_radius;');
    expect(source.entry).toContain('m_round = tau_slot_m_round != 0u;');
    expect(callSites(code, 'm_field')).toHaveLength(2);
    expect(source.entry).not.toContain('clock');
    // No material: the host's grey surface.
    expect(source.entry).toContain('tau_hit_color = vec3f(0.6);');
  });

  it('should thread textures, the clock and the slots through every field call', () => {
    const program = createFieldProgram({
      ...ball,
      code: `${ball.code.replace('fn m_field(p: vec3f)', 'fn m_field(p: vec3f, noise: texture_3d<f32>, noise_sampler: sampler)')}\nvar<private> m_time: f32;\nstruct m_Material { color: vec3f, roughness: f32, metallic: f32 }\nfn m_material(p: vec3f, noise: texture_3d<f32>, noise_sampler: sampler) -> m_Material { return m_Material(vec3f(1.0), 0.5, 0.0); }\nfn m_gradient(p: vec3f, noise: texture_3d<f32>, noise_sampler: sampler) -> vec4f { return vec4f(0.0); }`,
      entries: { field: 'm_field', material: 'm_material', gradient: 'm_gradient' },
      textures: [
        {
          name: 'noise',
          dimension: '3d',
          format: 'r8unorm',
          size: [2, 2, 2],
          filter: 'linear',
          address: 'repeat',
          texels: new Uint8Array(8),
        },
      ],
      time: { name: 'm_time', default: 0.5, loop: 8 },
    });
    const source = createFieldTraceSource(program);
    const code = `${source.glue}\n${source.entry}`;

    expect(source.textureParameters).toEqual([{ texture: 'tau_texture_0', sampler: 'tau_sampler_0' }]);
    expect(source.entry).toContain(', clock: f32');
    expect(source.entry).toContain('m_time = clock;');
    expect(source.entry).toContain('tau_texture_0: texture_3d<f32>, tau_sampler_0: sampler');
    for (const name of ['m_field', 'm_material', 'm_gradient', 'tau_taps', 'tau_field_normal']) {
      for (const call of callSites(code, name)) {
        expect(call, name).toMatch(/, tau_texture_0, tau_sampler_0$/);
      }
    }
    expect(callSites(code, 'm_field')).toHaveLength(2);
    expect(callSites(code, 'm_material')).toHaveLength(1);
    expect(callSites(code, 'm_gradient')).toHaveLength(1);
  });

  it('should bound the march by the contract step cap and take the slope-corrected step behind a flag', () => {
    const { entry } = createFieldTraceSource(createFieldProgram(ball));

    expect(entry).toContain('let cap = max(min(maxSteps, 1024u), 1u);');
    expect(entry).toContain(`i < cap + ${String(fieldSearchSamples + fieldBisections)}u`);
    expect(entry).toContain('if (flags.x > 0.5)');
  });

  it('should take a ray that runs out of steps as unresolved surface, searched through the march call, never a miss', () => {
    const source = createFieldTraceSource(createFieldProgram(ball));
    const code = `${source.glue}\n${source.entry}`;

    // No gate turns an unresolved ray into a miss: past the cap it searches, else takes its closest approach.
    expect(source.entry).not.toContain('close_ratio < 1.0');
    expect(source.entry).toContain(`search_dt = (s1 - t_prev) / ${fieldSearchSamples.toFixed(1)};`);
    expect(source.entry).toContain('let s1 = select(min(t1, tau_next_cut(t_prev)), t_prev, entering);');
    expect(source.entry).toContain(`kind = ${fieldTraceKind.unresolved.toFixed(1)};`);
    // The search reuses the march's field call: the field keeps its two call sites.
    expect(callSites(code, 'm_field')).toHaveLength(2);
  });

  it('should take the pixel cone from a parameter, and relax only the step of a field that bounds its distance', () => {
    const { entry } = createFieldTraceSource(createFieldProgram(ball));

    // The footprint travels as a parameter of the one entry, written from the camera each render: never source text.
    expect(entry).toContain('maxSteps: u32, cone: vec2f,');
    expect(entry).toContain('let half_pixel = 0.5 * (cone.x + cone.y * t);');
    expect(entry).toContain(`if (settle >= ${String(fieldSettleSamples)}u && !at_end && !on_start && probe > t) {`);
    // The flag flags.x is distance.quality 'unknown': no relaxation without a distance bound.
    expect(entry).toContain(`var omega = select(${fieldRelaxation.toFixed(2)}, 1.0, flags.x > 0.5);`);
    expect(entry).toContain('if (relaxed && !cut && abs(d) * march.y + r_prev < t - t_prev) {');
  });

  it('should start the march at the proved start, and run the cone prepass on the march rule inside the bounds', () => {
    const source = createFieldTraceSource(createFieldProgram(ball));

    // The trace takes the prepass's start as a parameter and marches from the later of it and the box entry.
    expect(source.entry).toContain('ro: vec3f, rd: vec3f, tFar: f32, tStart: f32, boundsMin: vec3f');
    expect(source.entry).toContain('let t0 = max(max(span.x, 0.0), tStart);');
    // The prepass assigns the slots, calls the field once, only at a point clamped into the bounds, and scales it by
    // the step scale exactly as the march does (P-3).
    expect(source.cone).toContain('fn tau_cone(');
    expect(source.cone).toContain('m_radius = tau_slot_m_radius;');
    expect(callSites(source.cone, 'm_field')).toEqual(['q']);
    expect(source.cone).toContain('let q = clamp(p, boundsMin, boundsMax);');
    expect(source.cone).toContain('var safe = m_field(q) * march.y;');
    // A radius that outgrows the distance from the last sample breaks the field's bound: held to it, and trusted less.
    expect(source.cone).toContain('let r_most = r_held + length(q - q_held);');
    expect(source.cone).toContain('let radius = safe * share - length(p - q);');
    expect(source.cone).toContain(`i < ${String(fieldConeSamples)}u`);
    // A tile none of whose rays meets the box, or whose parent tile proved them all misses, is empty.
    expect(source.cone).toContain('if (span.x > span.y || tFrom > 1.0e37) { return 3.0e38; }');
    // The prepass is its own entry: the trace and its glue never call it.
    expect(`${source.glue}\n${source.entry}`).not.toContain('tau_cone');
  });
});
