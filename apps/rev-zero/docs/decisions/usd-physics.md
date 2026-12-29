# Decisions: physics from USD

## D327: The reader makes a world of plain values, and a rule sorts its joints into a tree and ties

`core/src/world/` reads the physics of an assembly into bodies, joints and ties in metres, kilograms, seconds and radians, with Z up. `names.rs` is the only file that spells USD's, MuJoCo's and our own names. `read.rs` is the only one that converts units, and `mjcf.rs` the only one that knows MuJoCo's format.

MuJoCo finds each body by the one joint it hangs on, so joints in a circle are not a list it can take. `core/src/protocol/linkage.rs` links them one after another and turns round those that are written from the wrong side. A joint between two bodies that already hang together becomes a tie, which the solver keeps as a condition. Kani proves that no body ever carries itself, that the ground is carried by nothing and that no joint is lost. A joint with `physics:excludeFromArticulation` is linked last. One that slides is linked first, because it cannot close a loop.

A joint that can break is always a tie: the solver can let go of a tie, and not of a joint.

## D328: What nobody says has a plain answer

- **A body** is a prim with USD's rigid body on it, or one that a joint names, as in all assemblies Rev0 made so far. The nearest of these owns what is below it. Parts that none owns are one more body together, which can fall.
- **What stays** is a collider that is no rigid body, which is USD's own rule. So a table or a ramp has `PhysicsCollisionAPI` and nothing else.
- **A floor** is put under the lowest point when something can fall and the file has no plane of its own. What stands on it slides and bounces as if the floor were of the same material.
- **Mass** comes from the real volume of the part and the density of its material, with the inertia of the real shape and not of its hull. A body that states a mass keeps the shape's balance. A body with no shape and a mass is taken for a ball of water.
- **A part without a material** is taken for printed PLA, and `MaterialValues::name` is then empty, so that whoever shows a result can say that it rests on that.
- **A shape collides as its convex hull** for now: a cup is filled up. Real shapes come later. A collider that the author wrote takes the place of ours for the whole body.
- **Forces of a drive** are in the units of the file, as USD says. In a file in millimetres and kilograms, 1000 is one newton, and 1,000,000 is one newton metre.

## D329: A contact is tuned by trying it

MuJoCo has no coefficient of restitution. A contact is a spring and a damper that are over in a few steps, so the usual formula for a smooth swing gives a bounce of 0.3 a height two thirds too great. `contact` in `mjcf.rs` runs the few steps for sixteen starting depths and finds the damping that gives back the right share. Over drops from 30 to 300 mm the height is then right on average, and one bounce is off by up to about a tenth, depending on where in a step it lands.

Steps are half a millisecond long, unless the file states `mjc:option:timestep`. Longer ones let things sink in deeper: now 1.7 mm at 1 m/s.

## How it is checked

`scripts/world.py` reads each file of `core/examples/world`, runs it in MuJoCo 4.2 and compares what it does with a formula: a pendulum, a spring at rest, a slope, a string, gears, four bars in a loop and others. It fails on a wrong value and on any warning.
