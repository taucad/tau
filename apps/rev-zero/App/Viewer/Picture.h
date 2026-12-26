#pragma once

// A picture laid on from the six sides, as `laid_on` in the core's export.rs does. Between two sides one fades into
// the other. Its rows run down and `up` runs up.
template <typename Number>
static inline float3 picture(texture2d<Number> image, float3 at, float3 facing, float4 laid) {
    constexpr sampler repeating(address::repeat, filter::linear, mip_filter::linear, max_anisotropy(4));
    float3 side = select(float3(-1), float3(1), facing >= 0);
    float2 sides[3] = {float2(at.y * side.x, at.z), float2(-at.x * side.y, at.z), float2(at.x, at.y * side.z)};
    float3 share = pow(abs(facing), float3(8));
    share /= max(share.x + share.y + share.z, 1e-6);
    float3 color = 0;
    for (int i = 0; i < 3; i++) {
        float2 place = float2(dot(sides[i], laid.xy), -dot(sides[i], laid.zw));
        color += float3(image.sample(repeating, place).rgb) * share[i];
    }
    return color;
}
