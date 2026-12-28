#pragma once

// How much of the room's light reaches a point of a model or of the floor under it.
//
// The model is drawn once from each of 24 directions, spread evenly over the half of the sky above it, into one
// atlas of small height maps. Each keeps the farthest surface towards the sky and the farthest away from it, so one map
// answers for its direction and for the opposite one. A point sees the light of a direction when no surface stands
// between them. Added up, that is the soft shadow of the whole room: dark where parts meet, and inside a hollow.
//
// Adding it up takes hundreds of reads, far too many for every pixel of every picture. So it is done ahead, once for
// each change, for the cells of a grid laid over the model. Each cell keeps how much light is missing there and from
// which side, and a pixel reads the grid twice, whatever the model. What is worked out ahead is shared out over many
// pictures (`shade_step`, proved in `core/proofs`).
//
// Everything is in millimetres from the middle of the model's box, Z up.

constant int skyColumns = 6;
constant int skyRows = 4;
constant int skyTile = 256;
constant int skyCount = 24;
/// What the atlas holds where a direction meets no surface.
constant float skyEmpty = -4;

struct Sky {
    /// Half the size of the model's box. Whoever draws the atlas and whoever reads it hold the very same numbers.
    float3 box;
    /// Where most of the room's light comes from, and how many times brighter it is than the rest.
    float3 toward;
    float gain;
};

struct SkyAxis {
    float3 along;
    float3 across;
    float3 up;
    /// How far the model reaches: across, up and along.
    float3 reach;
};

static inline SkyAxis sky_axis(int index, Sky sky) {
    float z = (float(index) + 0.5f) / float(skyCount);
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

// MARK: - The grid

/// The grid lies round the middle of the model's box. Its layers lie side by side in one picture (`shade_grid`).
struct SkyGrid {
    /// Cells along each side, and layers in one row of the picture.
    float4 cells;
    /// The side of a cell, in millimetres.
    float size;
};

constant float2 skyGridPicture = float2(1024.0f, 512.0f);

/// The light that is missing at a point in the air: how much in `x`, and towards which side in the others. The room's
/// light is taken for a wide soft lobe about a surface's normal, so that these four numbers serve every normal.
template <typename Atlas>
static inline float4 sky_missing(Atlas atlas, Sky sky, float3 point) {
    const int taps = 6;
    float texel = 2.0f * length(sky.box) / float(skyTile);
    // The floor is dim close to the model.
    float floorLight = 1.0f - 0.6f * exp(-max(point.z + sky.box.z, 0.0f) / (0.25f * length(sky.box)));
    float blocked = 0, distance = 0;
    for (int index = 0; index < skyCount; index++) {
        SkyAxis axis = sky_axis(index, sky);
        for (int turned = 0; turned < 2; turned++) {
            float side = turned == 0 ? 1.0f : -1.0f;
            SkyHit hit = sky_hit(atlas, index, axis, side, point, axis.along * side, 1.0f, float2(0.0f, 0.0f));
            float shade = smoothstep(0.0f, texel, hit.above);
            blocked += shade;
            distance += shade * hit.distance;
        }
    }
    // Neighbouring directions throw their outlines this far apart. Reads on a ring as wide join them into one soft edge.
    float ring = max(distance / max(blocked, 1e-6f) * 1.7f / sqrt(float(skyCount)), texel * 0.7f);
    float4 missing = float4(0.0f, 0.0f, 0.0f, 0.0f);
    for (int index = 0; index < skyCount; index++) {
        SkyAxis axis = sky_axis(index, sky);
        for (int turned = 0; turned < 2; turned++) {
            float side = turned == 0 ? 1.0f : -1.0f;
            float3 direction = axis.along * side;
            float shade = 0;
            for (int tap = 0; tap < taps && blocked > 0.0f; tap++) {
                float turn = (float(tap) + float(index) * 0.37f) * 2.39996323f;
                float2 step = float2(cos(turn), sin(turn)) * (ring * sqrt((float(tap) + 0.5f) / float(taps)));
                shade += smoothstep(0.0f, texel, sky_hit(atlas, index, axis, side, point, direction, 1.0f, step).above);
            }
            float seen = (1.0f - shade / float(taps)) * (side < 0.0f ? floorLight : 1.0f);
            float lost = sky_light(direction, sky) * (1.0f - seen) / float(2 * skyCount);
            missing = missing + float4(1.0f, 2.0f * direction.x, 2.0f * direction.y, 2.0f * direction.z) * lost;
        }
    }
    return missing;
}

/// The middle of the cell that a texel of the grid's picture holds. `w` is 0 for a texel that holds none.
static inline float4 sky_cell(uint2 at, SkyGrid grid) {
    float column = floor((float(at.x) + 0.5f) / grid.cells.x), row = floor((float(at.y) + 0.5f) / grid.cells.y);
    float layer = row * grid.cells.w + column;
    if (column >= grid.cells.w || layer >= grid.cells.z) return float4(0.0f, 0.0f, 0.0f, 0.0f);
    float3 cell = float3(float(at.x) - column * grid.cells.x, float(at.y) - row * grid.cells.y, layer);
    float3 point = (cell + 0.5f - float3(grid.cells.x, grid.cells.y, grid.cells.z) * 0.5f) * grid.size;
    return float4(point.x, point.y, point.z, 1.0f);
}

/// Where the two layers next to a point are in the grid's picture, and how near it is to the upper one. `at` is in cells
/// from the grid's corner.
struct SkyPlace {
    float2 lower;
    float2 upper;
    float share;
};

static inline SkyPlace sky_place(float3 at, float4 cells) {
    float x = clamp(at.x, 0.5f, cells.x - 0.5f), y = clamp(at.y, 0.5f, cells.y - 0.5f);
    float z = clamp(at.z - 0.5f, 0.0f, cells.z - 1.0f);
    float layer = min(floor(z), cells.z - 2.0f);
    // Half a layer more, because a division may come out a hair too small.
    float row = floor((layer + 0.5f) / cells.w), next = floor((layer + 1.5f) / cells.w);
    SkyPlace place;
    place.lower = float2((layer - row * cells.w) * cells.x + x, row * cells.y + y) / skyGridPicture;
    place.upper = float2((layer + 1.0f - next * cells.w) * cells.x + x, next * cells.y + y) / skyGridPicture;
    place.share = z - layer;
    return place;
}

/// The share of the room's light that reaches a surface, from 0 to 1.
static inline float sky_share(float4 missing, float3 normal, float3 toward, float gain) {
    float lean = dot(normal, toward);
    // What `sky_light` adds up to over everything a surface sees, but for a hundredth.
    float total = 1.0f + gain * (0.1f + 0.1666667f * lean + 0.0714286f * (1.5f * lean * lean - 0.5f));
    float lost = missing.x + missing.y * normal.x + missing.z * normal.y + missing.w * normal.z;
    return clamp(1.0f - lost / total, 0.0f, 1.0f);
}

/// How far off its surface a point looks, in cells, so that it reads air and not the inside of its own wall.
constant float skyOff = 1.5f;

// MARK: - The floor

/// The share of the room's light that reaches the floor. It is worked out once for a picture of the shadow, so it can
/// afford to look for what shades each direction by itself, which keeps a shadow crisp where the model touches the floor.
template <typename Atlas>
static inline float sky_floor(Atlas atlas, Sky sky, float2 place) {
    float3 point = float3(place.x, place.y, -sky.box.z);
    float3 normal = float3(0.0f, 0.0f, 1.0f);
    float texel = 2.0f * length(sky.box) / float(skyTile);
    float start = texel * 0.5f, end = texel * 1.5f;
    // From the middle of what one direction stands for to its edge.
    float spread = 1.9f / sqrt(float(skyCount));
    float total = 1e-4f, lit = 0;
    for (int index = 0; index < skyCount; index++) {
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
