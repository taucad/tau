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

**After each trip through the grids, the part is also moved in lumps** (`Plan::lumps`). A coarse cube cannot turn without being strained, so the coarser grids are up to ten times too stiff for anything that bends. A lump is a box of four or more cubes, split where it does not hang together, and it may only move and turn as a whole. The best moves of all lumps are found exactly. Two arms with a narrow gap went from 2,197 steps to 26, a plate from 275 to 46, and a solid block stayed at 9. Smoothing the lumps' moves saves a few more steps and costs more than that to prepare. Heat and the like do not turn, so they have none. A runner may leave the lumps out: then thin parts take longer.

**A cube looks only at how its corners differ from the first one**, and that corner takes what the others leave. So a cube that moves as a whole pushes back with exactly nothing. Before, what rounding left was more than what a rod 75 times as long as thick pushes back with, and it could not be solved in single precision.

Asking for a hundred or ten thousand times smaller is slower: in single precision the runner's own idea of what is left drifts away from the truth. When this was chosen, a plate with a hole took 93 steps with ten, and 121 and 131 with the others.

## D362: What is proved, and what is compared

| What                                                                                                                                                                                                                                                                                   | How                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Cubes, nodes and their places are numbered one to one; each node takes from the right ones on the coarser grid; what goes down mirrors what comes up; none is missing; a cube that moves as a whole is not strained and does not push itself along; a lump that turns is not stretched | Kani, `core/proofs/src/analysis_proofs.rs`, on the source that ships                                                          |
| An answer comes out only when what is left in double precision is within what was asked, and every solve ends                                                                                                                                                                          | The same                                                                                                                      |
| Bending, also of thin parts and in how many steps, stress beside a hole, heat through a pipe, a fin and two walls, stress from warmth, the memory it takes                                                                                                                             | `core/analysis/examples/known.rs`, which CI runs. Each row has a formula and a band                                           |
| That an answer is near the truth on its grid, whoever found it                                                                                                                                                                                                                         | To come: a check with a proved bound (charter, A5). Until then an answer only says what part of the load it leaves unanswered |

The solver itself is not proved, and no text may say so.

## D363: A part has the finest grid that fits a given amount of memory

A fine grid can need more memory than an app is given. `within` goes from coarse to fine and stops at the last grid whose solve keeps to the bytes it was given. What a solve takes follows from the number of nodes that count, and `examples/known.rs` measures it for a block, a sheet and a rod. That number is for the runner on the processor. Another runner says for itself what it needs.

## D364: Parts, warmth and cases come together by adding

- **Several parts share one grid** (`join`). A cube where two meet is as full as both together, and counts as the one it has more of. So a border between two materials is off by up to half a cube.
- **Warmth is a load** (`warmth`), and what a part grows by itself is not counted as stress. The inner modes of a cube are in it, so a strip one cube thick bends when one side is warmer.
- **A prepared problem takes any load and any held values** (`Prepared::begin_case`), so a mix of loads can be added up from solves that were kept.

## D370: The graphics processor does a whole correction by itself, in single precision

`App/Analysis/Metal/` is the runner for a phone's graphics processor. All steps of one correction run there, with their trips through the coarser grids and their sums. The core is asked for what is really left in double precision (D361), and in each step for how the lumps go. For a bracket what is left is worked out three to six times in a solve.

- **The shaders do the sums and decide nothing.** `core/src/field_passes.rs` says which pass runs on which grid in which order, and `core/src/field_work.rs` checks every list before it lays it out as bytes. A place outside its buffer would be undefined behaviour in a shader.
- **The smoother needs to know how stiff a point can be at most, and one cube tells.** The bound of a single cube holds for every grid made of such cubes, however full each is and with a film on it. So nothing is measured on the part first. Lean proves it (`specs/field-smooth`).
- **One set of kernels serves both kinds of field**: three values at a point for how a solid moves, one for heat and the like.

- **The lumps of a solid are solved in the core** (`Plan::lumps`). In each step the shaders add up what is missing on each lump, the core works out in double precision how the lumps go, and the shaders move them. That is one short wait in a step. A rod of 300 x 4 x 4 cubes, which bends by a fifth of its length, then takes 40 steps to a millionth.

**Studies ask for it themselves** (`core/src/field_help.rs`, `StudyDesk::helped`). The app gives a `FieldHelper` to both of its desks, for the study that a person asks for and for those in the list of checks (`StudyDesk.onDevice`), and the solvers ask it for one correction after another, or for the steps of a flow. When it fails, gets nowhere or may not work, `Cpu` goes on from the same place, and a flow begins again there. So an answer never depends on it.

- **Small grids stay on the processor**: solids under about 32,000 nodes, and heat under 290,000. That is where a phone was last measured to gain (`field_is_worth`).
- **So do ice that melts and surfaces that radiate**, because each round there is a new problem, and handing it over costs more than solving it.
- **A flow is believed only when it adds up**: at most 2% of the push may be missing from what the stream lost, and at most 2% of the mass (`adds_up`). Otherwise it is done again on the processor.

Measured on 2026-12-29 on a Mac of GitHub's (a virtual M1 with three cores), to a millionth of the load: a bracket with 99,015 unknowns took 0.17 s and with 723,411 unknowns 0.69 s, where `Cpu` took 0.93 s and 3.9 s.

Measured on 2026-12-30 on an iPhone 14 Pro, each once:

| What                               | Graphics processor | `Cpu`        |
| ---------------------------------- | ------------------ | ------------ |
| Bracket, 99,015 unknowns, to 1e-6  | 0.28 s, 8 MB       | 0.34 s       |
| Bracket, 723,411 unknowns, to 1e-6 | 0.89 s, 62 MB      | not measured |
| Box in the wind, 184,320 cubes     | 3.7 s              | 13.8 s       |

A phone gains much on flow and little on a small solid: its processor is quick, and about 40% of the time of a solve is spent outside the graphics processor. In 30 seconds without a rest a bracket to 1e-3 went from 0.15 s to 0.25 s, while iOS still called the phone cool. The app held 326 MB at most.

**Flow runs there too** (`Flow.metal`, `FlowRunner.swift`). `core/src/flow_work.rs` lists what a step needs from the engine's own `Record`, and the engine judges when the drag has settled. Until the steps that count, a number is kept in two bytes and not four, because the speed of the memory sets the pace. The step after the last is done in the core, which checks that the push on the part is what the air lost. A flow with rising warm air stays on the processor.

## D371: Work on the graphics processor comes in short batches, and stops when the app goes away or the phone gets too hot

The pictures on screen wait while a batch runs, so a batch aims at 8 ms at most. One step of a very large part takes longer than that (75 ms with 5.5 million unknowns on a virtual M1), so its passes are handed over in pieces, and pictures can come in between. The system ends an app that uses the graphics processor from the background, so nothing begins there. At the heat that iOS calls critical it stops too. The solver of a part then goes on with the processor at once. A flow waits, because it would have to begin again. A correction ends after 400 steps, or when 64 in a row bring nothing. That is counted in steps and not in batches, because what is missing grows at first, and a slow phone gets one step into a batch. Between two solves nothing runs. The memory goes with the runner, and a study that keeps its grid for the next question keeps the runner too, until `StudyDesk::clear`.

`core/src/protocol/field_run.rs` decides all of this, and `FieldWatch.swift` only carries it out.

## D372: What is proved, compared and measured on the graphics processor

| What                                                                                                                                                                                                                                                                                                                  | How                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No batch begins while the app is away or the phone too hot; a batch has 1 to 16 steps; a run always ends, but for want of progress not before 64 steps, and nothing follows its end                                                                                                                                   | Kani, `core/proofs/src/field_run.rs`                                                                                                                                                                                                                                                                              |
| Every buffer is written before it is read in a step, and the correction ends up where the search reads it, for up to 10 grids with the engine's 3 moves a side and 40 on the coarsest, and anything else is refused; a list that passes the check points at nothing outside its buffer (any list of up to six places) | Kani, `core/proofs/src/field_passes_proofs.rs`                                                                                                                                                                                                                                                                    |
| From the first link of a cube on, the shader comes to all links of that cube and to no other (any two rows of two cubes with three links); each point of a part is in the list of its own lump, once (any four points in three lumps)                                                                                 | Kani, `core/proofs/src/flow_places_proofs.rs` and `field_passes_proofs.rs`                                                                                                                                                                                                                                        |
| The bound of one cube is a bound for the whole grid                                                                                                                                                                                                                                                                   | Lean, `specs/field-smooth/Smooth.lean`                                                                                                                                                                                                                                                                            |
| The shaders give the engine's answer                                                                                                                                                                                                                                                                                  | Compared each time the speed test runs, in CI's simulator and on a phone: both solve the bracket to a millionth, and more than a hundred thousandth between them is an error. For a box in the wind the limit is 2%, on a phone only; in the simulator the push on the box has to be what the air lost, within 2% |
| What is asked for grows with the grid; a run with somebody else to go on never waits; only a flow that adds up is believed                                                                                                                                                                                            | Kani, `core/proofs/src/field_run.rs` and `flow_places_proofs.rs`                                                                                                                                                                                                                                                  |
| Time, memory and heat                                                                                                                                                                                                                                                                                                 | Settings, Speed, "Time an analysis". The report carries the lines                                                                                                                                                                                                                                                 |

The shaders themselves are not proved. A wrong correction costs time and not truth (D361), so an answer never rests on them.

## Known limits

Stress is given in the middle of a cube, and beside a hole eight cubes across it comes out a quarter too low (12% when carried on to the edge). A curved surface cannot be held at an exact temperature or place yet, only through a film; the values of the nodes nearest to it can. The runner here keeps all its cores busy only when the part is several cubes thick along z.

On the graphics processor: a solid with a film on it goes to the processor. Its buffers, up to 300 bytes for each node, come on top of what a study may use. How much heat gains there has not been measured on a phone.

## D409: One list has every kind of analysis, and a check measures it the way the app asks

`content/analyses.json` names every kind in the charter, what is known of it, its band, and what was measured. `core/examples/analyses` measures it, and fails when the list says something else. So whatever shows the list cannot promise more than was measured, and a kind that is missing says what it waits for.

The question goes through the engine that draws, the study's JSON and the desk, because a check of the solver alone would not see a unit lost on the way. The lanes' own checks stay: they say where a fault is, this one says that there is one. The rule for passing is the one of the [examples of physics](physics-examples.md), which is proved.

## D410: The app shows the list, with what is missing

"Known answers" on the page of examples has each kind of check with the picture of its example, what was worked out, what is known, and how far off it may be. A tap opens the example. The kinds that are missing stand below by name, because a person who looks for one should not have to guess. The numbers come from the list and not from the phone they are read on: they say how good the method is, and an example can be asked again at any time.

## D411: Other programs are referees on a server, by hand, and never in CI

CalculiX and OpenFOAM were asked five questions that have no formula, and [agree with ours within 1%](../analyses.md#asked-of-other-programs) but for one small lift. They stay out of the app and of CI, because they are under the GPL, and because what they say changes only when our method does. So the comparison is made again when the way a solver works changes, and the list keeps to answers that need no other program.
