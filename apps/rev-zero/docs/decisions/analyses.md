# Decisions: analyses

How a part bends, how warm it gets, where a charge sits. The charter with every kind of analysis is `research/rev0-analyses-charter.md` in Tau Brain. `cargo run --release -p rev-zero-analysis --example known`, in `core`, compares the engine with formulas.

## D360: Our own engine works on a grid of equal cubes, in a crate that knows nothing of Rev0

`core/analysis` lays a grid of cubes over a part and asks only how full each cube is. So a shape from any kernel will do, no mesh of the inside has to be made, and all cubes of a material share one small matrix. The core gives it on as `rev_zero_core::analysis`. It brings no crate that the app did not have: `rayon` and `thiserror`.

- **How full a cube is, is worked out and not sampled.** Each triangle is cut at the grid, and what lies under the pieces is added up. A wall that ends in the middle of a cube has its true thickness.
- **Only cubes and nodes that hold something are listed.** A thin bracket in a large box costs what the bracket costs.
- **A cube less than 1/64 full is left out**, by `fill` and nowhere later. It would hang on the part like a feather and move out of all proportion.
- **A cube has three inner modes** for each direction, worked out beforehand. Without them a wall one cube thick comes out a third too stiff.
- **A material is a full table of stiffness, or of conductivity**, so a printed part may be weaker across its layers.
- **SI units throughout.**

What it refuses, it refuses with a reason (`Refusal`): an open surface, a piece that nothing holds, a material that gives work for nothing.

## D361: A runner gives a rough correction in single precision, and the core works out what is left in double

A phone's graphics processor has no double precision. So `Runner` has one job: it is told what is still missing, and finds values that make it about ten times smaller. The core then works out in double precision what is really left, and asks again. A runner is never trusted. A wrong correction costs time and not truth.

The one job covers the whole search, with its trips through the coarser grids, because a graphics processor that had to report after each sum would mostly wait. A solve can also be led by hand, from one correction to the next (`Prepared::begin`), so that no thread has to wait for a graphics processor. The core makes the coarser grids, so every runner has the same ones. `Cpu` is the reference.

Asking for a hundred or ten thousand times smaller is slower: in single precision the runner's own idea of what is left drifts away from the truth. When this was chosen, a plate with a hole took 93 steps with ten, and 121 and 131 with the others.

## D362: What is proved, and what is compared

| What                                                                                                                                                                  | How                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Cubes, nodes and their places are numbered one to one; each node takes from the right ones on the coarser grid; what goes down mirrors what comes up; none is missing | Kani, `core/proofs/src/analysis_proofs.rs`, on the source that ships                                                          |
| An answer comes out only when what is left in double precision is within what was asked, and every solve ends                                                         | The same                                                                                                                      |
| Bending, stress beside a hole, heat through a pipe, a fin and two walls, stress from warmth, the memory it takes                                                      | `core/analysis/examples/known.rs`, which CI runs. Each row has a formula and a band                                           |
| That an answer is near the truth on its grid, whoever found it                                                                                                        | To come: a check with a proved bound (charter, A5). Until then an answer only says what part of the load it leaves unanswered |

The solver itself is not proved, and no text may say so.

## D363: A part has the finest grid that fits a given amount of memory

A fine grid can need more memory than an app is given. `within` goes from coarse to fine and stops at the last grid whose solve keeps to the bytes it was given. What a solve takes follows from the number of nodes that count, and `examples/known.rs` measures it for a block, a sheet and a rod. That number is for the runner on the processor. Another runner says for itself what it needs.

## D364: Parts, warmth and cases come together by adding

- **Several parts share one grid** (`join`). A cube where two meet is as full as both together, and counts as the one it has more of. So a border between two materials is off by up to half a cube.
- **Warmth is a load** (`warmth`), and what a part grows by itself is not counted as stress. The inner modes of a cube are in it, so a strip one cube thick bends when one side is warmer.
- **A prepared problem takes any load and any held values** (`Prepared::begin_case`), so a mix of loads can be added up from solves that were kept.

## Known limits

Stress is given in the middle of a cube, and beside a hole eight cubes across it comes out a quarter too low (12% when carried on to the edge). A curved surface cannot be held at an exact temperature or place yet, only through a film; the values of the nodes nearest to it can. The runner here keeps all its cores busy only when the part is several cubes thick along z.

## D409: One list has every kind of analysis, and a check measures it the way the app asks

`content/analyses.json` names every kind in the charter, what is known of it, its band, and what was measured. `core/examples/analyses` measures it, and fails when the list says something else. So whatever shows the list cannot promise more than was measured, and a kind that is missing says what it waits for.

The question goes through the engine that draws, the study's JSON and the desk, because a check of the solver alone would not see a unit lost on the way. The lanes' own checks stay: they say where a fault is, this one says that there is one. The rule for passing is the one of the [examples of physics](physics-examples.md), which is proved.

## D410: The app shows the list, with what is missing

"Known answers" on the page of examples has each kind of check with the picture of its example, what was worked out, what is known, and how far off it may be. A tap opens the example. The kinds that are missing stand below by name, because a person who looks for one should not have to guess. The numbers come from the list and not from the phone they are read on: they say how good the method is, and an example can be asked again at any time.

## D411: Other programs are referees on a server, by hand, and never in CI

CalculiX and OpenFOAM were asked five questions that have no formula, and [agree with ours within 1%](../analyses.md#asked-of-other-programs) but for one small lift. They stay out of the app and of CI, because they are under the GPL, and because what they say changes only when our method does. So the comparison is made again when the way a solver works changes, and the list keeps to answers that need no other program.
