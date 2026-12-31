#include <metal_stdlib>
using namespace metal;

// What marks a part that is in a hand: a ring where it was taken hold of, and a line from there to the finger. Drawn over
// everything, in the model's own picture, so that it is where the part is.

// Laid out like `HandUniforms` in HandUniforms.swift. All lengths are in pixels, from the top left.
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

// Laid out like `StrokeUniforms` in HandUniforms.swift.
struct Stroke {
    float2 viewport;
    float width;
    float length;
    float4 color;      // its last part is how strong it is
    float4 halo;
    uint count;
};

struct StrokePoint {
    float4 position [[position]];
    float across;      // from the middle of the line
    float along;       // from its first point
};

/// A ribbon along the points, two corners for each. A point has its place and how far along it is.
vertex StrokePoint way_vertex(uint vertexID [[vertex_id]], constant Stroke &stroke [[buffer(0)]], constant float4 *points [[buffer(1)]]) {
    uint index = vertexID >> 1, last = stroke.count - 1;
    float2 way = points[min(index + 1, last)].xy - points[max(index, 1u) - 1].xy;
    way = length(way) > 1e-4 ? normalize(way) : float2(1, 0);
    float room = stroke.width * 1.1 + 1;
    float side = (vertexID & 1) ? room : -room;
    // The round ends stand out over the points.
    float over = index == 0 ? -room : index == last ? room : 0;
    float2 at = (points[index].xy + float2(-way.y, way.x) * side + way * over) / stroke.viewport * 2 - 1;
    return { float4(at.x, -at.y, 0, 1), side, points[index].z + over };
}

fragment float4 way_fragment(StrokePoint in [[stage_in]], constant Stroke &stroke [[buffer(0)]]) {
    float over = max(max(-in.along, in.along - stroke.length), 0.0);
    float away = length(float2(in.across, over)) - stroke.width / 2;
    float drawn = saturate(0.5 - away), around = saturate(0.5 - away + stroke.width * 0.6) * stroke.halo.a;
    float3 color = pow(mix(stroke.halo.rgb, stroke.color.rgb, drawn), 2.2);
    float alpha = max(drawn, around) * stroke.color.a;
    return float4(color * alpha, alpha);
}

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
