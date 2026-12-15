// A sphere roughened by a 3D noise tile that drifts with the clock.
// @texture noise file=noise.r8 size=4x4x4 format=r8unorm filter=linear address=repeat

// Seconds on the host's clock. Pictures, meshes and exports use the default.
// @time loop=8
override time: f32 = 0.0;

// @param min=5 max=30 unit=mm
override radius: f32 = 20.0;

const bounds_min = vec3f(-34.0, -34.0, -34.0);
const bounds_max = vec3f(34.0, 34.0, 34.0);
const step_scale: f32 = 0.7;

fn field(p: vec3f, noise: texture_3d<f32>, noise_sampler: sampler) -> f32 {
  let drift = vec3f(0.0, 0.0, time / 8.0);
  let grain = textureSampleLevel(noise, noise_sampler, p / 64.0 + drift, 0.0).r;
  return length(p) - radius - 2.0 * grain;
}
