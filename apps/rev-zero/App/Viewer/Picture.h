#pragma once

// A picture laid on from the six sides, as `laid_on` in the core's export.rs does. Between two sides one fades into
// the other. Its rows run down and `up` runs up.
template <typename Number>
static inline float3 picture(texture2d<Number> image, float3 at, float3 facing, float4 laid) {
    constexpr sampler repeating(address::repeat, filter::linear, mip_filter::linear, max_anisotropy(4));
    float3 side = select(float3(-1), float3(1), facing >= 0);
    float3 share = pow(abs(facing), float3(8));
    share /= max(share.x + share.y + share.z, 1e-6);
    // One after the other and not in a loop, so that the length of a shader is what it costs (scripts/shader_budget.py).
    float2 x = float2(at.y * side.x, at.z), y = float2(-at.x * side.y, at.z), z = float2(at.x, at.y * side.z);
    return float3(image.sample(repeating, float2(dot(x, laid.xy), -dot(x, laid.zw))).rgb) * share.x
        + float3(image.sample(repeating, float2(dot(y, laid.xy), -dot(y, laid.zw))).rgb) * share.y
        + float3(image.sample(repeating, float2(dot(z, laid.xy), -dot(z, laid.zw))).rgb) * share.z;
}
