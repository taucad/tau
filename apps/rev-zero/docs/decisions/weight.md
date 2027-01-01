# Weight

What every part weighs, and how the app speaks of it. Materials are in [materials.md](materials.md).

## D337: A weight is worked out on request, from the solid and the material it states

`core/src/weigh.rs` takes the volume of each part and multiplies it by the density of what the part is made of. It never runs in a build, because dragging a slider must not wait for it. The app asks when the list of parts is open and nothing moves, and the assistant when it measures.

- **Overlapping pieces count once.** A part drawn as several pieces is united first, but only if their boxes share some space. Adding the pieces up would weigh a peg twice where it goes into its plate.
- **A surface that does not close has no weight**, and neither has a model with a part that failed to build. A number would be wrong without looking wrong.
- **What a part is made of is found in one place** (`core/src/usd/stuff.rs`), for the app and for an exported file, so both say the same. The material bound for physics goes first, then the ordinary one, by USD's own rules. A finish that says nothing about the material is looked through: painted steel is steel. A density written in the project wins over the table's, and is read in the units of length and mass of its file.
- **Weights are added as whole micrograms.** The sum is then exact, and the same in any order.

Not taken: the integrals that the list of copies keeps for each shape (`bulk.rs`). They are there already, but they count an overlap twice and do not know whether a surface closes.

## D338: A sum says what it leaves out and what it assumes

A total that quietly skips a part is worse than none. So a weight is given (D735), stated, assumed or unknown, and the sum remembers each kind. If a part is missing, the whole weighs "at least" so much, and the line below says how many parts are not counted and why. If a material was assumed, it weighs "about" so much. Kani proves for any number of parts that neither is ever left out (`core/proofs/src/weight.rs`), and that the number on the screen is within half a step of the weight, never 0 for something that has one.

Up to 100 g a weight has one decimal, up to a kilogram none, and above it is in kilograms with two. Grams and kilograms everywhere, as sizes are in millimetres everywhere.

A part that names no material is taken to be of the usual one of its project's design goal (D357), and its line says "assumed". A realistic design could be anything, so there it is not counted. There are no prices.

## D358: The design goal decides how much material a part takes

A print is mostly air, and a milled part leaves most of its block on the floor. So a weight has two sides, what the finished part weighs and what has to be there to make it. The estimates are those of D293.

- **3D printing:** the part weighs what its walls and its filling weigh, 1.2 mm and 15% unless somebody says otherwise. The filling is assumed, so the weight is "about" so much.
- **Resin printing** takes a fifth more, for supports, and **CNC machining** the block around the part, 3 mm larger on each side. The block lies along the part's own axes, so a copy that stands askew takes no larger one. The finished part weighs what it did.
- **Sheet metal** takes the rectangle around the part laid flat. The core measures that when somebody asks, by running the model once more. A part that cannot be laid flat takes what is in it. Where a whole model is placed as one part, its sheets are added up, but not the screws in it.

Only parts that are made in the project's way count so, and since D614 those that have a way of their own count by that. In a project for printing, a steel pin or an aluminium lid is as heavy as it is, and a part whose name says screw, nut, bearing or the like is bought in every project. A material that only the project knows is taken to be what the project is made of.

Checked by hand with cubes of 20 mm: PLA weighs 9.92 g full and 4.52 g printed, resin takes 10.94 g for 9.12 g, and aluminium 47.5 g for 21.6 g, turned or not. The two sheets of the control box, in aluminium, take 276.0 g. Kani proves that a part is never heavier than its shape full of material, nor than what was taken for it.
