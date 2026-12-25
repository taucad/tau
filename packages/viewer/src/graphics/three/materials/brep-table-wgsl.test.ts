// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseWgsl, validate } from 'naga-wasm';
import {
  brepTableColorEntry,
  brepTableCornerEntry,
  brepTableCrossingsEntry,
  brepTableFaceEntry,
  brepTableGridCountedEntry,
  brepTableGridDrawEntry,
  brepTableGridInsideEntry,
  brepTableGridVertexEntry,
  brepTableHitEntry,
  brepTableKeptEntry,
  brepTableLayerHitEntry,
  brepTableLibrary,
  brepTableOpacityEntry,
  brepTableReversedEntry,
  brepTableShownEntry,
  brepTableSurfaceEntry,
} from '#graphics/three/materials/brep-table-wgsl.js';

/** The verdict of naga on a WGSL text: undefined when valid, otherwise its message. */
const naga = (code: string): string | undefined => {
  try {
    validate(parseWgsl(code));
    return undefined;
  } catch (error) {
    return String((error as { formatted?: string }).formatted ?? error);
  }
};

/**
 * The static programs as the node builder places them: the two read-only blocks bound by name, the library, the
 * entries, and stage entry points that call each entry (the presenter's vertex and fragment stages).
 */
const assemble = (library: string): string => `struct TauBrepBlock { value: array<u32> }
@group(0) @binding(0) var<storage, read> tau_brep_words: TauBrepBlock;
@group(0) @binding(1) var<storage, read> tau_brep_host: TauBrepBlock;
struct TauSection { value: array<vec4f, 8> }
@group(0) @binding(2) var<uniform> tauSectionFirst: TauSection;
@group(0) @binding(3) var<uniform> tauSectionSecond: TauSection;
${library}
${brepTableCornerEntry}
${brepTableHitEntry}
${brepTableFaceEntry}
${brepTableColorEntry}
${brepTableSurfaceEntry}
${brepTableGridVertexEntry}
${brepTableGridDrawEntry}
${brepTableGridInsideEntry}
${brepTableLayerHitEntry}
${brepTableCrossingsEntry}
${brepTableGridCountedEntry}
${brepTableKeptEntry}
${brepTableOpacityEntry}
${brepTableReversedEntry}
${brepTableShownEntry}
@vertex fn vs(@builtin(instance_index) draw: u32) -> @builtin(position) vec4f {
  return vec4f(tau_brep_corner_entry(draw, vec3f(0.5), 0.0) * tau_brep_shown_entry(draw, 0u), 1.0);
}
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let hit = tau_brep_hit_entry(0u, p.xyz, vec3f(0.0, 0.0, 1.0), 0.1, p.xyz, vec3f(0.0, 0.0, 1.0), vec2f(8.0, 0.0));
  return hit + tau_brep_color_entry(0u) + vec4f(tau_brep_surface_entry(0u), tau_brep_face_entry(0u), 0.0);
}
@fragment fn fsLayer(@builtin(position) p: vec4f, @builtin(front_facing) isFront: bool) -> @location(0) vec4f {
  let hit = tau_brep_layer_hit_entry(0u, p.xyz, vec3f(0.0, 0.0, 1.0), 0.1, p.xyz, vec3f(0.0, 0.0, 1.0), vec2f(8.0, 0.0), 1u, 1u);
  return hit * tau_brep_opacity_entry(0u) + select(0.0, 1.0, isFront) - tau_brep_reversed_entry(0u);
}
@fragment fn fsCount(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let half = vec4f(0.0, 0.0, 1.0, 0.5);
  let n = tau_brep_crossings_entry(0u, p.xyz, vec3f(0.0, 0.0, 1.0), -3.0e37, p.xyz, vec3f(0.0, 0.0, 1.0), half, half, 1.0);
  return vec4f(n, tau_brep_grid_counted_entry(0u, p.xy), tau_brep_kept_entry(p.xyz, vec2f(8.0, 0.0)), 1.0);
}
struct GridOut {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) normal: vec3f,
  @location(2) @interpolate(flat) instance: u32,
}
@vertex fn vsGrid(@builtin(instance_index) instance: u32, @location(0) xy: vec2f) -> GridOut {
  var out: GridOut;
  let vertex = tau_brep_grid_vertex_entry(instance, xy);
  out.position = vec4f(vertex[0], 1.0);
  out.uv = vertex[2].xy;
  out.normal = vertex[1];
  out.instance = instance;
  return out;
}
@fragment fn fsGrid(in: GridOut) -> @location(0) vec4f {
  let draw = tau_brep_grid_draw_entry(in.instance);
  return vec4f(in.normal, tau_brep_grid_inside_entry(draw, in.uv)) + tau_brep_color_entry(draw);
}
`;

describe('BRep table presenter WGSL', () => {
  it('should be accepted by naga with both stages calling every entry', () => {
    expect(naga(assemble(brepTableLibrary))).toBeUndefined();
  });

  it.each([
    ['an unbound block name', (code: string) => code.replace('tau_brep_words.value[i]', 'tau_brep_wordz.value[i]')],
    [
      'a write to a read-only block',
      (code: string) => code.replace('return tau_brep_words.value[i];', 'tau_brep_words.value[i] = 0u; return 0u;'),
    ],
    [
      'a u32 read as f32 without bitcast',
      (code: string) =>
        code.replace('return bitcast<f32>(tau_brep_words.value[i]);', 'return tau_brep_words.value[i];'),
    ],
  ])('should be refused by naga with %s (negative control)', (_name, mutate) => {
    const mutated = mutate(brepTableLibrary);

    expect(mutated).not.toBe(brepTableLibrary);
    expect(naga(assemble(mutated))).toBeDefined();
  });

  it('should carry its own atan2: no call of the builtin outside comments', () => {
    const code = brepTableLibrary.replaceAll(/\/\/.*$/gmu, '');

    expect(code).toContain('fn tb_atan2(');
    expect(code).not.toMatch(/(?<!tb_)atan2\(/u);
  });
});
