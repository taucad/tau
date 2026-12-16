
var<private> m_width: f32;
var<private> m_time: f32;

struct m_Material { color: vec3f, roughness: f32, metallic: f32 }

fn m_ripple(p: vec3f, height: texture_2d<f32>, height_sampler: sampler) -> f32 {
  let uv = p.xy / 64.0 + vec2f(0.05 * m_time, 0.0);
  return textureSampleLevel(height, height_sampler, uv, 0.0).r;
}

fn m_grain(p: vec3f, noise: texture_3d<f32>) -> f32 {
  // Wrap by the texture's own size, so the load stays inside it whatever size the host binds.
  let size = vec3i(textureDimensions(noise));
  return textureLoad(noise, ((vec3i(floor(p)) % size) + size) % size, 0).r;
}

fn m_field(p: vec3f, noise: texture_3d<f32>, noise_sampler: sampler, height: texture_2d<f32>, height_sampler: sampler) -> f32 {
  let slab = max(abs(p.x) - 0.5 * m_width, max(abs(p.y) - 20.0, abs(p.z) - 8.0));
  let soft = textureSampleLevel(noise, noise_sampler, p / 64.0, 0.0).r;
  return slab - 2.0 * m_ripple(p, height, height_sampler) - 0.5 * soft;
}

fn m_material(p: vec3f, noise: texture_3d<f32>, noise_sampler: sampler, height: texture_2d<f32>, height_sampler: sampler) -> m_Material {
  // The grain steps from texel to texel, so it colours the surface: in the distance it would break the march.
  let tint = textureSampleLevel(noise, noise_sampler, p / 32.0, 0.0).rgb * (0.75 + 0.25 * m_grain(p, noise));
  return m_Material(mix(vec3f(0.2, 0.4, 0.8), tint, 0.5), 0.5, 0.0);
}
