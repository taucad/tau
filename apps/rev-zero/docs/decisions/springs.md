# Decisions: springs, cables and pulleys

## D341: Each kind of spring and cable is a thing that people know, and is held against its formula

Six examples in `content/examples`, all assemblies with real materials. The check of physics (taucad/tau#4327) runs them in the solver and fails when a value is outside its band.

| #   | Example              | What is measured                                               | By the formula                                    | Band |
| --- | -------------------- | -------------------------------------------------------------- | ------------------------------------------------- | ---- |
| T1  | Kitchen scale        | Way of the pan under 1 kg, and what the needle shows           | Weight over stiffness                             | 2%   |
| T1  | Clothes peg          | How far it opens for a torque                                  | Torque over stiffness, less what it is wound up   | 2%   |
| T2  | Overstretched spring | What stays after it was pulled by 30, 60 and 100 mm            | How far it was pulled, less the 40 mm it can take | 5%   |
| T3  | Block and tackle     | The pull that lifts the load, and how far the hand goes for it | A quarter of the load, and four times as far      | 5%   |
| T4  | Rope on a bollard    | The pull at which one turn slips, over the pull that holds it  | e^(µθ), which is 6.6 at a friction of 0.3         | 5%   |
| T5  | Catapult             | Speed of the ball at its fastest                               | What the cord lost in energy, less what is lifted | 10%  |

**What was chosen.**

- The stiffness of the two coil springs is that of steel wire of their size: G d⁴ / 8 D³ n. The point at which the long one stays longer, 40 mm, is that of soft wire at about 270 MPa. The torque of the peg's spring and the stiffness of the catapult's cord are estimates.
- A friction of 0.3 between rope and iron is the usual round figure for a tendon that runs over metal. It is no measured value for this rope.
- The solver gives friction round a bend only to a tendon that pulls by itself. So the rope on the bollard is a stiff spring, and the rope of the block and tackle, which has a limit and no stiffness, has none.
- The wheels of the block and tackle do not turn. A rope runs over them without friction, so nothing would drive them.

**How a spring is drawn.** A tendon with `tau:tendon:coils` is a coil and not a cord (`core/src/usd/coil.rs`). `tau:tendon:area` is then the cross-section of its wire, and `tau:tendon:coilRadius` the radius of the coil at the length that it has at rest. Its wire stays as long as it is, so a spring that is pulled longer gets narrower. It runs straight between two points.
