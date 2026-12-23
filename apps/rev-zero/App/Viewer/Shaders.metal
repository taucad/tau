#include <metal_stdlib>
using namespace metal;

// Laid out like `FrameUniforms` and `InstanceUniforms` in Renderer.swift.
struct Frame {
    float4x4 viewProjection;
    float4 eye;        // xyz
    float4 background;
    float4 ink;        // edge and grid colour
    float4 accent;
    float2 viewport;   // pixels
    float edgeWidth;   // pixels
    float gridStep;    // millimetres between fine lines
    float4 grid;       // centre xy, height z, radius w
};

struct Instance {
    float4x4 transform;
    float4 color;
    float4 flags;      // x: selected
};

// Colours arrive as people write them (sRGB); light is added up in linear space.
static float3 linear(float3 color) { return pow(max(color, 0), 2.2); }

struct PackedVertex { packed_float3 position; packed_float3 normal; };

struct Surface {
    float4 position [[position]];
    float3 world;
    float3 normal;
    float4 color [[flat]];
    float selected [[flat]];
};

vertex Surface surface_vertex(uint vertexID [[vertex_id]], uint instanceID [[instance_id]],
                              const device PackedVertex *vertices [[buffer(0)]],
                              const device Instance *instances [[buffer(1)]],
                              constant Frame &frame [[buffer(2)]]) {
    Instance instance = instances[instanceID];
    PackedVertex in = vertices[vertexID];
    float4 world = instance.transform * float4(float3(in.position), 1);
    // Cofactors, so normals stay right under uneven scale and mirroring.
    float3 x = instance.transform[0].xyz, y = instance.transform[1].xyz, z = instance.transform[2].xyz;
    float3 normal = float3(in.normal);
    Surface out;
    out.position = frame.viewProjection * world;
    out.world = world.xyz;
    out.normal = cross(y, z) * normal.x + cross(z, x) * normal.y + cross(x, y) * normal.z;
    out.color = instance.color;
    out.selected = instance.flags.x;
    return out;
}

fragment float4 surface_fragment(Surface in [[stage_in]], constant Frame &frame [[buffer(2)]]) {
    float3 view = normalize(frame.eye.xyz - in.world);
    float3 normal = normalize(in.normal);
    // Both sides are lit: flat shapes have only one, and a mirrored part turns the other way.
    if (dot(normal, view) < 0) normal = -normal;
    float3 key = normalize(view + float3(0, 0, 0.9));
    float sky = 0.5 + 0.5 * normal.z;
    float light = mix(0.42, 0.62, sky) + 0.48 * saturate(dot(normal, key));
    float rim = pow(1 - saturate(dot(normal, view)), 4) * 0.12;
    float shine = pow(saturate(dot(normal, normalize(key + view))), 48) * 0.10;
    float3 color = linear(in.color.rgb) * light + rim + shine;
    color = mix(color, linear(frame.accent.rgb) * (0.55 + 0.55 * light), in.selected * 0.55);
    return float4(color * in.color.a, in.color.a);
}

struct Line {
    float4 position [[position]];
    float across;
    float4 color [[flat]];
};

/// Each edge is a screen-space strip two triangles wide, a set number of pixels thick.
vertex Line edge_vertex(uint vertexID [[vertex_id]], uint instanceID [[instance_id]],
                        const device packed_float3 *points [[buffer(0)]],
                        const device Instance *instances [[buffer(1)]],
                        constant Frame &frame [[buffer(2)]]) {
    const uint corners[6] = {0, 1, 2, 2, 1, 3};
    uint corner = corners[vertexID % 6];
    uint edge = vertexID / 6;
    Instance instance = instances[instanceID];
    float4 a = frame.viewProjection * instance.transform * float4(float3(points[edge * 2]), 1);
    float4 b = frame.viewProjection * instance.transform * float4(float3(points[edge * 2 + 1]), 1);
    float4 here = corner < 2 ? a : b;
    float side = (corner & 1) ? 1 : -1;
    float2 direction = (b.xy / b.w - a.xy / a.w) * frame.viewport;
    float span = length(direction);
    float2 across = span > 1e-5 ? float2(-direction.y, direction.x) / span : float2(0);
    here.xy += across * side * (frame.edgeWidth + 1) / frame.viewport * here.w;
    // Slightly nearer than the surface it lies on. Depth is reversed, so nearer is larger.
    here.z *= 1.0015;
    Line out;
    out.position = (a.w <= 0 || b.w <= 0) ? float4(0, 0, -1, 1) : here;
    out.across = side * (frame.edgeWidth + 1);
    out.color = instance.flags.x > 0.5 ? frame.accent : float4(frame.ink.rgb, frame.ink.a * instance.color.a);
    return out;
}

fragment float4 edge_fragment(Line in [[stage_in]], constant Frame &frame [[buffer(2)]]) {
    float alpha = in.color.a * saturate(frame.edgeWidth + 0.5 - abs(in.across));
    return float4(linear(in.color.rgb) * alpha, alpha);
}

struct Ground { float4 position [[position]]; float2 world; };

vertex Ground ground_vertex(uint vertexID [[vertex_id]], constant Frame &frame [[buffer(2)]]) {
    float2 corner = float2(vertexID & 1, vertexID >> 1) * 2 - 1;
    Ground out;
    out.world = frame.grid.xy + corner * frame.grid.w;
    out.position = frame.viewProjection * float4(out.world, frame.grid.z, 1);
    return out;
}

static float lines(float2 position, float spacing) {
    float2 cell = position / spacing;
    float2 width = fwidth(cell);
    float2 distance = abs(fract(cell - 0.5) - 0.5) / max(width, 1e-6);
    // Lines closer than a few pixels fade out instead of shimmering.
    float2 line = saturate(1 - distance) * saturate(1.5 - width * 4);
    return max(line.x, line.y);
}

fragment float4 ground_fragment(Ground in [[stage_in]], constant Frame &frame [[buffer(2)]]) {
    float fade = saturate(1 - length(in.world - frame.grid.xy) / frame.grid.w);
    float alpha = max(lines(in.world, frame.gridStep) * 0.35, lines(in.world, frame.gridStep * 10) * 0.8);
    alpha *= fade * fade * frame.ink.a * 0.55;
    return float4(linear(frame.ink.rgb) * alpha, alpha);
}
