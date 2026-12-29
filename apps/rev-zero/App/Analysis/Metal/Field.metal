#include <metal_stdlib>
#include "Field.h"
using namespace metal;

// One correction of a field on a grid of cubes, in single precision: conjugate gradients round a multigrid cycle.
// The core plans every pass and judges what comes back in double precision; nothing here is trusted.
// Each kernel is made twice: `solid`, three unknowns at a point, and `flux`, one.

/// What the cubes round a point push back when the points move by `p`.
template <typename Kept, typename Value, typename Matrix>
static Value pushed(device const Kept* p, device const uint* around, device const Cube* cubes, constant Matrix* matrices, uint n) {
    Value sum = Value(0);
    for (uint c = 0; c < 8; c++) {
        uint which = around[n * 8 + c];
        if (which == NONE) continue;
        device const Cube& cube = cubes[which];
        constant Matrix* row = matrices + (cube.region * 8 + c) * 8;
        // A cube that moves as a whole pushes back with nothing. Taken from its first corner that is so in single precision too.
        Value from = Value(p[cube.corners[0]]), part = Value(0);
        for (uint b = 1; b < 8; b++) part += row[b] * (Value(p[cube.corners[b]]) - from);
        sum += cube.full * part;
    }
    return sum;
}

/// What holds a point back by itself, such as air that cools it. Only a field with one unknown has it.
static float held(device const float* film, uint n) { return film[n]; }
static float held(device const packed_float3*, uint) { return 0; }

/// The first step of a smoothing: from nothing when `b` is 0, else from what is there.
template <typename Kept, typename Value>
[[kernel]] void first(
    constant Turn& t [[buffer(2)]],
    device const Kept* r [[buffer(3)]], device const Kept* inverse [[buffer(4)]], device Kept* x [[buffer(5)]], device Kept* p [[buffer(6)]],
    uint n [[thread_position_in_grid]]) {
    Value step = t.a * Value(inverse[n]) * Value(r[n]);
    p[n] = Kept(step);
    x[n] = Kept(t.b == 0 ? step : Value(x[n]) + step);
}

/// The next step of a smoothing (Chebyshev): takes the last one out of what is missing, and goes on from there.
template <typename Kept, typename Value, typename Matrix>
[[kernel]] void turn(
    constant Turn& t [[buffer(2)]],
    device Kept* r [[buffer(3)]], device const Kept* inverse [[buffer(4)]], device Kept* x [[buffer(5)]], device const Kept* p [[buffer(6)]],
    device Kept* q [[buffer(7)]], device const uint* around [[buffer(0)]], device const Cube* cubes [[buffer(1)]], constant Matrix* matrices [[buffer(9)]],
    device const Kept* film [[buffer(10)]], uint n [[thread_position_in_grid]]) {
    Value free = Value(inverse[n]), last = Value(p[n]);
    Value left = select(Value(0), Value(r[n]) - pushed<Kept, Value>(p, around, cubes, matrices, n) - held(film, n) * last, free != 0);
    r[n] = Kept(left);
    Value step = t.a * last + t.b * free * left;
    q[n] = Kept(step);
    x[n] = Kept(Value(x[n]) + step);
}

/// Takes the last step out of what is missing.
template <typename Kept, typename Value, typename Matrix>
[[kernel]] void rest(
    device Kept* r [[buffer(3)]],
    device const Kept* inverse [[buffer(4)]], device const Kept* p [[buffer(6)]], device const uint* around [[buffer(0)]],
    device const Cube* cubes [[buffer(1)]], constant Matrix* matrices [[buffer(9)]], device const Kept* film [[buffer(10)]], uint n [[thread_position_in_grid]]) {
    r[n] = Kept(select(Value(0), Value(r[n]) - pushed<Kept, Value>(p, around, cubes, matrices, n) - held(film, n) * Value(p[n]), Value(inverse[n]) != 0));
}

/// What is missing, summed up for the next coarser grid. The threads are the coarse points.
template <typename Kept, typename Value>
[[kernel]] void down(
    device const uint* children [[buffer(0)]], device Kept* r [[buffer(3)]], device const Kept* inverse [[buffer(4)]],
    device const Kept* finer [[buffer(5)]], uint n [[thread_position_in_grid]]) {
    Value sum = Value(0);
    for (uint slot = 0; slot < 27; slot++) {
        uint child = children[n * 27 + slot];
        if (child == NONE) continue;
        // Halved for each side on which the child lies between two coarse points.
        float share = (slot % 3 == 1 ? 1.0f : 0.5f) * (slot / 3 % 3 == 1 ? 1.0f : 0.5f) * (slot / 9 == 1 ? 1.0f : 0.5f);
        sum += share * Value(finer[child]);
    }
    r[n] = Kept(select(Value(0), sum, Value(inverse[n]) != 0));
}

/// What the coarser grid found, laid on this one as the next step. A point on a coarse one names it eight times.
template <typename Kept, typename Value>
[[kernel]] void up(
    device const uint* parents [[buffer(0)]], device const Kept* coarser [[buffer(3)]], device const Kept* inverse [[buffer(4)]],
    device Kept* x [[buffer(5)]], device Kept* p [[buffer(6)]], uint n [[thread_position_in_grid]]) {
    Value sum = Value(0);
    for (uint slot = 0; slot < 8; slot++) sum += Value(coarser[parents[n * 8 + slot]]);
    Value step = select(Value(0), 0.125f * sum, Value(inverse[n]) != 0);
    p[n] = Kept(step);
    x[n] = Kept(Value(x[n]) + step);
}

static float inner(float a, float b) { return a * b; }
static float inner(float3 a, float3 b) { return dot(a, b); }

/// Adds up what the threads of one group hold.
static void gather(float2 mine, threadgroup float2* all, device float2* sums, uint slot, uint group, uint size) {
    all[slot] = mine;
    threadgroup_barrier(mem_flags::mem_threadgroup);
    if (slot != 0) return;
    float2 sum = 0;
    for (uint i = 0; i < size; i++) sum += all[i];
    sums[group] = sum;
}

/// What the last direction and the correction `z` have in common.
template <typename Kept, typename Value>
[[kernel]] void weigh(
    device const Kept* z [[buffer(5)]], device const Kept* pushes [[buffer(7)]], device float2* sums [[buffer(8)]], threadgroup float2* all [[threadgroup(0)]],
    uint n [[thread_position_in_grid]], uint slot [[thread_position_in_threadgroup]], uint group [[threadgroup_position_in_grid]],
    uint size [[threads_per_threadgroup]]) {
    gather(float2(inner(Value(z[n]), Value(pushes[n])), 0), all, sums, slot, group, size);
}

/// The next direction.
template <typename Kept, typename Value>
[[kernel]] void aim(
    device const Kept* z [[buffer(5)]], device Kept* way [[buffer(6)]],
    device const Tally& tally [[buffer(9)]], uint n [[thread_position_in_grid]]) {
    way[n] = Kept(Value(z[n]) + tally.keep * Value(way[n]));
}

/// What going that way pushes back.
template <typename Kept, typename Value, typename Matrix>
[[kernel]] void across(
    device const Kept* missing [[buffer(3)]], device const Kept* inverse [[buffer(4)]],
    device const Kept* way [[buffer(6)]], device Kept* pushes [[buffer(7)]], device float2* sums [[buffer(8)]], constant Matrix* matrices [[buffer(9)]],
    device const Kept* film [[buffer(10)]], device const uint* around [[buffer(0)]], device const Cube* cubes [[buffer(1)]], threadgroup float2* all [[threadgroup(0)]],
    uint n [[thread_position_in_grid]], uint slot [[thread_position_in_threadgroup]], uint group [[threadgroup_position_in_grid]],
    uint size [[threads_per_threadgroup]]) {
    Value mine = Value(way[n]);
    Value push = select(Value(0), pushed<Kept, Value>(way, around, cubes, matrices, n) + held(film, n) * mine, Value(inverse[n]) != 0);
    pushes[n] = Kept(push);
    gather(float2(inner(mine, push), inner(mine, Value(missing[n]))), all, sums, slot, group, size);
}

/// Goes as far as is best, and hands what is still missing to the next cycle.
template <typename Kept, typename Value>
[[kernel]] void go(
    device Kept* answer [[buffer(2)]], device Kept* missing [[buffer(3)]],
    device Kept* r [[buffer(4)]], device const Kept* way [[buffer(6)]], device const Kept* pushes [[buffer(7)]], device float2* sums [[buffer(8)]],
    device const Tally& tally [[buffer(9)]], threadgroup float2* all [[threadgroup(0)]],
    uint n [[thread_position_in_grid]], uint slot [[thread_position_in_threadgroup]], uint group [[threadgroup_position_in_grid]],
    uint size [[threads_per_threadgroup]]) {
    answer[n] = Kept(Value(answer[n]) + tally.far * Value(way[n]));
    Value left = Value(missing[n]) - tally.far * Value(pushes[n]);
    missing[n] = Kept(left);
    r[n] = Kept(left);
    gather(float2(inner(left, left), 0), all, sums, slot, group, size);
}

/// Adds up the groups, and works out what the next pass needs. `t.a` says which: 0 after `weigh`, 1 after `across`, 2 after `go`.
[[kernel]] void total(constant uint& groups [[buffer(0)]], constant Turn& t [[buffer(2)]], device const float2* sums [[buffer(8)]], device Tally& tally [[buffer(9)]]) {
    float2 sum = 0;
    for (uint i = 0; i < groups; i++) sum += sums[i];
    if (t.a == 0) {
        // The new way undoes nothing that the last one did, also when that was in the correction before.
        tally.keep = tally.work > 0 ? -sum.x / tally.work : 0;
    } else if (t.a == 1) {
        // No work, or no number: something broke. Then nothing moves, and the core sees no progress.
        tally.work = sum.x;
        tally.far = sum.x > 0 ? sum.y / sum.x : 0;
    } else {
        tally.missing = sum.x;
        tally.steps += 1;
    }
}

/// What is missing on each lump of a solid, along x, y and z and round them. The threads are the lumps.
[[kernel]] void collect(
    device const uint* order [[buffer(0)]], device const uint* starts [[buffer(1)]], device const packed_float3* r [[buffer(3)]],
    device const packed_float3* away [[buffer(4)]], device packed_float3* moves [[buffer(8)]], uint n [[thread_position_in_grid]]) {
    float3 push = float3(0), turn = float3(0);
    for (uint i = starts[n]; i < starts[n + 1]; i++) {
        float3 mine = float3(r[order[i]]);
        push += mine;
        turn += cross(float3(away[order[i]]), mine);
    }
    moves[2 * n] = packed_float3(push);
    moves[2 * n + 1] = packed_float3(turn);
}

/// Moves and turns each lump as the core says.
[[kernel]] void shift(
    device const uint* of [[buffer(0)]], device const packed_float3* inverse [[buffer(3)]], device const packed_float3* away [[buffer(4)]],
    device packed_float3* x [[buffer(5)]], device const packed_float3* moves [[buffer(8)]], uint n [[thread_position_in_grid]]) {
    float3 move = float3(moves[2 * of[n]]) + cross(float3(moves[2 * of[n] + 1]), float3(away[n]));
    x[n] = packed_float3(float3(x[n]) + select(float3(0), move, float3(inverse[n]) != 0));
}

#ifdef __METAL_VERSION__
#define BOTH(name) \
    template [[host_name("solid_" #name)]] [[kernel]] decltype(name<packed_float3, float3>) name<packed_float3, float3>; \
    template [[host_name("flux_" #name)]] [[kernel]] decltype(name<float, float>) name<float, float>;
#define BOTH_WITH_CUBE(name) \
    template [[host_name("solid_" #name)]] [[kernel]] decltype(name<packed_float3, float3, float3x3>) name<packed_float3, float3, float3x3>; \
    template [[host_name("flux_" #name)]] [[kernel]] decltype(name<float, float, float>) name<float, float, float>;
BOTH(first)
BOTH_WITH_CUBE(turn)
BOTH_WITH_CUBE(rest)
BOTH(down)
BOTH(up)
BOTH(weigh)
BOTH(aim)
BOTH_WITH_CUBE(across)
BOTH(go)
#endif
