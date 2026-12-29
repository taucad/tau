# Decisions: shapes for physics

A solver does not work with the surface of a part. It takes every mesh for its hull, so a cup would be full, and what bends needs a grid. `core/src/solids/` makes both from the surface. `cargo run --release --example solids` makes a mug, a phone case, a cloth, a can, a cable and others, measures them, and fails when one is not as it has to be.

## D331: A part collides as convex pieces, and the distance they keep to it is certain

`Solids::hulls` gets a distance and a number of pieces. The pieces leave nothing of the part out, and no point of them is further from it than the distance that comes back with them. That distance is not measured at points but shown for every place: the box around a piece is halved until each part of it is settled, because the distance to a surface never changes by more than the way one goes. The rule for one look is proved (`one_look_answers_for_the_whole_ball` in `core/proofs`).

What keeps a pen out of a mug is what fills the mug, so the distance is what a caller chooses: less than the play between two parts that go into each other. Coarser is quicker to make and to solve.

When it takes more pieces than are allowed, the caller gets as many as were asked for, and the distance they really keep. Fine lattices and fluted thin walls are like that: they are no shape for 64 convex pieces.

Not a distance field: MuJoCo can collide those too, but it keeps them as a grid as fine as the thinnest wall, and it finds the contact by a search that can miss one. Not CoACD or V-HACD: they are large C++ libraries, and they measure how hollow a piece is at samples, so neither can say that nothing is further off.

## D332: What is soft gets the grid its form needs: a solid, a sheet or a wire

Too coarse a grid is too stiff, and tetrahedra across a thin wall are the worst case, so the form decides:

- **A solid** (`Solids::solid`): tetrahedra from a regular lattice, moved to the surface and cut there. The lattice gets finer until the volume is within 3% of the part's. Two proofs say that the cut pieces fill what is inside and that neighbours share whole faces.
- **A sheet** (`Solids::sheet`): the surface half-way between the two sides, with the thickness. Its triangles come from a regular grid with all diagonals the same way. In MuJoCo a plate with such a grid bends as the formula says, to within some per cent, and with an uneven one about 40% too little. Where a surface is too round for a regular grid, the triangles are evenly sized instead, and `regularity` says how much of it is regular. A ledge at the rim, such as the clips of a phone case, is not on the surface half-way, so it gets a row of triangles of its own.
- **A wire** (`Solids::wire`): points along the middle, and the radius.

A part that is no sheet or no wire is refused with a reason. Nothing is guessed: whoever describes the scene says what form a part has.

## How long it takes

Measured on 2026-12-29 on a Linux server with four cores, with 64 hulls allowed for each part and a distance of a hundredth of the part, at most 1 mm. A phone has not been measured. The kernel's own time is not in it. Shapes are made once and then kept.

| App example                | Different parts | All together | What keeps more than was asked          |
| -------------------------- | --------------- | ------------ | --------------------------------------- |
| Two-sided board, LED board | all             | 0.2, 0.4 s   | nothing                                 |
| Keepsake box               | 6               | 0.7 s        | nothing                                 |
| Dollhouse                  | 25              | 0.8 s        | nothing                                 |
| Chess set                  | 53              | 1.3 s        | nothing                                 |
| Robot arm                  | 11              | 2.4 s        | nothing                                 |
| Lattice tube, wave shade   | 1               | 4.6, 4.8 s   | 4.8 and 6.3 mm where 1 mm was asked     |
| Fluted vase                | 1               | 5.0 s        | 12.5 mm where 1 mm was asked            |
| Gears and screws           | 4               | 6.6 s        | nothing                                 |
| Gyroid ball                | 1               | 9.4 s        | 5.9 mm where 0.6 mm was asked           |
| Quadcopter                 | 40              | 17.8 s       | one fairing: 0.9 mm where 0.5 was asked |

A sheet or a wire of a hand's size takes 0.05 to 4 s, and a soft solid less than half a second.
