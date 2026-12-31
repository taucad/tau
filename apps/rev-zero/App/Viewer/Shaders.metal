#include <metal_stdlib>
using namespace metal;
#include "Picture.h"

// Laid out like `FrameUniforms` and `InstanceUniforms` in Renderer.swift.
struct Frame {
    float4x4 viewProjection;
    float4 eye;        // xyz, and w: 1 when a cut has the colour of cut material, 0 when colours stand for values
    float4 background;
    float4 ink;        // edge and grid colour
    float4 accent;
    float2 viewport;   // pixels
    float edgeWidth;   // pixels
    float gridStep;    // millimetres between fine lines
    float4 grid;       // centre xy, height z, radius w
    float4 cut;        // plane normal xyz and offset w; what lies beyond is not drawn
    float4 glow;       // x: how bright a part is that answers a finger
};

// How strongly a part is marked: 1 is selected, 2 is in a hand, and one that answers a finger comes on top of what it is.
static float marked(float look, constant Frame &frame) { return look < 0 ? -look - 1 + frame.glow.x * 0.6 : look; }

// Clipping in the vertex stage keeps the GPU's hidden surface removal, which a discard would turn off.
static float kept(float3 world, constant Frame &frame) { return frame.cut.w - dot(world, frame.cut.xyz); }

struct Instance {
    float4x4 transform;
    float4 color;
    float4 look;       // x: how it is marked (`marked`), y: metalness, z: roughness, w: has a picture
    float4 laid;       // across for s and t, up for s and t, in pictures for each unit of the part
};

// Colours arrive as people write them (sRGB); light is added up in linear space.
static float3 linear(float3 color) { return pow(max(color, 0), 2.2); }

struct PackedVertex { packed_float3 position; packed_float3 normal; };

// Laid out like `MoveUniforms` in Renderer.swift.
struct Move {
    float offset, speed;  // the shares of `Glide` in the core's protocol.rs
    float opacity;
    uint isBent;
    float from, to;       // the samples it is drawn on
};

// How far a point is from its place in the newest mesh, how fast it was, and how much its normal differs.
struct Bend { packed_float3 offset; packed_float3 speed; packed_float3 turn; };

// Laid out like `EarlierUniforms` in Renderer.swift.
struct Earlier {
    float offset, speed, offsetChange, speedChange;
    uint count, hasOrigins, wasBent;
};

struct Origin { packed_uint3 corners; packed_float3 shares; };

// For each point of a new mesh: where the picture has it now, and how fast it goes there.
kernel void bend(uint id [[thread_position_in_grid]],
                 const device Origin *origins [[buffer(0)]],
                 const device PackedVertex *vertices [[buffer(1)]],
                 const device PackedVertex *old [[buffer(2)]],
                 const device Bend *bends [[buffer(3)]],
                 constant Earlier &earlier [[buffer(4)]],
                 device Bend *out [[buffer(5)]]) {
    if (id >= earlier.count) return;
    uint3 corners = uint3(id);
    float3 shares = float3(1, 0, 0);
    if (earlier.hasOrigins) {
        corners = uint3(origins[id].corners);
        shares = float3(origins[id].shares);
    }
    float3 position = 0, speed = 0, normal = 0;
    for (int i = 0; i < 3; i++) {
        if (shares[i] == 0) continue;
        float3 at = float3(old[corners[i]].position), up = float3(old[corners[i]].normal);
        if (earlier.wasBent) {
            Bend bend = bends[corners[i]];
            at += float3(bend.offset) * earlier.offset + float3(bend.speed) * earlier.speed;
            up += float3(bend.turn) * earlier.offset;
            speed += (float3(bend.offset) * earlier.offsetChange + float3(bend.speed) * earlier.speedChange) * shares[i];
        }
        position += at * shares[i];
        normal += up * shares[i];
    }
    out[id].offset = position - float3(vertices[id].position);
    out[id].speed = speed;
    out[id].turn = normal / max(length(normal), 1e-6) - float3(vertices[id].normal);
}

// The points where they are now, for the room, whose renderer takes a mesh and no offsets.
kernel void bent(uint id [[thread_position_in_grid]],
                 const device PackedVertex *vertices [[buffer(0)]],
                 const device Bend *bends [[buffer(1)]],
                 constant Move &move [[buffer(2)]],
                 constant uint &count [[buffer(3)]],
                 device PackedVertex *out [[buffer(4)]]) {
    if (id >= count) return;
    Bend bend = bends[id];
    out[id].position = float3(vertices[id].position) + float3(bend.offset) * move.offset + float3(bend.speed) * move.speed;
    float3 normal = float3(vertices[id].normal) + float3(bend.turn) * move.offset;
    out[id].normal = normal / max(length(normal), 1e-6);
}

struct SurfaceOut {
    float4 position [[position]];
    float kept [[clip_distance]] [1];
    float3 world;
    float3 normal;
    float4 color [[flat]];
    float4 look [[flat]];
    // In the part's own space, so a picture stays with a part that moves.
    float3 local;
    float3 facing;
    float4 laid [[flat]];
};

struct Surface {
    float4 position [[position]];
    float3 world;
    float3 normal;
    float4 color [[flat]];
    float4 look [[flat]];
    // In the part's own space, so a picture stays with a part that moves.
    float3 local;
    float3 facing;
    float4 laid [[flat]];
};

// What a polished surface mirrors: a bright room above a dim floor, with a tall lamp on each side. Roughness
// spreads every border, as it does with a real reflection. It is worked out, so it needs no image in memory.
static float room(float3 direction, float roughness) {
    float blur = 0.08 + roughness;
    float light = mix(0.20, 0.72, smoothstep(-blur, blur, direction.z));
    // The lamps stand upright, so the straight wall of a tube catches them too.
    float2 around = direction.xy / max(length(direction.xy), 0.2);
    float left = smoothstep(0.90 - 0.6 * roughness, 1.0, dot(around, float2(-0.98, 0.20)));
    float right = smoothstep(0.94 - 0.6 * roughness, 1.0, dot(around, float2(0.50, -0.87)));
    return light + (left * 0.9 + right * 0.6) * (1 - 0.6 * roughness);
}

static SurfaceOut placed(uint vertexID, uint instanceID, const device PackedVertex *vertices, const device Instance *instances,
                         constant Frame &frame, const device Bend *bends, constant Move &move) {
    Instance instance = instances[instanceID];
    PackedVertex in = vertices[vertexID];
    if (move.isBent) {
        Bend bend = bends[vertexID];
        in.position = float3(in.position) + float3(bend.offset) * move.offset + float3(bend.speed) * move.speed;
        in.normal = float3(in.normal) + float3(bend.turn) * move.offset;
    }
    float4 world = instance.transform * float4(float3(in.position), 1);
    // Cofactors, so normals stay right under uneven scale and mirroring.
    float3 x = instance.transform[0].xyz, y = instance.transform[1].xyz, z = instance.transform[2].xyz;
    float3 normal = float3(in.normal);
    SurfaceOut out;
    out.position = frame.viewProjection * world;
    out.kept[0] = kept(world.xyz, frame);
    out.world = world.xyz;
    out.normal = (cross(y, z) * normal.x + cross(z, x) * normal.y + cross(x, y) * normal.z) * sign(dot(cross(x, y), z));
    out.color = float4(instance.color.rgb, instance.color.a * move.opacity);
    out.look = instance.look;
    out.local = float3(in.position);
    out.facing = normal;
    out.laid = instance.laid;
    return out;
}

vertex SurfaceOut surface_vertex(uint vertexID [[vertex_id]], uint instanceID [[instance_id]],
                              const device PackedVertex *vertices [[buffer(0)]],
                              const device Instance *instances [[buffer(1)]],
                              constant Frame &frame [[buffer(2)]],
                              const device Bend *bends [[buffer(3)]],
                              constant Move &move [[buffer(4)]]) {
    return placed(vertexID, instanceID, vertices, instances, frame, bends, move);
}

static float4 shaded(Surface in, constant Frame &frame, texture2d<float> image) {
    float3 view = normalize(frame.eye.xyz - in.world);
    float3 normal = normalize(in.normal);
    // In a model cut open, the inside of a surface is where the cut went through material.
    if (any(frame.cut.xyz != 0) && dot(normal, view) < -0.02 && in.color.a == 1) return float4(linear(mix(float3(0.62), float3(0.95, 0.52, 0.20), frame.eye.w)), 1);
    // Both sides are lit: flat shapes have only one.
    if (dot(normal, view) < 0) normal = -normal;
    float3 key = normalize(view + float3(0, 0, 0.9));
    float sky = 0.5 + 0.5 * normal.z;
    float light = mix(0.42, 0.62, sky) + 0.48 * saturate(dot(normal, key));
    float rim = pow(1 - saturate(dot(normal, view)), 4) * 0.12;
    float metal = in.look.y, roughness = max(in.look.z, 0.08);
    // The rougher, the wider and the fainter.
    float narrow = 3 / pow(roughness, 4);
    float shine = pow(saturate(dot(normal, normalize(key + view))), narrow) * 0.10 * clamp(sqrt(narrow / 48), 0.3, 5.0);
    float3 base = linear(in.color.rgb);
    if (in.look.w > 0) base *= picture(image, in.local, normalize(in.facing), in.laid);
    float3 color = base * light + rim + shine;
    if (metal > 0) {
        // A metal has no colour of its own beneath the surface: it tints what it mirrors.
        float edge = pow(1 - saturate(dot(normal, view)), 5) * (1 - roughness);
        float3 mirrored = mix(base, float3(1), edge) * (room(reflect(-view, normal), roughness) + 0.25 * light + shine);
        color = mix(color, mirrored, metal);
    }
    float mark = marked(in.look.x, frame);
    color = mix(color, linear(frame.accent.rgb) * (0.55 + 0.55 * light), min(mark, 1.0) * 0.55 + max(mark - 1, 0.0) * 0.30);
    // What is in a hand has a bright rim too, for eyes that do not tell the colour.
    color += saturate(mark - 1) * 0.7 * pow(1 - saturate(dot(normal, view)), 2.5);
    return float4(color * in.color.a, in.color.a);
}

fragment float4 surface_fragment(Surface in [[stage_in]], constant Frame &frame [[buffer(2)]],
                                 texture2d<float> image [[texture(0)]]) {
    return shaded(in, frame, image);
}

struct Faded { float4 color [[color(0)]]; uint samples [[sample_mask]]; };

// What comes is drawn on some samples of a pixel and what goes on all the others, so together they are always one
// solid picture. The order of the samples changes from pixel to pixel, which gives 64 steps instead of four.
fragment Faded fading_fragment(Surface in [[stage_in]], constant Frame &frame [[buffer(2)]],
                               constant Move &move [[buffer(4)]], texture2d<float> image [[texture(0)]]) {
    const uint order[16] = {0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5};
    uint2 pixel = uint2(in.position.xy);
    uint first = order[(pixel.y & 3) * 4 + (pixel.x & 3)];
    Faded out;
    out.samples = 0;
    for (uint i = 0; i < 4; i++) {
        float place = (float(((first + i * 4) & 15) * 4 + i) + 0.5) / 64;
        if (place >= move.from && place < move.to) out.samples |= 1u << i;
    }
    if (out.samples == 0) discard_fragment();
    out.color = shaded(in, frame, image);
    return out;
}

// Laid out like `ScaleUniforms` in Renderer.swift. The lines of the scale, and the colour between two of them.
struct Scale {
    float first, step;
    float bands;
    float unused;
    float4 colors[10];
};

struct PaintedOut {
    float4 position [[position]];
    float kept [[clip_distance]] [1];
    float3 world;
    float3 normal;
    float value;
    float3 plain [[flat]];
};

struct Painted {
    float4 position [[position]];
    float3 world;
    float3 normal;
    float value;
    float3 plain [[flat]];
};

// A surface with a value at each point: what an analysis found there.
vertex PaintedOut painted_vertex(uint vertexID [[vertex_id]], uint instanceID [[instance_id]],
                              const device PackedVertex *vertices [[buffer(0)]],
                              const device Instance *instances [[buffer(1)]],
                              constant Frame &frame [[buffer(2)]],
                              const device Bend *bends [[buffer(3)]],
                              constant Move &move [[buffer(4)]],
                              const device float *values [[buffer(6)]]) {
    SurfaceOut surface = placed(vertexID, instanceID, vertices, instances, frame, bends, move);
    PaintedOut out;
    out.position = surface.position;
    out.kept[0] = surface.kept[0];
    out.world = surface.world;
    out.normal = surface.normal;
    out.value = values[vertexID];
    out.plain = surface.color.rgb;
    return out;
}

// One colour from line to line, and a thin dark line at each, so that lines can be counted where colours cannot be told
// apart. `place` counts in steps from the first line.
static float3 banded(float place, constant Scale &scale) {
    float3 color = scale.colors[uint(clamp(place, 0.0, scale.bands - 1))].rgb;
    float width = max(fwidth(place), 1e-6);
    float line = round(place);
    // The ends of the scale are no lines on the model. Lines closer than a few pixels fade out.
    float seen = line > 0.5 && line < scale.bands - 0.5 ? saturate(1.1 - abs(place - line) / width) * saturate(1.5 - width * 4) : 0;
    return mix(linear(color), float3(0.02), seen * 0.75);
}

fragment float4 painted_fragment(Painted in [[stage_in]], constant Frame &frame [[buffer(2)]], constant Scale &scale [[buffer(6)]]) {
    float3 view = normalize(frame.eye.xyz - in.world);
    float3 normal = normalize(in.normal);
    if (dot(normal, view) < 0) normal = -normal;
    // Less light and shade than usual, and no shine, because a colour has to mean the same everywhere.
    float light = 0.80 + 0.20 * saturate(dot(normal, normalize(view + float3(0, 0, 0.9))));
    // Whatever has no value is plain.
    float place = (in.value - scale.first) / scale.step;
    float3 color = isfinite(in.value) ? banded(isfinite(place) ? place : 0, scale) : linear(in.plain);
    return float4(color * light, 1);
}

// Laid out like `SliceUniforms` in Renderer.swift: a flat piece through a grid of values.
struct Slice {
    float4 corners[4];
    float4 places[4];  // where each is in the grid, from 0 to 1
};

struct Sliced {
    float4 position [[position]];
    float3 place;
};

vertex Sliced slice_vertex(uint vertexID [[vertex_id]], constant Slice &slice [[buffer(0)]], constant Frame &frame [[buffer(2)]]) {
    float3 world = slice.corners[vertexID].xyz;
    Sliced out;
    out.position = frame.viewProjection * float4(world, 1);
    // On the surface where the two meet, not behind it. Depth is reversed.
    out.position.z *= 1.0005;
    out.place = slice.places[vertexID].xyz;
    return out;
}

fragment float4 slice_fragment(Sliced in [[stage_in]], constant Scale &scale [[buffer(6)]], texture3d<float> values [[texture(1)]]) {
    constexpr sampler between(address::clamp_to_edge, filter::linear);
    float2 value = values.sample(between, in.place).rg;
    float place = value.r / max(value.g, 1e-3) * scale.bands;
    float3 color = banded(place, scale);
    if (any(in.place < 0) || any(in.place > 1) || value.g < 0.5) discard_fragment();
    return float4(color, 1);
}

struct LineOut {
    float4 position [[position]];
    float kept [[clip_distance]] [1];
    float across;
    float4 color [[flat]];
};

struct Line {
    float4 position [[position]];
    float across;
    float4 color [[flat]];
};

/// Each edge is a screen-space strip two triangles wide, a set number of pixels thick.
vertex LineOut edge_vertex(uint vertexID [[vertex_id]], uint instanceID [[instance_id]],
                        const device packed_float3 *points [[buffer(0)]],
                        const device Instance *instances [[buffer(1)]],
                        constant Frame &frame [[buffer(2)]],
                        const device Bend *bends [[buffer(3)]],
                        constant Move &move [[buffer(4)]],
                        const device uint *ends [[buffer(5)]]) {
    const uint corners[6] = {0, 1, 2, 2, 1, 3};
    uint corner = corners[vertexID % 6];
    uint edge = vertexID / 6;
    Instance instance = instances[instanceID];
    float3 from = float3(points[edge * 2]), to = float3(points[edge * 2 + 1]);
    if (move.isBent) {
        // From the surface's own points, so the line stays on it.
        Bend one = bends[ends[edge * 2]], other = bends[ends[edge * 2 + 1]];
        from += float3(one.offset) * move.offset + float3(one.speed) * move.speed;
        to += float3(other.offset) * move.offset + float3(other.speed) * move.speed;
    }
    float4 start = instance.transform * float4(from, 1);
    float4 end = instance.transform * float4(to, 1);
    float4 a = frame.viewProjection * start;
    float4 b = frame.viewProjection * end;
    float4 here = corner < 2 ? a : b;
    float side = (corner & 1) ? 1 : -1;
    float2 direction = (b.xy / b.w - a.xy / a.w) * frame.viewport;
    float span = length(direction);
    float2 across = span > 1e-5 ? float2(-direction.y, direction.x) / span : float2(0);
    here.xy += across * side * (frame.edgeWidth + 1) / frame.viewport * here.w;
    // Slightly nearer than the surface it lies on. Depth is reversed, so nearer is larger.
    here.z *= 1.0015;
    LineOut out;
    out.kept[0] = kept(corner < 2 ? start.xyz : end.xyz, frame);
    out.position = (a.w <= 0 || b.w <= 0) ? float4(0, 0, -1, 1) : here;
    out.across = side * (frame.edgeWidth + 1);
    out.color = marked(instance.look.x, frame) > 0.8 ? frame.accent : float4(frame.ink.rgb, frame.ink.a * instance.color.a);
    out.color.a *= move.opacity;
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
