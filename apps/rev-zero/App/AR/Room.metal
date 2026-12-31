#include <metal_stdlib>
#include <RealityKit/RealityKit.h>
using namespace metal;
#include "../Viewer/Picture.h"
#include "Sky.h"

// The light on a model in the room and its shadow on the floor (RoomLight.swift). RealityKit lights the model from what
// the camera has seen of the room; these shaders take away the light that the model itself keeps out.

// MARK: - The atlas

struct SkyVertex { packed_float3 position; packed_float3 normal; };

/// From a part's own space to the middle of the model's box.
struct Placed { float4 rows[3]; };

struct SkyOut {
    float4 position [[position]];
    float height;
};

/// A part for some of the directions, each into that direction's tile. `first` is where they begin.
vertex SkyOut sky_vertex(uint vertexID [[vertex_id]], uint instance [[instance_id]],
                         const device SkyVertex *vertices [[buffer(0)]],
                         constant Placed &placed [[buffer(1)]],
                         constant Sky &sky [[buffer(2)]], constant uint &first [[buffer(3)]]) {
    uint index = first + instance;
    float4 own = float4(float3(vertices[vertexID].position), 1);
    float3 point = float3(dot(placed.rows[0], own), dot(placed.rows[1], own), dot(placed.rows[2], own));
    SkyAxis axis = sky_axis(int(index), sky);
    float2 place = float2(dot(point, axis.across), dot(point, axis.up)) / axis.reach.xy * 0.5 + 0.5;
    place = (place + float2(int(index) % skyColumns, int(index) / skyColumns)) / float2(skyColumns, skyRows);
    SkyOut out;
    out.position = float4(place.x * 2 - 1, 1 - place.y * 2, 0.5, 1);
    out.height = dot(point, axis.along) / axis.reach.z;
    return out;
}

/// The greatest of each is kept: the farthest surface towards the direction, and the farthest away from it.
fragment float2 sky_fragment(SkyOut in [[stage_in]]) { return float2(in.height, -in.height); }

/// Some rows of the grid's picture (Sky.h).
kernel void sky_fill(texture2d<float> atlas [[texture(0)]], texture2d<float, access::write> cells [[texture(1)]],
                     constant Sky &sky [[buffer(0)]], constant SkyGrid &grid [[buffer(1)]], constant uint &first [[buffer(2)]],
                     uint2 slot [[thread_position_in_grid]]) {
    uint2 at = slot + uint2(0, first);
    float4 point = sky_cell(at, grid);
    if (point.w > 0) cells.write(sky_missing(atlas, sky, point.xyz), at);
}

/// Some rows of the shadow on the floor, from 0 for none to 1. `size` is half the picture's, in millimetres.
kernel void sky_shadow(texture2d<float> atlas [[texture(0)]], texture2d<float, access::write> shadow [[texture(1)]],
                       constant Sky &sky [[buffer(0)]], constant float2 &size [[buffer(1)]], constant uint &first [[buffer(2)]],
                       uint2 slot [[thread_position_in_grid]]) {
    uint2 at = slot + uint2(0, first);
    float2 place = (float2(at) + 0.5) / float2(shadow.get_width(), shadow.get_height()) * 2 - 1;
    // Fades out before the picture ends.
    float2 edge = 1 - smoothstep(0.6, 1.0, abs(place));
    // A little deeper than it is: a shadow has to hold against a carpet or a grain.
    float shade = edge.x * edge.y * (1 - pow(sky_floor(atlas, sky, place * size), 1.6));
    shadow.write(float4(shade), at);
}

/// How bright the room is in directions spread evenly all round.
kernel void room_glance(texturecube<float> room [[texture(0)]], const device float4 *directions [[buffer(0)]],
                        device float *light [[buffer(1)]], uint index [[thread_position_in_grid]]) {
    constexpr sampler smooth(filter::linear, mip_filter::linear);
    // A picture of the room is seen from inside, in a space whose Z runs the other way.
    float3 direction = directions[index].xyz * float3(1, 1, -1);
    // The copy whose sides are eight texels wide, where one read covers what a direction stands for.
    float smaller = max(log2(float(room.get_width()) / 8), 0.0);
    light[index] = dot(room.sample(smooth, direction, level(smaller)).rgb, float3(0.2126, 0.7152, 0.0722));
}

// MARK: - Parts drawn together

/// How a part goes into the mesh of its group (RoomGroups.swift).
struct Gathered {
    /// From its own space to the middle of the group.
    float4 rows[3];
    /// How broad it is from each side, and how deep its faces sink.
    float4 sink;
    float4 color;
    float2 finish;
    uint first;
    uint hasPicture;
    uint isMirrored;
};

/// Two parts whose faces lie in one plane would flicker through each other. A narrow side, such as a floor's edge in a
/// wall, sinks a few hundredths of a millimetre, and so shows less than a broad one.
static float3 sunk(float3 facing, float4 sink) { return -facing * sink.w * (1 - 0.9 * dot(sink.xyz, facing * facing)); }

/// Which way a part's face looks once the part is where it belongs.
static float3 turned(float3 facing, float3 x, float3 y, float3 z) {
    // Cofactors, so normals stay right under uneven scale and mirroring.
    float3 normal = float3(dot(cross(y, z), facing), dot(cross(z, x), facing), dot(cross(x, y), facing));
    return normalize(normal * sign(dot(cross(x, y), z)));
}

kernel void gather_points(uint id [[thread_position_in_grid]], const device SkyVertex *vertices [[buffer(0)]],
                          constant Gathered &part [[buffer(1)]], device uint *out [[buffer(2)]]) {
    float3 own = float3(vertices[id].position), facing = float3(vertices[id].normal);
    float3 x = part.rows[0].xyz, y = part.rows[1].xyz, z = part.rows[2].xyz;
    float scale = max(length(float3(x.x, y.x, z.x)), 1e-4);
    float4 at = float4(own + sunk(facing, float4(part.sink.xyz, part.sink.w / scale)), 1);
    float3 point = float3(dot(part.rows[0], at), dot(part.rows[1], at), dot(part.rows[2], at));
    float3 normal = turned(facing, x, y, z);
    device uint *to = out + id * (part.hasPicture ? 11 : 9);
    for (uint axis = 0; axis < 3; axis++) {
        to[axis] = as_type<uint>(point[axis]);
        to[3 + axis] = as_type<uint>(normal[axis]);
    }
    if (part.hasPicture) {
        // A picture stays with its part, so it goes by where a point is there and which way that faces.
        to[6] = pack_float_to_unorm4x8(float4(normalize(facing) * 0.5 + 0.5, 1));
        for (uint axis = 0; axis < 3; axis++) to[7 + axis] = as_type<uint>(own[axis]);
        to[10] = 0;
    } else {
        to[6] = pack_float_to_unorm4x8(part.color);
        to[7] = as_type<uint>(part.finish.x);
        to[8] = as_type<uint>(part.finish.y);
    }
}

/// One triangle. A mirrored part is wound the other way, which its group knows nothing of.
kernel void gather_corners(uint id [[thread_position_in_grid]], const device uint *corners [[buffer(0)]],
                           constant Gathered &part [[buffer(1)]], device uint *out [[buffer(2)]]) {
    uint3 triangle = uint3(corners[id * 3], corners[id * 3 + 1], corners[id * 3 + 2]) + part.first;
    if (part.isMirrored) triangle = triangle.xzy;
    out[id * 3] = triangle.x;
    out[id * 3 + 1] = triangle.y;
    out[id * 3 + 2] = triangle.z;
}

// MARK: - The model

// These run for every point and every pixel of every picture. They have no loops, and `scripts/shader_budget.py` holds
// them to a number of reads and steps, so what a picture costs does not depend on the model or its light.

// The table (RoomLight.swift): row 0 holds the grid and the light, the last ones a group each, and the others a part
// each. A material reads its textures in half precision, so where a part stands is kept in two pieces that add up to
// all of it.
static float4 whole(texture2d<half> table, uint column, uint row) {
    return float4(table.read(uint2(column, row))) + float4(table.read(uint2(column + 3, row)));
}

[[visible]] void room_geometry(realitykit::geometry_parameters params) {
    auto geometry = params.geometry();
    texture2d<half> table = params.textures().custom();
    float4 custom = params.uniforms().custom_parameter();
    uint row = uint(custom.x);
    float4 rows[3] = {whole(table, 0, row), whole(table, 1, row), whole(table, 2, row)};
    // The shade is worked out for the finished shape. A point on its way there has the shade of where it belongs.
    float4 own = float4(custom.z > 0 ? float3(geometry.uv0(), geometry.uv1().x) : geometry.model_position(), 1);
    float3 facing = geometry.normal();
    // In cells of the grid, and how much of the shade there is.
    geometry.set_custom_attribute(float4(dot(rows[0], own), dot(rows[1], own), dot(rows[2], own), float(table.read(uint2(2, 0)).x)));

    float3 normal = turned(facing, rows[0].xyz, rows[1].xyz, rows[2].xyz);
    geometry.set_uv0(normal.xy);
    geometry.set_uv1(float2(normal.z, 0));

    geometry.set_model_position_offset(sunk(facing, float4(table.read(uint2(7, row)))));
}

/// Parts drawn together are where they belong already.
[[visible]] void room_group_geometry(realitykit::geometry_parameters params) {
    auto geometry = params.geometry();
    texture2d<half> table = params.textures().custom();
    // From the group's millimetres to cells of the grid: where it begins, and how many go into one.
    float4 cells = whole(table, 0, uint(params.uniforms().custom_parameter().x));
    geometry.set_custom_attribute(float4(geometry.model_position() * cells.w + cells.xyz, float(table.read(uint2(2, 0)).x)));
}

/// The way a surface looks in the space of what is drawn.
static float3 own_normal(realitykit::surface_parameters params) {
    float4x4 placed = params.uniforms().model_to_world();
    float3 normal = params.geometry().normal();
    return normalize(float3(dot(placed[0].xyz, normal), dot(placed[1].xyz, normal), dot(placed[2].xyz, normal)));
}

/// Take away the light that the model keeps out. `normal` is the way the surface looks once it is where it belongs.
static void shade(realitykit::surface_parameters params, texture2d<half> table, float3 color, float3 normal) {
    auto geometry = params.geometry();
    float4 own = geometry.custom_attribute();
    if (own.w <= 0) return;
    float4 cells = float4(table.read(uint2(0, 0))), light = float4(table.read(uint2(1, 0)));
    // Both sides are lit: flat shapes have only one.
    if (dot(geometry.normal(), geometry.view_direction()) < 0) normal = -normal;
    constexpr sampler smooth(filter::linear, address::clamp_to_edge);
    SkyPlace place = sky_place(own.xyz + normal * skyOff, cells);
    auto grid = params.textures().ambient_occlusion();
    float4 missing = float4(mix(grid.sample(smooth, place.lower), grid.sample(smooth, place.upper), half(place.share)));
    float share = sky_share(missing, normal, light.xyz, light.w);
    // The far corner of a hollow is never black: light finds its way in round the parts beside it.
    share = mix(1.0, mix(0.12, 1.0, share), own.w);
    // Light that bounces between the walls of a hollow fills it again, the more the paler it is (Jimenez and others, 2016).
    float3 a = 2.0404 * color - 0.3324, b = -4.7951 * color + 0.6417, c = 2.7552 * color + 0.6903;
    float3 filled = max(float3(share), ((share * a + b) * share + c) * share);
    params.surface().set_ambient_occlusion(half(saturate(dot(filled, float3(0.2126, 0.7152, 0.0722)))));
}

[[visible]] void room_surface(realitykit::surface_parameters params) {
    auto geometry = params.geometry();
    auto surface = params.surface();
    texture2d<half> table = params.textures().custom();
    float4 custom = params.uniforms().custom_parameter();

    float3 color = float3(params.material_constants().base_color_tint());
    if (custom.y > 0) {
        color *= picture(params.textures().base_color(), geometry.model_position(), own_normal(params), float4(table.read(uint2(6, uint(custom.x)))));
    }
    // What answers a finger and what is in a hand, as strong as in the viewer (`marked` in Shaders.metal).
    float mark = custom.w;
    color = mix(color, float3(0, 0.325, 0.208), min(mark, 1.0) * 0.55 + max(mark - 1, 0.0) * 0.3);
    // The room can be dark, and what is in a hand has a bright rim too, for eyes that do not tell the colour.
    float rim = 1 - abs(dot(normalize(geometry.normal()), geometry.view_direction()));
    surface.set_emissive_color(half3(float3(0, 0.06, 0.04) * mark + saturate(mark - 1) * 0.6 * rim * rim));
    surface.set_base_color(half3(color));
    surface.set_roughness(half(params.material_constants().roughness_scale()));
    surface.set_metallic(half(params.material_constants().metallic_scale()));
    surface.set_opacity(half(params.material_constants().opacity_scale()));

    shade(params, table, color, normalize(float3(geometry.uv0(), geometry.uv1().x)));
}

[[visible]] void room_group_surface(realitykit::surface_parameters params) {
    auto geometry = params.geometry();
    auto surface = params.surface();
    texture2d<half> table = params.textures().custom();
    float4 custom = params.uniforms().custom_parameter();

    // The same for all of a part, so it is the same all over a triangle.
    float3 color = float3(geometry.color().rgb);
    float2 finish = geometry.uv0();
    if (custom.y > 0) {
        float3 own = float3(geometry.uv0(), geometry.uv1().x);
        color = float3(params.material_constants().base_color_tint())
            * picture(params.textures().base_color(), own, normalize(color * 2 - 1), float4(table.read(uint2(6, uint(custom.x)))));
        finish = float2(params.material_constants().roughness_scale(), params.material_constants().metallic_scale());
    } else {
        color *= color;
    }
    surface.set_base_color(half3(color));
    surface.set_roughness(half(finish.x));
    surface.set_metallic(half(finish.y));
    shade(params, table, color, own_normal(params));
}

// MARK: - The floor

/// Nothing but the shadow: black, as see-through as the floor is lit.
[[visible]] void room_floor(realitykit::surface_parameters params) {
    constexpr sampler smooth(filter::linear, address::clamp_to_edge);
    // The plane's Z runs against the model's Y.
    float2 place = params.geometry().model_position().xz * float2(1, -1) + 0.5;
    params.surface().set_emissive_color(half3(0));
    params.surface().set_base_color(half3(0));
    params.surface().set_opacity(params.textures().custom().sample(smooth, place).r * 0.9h);
}
