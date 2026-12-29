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

A total that quietly skips a part is worse than none. So a weight is stated, assumed or unknown, and the sum remembers each kind. If a part is missing, the whole weighs "at least" so much, and the line below says how many parts are not counted and why. If a material was assumed, it weighs "about" so much. Kani proves for any number of parts that neither is ever left out (`core/proofs/src/weight.rs`), and that the number on the screen is within half a step of the weight, never 0 for something that has one.

Up to 100 g a weight has one decimal, up to a kilogram none, and above it is in kilograms with two. Grams and kilograms everywhere, as sizes are in millimetres everywhere.

Rev0 assumes no material yet, so a part that names none is not counted. The usual material of each design goal comes with the goals themselves, and with them what is used to make a part, which is more than what ends up in it. There are no prices.
