// Runs Field.metal on a processor, one thread after another, so that its arithmetic can be compared on any machine.
#include <cstdint>
#include <cmath>
#include <vector>
#include <thread>
#include <algorithm>
#define device
#define constant const
#define threadgroup
typedef unsigned int uint;
struct packed_float3 { float x, y, z; };
struct float3 { float x, y, z; float3(float v = 0) : x(v), y(v), z(v) {} float3(float a, float b, float c) : x(a), y(b), z(c) {}
    explicit float3(const packed_float3& p) : x(p.x), y(p.y), z(p.z) {} explicit operator packed_float3() const { return {x, y, z}; } };
struct bool3 { bool x, y, z; };
struct float2 { float x, y; float2(float v = 0) : x(v), y(v) {} float2(float a, float b) : x(a), y(b) {} float2& operator+=(float2 o) { x += o.x; y += o.y; return *this; } };
struct uint3 { uint x, y, z; uint3(uint a, uint b, uint c) : x(a), y(b), z(c) {} };
static uint3 operator*(uint a, uint3 b) { return {a * b.x, a * b.y, a * b.z}; }
static uint3 operator+(uint3 a, uint3 b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
static uint3 operator+(uint3 a, uint b) { return {a.x + b, a.y + b, a.z + b}; }
static uint3 operator-(uint3 a, uint b) { return {a.x - b, a.y - b, a.z - b}; }
static uint3 operator/(uint3 a, uint b) { return {a.x / b, a.y / b, a.z / b}; }
static float3 operator+(float3 a, float3 b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
static float3 operator-(float3 a, float3 b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
static float3 operator*(float3 a, float3 b) { return {a.x * b.x, a.y * b.y, a.z * b.z}; }
static float3 operator*(float a, float3 b) { return {a * b.x, a * b.y, a * b.z}; }
static float3& operator+=(float3& a, float3 b) { return a = a + b; }
static bool3 operator!=(float3 a, float b) { return {a.x != b, a.y != b, a.z != b}; }
struct float3x3 { float c[3][4]; };
static float3 operator*(const float3x3& m, float3 v) { return {m.c[0][0] * v.x + m.c[1][0] * v.y + m.c[2][0] * v.z, m.c[0][1] * v.x + m.c[1][1] * v.y + m.c[2][1] * v.z, m.c[0][2] * v.x + m.c[1][2] * v.y + m.c[2][2] * v.z}; }
static float3 select(float3 a, float3 b, bool3 c) { return {c.x ? b.x : a.x, c.y ? b.y : a.y, c.z ? b.z : a.z}; }
static float select(float a, float b, bool c) { return c ? b : a; }
static float dot(float3 a, float3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
enum class mem_flags { mem_threadgroup };
static void threadgroup_barrier(mem_flags) {}
#pragma clang diagnostic ignored "-Wunknown-attributes"
#include "body.inc"

template <typename F> static void each(uint n, F f) {
    std::vector<std::thread> ts; for (uint t = 0; t < 4; t++) ts.emplace_back([=] { for (uint i = n * (uint64_t)t / 4; i < n * (uint64_t)(t + 1) / 4; i++) f(i); });
    for (auto& t : ts) t.join();
}
#define P(i) (K*)b[i]
#define C(i) (const K*)b[i]
template <typename K, typename V, typename M> static void pass(uint kernel, uint n, void** b) {
    auto list = (const uint*)b[0]; auto cubes = (const Cube*)b[1]; auto& t = *(Turn*)b[2]; auto s = (float2*)b[8]; auto m = (M*)b[9]; auto& y = *(Tally*)b[9];
    switch (kernel) {
    case 0: return each(n, [=, &t](uint i) { first<K, V>(t, C(3), C(4), P(5), P(6), i); });
    case 1: return each(n, [=, &t](uint i) { turn<K, V, M>(t, P(3), C(4), P(5), C(6), P(7), list, cubes, m, C(10), i); });
    case 2: return each(n, [=](uint i) { rest<K, V, M>(P(3), C(4), C(6), list, cubes, m, C(10), i); });
    case 3: return each(n, [=](uint i) { down<K, V>(list, P(3), C(4), C(5), i); });
    case 4: return each(n, [=](uint i) { up<K, V>(list, C(3), C(4), P(5), P(6), i); });
    case 5: return each(n, [=](uint i) { float2 a[1]; weigh<K, V>(C(3), C(5), C(7), s, a, i, 0, i, 1); });
    case 6: return each(n, [=, &y](uint i) { aim<K, V>(C(5), P(6), y, i); });
    case 7: return each(n, [=](uint i) { float2 a[1]; across<K, V, M>(C(4), C(6), P(7), s, m, C(10), list, cubes, a, i, 0, i, 1); });
    case 8: return each(n, [=, &y](uint i) { float2 a[1]; go<K, V>(P(2), P(3), P(4), C(6), C(7), s, y, a, i, 0, i, 1); });
    case 9: total(*list, t, s, y);
    }
}
extern "C" void run_pass(uint unknowns, uint kernel, uint n, void** b) { unknowns == 3 ? pass<packed_float3, float3, float3x3>(kernel, n, b) : pass<float, float, float>(kernel, n, b); }
