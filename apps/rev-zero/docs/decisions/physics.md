# Decisions: physics

## D324: MuJoCo works out how things move, in the core, and only `core/physics` knows it

`core/physics` is a crate of its own. It takes MJCF, the format MuJoCo documents, and gives places, points of soft bodies, paths of tendons and forces. Nothing of Rev0 is in it, and nothing of MuJoCo comes out of it. `scripts/build-physics.sh` builds MuJoCo 4.2.0 as static libraries for Linux, the simulator and an iPhone.

`core/physics/mujoco/static.patch` makes it static, and leaves out its windows, its drawing, its plugins and its sample models. It also keeps the options of a Mac away from an iPhone's build. The build is without link-time optimisation, because such a library can only be linked by the very compiler that made it.

One rule of the solver is ours: `core/physics/mujoco/yield.patch`, for solids made of tetrahedra that yield, such as clay. MuJoCo 4.2 measures their strain and stress in the shape they had at first. So a cube squeezed to 60% of its height gives way at 0.40 of its yield stress, and one pulled to 140% at 2.07 times. With the patch they are measured in the shape the piece has flowed to, which MuJoCo keeps anyway, and both stay within 3 to 9%. `mathlib/RealYield.lean` proves that this strain does not depend on how far the clay has flowed, and that the other one does. That the C code does what the theorem says is not proved. The cube in `examples/worlds.rs` measures it, with a known answer. Whoever takes a new version of MuJoCo has to bring the patch along, or drop it when that cube passes without it. `build-physics.sh` builds again when a patch changes.

Two sums for a tendon's spring (`mj_tendonCable`, `mj_tendonSpringDamper`) are not in MuJoCo's public headers. They are declared in `cpp/solver.cpp`, so a new version of MuJoCo has to be checked for them.

## D325: A mistake in a world is a sentence and never the end of the app

MuJoCo ends the program on a mistake unless its handler does not return. Ours jumps back to where the call began (`cpp/solver.cpp`), and the reason comes back as `Refusal` or `Health::Diverged`. What the failed call had made by then is not freed. Before MuJoCo reads a text, `src/check.rs` refuses what would read a file from the disk, need more memory than there is or never end. MuJoCo writes no log file and prints nothing.

A run that goes out of reach stops there and names the body. MuJoCo would start again from the beginning on its own, and nobody would know. Going back to an earlier state makes the run usable again, and nothing else does: until then `frame` fills in nothing and says so.

What the crate decides itself is in `physics/src/rules.rs`, and `proofs/src/physics.rs` proves it. After a run went wrong it shows nothing until a saved state is reached. Letting go of a tie frees all of it and nothing of another. Only a saved state in which it held brings it back. No two ties share a constraint: a world that asks for that is refused. A world that is counted as small enough has no part above the limit, repetitions included, and one that is too large stays so; how the text is read is not proved. What MuJoCo works out is not proved. It is compared with known values.

`examples/worlds.rs` runs in CI. It compares six worlds with known values and hands the solver thousands of broken ones, on a thread as small as those Apple gives an app.

## D326: A hand is a spring that never pulls harder than it may, and is softer for light things

A finger on the screen moves in jumps. A stiff spring from it to a fingertip of a few grams would shake it apart. So the stiffness is limited by the weight of what is held and the length of a step, and the damping is critical. The force it really gives is in `Frame::hand`, so what stands beside the finger is true. On a soft body made of a few nodes the nearest node is pulled.
