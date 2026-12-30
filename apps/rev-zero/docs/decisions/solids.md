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
  A solid that takes dents asks for another cut (`Cut::Crossed`): 24 tetrahedra in each box, around a point in its middle and one in the middle of each side. Six along one diagonal can hardly change shape without changing volume, so clay made of them is too stiff. Boxes are 1.7 times as wide, so there are as many points as before. That the 24 fill the box, fit those of the next box and share its points is proved (`crossed_pieces_fill_a_box`, `crossed_boxes_fit`, `places_have_numbers_of_their_own`), and none may be turned over when points move to the surface.
- **A sheet** (`Solids::sheet`): the surface half-way between the two sides, with the thickness. Its triangles come from a regular grid with all diagonals the same way. That the grid is laid so is proved (`every_diagonal_goes_the_same_way`, `no_square_is_there_twice`); afterwards a few at the outline are turned, so that none is a needle. In MuJoCo a plate with such a grid bends as the formula says, to within some per cent, and with an uneven one about 40% too little. Where a surface is too round for a regular grid, the triangles are evenly sized instead, and `regularity` says how much of it is regular. A ledge at the rim, such as the clips of a phone case, is not on the surface half-way, so it gets a row of triangles of its own.
- **A wire** (`Solids::wire`): points along the middle, and the radius.

A part that is no sheet or no wire is refused with a reason. Nothing is guessed: whoever describes the scene says what form a part has.

## How long it takes

Measured on 2026-12-29 on a Linux server with four cores, with 64 hulls allowed for each part and a distance of a hundredth of the part, at most 1 mm. A phone has not been measured. The kernel's own time is not in it. Shapes are made once and then kept. "Off" is what the worst part keeps, where that is more than was asked for it.

| App example      | Different parts | All together | Off                                   |
| ---------------- | --------------- | ------------ | ------------------------------------- |
| Bearing block    | 1               | 1.0 s        |                                       |
| Bench vise       | 13              | 31.2 s       | frame 3.1 mm, nut 1.9, spindle 1.7    |
| Bottle           | 1               | 2.2 s        |                                       |
| Chess set        | 53              | 1.2 s        |                                       |
| Copper lamp      | 7               | 53.7 s       | shade 7.5 mm, globe 2.9               |
| Desk lamp        | 7               | 13.3 s       | shade 4.4 mm                          |
| Dollhouse        | 25              | 0.7 s        |                                       |
| Duct             | 1               | 17.7 s       | 2.0 mm                                |
| Fluted vase      | 1               | 9.7 s        | 8.1 mm                                |
| Gearbox          | 3               | 3.3 s        |                                       |
| Gears and screws | 4               | 5.5 s        |                                       |
| Grab handle      | 1               | 1.6 s        |                                       |
| Gyroid ball      | 1               | 39.3 s       | 3.0 mm                                |
| Heat exchanger   | 5               | 46.3 s       | core 3.3 mm, housing 1.6              |
| Helical gear     | 1               | 9.5 s        | 1.2 mm                                |
| Keepsake box     | 6               | 0.5 s        |                                       |
| Lantern          | 15              | 7.3 s        | sleeve 4.0 mm                         |
| Lattice tube     | 1               | 6.4 s        | 4.9 mm                                |
| LED board        | 10              | 0.3 s        |                                       |
| Light bracket    | 3               | 18.2 s       | infill 2.6 mm                         |
| Quadcopter       | 40              | 13.4 s       | one fairing 0.6 mm                    |
| Robot arm        | 11              | 1.9 s        |                                       |
| Sensor case      | 16              | 1.7 s        | lid 0.7 mm                            |
| Storage box      | 1               | 1.4 s        |                                       |
| Twisted vase     | 1               | 8.5 s        | 5.1 mm                                |
| Two-sided board  | 12              | 0.2 s        |                                       |
| V8 engine        | 29              | 33.9 s       | block 21.4 mm, heads 6.3, pistons 1.6 |
| Wave shade       | 1               | 7.4 s        | 4.4 mm                                |

An engine block is a shape for more than 64 pieces: whoever needs its bores open asks for more, or says that they matter less.

A sheet or a wire of a hand's size takes 0.05 to 4 s, and a soft solid less than half a second.
