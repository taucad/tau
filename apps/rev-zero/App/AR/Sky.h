#pragma once

// How much of the room's light reaches a point of a model or of the floor under it.
//
// The model is drawn once from each of `count` directions, spread evenly over the half of the sky above it, into one
// atlas of small height maps. Each keeps the farthest surface towards the sky and the farthest away from it, so one map
// answers for its direction and for the opposite one. A point sees the light of a direction when no surface stands
// between them. Added up, that is the soft shadow of the whole room: dark where parts meet, and inside a hollow.
//
// Everything is in millimetres from the middle of the model's box, Z up.

constant int skyColumns = 6;
constant int skyRows = 4;
constant int skyTile = 256;
/// What the atlas holds where a direction meets no surface.
constant float skyEmpty = -4;

struct Sky {
    /// Half the size of the model's box. Whoever draws the atlas and whoever reads it hold the very same numbers.
    float3 box;
    /// Where most of the room's light comes from, and how many times brighter it is than the rest.
    float3 toward;
    float gain;
    int count;
};

struct SkyAxis {
    float3 along;
    float3 across;
    float3 up;
    /// How far the model reaches: across, up and along.
    float3 reach;
};

static inline SkyAxis sky_axis(int index, Sky sky) {
    float z = (float(index) + 0.5f) / float(sky.count);
    float level = sqrt(1.0f - z * z);
    // Steps of the golden angle leave no two directions in line.
    float turn = float(index) * 2.39996323f;
    float x = cos(turn) * level, y = sin(turn) * level;
    float k = -1.0f / (1.0f + z);
    SkyAxis axis;
    axis.along = float3(x, y, z);
    axis.across = float3(1.0f + x * x * k, x * y * k, -x);
    axis.up = float3(x * y * k, 1.0f + y * y * k, -y);
    // A little room round the edge, so reads beside an outline stay inside the tile.
    float margin = 1.0f + 8.0f / float(skyTile);
    axis.reach = float3(dot(abs(axis.across), sky.box) * margin, dot(abs(axis.up), sky.box) * margin, dot(abs(axis.along), sky.box) * 1.01f);
    return axis;
}

/// Light from a direction, against a room that is the same all round.
static inline float sky_light(float3 direction, Sky sky) {
    float near = max(dot(direction, sky.toward), 0.0f);
    return 1.0f + sky.gain * near * near * near * near;
}

struct SkyHit {
    /// How far a surface stands above the point towards the light. Below 0 there is none.
    float above;
    /// From the point to the surface that shades it.
    float distance;
};

/// What stands between a point and one direction, `step` millimetres aside on that direction's map.
template <typename Atlas>
static inline SkyHit sky_hit(Atlas atlas, int index, SkyAxis axis, float side, float3 point, float3 normal, float facing, float2 step) {
    SkyHit none = {-1, 0};
    float2 flat = float2(dot(point, axis.across), dot(point, axis.up));
    float2 reach = float2(axis.reach.x, axis.reach.y);
    float2 place = ((flat + step) / reach * 0.5f + 0.5f) * float(skyTile);
    if (place.x < 0.0f || place.y < 0.0f || place.x >= float(skyTile) || place.y >= float(skyTile)) return none;
    float2 cell = floor(place);
    uint2 corner = uint2(uint(index % skyColumns), uint(index / skyColumns)) * uint(skyTile);
    auto stored = atlas.read(corner + uint2(uint(cell.x), uint(cell.y)));
    float far = side > 0.0f ? float(stored.x) : float(stored.y);
    if (far <= skyEmpty * 0.5f) return none;
    float height = dot(point, axis.along) * side;
    // The map holds the height at the middle of its texel. A surface that shades nothing holds the point's own plane
    // there, so a slope needs no allowance of its own.
    float2 drift = ((cell + 0.5f) / float(skyTile) * 2.0f - 1.0f) * reach - flat;
    float own = -(dot(normal, axis.across) * drift.x + dot(normal, axis.up) * drift.y) / max(facing, 0.2f);
    float top = far * axis.reach.z, bottom = -(side > 0.0f ? float(stored.y) : float(stored.x)) * axis.reach.z;
    SkyHit hit;
    hit.above = top - height - max(own, 0.0f);
    // Where everything on the way stands above the point, the nearest surface is what shades it.
    hit.distance = bottom > height ? bottom - height : hit.above * 0.5f;
    return hit;
}

/// The share of the room's light that reaches a surface point, from 0 to 1. `height` is above the floor, which is dim
/// close to the model; `taps` are the reads that soften each direction's outline, turned by `noise` from pixel to pixel so
/// that a few of them do for many.
template <typename Atlas>
static inline float sky_share(Atlas atlas, Sky sky, float3 point, float3 normal, float height, float noise, int taps) {
    float texel = 2.0f * length(sky.box) / float(skyTile);
    // The facets of a round wall stand a little off the smooth surface that their normals describe.
    float3 from = point + normal * texel * 0.6f;
    float start = texel * 0.25f, end = texel * 0.9f;
    float floorLight = 1.0f - 0.6f * exp(-height / (0.25f * length(sky.box)));

    float total = 1e-4f, lit = 0, blocked = 0, distance = 0;
    for (int index = 0; index < sky.count; index++) {
        SkyAxis axis = sky_axis(index, sky);
        float side = dot(normal, axis.along) >= 0.0f ? 1.0f : -1.0f;
        float facing = abs(dot(normal, axis.along));
        float weight = facing * sky_light(axis.along * side, sky);
        SkyHit hit = sky_hit(atlas, index, axis, side, from, normal, facing, float2(0.0f, 0.0f));
        float shade = smoothstep(start, end, hit.above);
        total += weight;
        blocked += weight * shade;
        distance += weight * shade * hit.distance;
        lit += weight * (1.0f - shade) * (side < 0.0f ? floorLight : 1.0f);
    }
    if (blocked <= 0.0f) return lit / total;

    // Neighbouring directions throw their outlines this far apart. Reads on a ring as wide join them into one soft edge.
    float ring = max(distance / blocked * 1.7f / sqrt(float(sky.count)), texel * 0.7f);
    lit = 0;
    for (int index = 0; index < sky.count; index++) {
        SkyAxis axis = sky_axis(index, sky);
        float side = dot(normal, axis.along) >= 0.0f ? 1.0f : -1.0f;
        float facing = abs(dot(normal, axis.along));
        float weight = facing * sky_light(axis.along * side, sky) * (side < 0.0f ? floorLight : 1.0f);
        float shade = 0;
        for (int tap = 0; tap < taps; tap++) {
            float turn = (float(tap) + float(index) * 0.37f) * 2.39996323f + noise * 6.2831853f;
            float2 step = float2(cos(turn), sin(turn)) * ring * sqrt((float(tap) + fract(noise * 7.0f + float(index) * 0.618034f)) / float(taps));
            shade += smoothstep(start, end, sky_hit(atlas, index, axis, side, from, normal, facing, step).above);
        }
        lit += weight * (1.0f - shade / float(taps));
    }
    return lit / total;
}

/// The share of the room's light that reaches the floor. It is worked out once for a picture of the shadow, so it can
/// afford to look for what shades each direction by itself, which keeps a shadow crisp where the model touches the floor.
template <typename Atlas>
static inline float sky_floor(Atlas atlas, Sky sky, float2 place) {
    float3 point = float3(place.x, place.y, -sky.box.z);
    float3 normal = float3(0.0f, 0.0f, 1.0f);
    float texel = 2.0f * length(sky.box) / float(skyTile);
    float start = texel * 0.5f, end = texel * 1.5f;
    // From the middle of what one direction stands for to its edge.
    float spread = 1.9f / sqrt(float(sky.count));
    float total = 1e-4f, lit = 0;
    for (int index = 0; index < sky.count; index++) {
        SkyAxis axis = sky_axis(index, sky);
        float weight = axis.along.z * sky_light(axis.along, sky);
        total += weight;
        float ring = max(-dot(point, axis.along), 0.0f) * spread;
        for (int pass = 0; pass < 2; pass++) {
            int taps = pass == 0 ? 8 : 24;
            float blocked = 0, distance = 0;
            for (int tap = 0; tap < taps; tap++) {
                float turn = (float(tap) + float(index) * 0.37f) * 2.39996323f;
                float2 step = float2(cos(turn), sin(turn)) * ring * sqrt((float(tap) + 0.5f) / float(taps));
                SkyHit hit = sky_hit(atlas, index, axis, 1.0f, point, normal, axis.along.z, step);
                float shade = smoothstep(start, end, hit.above);
                blocked += shade;
                distance += shade * hit.distance;
            }
            if (pass == 0) {
                if (blocked > 0.0f) ring = max(distance / blocked * spread, texel * 0.7f);
                continue;
            }
            lit += weight * (1.0f - blocked / float(taps));
        }
    }
    return lit / total;
}
