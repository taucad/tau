---
name: cad-wgsl
description: Guides WGSL signed distance fields in main.wgsl: the contract, parameters, meshed exports and limits. Use when creating or editing .wgsl or .wesl models.
---

# WGSL field authoring

A WGSL model is a signed distance field: `fn field(p: vec3f) -> f32` returns millimetres to the surface, negative inside. Tau checks the module against the field contract and naga, then the viewer ray-marches it on the GPU.

## Exports, measuring, printing and limits

- `export_model` meshes the field on the GPU (256 cells along the box's longest side) into GLB, glTF, STL or 3MF; all but STL keep the `material` colours. Detail under a cell is lost: keep the box tight. Over 2.5 million triangles is `RESOURCE_LIMIT`.
- `evaluate_model`'s summary, `screenshot` and `test_model` read that mesh, not the field. GeoSpec measures it: bounds, volume, surface area, mass, centre of mass, `toBeWatertight`; the exact-feature matchers need STEP and refuse. No thumbnail yet.
- Slicing (`gcode.3mf`) and printing take the same mesh. A `material` that changes colour across one solid prints as one filament, in the colour of most of its surface, with a warning.
- The field draws only on WebGPU; it meshes on WebGPU or WebGL2, and with neither the mesh is `GPU_UNAVAILABLE`.

For STEP or exact edges, offer Replicad or OpenSCAD. Write WGSL when asked for WGSL or WESL, or when the project already has a `.wgsl` or `.wesl` model.

## The file

```wgsl
import tau::sdf::{round_box, cylinder_z};
import tau::op::subtract_round;
import tau::material::{Material, pbr};
import tau::color::srgb;

// Plate width.
// @param min=30 max=90 step=1 unit=mm
override width: f32 = 60.0;

const bounds_min = vec3f(-46.0, -21.0, -9.0);
const bounds_max = vec3f(46.0, 21.0, 9.0);

fn field(p: vec3f) -> f32 {
  return subtract_round(round_box(p, vec3f(0.5 * width, 20.0, 8.0), 3.0), cylinder_z(p, 5.0), 1.0);
}

fn material(p: vec3f) -> Material {
  return pbr(srgb(vec3f(0.16, 0.36, 0.78)), 0.55, 0.0);
}
```

- Millimetres, Z up. The entry is `main.wgsl`; `.wesl` works the same.
- `field` and the `const vec3f` literals `bounds_min` and `bounds_max` are required. The box holds the surface for every parameter value; outside it is cut off. Keep it tight.
- Optional: `material(p) -> Material`, `gradient(p) -> vec4f` (xyz gradient, w = 1 when valid) and `const step_scale: f32` (above 0, at most 1) for a distance that overshoots.

## Parameters, textures and the clock

- An `override` (`f32`, `i32`, `u32` or `bool`) with a literal default and a `// @param min= max= step= unit=` line above it is a slider; the comment above is its description. No `@id`.
- `// @texture <name> file=<path>`: a PNG, or raw texels with `size=WxH` or `WxHxD` (3D) and `format=`. It adds `<name>: texture_2d<f32>` (`texture_3d<f32>` for 3D) and `<name>_sampler: sampler` after `p` in `field` and each optional entry, in line order. Sample with `textureSampleLevel`.
- `// @time loop=<seconds>` above `override time: f32 = 0.0;` is the clock.

## Library

`tau::sdf` (`sphere`, `round_box`, `cylinder_z`, `capped_cylinder_z`), `tau::op` (union, subtract and intersect as `_sharp`, or `_round` with a blend in millimetres), `tau::material` (`pbr(color, roughness, metallic)`, `matte`, `mix_material`; never `Material(...)`; linear RGB) and `tau::color::srgb`. `import package::<file>::<name>;` reaches sibling files. Write anything else (torus, gyroid, noise) yourself.

## Not allowed and errors

No entry-point attributes, `@group` or `@binding`, module-scope `var`, directives, `discard`, derivatives, `textureSample` without a level, or names starting `tau_`. `evaluate_model` reports `SHADER_INVALID` at the file, line and column, and `RESOURCE_LIMIT` over a limit.
