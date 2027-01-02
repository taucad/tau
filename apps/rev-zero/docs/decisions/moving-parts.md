# Decisions: parts with moving pieces

How a hinge, a motor or a castor brings its own motion along, and how it is fastened so that each of its pieces stays where it belongs. The owner found a chicken coop whose lid opened and took its hinges with it: the hinge was one stiff piece, and the assistant had put it into the lid.

The code is `core/src/usd/fasten.rs` (what is fast to what, and where a part lands), `core/src/usd/joints.rs` (what the file says of joints), `core/src/mechanism.rs` (the motion) and `core/src/warehouse/moves.rs` (what a datasheet has to say). These take the place of D757.

## D1400: The pieces, the joint and the fixed points belong to the part, and the fastening to the assembly

All of it is plain OpenUSD. In the datasheet each piece is a prim with `PhysicsRigidBodyAPI`, and the joint between two pieces is a `PhysicsRevoluteJoint`, `PhysicsPrismaticJoint` or `PhysicsSphericalJoint`, whose 0 is the part as it is drawn. A place where something meets the part is a frame (`tau:mate:kind`) below the piece that it is on, such as `Leaf/Seat` or `Rotor/Shaft`.

An assembly says only what is fast to what, with `PhysicsFixedJoint`: `body0` is the post, or a frame on it, and `body1` the leaf or its seat. OpenUSD reads a joint that names a frame as one on the body that carries it, and a reference takes the joints of the part along, so other programs see the same mechanism.

A format of our own for this was considered. It would have had to be turned into USD's joints for every export and every trial, and a part could not have been opened anywhere else. A rule in the assembly, such as "this lid turns on that hinge", would have put the motion of the hinge into every project that uses one.

## D1401: The model of a part makes each piece on request

Each piece has the part's own model as its payload and says which one it is with `tau:part:params:piece`. Without that the model makes the whole part. So there is one model, and a library gets a part only if the pieces together are the whole: as many solids, and the same volume to 0.2 %. A seat has to lie on material and a hole has to be free.

What a datasheet with joints has to keep is checked under every choice: each piece is a body with a shape or a mass, no joint is from a piece to itself, and the joints hang together whatever is seated (`part_pieces.rs`, proved). A slide has both ends, 0 is within them, and nothing in the datasheet moves a joint from there.

## D1402: A part that is fastened has no place of its own to give

The first fastening puts it there: its frame comes to lie in the frame of the other thing, both the same way round. Z of a frame points out of the face that it is on. So nobody has to work out where the middle of a hinge is, and what is fastened cannot be written in one place and stand in another.

Where a second fastening names a frame too, the part is folded to fit: the joint between its pieces is set so that the second seat faces as the other frame does. A hinge that is flat in its datasheet stands at 90° round the corner of a box. Its position still counts from flat, because that is what its ends count from. Along the second face the seat may lie anywhere. Off the face, askew, or past the end of the joint it is told, with how far.

A part whose place is written keeps it, and is told if the frames do not meet there.

## D1403: A part that is fastened nowhere moves as one

A motor that somebody only sets down has no slider and is one body in a trial, as it was before it had pieces. That holds for a part with frames on its pieces of which none stands still by itself. An assembly of one's own, such as a gate with its post that stands twice in a yard, says what stands still and keeps its joints.

Where two or more pieces have a seat the part joins two things. If one of them is held by nothing, that is told with the name of the piece. This is what would have found the coop.

## D1404: What is fast stays together, and the rest is worked out

`Mechanism` hangs every body on the ground or on another one. Fixed joints come first, so they are never given up. Every other joint either leads to a body or closes a circle. For a circle the positions of its joints are worked out from the one that is set, in small steps from how the parts are drawn, and a place counts only if every joint of the circle holds within 0.2 mm, the play of a pin in its hole. An angle counts as what it moves at the far side of the circle. Otherwise the model stops at the last place where it did, and says which joint is at its end or that the parts do not reach any further.

Two hinges of one door are such a circle. If their pins are in one line it has one slider. If they are not, the door cannot move, and the app says which two lines are how far apart.

A joint that a motor or a servo brings is the one that is set. After that come the assembly's own joints, and then those of other parts. So a door gets its slider from its hinge, unless somebody wrote a joint beside the hinges that stops it earlier.

What stands still is a body with `physics:kinematicEnabled`. Where the file leaves it open, it is one that no joint moves, and of several rather one that is not said to move.

`tau:joint:follows` beside `tau:joint:byLoop` was needed for circles. The circle is worked out now, and the ratio only says which way one opens that is drawn flat.

## D1405: A project may say where a joint of a part stands

That is the one word more in the list of D716: `tau:joint:position` on a prim inside the part. Nothing else about the joint may be said, and it changes nothing that is bought. It is proved for the code in `part_seal.rs`, and `Compose.lean` has it in its list. A thing of the scene that is a hinge has the same slider.

`PhysicsRigidBodyAPI` on such a part counts for the whole while it is fastened nowhere. Once it is fastened its pieces are the bodies.

## What checks it

- `core/examples/mechanisms.rs`: 30 mechanisms in 222 places, against what geometry says of them.
- `core/examples/moving.rs`: 15 assemblies in `core/examples/moving`, each joint moved all the way. Each file says what has to stay where.
- `core/examples/world/hung.usda`: a bar on a hinge with two pieces, let go in MuJoCo, against the formula of a pendulum.
- `core/proofs`: `part_pieces`, `part_seal`, and the tree of a mechanism in `linkage`.

## What is not done

- The pieces of a potentiometer. Its shaft turns with its body.
- A gear does not drive the next one because they touch. That is said with `tau:joint:follows`.
- The chicken coop of somebody who made it before this has hinges of one piece. They stay as they are until the parts are updated and fastened.
