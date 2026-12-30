#include <metal_stdlib>
#include "Flow.h"
using namespace metal;

// One step of a flow, as `core/analysis/src/flow` does it: nineteen numbers in a cube, one for each way out, each kept as
// the difference from still air. `Kept` is what they are kept as; the sums are in single precision either way.
// The number that left the cube x, y, z by `way` is at ((y + ny * z) * 19 + way) * nx + x.

constant int3 WAYS[19] = {{0,0,0},{1,0,0},{-1,0,0},{0,1,0},{0,-1,0},{0,0,1},{0,0,-1},{1,1,0},{-1,-1,0},{1,-1,0},{-1,1,0},
    {1,0,1},{-1,0,-1},{1,0,-1},{-1,0,1},{0,1,1},{0,-1,-1},{0,1,-1},{0,-1,1}};
/// Speed of sound.
constant float SOUND = 0.57735027f;

static uint place(constant Air& air, uint x, uint row, uint way) { return (row * 19 + way) * air.nx + x; }
static float share(uint way) { return way == 0 ? 1.0f / 3 : way < 7 ? 1.0f / 18 : 1.0f / 36; }

/// What air moving at `u` keeps when it has settled. `r` is the density above 1.
static float settled(float r, float3 u, uint way) {
    float along = dot(float3(WAYS[way]), u);
    return share(way) * (r + (1 + r) * (3 * along + 4.5f * along * along - 1.5f * dot(u, u)));
}

/// What the surfaces send back, from the state before the step, and what both together add up to over a batch.
template <typename Kept>
[[kernel]] void links(
    device const Kept* now [[buffer(0)]], device const Link* all [[buffer(1)]], device float* given [[buffer(2)]], device float* felt [[buffer(3)]],
    uint n [[thread_position_in_grid]]) {
    device const Link& link = all[n];
    float gone = now[link.from[0]];
    float back = link.mix[0] * gone + link.mix[1] * float(now[link.from[1]]) + link.add;
    given[n] = back;
    felt[n] += gone + back;
}

/// Every cube takes what comes to it, and lets it collide. Only mass, momentum and stress are kept of what arrived.
template <typename Kept>
[[kernel]] void collide(
    device const Kept* now [[buffer(0)]], device const Link* all [[buffer(1)]], device const float* given [[buffer(2)]], device Kept* next [[buffer(3)]],
    device const uint* first [[buffer(4)]], constant Air& air [[buffer(5)]], uint3 at [[thread_position_in_grid]]) {
    uint row = at.y + air.ny * at.z, cube = row * air.nx + at.x, link = first[cube];
    if (link == SOLID) {
        for (uint q = 0; q < 19; q++) next[place(air, at.x, row, q)] = 0;
        return;
    }
    float v[19];
    for (uint q = 0; q < 19; q++) {
        int3 way = WAYS[q];
        uint x = way.x == 0 ? at.x : way.x > 0 ? (at.x == 0 ? air.nx : at.x) - 1 : at.x + 1 == air.nx ? 0 : at.x + 1;
        uint y = way.y == 0 ? at.y : way.y > 0 ? (at.y == 0 ? air.ny : at.y) - 1 : at.y + 1 == air.ny ? 0 : at.y + 1;
        uint z = way.z == 0 ? at.z : way.z > 0 ? (at.z == 0 ? air.nz : at.z) - 1 : at.z + 1 == air.nz ? 0 : at.z + 1;
        v[q] = now[place(air, x, y + air.ny * z, q)];
    }
    // The links of a cube stand together, and the last of all is followed by one of no cube.
    if (link != PLAIN) for (; all[link].cube == cube; link++) v[all[link].way] = given[link];

    float x = v[1] + v[2], y = v[3] + v[4], z = v[5] + v[6];
    float xy = v[7] + v[8], yx = v[9] + v[10], xz = v[11] + v[12], zx = v[13] + v[14], yz = v[15] + v[16], zy = v[17] + v[18];
    float mass = v[0] + x + y + z + xy + yx + xz + zx + yz + zy, dense = 1 + mass;
    float3 momentum = float3(
        v[1] - v[2] + v[7] - v[8] + v[9] - v[10] + v[11] - v[12] + v[13] - v[14],
        v[3] - v[4] + v[7] - v[8] - v[9] + v[10] + v[15] - v[16] + v[17] - v[18],
        v[5] - v[6] + v[11] - v[12] - v[13] + v[14] + v[15] - v[16] - v[17] + v[18]);
    float3 push = float3(air.push[0], air.push[1], air.push[2]);
    float3 m = momentum + 0.5f * push, u = (1 / dense) * m;
    // What of the stress has not settled: along the axes, and xy, yz, xz. Squeezing settles at once.
    float3 p = float3(x + xy + yx + xz + zx, y + xy + yx + yz + zy, z + xz + zx + yz + zy) - m * u;
    float3 s = float3(xy - yx, yz - zy, xz - zx) - float3(m.x * u.y, m.y * u.z, m.x * u.z);
    p = p - float3((p.x + p.y + p.z) / 3);
    float slow = air.slow;
    if (air.whirls > 0) {
        float size = dot(p, p) + 2 * dot(s, s);
        slow = 0.5f * (slow + sqrt(slow * slow + air.whirls * sqrt(size) / dense));
    }
    float rate = 1 / slow, keep = 1 - rate, gain = 1 - 0.5f * rate;
    // How much of the momentum along one axis that goes along it is carried along another: `xy` is of x, along y.
    float fxy = m.x * u.x * u.y + keep * (2 * u.x * s.x + u.y * p.x), fyx = m.y * u.y * u.x + keep * (2 * u.y * s.x + u.x * p.y);
    float fyz = m.y * u.y * u.z + keep * (2 * u.y * s.y + u.z * p.y), fzy = m.z * u.z * u.y + keep * (2 * u.z * s.y + u.y * p.z);
    float fxz = m.x * u.x * u.z + keep * (2 * u.x * s.z + u.z * p.x), fzx = m.z * u.z * u.x + keep * (2 * u.z * s.z + u.x * p.z);
    float3 a = m * u + keep * p + 2 * gain * (u * push);
    float3 c = float3(m.x * u.y, m.y * u.z, m.x * u.z) + keep * s
        + gain * float3(u.x * push.y + u.y * push.x, u.y * push.z + u.z * push.y, u.x * push.z + u.z * push.x);
    m = momentum + push;

    float still = mass - 1.5f * (a.x + a.y + a.z);
    next[place(air, at.x, row, 0)] = Kept(still / 3);
    float3 both = float3(still / 18) + 0.25f * a, apart = (1.0f / 6) * m - 0.5f * float3(fyx + fzx, fxy + fzy, fxz + fyz);
    float3 up = both + apart, down = both - apart;
    next[place(air, at.x, row, 1)] = Kept(up.x);
    next[place(air, at.x, row, 2)] = Kept(down.x);
    next[place(air, at.x, row, 3)] = Kept(up.y);
    next[place(air, at.x, row, 4)] = Kept(down.y);
    next[place(air, at.x, row, 5)] = Kept(up.z);
    next[place(air, at.x, row, 6)] = Kept(down.z);
    // Over the edges: between x and y, x and z, y and z.
    float3 straight = float3(still / 36) + 0.125f * float3(a.x + a.y, a.x + a.z, a.y + a.z), across = 0.25f * float3(c.x, c.z, c.y);
    float3 one = (1.0f / 12) * float3(m.x, m.x, m.y) + 0.25f * float3(fyx, fzx, fzy);
    float3 two = (1.0f / 12) * float3(m.y, m.z, m.z) + 0.25f * float3(fxy, fxz, fyz);
    float3 ahead = straight + across, aside = straight - across, sum = one + two, less = one - two;
    next[place(air, at.x, row, 7)] = Kept(ahead.x + sum.x);
    next[place(air, at.x, row, 8)] = Kept(ahead.x - sum.x);
    next[place(air, at.x, row, 9)] = Kept(aside.x + less.x);
    next[place(air, at.x, row, 10)] = Kept(aside.x - less.x);
    next[place(air, at.x, row, 11)] = Kept(ahead.y + sum.y);
    next[place(air, at.x, row, 12)] = Kept(ahead.y - sum.y);
    next[place(air, at.x, row, 13)] = Kept(aside.y + less.y);
    next[place(air, at.x, row, 14)] = Kept(aside.y - less.y);
    next[place(air, at.x, row, 15)] = Kept(ahead.z + sum.z);
    next[place(air, at.x, row, 16)] = Kept(ahead.z - sum.z);
    next[place(air, at.x, row, 17)] = Kept(aside.z + less.z);
    next[place(air, at.x, row, 18)] = Kept(aside.z - less.z);
}

/// Density above 1, and speed.
template <typename Kept>
static float4 moments(device const Kept* of, constant Air& air, uint3 p) {
    float r = 0;
    float3 m = float3(0);
    for (uint q = 0; q < 19; q++) {
        float f = of[place(air, p.x, p.y + air.ny * p.z, q)];
        r += f;
        m += f * float3(WAYS[q]);
    }
    m = (1 / (1 + r)) * m;
    return float4(m.x, m.y, m.z, r);
}

/// An open side. A pressure wave that arrives goes out, and none is sent back.
template <typename Kept>
[[kernel]] void open(
    device const Kept* now [[buffer(0)]], device Kept* next [[buffer(3)]], device const uint* first [[buffer(4)]], constant Air& air [[buffer(5)]],
    constant End& end [[buffer(6)]], device const packed_float3* outside [[buffer(7)]], uint2 at [[thread_position_in_grid]]) {
    uint size[3] = {air.nx, air.ny, air.nz}, p[3], i = end.axis, b = (i + 1) % 3, c = (i + 2) % 3;
    p[i] = end.isFar ? size[i] - 1 : 0;
    p[b] = at.x;
    p[c] = at.y;
    uint3 here = uint3(p[0], p[1], p[2]);
    p[i] = end.isFar ? p[i] - 1 : 1;
    uint3 inside = uint3(p[0], p[1], p[2]);
    uint row = here.y + air.ny * here.z, within = inside.y + air.ny * inside.z;
    if (first[row * air.nx + here.x] == SOLID || first[within * air.nx + inside.x] == SOLID) return;
    float4 m0 = moments(now, air, here), m1 = moments(now, air, inside);
    float r0 = m0.w, r1 = m1.w, u0[3] = {m0.x, m0.y, m0.z}, u1[3] = {m1.x, m1.y, m1.z};
    float3 beyond = float3(outside[at.y * size[b] + at.x]);
    float wanted[3] = {beyond.x, beyond.y, beyond.z}, out = end.isFar ? 1 : -1;
    if (end.isSpeed) {
        // The wave that arrives from inside, and the stream outside, which sends none.
        float inner = out * u1[i] + SOUND * r1, outer = out * wanted[i];
        wanted[i] = out * 0.5f * (inner + outer);
        float r = 0.5f * (inner - outer) / SOUND;
        for (uint q = 0; q < 19; q++) next[place(air, here.x, row, q)] = Kept(settled(r, float3(wanted[0], wanted[1], wanted[2]), q));
        return;
    }
    float speed = out * u0[i];
    float leaves = (speed + SOUND) * (SOUND * (r0 - r1) + out * (u0[i] - u1[i]));
    float pull = end.pull * SOUND / float(size[i]), enters = -pull * SOUND * r0;
    float r = r0 - 0.5f * (leaves - enters) / SOUND;
    float u[3] = {u0[0], u0[1], u0[2]};
    u[i] -= out * 0.5f * (leaves + enters);
    u[b] -= speed > 0 ? speed * (u0[b] - u1[b]) : (pull - speed) * (u0[b] - wanted[b]);
    u[c] -= speed > 0 ? speed * (u0[c] - u1[c]) : (pull - speed) * (u0[c] - wanted[c]);
    float3 goes = float3(u[0], u[1], u[2]);
    // Air that goes out takes along what has not settled inside. Air that comes in is settled.
    float4 m = moments(next, air, inside);
    for (uint q = 0; q < 19; q++) {
        float f = settled(r, goes, q);
        if (speed > 0) f += float(next[place(air, inside.x, within, q)]) - settled(m.w, float3(m.x, m.y, m.z), q);
        next[place(air, here.x, row, q)] = Kept(f);
    }
}

/// Between what the core hands over and what is kept.
template <typename From, typename To>
[[kernel]] void turned(device const From* from [[buffer(0)]], device To* to [[buffer(3)]], uint n [[thread_position_in_grid]]) { to[n] = To(float(from[n])); }

#ifdef __METAL_VERSION__
template [[host_name("full_links")]] [[kernel]] decltype(links<float>) links<float>;
template [[host_name("full_collide")]] [[kernel]] decltype(collide<float>) collide<float>;
template [[host_name("full_open")]] [[kernel]] decltype(open<float>) open<float>;
template [[host_name("full_take")]] [[kernel]] decltype(turned<float, float>) turned<float, float>;
template [[host_name("half_links")]] [[kernel]] decltype(links<half>) links<half>;
template [[host_name("half_collide")]] [[kernel]] decltype(collide<half>) collide<half>;
template [[host_name("half_open")]] [[kernel]] decltype(open<half>) open<half>;
template [[host_name("half_take")]] [[kernel]] decltype(turned<float, half>) turned<float, half>;
template [[host_name("half_give")]] [[kernel]] decltype(turned<half, float>) turned<half, float>;
#endif
