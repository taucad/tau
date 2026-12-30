#include <metal_stdlib>
using namespace metal;

// How fast flow could run: one step of a lattice of 19 directions with two relaxation times, on a full box that joins up
// with itself. `Kept` is what a share is kept as; the sums are in single precision either way.
constant int3 WAYS[19] = {{0,0,0},{1,0,0},{-1,0,0},{0,1,0},{0,-1,0},{0,0,1},{0,0,-1},{1,1,0},{-1,-1,0},{1,-1,0},{-1,1,0},
    {1,0,1},{-1,0,-1},{1,0,-1},{-1,0,1},{0,1,1},{0,-1,-1},{0,1,-1},{0,-1,1}};
constant float WEIGHTS[19] = {1.0f/3,1.0f/18,1.0f/18,1.0f/18,1.0f/18,1.0f/18,1.0f/18,1.0f/36,1.0f/36,1.0f/36,1.0f/36,1.0f/36,1.0f/36,1.0f/36,1.0f/36,1.0f/36,1.0f/36,1.0f/36,1.0f/36};

template <typename Kept>
[[kernel]] void flow(device const Kept* from [[buffer(0)]], device Kept* to [[buffer(1)]], constant uint& side [[buffer(2)]], uint3 at [[thread_position_in_grid]]) {
    uint all = side * side * side;
    float f[19];
    float mass = 0;
    float3 push = 0;
    for (uint q = 0; q < 19; q++) {
        uint3 p = (uint3(int3(at) - WAYS[q] + int(side))) % side;
        f[q] = float(from[q * all + p.x + side * (p.y + side * p.z)]);
        mass += f[q];
        push += f[q] * float3(WAYS[q]);
    }
    float3 speed = push / (1 + mass);
    float still = 1.5f * dot(speed, speed);
    uint n = at.x + side * (at.y + side * at.z);
    to[n] = Kept(f[0] - 1.2f * (f[0] - WEIGHTS[0] * (mass - (1 + mass) * still)));
    for (uint q = 1; q < 19; q += 2) {
        float along = 3 * dot(float3(WAYS[q]), speed);
        float even = WEIGHTS[q] * (mass + (1 + mass) * (0.5f * along * along - still)), odd = WEIGHTS[q] * (1 + mass) * along;
        float a = 1.2f * (0.5f * (f[q] + f[q + 1]) - even), b = 0.9f * (0.5f * (f[q] - f[q + 1]) - odd);
        to[q * all + n] = Kept(f[q] - a - b);
        to[(q + 1) * all + n] = Kept(f[q + 1] - a + b);
    }
}
template [[host_name("flow_full")]] [[kernel]] decltype(flow<float>) flow<float>;
template [[host_name("flow_half")]] [[kernel]] decltype(flow<half>) flow<half>;
