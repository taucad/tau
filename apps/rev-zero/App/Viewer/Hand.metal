#include <metal_stdlib>
using namespace metal;

// What marks a part that is in a hand: a ring where it was taken hold of, and a line from there to the finger. Drawn over
// everything, in the model's own picture, so that it is where the part is.

// Laid out like `HandUniforms` in Renderer.swift. All lengths are in pixels, from the top left.
struct Mark {
    float2 ring;
    float2 finger;
    float2 viewport;
    float radius;
    float width;
    float4 color;
    float4 halo;       // what keeps it apart from a part of the same colour
    uint hasLine;
    uint isAtEnd;
};

vertex float4 hand_vertex(uint vertexID [[vertex_id]], constant Mark &mark [[buffer(0)]]) {
    float2 end = mark.hasLine ? mark.finger : mark.ring;
    float2 room = mark.radius + 3 * mark.width + 2;
    float2 low = min(mark.ring, end) - room, high = max(mark.ring, end) + room;
    float2 at = mix(low, high, float2(vertexID & 1, vertexID >> 1)) / mark.viewport * 2 - 1;
    return float4(at.x, -at.y, 0, 1);
}

fragment float4 hand_fragment(float4 position [[position]], constant Mark &mark [[buffer(0)]]) {
    float half_ = mark.width / 2;
    float from = length(position.xy - mark.ring);
    // At an end the ring is filled.
    float away = mark.isAtEnd ? from - mark.radius - half_ : abs(from - mark.radius) - half_;
    float2 way = mark.finger - mark.ring;
    float span = length(way);
    if (mark.hasLine && span > mark.radius) {
        float2 along = way / span;
        float place = dot(position.xy - mark.ring, along);
        float reached = clamp(place, mark.radius, span);
        float line = length(position.xy - mark.ring - along * reached) - half_;
        if (mark.isAtEnd) {
            // Dashed, from the ring on.
            float period = mark.width * 4;
            float dash = fract((place - mark.radius) / period) * period;
            line = max(line, abs(dash - period / 2) - period / 4);
        }
        away = min(away, line);
    }
    float drawn = saturate(0.5 - away), around = saturate(0.5 - away + mark.width * 0.6) * mark.halo.a;
    float3 color = pow(mix(mark.halo.rgb, mark.color.rgb, drawn), 2.2);
    float alpha = max(drawn, around);
    return float4(color * alpha, alpha);
}
