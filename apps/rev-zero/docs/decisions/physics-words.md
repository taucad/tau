# Decisions: the words of physics

What every model of physics in Rev0 is made of, and what is proved about it. The proofs: [specs/physics](../../specs/physics/README.md). What a trial does with them: [physics](physics.md) and [physics in USD](usd-physics.md).

## D640: Geometry measures, and seven laws answer

A tendon, a rope over pulleys and a belt differ only in what is measured. A spring, a film of air and the grip of a finger do too. So nothing in the core is named after a thing. Geometry gives **measures** of where things are: a distance, a length along a path, a gap, the slope of a field. An element is a short list of measures with one **law**, which says what efforts answer them.

| Law        | Does                                                      |
| ---------- | --------------------------------------------------------- |
| `responds` | Keeps energy by where the measures are, and may lose some |
| `carries`  | Keeps energy by how fast they change                      |
| `rubs`     | Loses energy, with an effort that is never beyond a most  |
| `bounds`   | Keeps a value within limits                               |
| `passes`   | Passes power from one measure to another, and takes none  |
| `gives`    | An effort from outside                                    |
| `sets`     | A motion from outside                                     |

An eighth is added only when it does with power what no mix of these does, and its accounts are proved. A number may be a **signal**: of the time, of a finger, of another part.

Every word of the app (a drive, a muscle, a coil, a way to hold a study) is written as such elements in `Everyday.lean`, with a theorem that says what it means. `specs/physics/tie.ts` compares the words with the Rust types, so a new word, field or unit in the program fails the build until it has its place. It runs in `scripts/lint.sh`, on every change.

## D641: A law that is stored is made of numbers, and its energy is never stored

A law in the proofs is a function, which no file holds. What is stored is a line and then pieces of polynomials, each from its knot on (`Curves.lean`). Whether such a curve makes no energy is a question about its coefficients, which a program can answer (`stored_sound`). The energy is what the curve adds up to, so the two cannot disagree. A few curves have names: the exponential, the sine and the hyperbolic tangent (`mathlib/RealLaws.lean`).

## D642: What changes a law's strength is counted as coming from outside

A spring that gets stiffer while it is stretched has work done on it. So a signal may only make a whole law stronger or weaker, and the accounts name what that brings in: how fast the strength changes, times the energy at the strength one (`Part.stirs`). A part that begins brings the energy it then holds (`begins_brings`).

## D643: Things let go together, and by the size of the effort

The parts of a tie are one group. When one of them would have to bear more than its most, all of them let go, for good. The size is that of all its components together, so it does not depend on which way the axes point. Force and torque are judged apart, because they cannot be added.

## D644: A model that is left alone never gains energy, over any time

At one moment this follows from the efforts cancelling at every coordinate (`power_balance`, `second_law`). Over time it is proved for the real numbers in `mathlib/RealEnergy.lean`: between two events, what the model keeps at the end less what it kept at the start is what came in less what was lost (`energy_over_time`). Through any number of stretches, landings and breaks it never keeps more than it did (`left_alone_never_gains`).

- Speeds may not jump within a stretch. Second rates and efforts may, at as many moments as can be counted, as when a thing sticks and slips.
- At a landing, what rubs has to work against the mean of the speeds before and after (`jump_loses`). A rule against the speed after alone is known to make energy when the slip turns round.
- This is about the model and not about a solver, which steps through time and has errors of its own.

## D645: A solver is given a thing whole, or not at all

MuJoCo's joint has a spring that can stay bent, and its motor has a greatest force and a speed. Nothing in it has all three. The writer used to put such a drive into the spring, and the other two numbers were gone without a word. Now `Drive::form` gives one of two forms, each with every number that it can carry, or says what it cannot carry (`core/src/world/drive.rs`). Then nothing is written, physics does not come on, and one sentence names the joint and the numbers. Kani shows for every number that what is written is the whole drive, and that a refusal names all that would be lost and nothing else.

A warning would not do. A model that moves otherwise than its file says looks right, and nobody reads the warning.

`core/examples/world/stubborn.usda` has two such joints. It is a check and not an example in the app, because there is nothing to see in a model that does not move. It becomes one when a solver can take it.

## D646: The most of a pull is taken before its gain

`mjc:forceRange` limits what the slider asks for or what a muscle makes, and the gear multiplies it afterwards. That is what MuJoCo does and so what a file with these names means. Our comment and our proofs had it the other way round (`pull_means`, `muscle_means`).

## D647: Settled is decided for each coordinate

"Where does it settle" once asked that nothing speeds up. That is not enough: a thing that falls through syrup at a steady speed would be settled. Asking that nothing moves is too much, because a steady current and a steady flow go on. So each coordinate says what it counts (`Counts`): how something is now, or what has passed. The first may not change in a settled moment and the second may. No element may take up energy that it keeps or give any back. Then what comes in is all lost (`settled_pays`).

A question holds everything that is not the model: where it starts, for how long, which numbers are free and between what, and what is to be told (`Question.lean`).

## D648: One number for several components asks that they count the same

A mass, a most and a bound stand for all components of their law, and the size of an effort is a sum of squares. With a push and a twist in one law, what is within the most would depend on whether the file is in metres or in millimetres (`mixed_means_nothing`). So such a part is refused where it is read (`Part.Fits`), and a tie has one part for its force and one for its torque.

## D649: The program has the core of the proofs as types of its own

`core/src/laws` has the parts, measures, signals, laws and questions of `specs/physics`, case for case and field for field, and `specs/physics/tie.ts` fails when they differ. It names no thing and no solver. Two of its files decide and are proved with Kani: `rules.rs`, where an answer that a law admits does the work that the law keeps and loses, less what it brings in (`laws_proofs.rs`), and `check.rs`, which refuses a part that cannot be read and never makes it fit.

The proofs with Kani use whole numbers, because those neither round nor overflow at this size, and at most two components. For real numbers and any count, the theorems in Lean speak.

## D650: A law is stored as numbers

A theorem may speak of any function, and a file cannot hold one. So a law that responds has a curve of its value and a curve of its rate for each component, and the curve is of one of four kinds: pieces of polynomials, an exponential, one that levels off, and a wave. A law in which one component answers to another is a sum of springs on mixes of measures (`table_is_mixes`), so nothing is lost. Whether a curve can be made into a law is read from its numbers (`rises`), which may refuse a curve that does rise and never takes one that falls.

## D651: A factor says what it counts

A measure may only add what counts the same, or it would mean something else in millimetres than in metres. Our first rule for that looked at the primitives alone, and so refused a rack and a pinion: a slide less so many times a turn. But the factor is so many metres to a radian. So a factor has a dimension of its own (`Term` in `Fits.lean`), and `measure_scales` holds for a sum with such factors.

## D652: MuJoCo gets its words from the parts, and they are held against them

`world/parts.rs` says the joints, drives, ties, tendons and pulls of a model as parts, each word as `Everyday.lean` has it. The writer for MuJoCo sees only the parts. `world/mjcf/words.rs` finds in them what MuJoCo has a word for, and refuses the rest by name. So a hinge that closes a loop and one that carries a body are the same five locks, and only the writer knows that MuJoCo has two words for them.

Such a search is easy to get wrong. So it is not trusted: what it finds is said as parts again, and every part of the model has to be among them, as often and with the same numbers (`laws/same.rs`). The rule that matches the two lists is proved with Kani. A mistake refuses a model. It can't lose a part of one.

The search does not care for the order of the parts, nor how their frames and points are numbered. The ties keep their order, because a trial looks up by it which one broke.

One thing still goes past the parts: the nine numbers of a muscle.

## D653: A body is points that carry, and a soft part is laws on its cells

A rigid body becomes six points that carry its mass in all three directions. They have its mass, its centre and its resistance to turning (`points_carry` in `Meaning.lean`), and gravity gives each of them its weight. So nothing in the core knows of an inertia. The writer adds the points up again and gives MuJoCo the axes and the three numbers that it wants. The two lists are compared by that sum, not point by point, since many sets of six points are the same body.

A soft part is one region of cells with one law said once for each cell, not a list of thousands of parts. What a shape is made of, how it grips and which pairs do not touch belongs to its skin. What only the solver needs stays with the solver: the time step, the convex pieces of a mesh, and how fine a soft part is cut.

## D654: What a file moves goes on its way, whatever pushes on it

A body with `physics:kinematicEnabled` and keyframes was read as one that stands still. Now each of its six ways is set by a course over time (`moved_means` in `Meaning.lean`): where it is, how fast it goes and how that changes. `tau:body:repeats` lets it begin again after its last keyframe.

Between two keyframes USD goes straight on, so the speed jumps at each of them, and nothing that lies on the body could follow. We round each corner over 1/24 s at most, at one steady acceleration (`a_corner_joins_two_lines`, Kani). A curve through all keyframes would be smoother, but it swings past a place where the file keeps still, and a press would then not rest.

MuJoCo has no word for this. In its own way to move a body, what lies on it does not feel the speed. So the body is written a million times heavier than all else, and the solver is given its place, its speed and the push that takes it to its next place, at every step. A file that is shared for MuJoCo cannot hold a course, so such a body stands still there.

## D655: A joint of no kind is several joints, one after the other

USD's plain `PhysicsJoint` has a limit and a drive for each of its six ways. It was passed over with a warning. Now each way that it does not hold becomes a joint that slides or turns: first the three that slide, then the turns about X, about the new Y and about the new Z. Each has its own limits and drive, and the frames between them carry nothing (`chain_means` in `Meaning.lean`). So the core got no new word for it, and MuJoCo gets what it does best, several joints on one body.

Where all six ways are held it is a weld, with one free it is an ordinary hinge or slide, and with three free turns that nothing limits or drives it is a ball. Turns one after the other have a place where the first and the last are the same, at 90° of the second. A ball has none.

A joint with several free ways cannot close a loop and cannot break, and both are told. It has no slider in the app yet.

## D656: Where the pieces of a part overlap, there is material once

A part whose file joins several shapes comes as several meshes. The sheet of parts has always united them before it weighs, and physics added them up, so a rod with two round ends weighed a third too much. Now physics unites them too. Pieces with more than 400,000 triangles together stay as they are, and that is told.

## D657: What closes a loop is as firm as a stop

MuJoCo gives a tie some play, and more of it the lighter the bodies are. With its own values a push of 50 N shifted a linkage of 10 g bars by a millimetre, and a welded one gave way by 16° at the crank. A tie now has the firmness that the stops of our joints have, and the same push shifts it by a few thousandths of a millimetre.

## D658: Every measured run pays for its energy

What a hand, a motor or a led body brings in is what the model then holds in speeds, heights and springs, what was lost on the way, and what bent something for good. The theorem is `power_balance`. The solver now keeps this account when it is asked to (`Simulation::open_account`), and each run of an example is held against it. What nobody can explain may be a hundredth of the most that went one way, and what lifts everything by a hundredth of a millimetre. Nothing may give out more than it was given.

The app does not ask, so a trial costs what it did.

- The work of a force is the force times the mean of the speeds before and after a step. The change of the speeds is then paid for exactly, whatever the solver did, so what is left over is what the solver's steps lose or gain on heights, springs and turning.
- Damping, contacts, friction, stops and ties are one sum. MuJoCo works out how hard a stop holds as if nothing were damped, and its damping takes back what was too much. Each alone would seem to give out energy.
- A sheet or a solid that bends has no account yet. MuJoCo does not say what is held in one. Wires do, and so do springs that yield.

## D659: What a solver takes is data, and a model is handed over whole

Each solver has rows that say which laws it has a word for, on what, and where their numbers may come from. `hand` gives it all of a model or nothing, and names what it does not take. The rows of MuJoCo are in `core/src/world/mjcf/takes.rs`, and [a page](../physics-solvers.md) is made from them. The studies and the circuits get theirs when they are written as parts.

A row says that there is a word, not that every use of it fits: MuJoCo has no friction for a joint without its motion, for instance. So the writer still says what it found as parts again and holds that against the model (D652).

## D660: A muscle is its curves

A muscle was nine numbers of MuJoCo that went past the parts. Now it is what `muscle_means` says: a share by length, a share by speed, a pull at rest, and a number for how awake it is, which follows what it is told. The curves come from the file's numbers once, when it is read. The writer finds the numbers of MuJoCo's family again from the curves, and a muscle with other curves is refused by name. In the elbow each muscle pulls as its curves say to within 0.01% of its greatest force.

- A muscle has to say how short and how long what it pulls on gets, and how hard it can pull. MuJoCo would try to find both out, by a rule that nobody who reads the file can see. Without them it is left out, and that is told.
- A muscle that also has a greatest force of its pull (`mjc:forceRange`) is refused: MuJoCo holds its rest within that as well.
- A stored curve now goes up to the fifth power, and there is one that divides, because a muscle falls asleep more slowly the less awake it is.

## D662: What a file says and a world does not follow has one type

The reader used to write a sentence wherever it left something out. Now each of them is a `Told`: what it is about, how many more it is true of, and one `Unread`, which says why. All sentences are in `core/src/world/told.rs`, so a new reason has to be named there, and whoever wants to act on one no longer has to read English. The sentences themselves are as they were.

## D663: What a finger can move is read from the model

Whether a finger can move a part used to be worked out beside the parts, from joints and bodies, and with physics on only the force of the pull told an end. Now `core/src/laws/hand.rs` reads both from the parts that MuJoCo is given. A frame stands still when it is joined to one that does in all six ways, by a lock or a motion that is set, and that cannot let go (`joined_is_still`). The other way does not hold: what only several joints together keep from moving is taken for loose, and a finger pulls at it for nothing.

- With physics on, a joint that comes to its end in a hand is felt there, also when the pull is far below its most. A joint that was at its end when it was taken is felt only after it has left it.
- An end has a width, so that what trembles there is felt once (`an_end_is_felt_once`). What reaches its end and the most of the pull together is felt once as well.
- What adds up on a soft part while a finger holds it is the place where the finger wants it, not the law of the hold. That is `hold`, for every kind of part.
- A tendon has no point to hold. A finger sets its pull.
