---
name: cad-wgsl
description: Guides WGSL signed distance fields in main.wgsl: the contract, parameters and what a field cannot do yet. Use when creating or editing .wgsl or .wesl models.
---

# WGSL field authoring

A WGSL model is a signed distance field: `fn field(p: vec3f) -> f32` returns the distance in millimetres from the point `p` to the surface, negative inside. Tau links the module, checks it against the field contract and validates it with naga, then the viewer ray-marches it on the GPU. There is no mesh in between.

## What a field cannot do yet

Say these limits to the person before you start, and again when they matter:

- No file leaves a field: `export_model` has no STL, STEP, 3MF or GLB for it, so it cannot be printed or handed on yet.
- No picture: `screenshot` refuses a field, and the project gets no thumbnail. You cannot look at what you built. Check it with `evaluate_model` (it reports contract and naga errors at the file and line) and by reasoning about the distance function, then tell the person you could not see it and ask them to look in the viewer.
- No GeoSpec: `test_model` cannot load a field, so no volume, bounds or clearance check.
- It draws only where the viewer has WebGPU. On WebGL the pane says so instead of drawing.

When the request needs any of these, say so and offer a kernel that can (OpenSCAD or Replicad for prints and STEP, PicoVoxel for lattices and gyroids you will print). Write WGSL when the person asks for WGSL or WESL, or the project already holds a `.wgsl` or `.wesl` model.

## The file

```wgsl
import tau::sdf::{round_box, cylinder_z};
import tau::op::subtract_round;
import tau::material::{Material, pbr};
import tau::color::srgb;

// Plate width.
// @param min=30 max=90 step=1 unit=mm
override width: f32 = 60.0;

// The box that contains the surface for every allowed parameter value, in millimetres (Z up).
const bounds_min = vec3f(-46.0, -21.0, -9.0);
const bounds_max = vec3f(46.0, 21.0, 9.0);

fn field(p: vec3f) -> f32 {
  return subtract_round(round_box(p, vec3f(0.5 * width, 20.0, 8.0), 3.0), cylinder_z(p, 5.0), 1.0);
}

fn material(p: vec3f) -> Material {
  return pbr(srgb(vec3f(0.16, 0.36, 0.78)), 0.55, 0.0);
}
```

- Millimetres, Z up, right-handed. `main.wgsl` is the entry; `.wesl` works the same.
- `bounds_min` and `bounds_max` are required `const vec3f` literals. The box must hold the surface for every value a parameter can take: the march starts and stops at it, so a surface outside is cut off. Keep it tight; a loose box costs steps.
- `field` is required. `material(p) -> Material` (colour, roughness, metallic) and `gradient(p) -> vec4f` (the xyz gradient, w = 1 when valid) are optional.
- A distance that is not a true distance (a twist, a scale, noise) overshoots: declare `const step_scale: f32 = 0.7;` (0 to 1) so each step shrinks.

## Parameters, textures and the clock

- A parameter is an `override` of type `f32`, `i32`, `u32` or `bool` with a literal default, on one line, with a `// @param` line right above it: `min`, `max`, `step` and `unit` (for example `unit=mm`). The comment above that is its description. It becomes a slider; a drag changes a uniform and never rebuilds the program. Never put `@id(...)` on it.
- A texture is a `// @texture <name> file=<path> [size=WxH or WxHxD] [format=r8unorm|rgba8unorm|rgba8unorm-srgb|r16float|rgba16float] [filter=linear|nearest] [address=repeat|mirror|clamp]` line. `file` is a PNG or raw texels relative to the model. Then `field` and each optional entry take, after `p`, one `name: texture_2d<f32>` (or `texture_3d<f32>`) and one `name_sampler: sampler` per texture, in the order of the `@texture` lines. Sample with `textureSampleLevel(t, s, uv, 0.0)`, `textureSampleGrad` or `textureLoad`.
- A clock is one `override time: f32 = 0.0;` with `// @time loop=<seconds>` above it. Nothing moves until the person presses Play; pictures, meshes and exports use the default.

## The `tau` library and imports

- `tau::sdf`: `sphere(p, r)`, `round_box(p, half, r)`, `cylinder_z(p, r)` (infinite), `capped_cylinder_z(p, r, z0, z1)`.
- `tau::op`: `union_sharp`, `subtract_sharp`, `intersect_sharp` (two distances), and `union_round`, `subtract_round`, `intersect_round` with a blend width `k` in millimetres. `union` is a WGSL reserved word.
- `tau::material`: `Material`, `pbr(color, roughness, metallic)`, `matte(color)`, `mix_material(a, b, t)`. Build materials with these, never `Material(...)`. Colours are linear RGB.
- `tau::color`: `srgb(c)` converts a picker colour to linear.
- Split a model with `import package::<file>::<name>;` for sibling files under the entry's folder. Any other primitive (torus, capsule, gyroid, smooth noise) you write yourself as a WGSL function.

## Not allowed

The host owns the pipeline, so a model has no `@vertex`, `@fragment` or `@compute`, no `@group` or `@binding`, no module-scope `var` (use `override` or `const`), no `enable`, `requires` or `diagnostic` directive, no `discard`, no derivatives (`dpdx`, `fwidth`, ...), no `textureSample` without a level, and no name that starts with `tau_`.

## Errors

`evaluate_model` reports `SHADER_INVALID` with the file, line and column for a contract or naga error, and `RESOURCE_LIMIT` for a module, texture or envelope over the limits. Fix the named line.
