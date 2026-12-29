#include "Field.h" // One correction of a field on a grid of cubes, in single precision: conjugate gradients round a
multigrid cycle. // The core plans every pass and judges what comes back in double precision; nothing here is trusted.
// Each kernel is made twice: `solid`, three unknowns at a point, and `flux`, one. /// What the cubes round a point push
back when the points move by `p`. template
<typename Kept, typename Value, typename Matrix>
  static Value pushed(device const Kept* p, device const uint* around, device const Cube* cubes, constant Matrix*
  matrices, uint n) { Value sum = Value(0); for (uint c = 0; c < 8; c++) { uint which = around[n * 8 + c]; if (which ==
  NONE) continue; device const Cube& cube = cubes[which]; constant Matrix* row = matrices + (cube.region * 8 + c) * 8;
  Value part = Value(0); for (uint b = 0; b < 8; b++) part += row[b] * Value(p[cube.corners[b]]); sum += cube.full *
  part; } return sum; } /// What holds a point back by itself, such as air that cools it. Only a field with one unknown
  has it. static float held(device const float* film, uint n) { return film[n]; } static float held(device const
  packed_float3*, uint) { return 0; } /// The first step of a smoothing: from nothing when `b` is 0, else from what is
  there. template
  <typename Kept, typename Value>
    void first( constant Turn& t , device const Kept* r , device const Kept* inverse , device Kept* x , device Kept* p ,
    uint n ) { Value step = t.a * Value(inverse[n]) * Value(r[n]); p[n] = Kept(step); x[n] = Kept(t.b == 0 ? step :
    Value(x[n]) + step); } /// The next step of a smoothing (Chebyshev): takes the last one out of what is missing, and
    goes on from there. template
    <typename Kept, typename Value, typename Matrix>
      void turn( constant Turn& t , device Kept* r , device const Kept* inverse , device Kept* x , device const Kept* p
      , device Kept* q , device const uint* around , device const Cube* cubes , constant Matrix* matrices , device const
      Kept* film , uint n ) { Value free = Value(inverse[n]), last = Value(p[n]); Value left = select(Value(0),
      Value(r[n]) - pushed<Kept, Value
        >(p, around, cubes, matrices, n) - held(film, n) * last, free != 0); r[n] = Kept(left); Value step = t.a * last
        + t.b * free * left; q[n] = Kept(step); x[n] = Kept(Value(x[n]) + step); } /// Takes the last step out of what
        is missing. template
        <typename Kept, typename Value, typename Matrix>
          void rest( device Kept* r , device const Kept* inverse , device const Kept* p , device const uint* around ,
          device const Cube* cubes , constant Matrix* matrices , device const Kept* film , uint n ) { r[n] =
          Kept(select(Value(0), Value(r[n]) - pushed<Kept, Value
            >(p, around, cubes, matrices, n) - held(film, n) * Value(p[n]), Value(inverse[n]) != 0)); } /// What is
            missing, summed up for the next coarser grid. The threads are the coarse points. template
            <typename Kept, typename Value>
              void down( device const uint* children , device Kept* r , device const Kept* inverse , device const Kept*
              finer , uint n ) { Value sum = Value(0); for (uint slot = 0; slot < 27; slot++) { uint child = children[n
              * 27 + slot]; if (child == NONE) continue; // Halved for each side on which the child lies between two
              coarse points. float share = (slot % 3 == 1 ? 1.0f : 0.5f) * (slot / 3 % 3 == 1 ? 1.0f : 0.5f) * (slot / 9
              == 1 ? 1.0f : 0.5f); sum += share * Value(finer[child]); } r[n] = Kept(select(Value(0), sum,
              Value(inverse[n]) != 0)); } /// What the coarser grid found, laid on this one as the next step. A point on
              a coarse one names it eight times. template
              <typename Kept, typename Value>
                void up( device const uint* parents , device const Kept* coarser , device const Kept* inverse , device
                Kept* x , device Kept* p , uint n ) { Value sum = Value(0); for (uint slot = 0; slot < 8; slot++) sum +=
                Value(coarser[parents[n * 8 + slot]]); Value step = select(Value(0), 0.125f * sum, Value(inverse[n]) !=
                0); p[n] = Kept(step); x[n] = Kept(Value(x[n]) + step); } static float inner(float a, float b) { return
                a * b; } static float inner(float3 a, float3 b) { return dot(a, b); } /// Adds up what the threads of
                one group hold. static void gather(float2 mine, threadgroup float2* all, device float2* sums, uint slot,
                uint group, uint size) { all[slot] = mine; threadgroup_barrier(mem_flags::mem_threadgroup); if (slot !=
                0) return; float2 sum = 0; for (uint i = 0; i < size; i++) sum += all[i]; sums[group] = sum; } /// How
                well the correction `z` fits what is missing, now and before the last step. template
                <typename Kept, typename Value>
                  void weigh( device const Kept* missing , device const Kept* z , device const Kept* pushes , device
                  float2* sums , threadgroup float2* all , uint n , uint slot , uint group , uint size ) { Value step =
                  Value(z[n]); gather(float2(inner(step, Value(missing[n])), inner(step, Value(pushes[n]))), all, sums,
                  slot, group, size); } /// The next direction. template
                  <typename Kept, typename Value>
                    void aim( device const Kept* z , device Kept* way , device const Tally& tally , uint n ) { way[n] =
                    Kept(Value(z[n]) + tally.keep * Value(way[n])); } /// What going that way pushes back. template
                    <typename Kept, typename Value, typename Matrix>
                      void across( device const Kept* inverse , device const Kept* way , device Kept* pushes , device
                      float2* sums , constant Matrix* matrices , device const Kept* film , device const uint* around ,
                      device const Cube* cubes , threadgroup float2* all , uint n , uint slot , uint group , uint size )
                      { Value mine = Value(way[n]); Value push = select(Value(0), pushed<Kept, Value
                        >(way, around, cubes, matrices, n) + held(film, n) * mine, Value(inverse[n]) != 0); pushes[n] =
                        Kept(push); gather(float2(inner(mine, push), 0), all, sums, slot, group, size); } /// Goes as
                        far as is best, and hands what is still missing to the next cycle. template
                        <typename Kept, typename Value>
                          void go( device Kept* answer , device Kept* missing , device Kept* r , device const Kept* way
                          , device const Kept* pushes , device float2* sums , device const Tally& tally , threadgroup
                          float2* all , uint n , uint slot , uint group , uint size ) { answer[n] =
                          Kept(Value(answer[n]) + tally.far * Value(way[n])); Value left = Value(missing[n]) - tally.far
                          * Value(pushes[n]); missing[n] = Kept(left); r[n] = Kept(left); gather(float2(inner(left,
                          left), 0), all, sums, slot, group, size); } /// Adds up the groups, and works out what the
                          next pass needs. `t.a` says which: 0 after `weigh`, 1 after `across`, 2 after `go`. void
                          total(constant uint& groups , constant Turn& t , device const float2* sums , device Tally&
                          tally ) { float2 sum = 0; for (uint i = 0; i < groups; i++) sum += sums[i]; if (t.a == 0) {
                          tally.keep = tally.fit > 0 ? -tally.far * sum.y / tally.fit : 0; tally.fit = sum.x; } else if
                          (t.a == 1) { // Below 0 or no number: something broke. Then nothing moves, and the core sees
                          no progress. tally.far = sum.x > 0 ? tally.fit / sum.x : 0; } else { tally.missing = sum.x;
                          tally.steps += 1; } } #ifdef __METAL_VERSION__ #define BOTH(name) \ template
                          decltype(name<packed_float3, float3
                            >) name<packed_float3, float3
                              >; \ template decltype(name<float, float
                                >) name<float, float
                                  >; #define BOTH_WITH_CUBE(name) \ template decltype(name<packed_float3,
                                    float3,
                                    float3x3
                                    >) name<packed_float3, float3, float3x3
                                      >; \ template decltype(name<float, float, float
                                        >) name<float, float, float
                                          >; BOTH(first) BOTH_WITH_CUBE(turn) BOTH_WITH_CUBE(rest) BOTH(down) BOTH(up)
                                          BOTH(weigh) BOTH(aim) BOTH_WITH_CUBE(across) BOTH(go) #endif
                                        </float,></float,
                                      ></packed_float3,
                                    ></packed_float3,
                                  ></float,
                                ></float,
                              ></packed_float3,
                            ></packed_float3,
                          ></typename
                        ></Kept,
                      ></typename
                    ></typename
                  ></typename
                ></typename
              ></typename
            ></Kept,
          ></typename
        ></Kept,
      ></typename
    ></typename
  ></typename
>
