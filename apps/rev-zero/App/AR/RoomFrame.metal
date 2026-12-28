#include <metal_stdlib>
using namespace metal;

// How the room reaches the screen (RoomScreen.swift): the camera's picture under the model, then the finished picture
// as the phone sees it a moment later.

struct FrameOut {
    float4 position [[position]];
    float3 place;
};

/// One triangle over the whole picture. `map` takes a place on it, from the top left, to a place on what is read.
vertex FrameOut room_frame(uint index [[vertex_id]], constant float3x3 &map [[buffer(0)]]) {
    float2 corner = float2((index << 1) & 2, index & 2);
    FrameOut out;
    out.position = float4(corner * 2 - 1, 0, 1);
    out.place = map * float3(corner.x, 1 - corner.y, 1);
    return out;
}

/// The camera's picture, which comes as brightness and colour apart. The numbers are those of ARKit's own example.
fragment half4 room_camera(FrameOut in [[stage_in]], texture2d<float> luma [[texture(0)]], texture2d<float> chroma [[texture(1)]]) {
    constexpr sampler smooth(filter::linear, address::clamp_to_edge);
    float2 place = in.place.xy / in.place.z;
    float light = luma.sample(smooth, place).r;
    float2 colour = chroma.sample(smooth, place).rg - 0.5;
    float3 seen = float3(light + 1.402 * colour.y, light - 0.3441 * colour.x - 0.7141 * colour.y, light + 1.772 * colour.x);
    return half4(half3(saturate(seen)), 1);
}

/// The finished picture, moved. One read for each point of the screen, whatever the model is.
fragment half4 room_turned(FrameOut in [[stage_in]], texture2d<half> picture [[texture(0)]]) {
    constexpr sampler smooth(filter::linear, address::clamp_to_edge);
    return half4(picture.sample(smooth, in.place.xy / in.place.z).rgb, 1);
}

/// The room all round as one flat picture, which is what RealityKit takes light from. Straight ahead is its middle.
kernel void room_round(texturecube<float> room [[texture(0)]], device half4 *flat [[buffer(0)]], constant uint2 &size [[buffer(1)]],
                       uint2 at [[thread_position_in_grid]]) {
    constexpr sampler smooth(filter::linear, mip_filter::linear);
    float2 place = (float2(at) + 0.5) / float2(size);
    float turn = (place.x - 0.5) * 2 * M_PI_F, rise = (0.5 - place.y) * M_PI_F;
    float3 direction = float3(sin(turn) * cos(rise), sin(rise), -cos(turn) * cos(rise));
    // A picture of the room is seen from inside, in a space whose Z runs the other way.
    float smaller = max(log2(float(room.get_width()) * 4 / float(size.x)), 0.0);
    float3 light = room.sample(smooth, direction * float3(1, 1, -1), level(smaller)).rgb;
    flat[at.y * size.x + at.x] = half4(half3(min(light, 1000.0)), 1);
}
