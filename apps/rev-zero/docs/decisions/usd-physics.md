# Decisions: physics from USD

## D327: The reader makes a world of plain values, and a rule sorts its joints into a tree and ties

`core/src/world/` reads the physics of an assembly into bodies, joints and ties in metres, kilograms, seconds and radians, with Z up. `names.rs` is the only file that spells USD's, MuJoCo's and our own names. `read.rs` is the only one that converts units, and `mjcf.rs` the only one that knows MuJoCo's format.

MuJoCo finds each body by the one joint it hangs on, so joints in a circle are not a list it can take. `core/src/protocol/linkage.rs` links them one after another and turns round those that are written from the wrong side. A joint between two bodies that already hang together becomes a tie, which the solver keeps as a condition. Kani proves that no body ever carries itself, that the ground is carried by nothing and that no joint is lost. A joint with `physics:excludeFromArticulation` is linked last. One that slides is linked first, because it cannot close a loop.

A joint that can break is always a tie: the solver can let go of a tie, and not of a joint.

A joint that follows another is a tie too, as between two gears. Where only a loop makes it follow, as in a scissor lift, the file says `tau:joint:byLoop = true`. The sliders still pose it, and in a trial the loop alone moves it. Else the pins would carry the wrong forces.

## D328: What nobody says has a plain answer

- **A body** is a prim with USD's rigid body on it, or one that a joint names, as in all assemblies Rev0 made so far. The nearest of these owns what is below it. Parts that none owns are one more body together, which can fall.
- **What stays** is a collider that is no rigid body, which is USD's own rule. So a table or a ramp has `PhysicsCollisionAPI` and nothing else.
- **A floor** is put under the lowest point when something can fall and the file has no plane of its own. What stands on it slides and bounces as if the floor were of the same material.
- **Mass** comes from the real volume of the part and the density of its material, with the inertia of the real shape and not of its hull. A body that states a mass keeps the shape's balance. A body with no shape and a mass is taken for a ball of water.
- **A material** that names a row of the table with `tau:material:id` has that row's values, but for those that the file states itself.
- **A part without a material** is taken for printed PLA, and `MaterialValues::name` is then empty, so that whoever shows a result can say that it rests on that.
- **A part drawn into another** without a joint, as a pin or a screw, is held by the heaviest body that it is in, with a warning. That is so when a twentieth of it or more is inside, by the solids themselves. What stands on something or lies in it stays loose.
- **A hollow part is hollow.** `world::fit` cuts it into convex pieces that stand off from it by a fiftieth of its size and at most 0.6 mm, and says so when they do not fit so closely. It takes a second for a box and about ten for a hand of 27 bones, so the pieces are kept. A thing by itself only meets the floor and stays whole, and so does one that its author gives `physics:approximation = "convexHull"`. A collider that the author wrote takes the place of ours for the whole body.
- **Forces of a drive** are in the units of the file, as USD says. In a file in millimetres and kilograms, 1000 is one newton, and 1,000,000 is one newton metre.
- **What has no effect is said.** `read/file.rs` hands the reader every value and keeps what it was asked for. What a file states about physics and nobody asked for gets one sentence for each name, as a speed at the start, a drive on a ball joint or a static friction that differs from the other. So the list cannot fall behind the reader. The same goes for a value that changes over time. Zero, no and no limit are not told, because programs write those out, and neither is a prim that is switched off or left out with a reason of its own.

## D329: A contact is tuned by trying it

MuJoCo has no coefficient of restitution. A contact is a spring and a damper that are over in a few steps, so the usual formula for a smooth swing gives a bounce of 0.3 a height two thirds too great. `contact` in `mjcf.rs` runs the few steps for sixteen starting depths and finds the damping that gives back the right share. The steps are those of a ball that lands at 1.5 m/s, with its weight and with a surface that gives way. Over drops from 20 to 250 mm a ball then gets as high as it should to within 4% on average, and one bounce is off by up to a seventh, depending on where in a step it lands. A box that lands flat gets a tenth less high, because its four corners share the push.

Steps are half a millisecond long, unless the file states `mjc:option:timestep`. Longer ones let things sink in deeper: now 1.7 mm at 1 m/s.

A contact gives way by half at its very surface, and grows firm over a millimetre (`solimp`). Firm all the way, a box that can bounce rocked from corner to corner for ever at up to 0.9 rad/s, where it now lies still. The damping above takes this into account. Friction gives way as much as the contact does, so it is set a hundred times as firm (`impratio`): a block on a slope that holds it creeps by 0.3 mm in ten seconds.

What moves freely has its origin at its centre of mass. Around an origin far from there a body gained spin out of nothing: a loose hinge of 4 g, drawn 45 mm from its own origin, flew hundreds of kilometres.

## D330: Tendons, pulls and soft parts say more than USD does, and each choice is written here

**Names.** Tendons and pulls are MuJoCo's own, `MjcTendon` and `MjcActuator`, and soft parts are USD's `PhysicsDeformableBodyAPI`. `tau:` is only for what neither has: a yield point, stickiness, damping and the form of a soft part (`tau:soft:form`, which is a solid, a sheet or a wire).

**Units.** What is named `mjc:` has its forces in newtons, or newton metres on a joint that turns, as in MuJoCo, and its lengths in the unit of the file. Everything else is in the units of the file throughout. So a modulus in a file in millimetres and kilograms is in kilopascals.

**Tendons.**

- Without a length at rest, a tendon rests at the length it has as drawn.
- MuJoCo has friction round a bend only for a tendon that pulls by itself. Any other loses it, with a warning.
- A pull has the same number in the MuJoCo file as in the world.
- A tendon or a pull that cannot be taken is left out with a warning that says why. The reader gets either what it read or a reason, so none can go missing silently.

**Rules that are proved.** `core/src/protocol/tendons.rs` divides the path of a tendon into pieces and says which of the solver's constraints belong to which tie. Kani proves, for paths of up to six steps and up to six ties, that no step is lost or out of order, that every piece runs from a point to a point, that a good path is never refused, and that each constraint belongs to exactly one tie, so that breaking one joint cannot loosen another.

`core/src/protocol/softs.rs` has the rules for soft and hollow parts. Kani proves that the points of a clamped wire stay in order and never come closer than a twentieth of a piece, for wires of up to six points held in any way, that no free piece of it is longer than the one its damping is worked out from, that a body never touches a soft part that it holds, also with more parts than MuJoCo has kinds, that a solid yields at no less than two thirds of its yield stress over its stiffness and at no more than all of it, that a solid has at most 48 cells and one along every side, that the points of a grid weigh as much as the part, that the pieces of a hollow part stand off by 0.1 to 0.6 mm, and that damping is never negative. How fine a grid has to be, and MuJoCo's own settings, are measured by the examples instead.

**Sharing.** `mjcf_file` puts everything in one file that needs no other. The share menu has it as “For robot simulators (MuJoCo)”, for all models of the scene, each where it stands, on one floor. The names of the second and later ones begin with `/Item2` and so on, as in a trial, and the top of the file says which model that is. One that is shown larger, smaller or mirrored is refused, because its weight and its joints would no longer be right. Copies of a model are cut into pieces once. What could not be taken along, or stands off from the part, is a comment at the top of the file. In a USDZ, both ends of a joint are written, and turned along when the model is stood up, because other programs do not fill in what is missing.

**Soft parts.**

- A joint that holds a soft part to a body holds all points that are in the body or touch it. The solver bends it from the last of these, so its free length is up to one square longer than drawn. A wire gets a point right where the body lets go of it, and one close behind, so it bends there as it should.
- A wire stops to swing as its material does: `tau:material:damping`, or the damping of its row in the table of materials, is a share of the damping with which it would not swing at all, for its slowest bend. Sheets and solids have a fixed one, so they do not heed it yet.
- A solid that bends is worked out through a coarse grid of curved cells, because straight ones bend 5 to 7 times too little. One that is soft and keeps dents, such as clay, has all of its points, and its pieces are cut so that they can flow (D332).
- MuJoCo lays that grid along the axes of the body it is in, whichever way the points are turned. So a solid that is turned gets a body of its own, turned with it. Otherwise the points that a joint holds would be others than the ones meant.
- A solid gives way at 2(1 + ν) / 3 of its yield stress over its stiffness, because MuJoCo counts only the strain that changes the shape (`yields_at`, with the proof in `mathlib/RealYield.lean`). One that is worked out through the coarse grid yields when it is pulled or squeezed, and never when it is bent: MuJoCo looks only at the middle of each cell, which a bend does not stretch. What has to stay bent is a sheet or a wire.
- A sheet has about 800 points, or fewer where that would make its triangles smaller than 3 mm. A phone case with twice as many takes five times as long, and the force that clips a phone into it changes by 4%. With 500 the clips no longer give way as they should. A cloth has 1500: with 800 its side hangs down 10% too little.
- A sheet is as thick as its file says. MuJoCo lets a bar give way at once and not from the outside in, so the yield point is put where all of the bar gives way: 1.5 times as far for a sheet, 1.7 times for a wire.
- Sheets that fold, as cloth and foil, are kept out of themselves by a slower kind of contact. It does not know bodies that move, so a body that slides gets a thin shell for it. Others are pushed off as rigid ones are.
- What touches a soft part does so as the soft part says (`priority`). Mixed with the bounce of a rigid body, a phone went through the clips of its case.
- MuJoCo gives the mass of held points to the free ones of a coarse grid. The file states that much less, or a shelf would sag too far.
- With soft parts a step is two milliseconds long, and one with a wire or with foil.

## How it is checked

`scripts/world.py` reads each file of `core/examples/world`, runs it in MuJoCo 4.2 and compares what it does with a formula: a pendulum, a spring at rest, a slope, a string, gears, four bars in a loop, a pulley, a bollard, a muscle, a bar that sags, a strip that stays bent and others. It also looks at the two files that are shared. It fails on a wrong value and on any warning.
