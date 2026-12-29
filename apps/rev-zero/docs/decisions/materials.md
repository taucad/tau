# Decisions: materials

## D320: One table says what things are made of, and says where each value comes from

Rev0 had two lists of materials, and both held only looks. Weight, physics and strength need to know what a thing is made of, and three lists would soon differ. So `core/src/materials/` holds one table: density, stiffness, strength, friction and look, in SI units. The two lists will be made from it.

- **A row is something one can buy**, in a stated condition: "aluminium-6061-t6" and not "aluminium", because a softer temper of the same metal bends at a fifth of the load.
- **Every row names its source**: a maker's data sheet, a trade association or a handbook. A value that the source does not have is `None`. Whoever needs it says that it is not known, and does not put a usual figure in its place.
- **Three values may be ours.** A solver needs friction, bounce and damping, and hardly any data sheet has them. They depend on the surface, the speed and the size as much as on the material. `estimated` names those we chose, so that a result can say what it rests on.
- **An `id` never changes** once it has shipped, because projects will name it. A better value may replace a worse one.
- **Printed plastics have the values of printed pieces**, not of the raw plastic, for a load along the layers.

The compiler checks the table and not a test: `is_sound` runs over every row while the core is built. It catches a density in g/cm³, a strength in the wrong unit, a material that breaks before it yields, a missing source and two rows with one name. A table that breaks one of these rules does not build. It cannot tell whether a number was copied correctly, so the source stands beside it.

## D321: The library for assemblies is written from the table

`surfaces/materials.usda` was a file with ten looks, kept by hand. The core now writes it from the table while the app runs, one USD material for each row, and a project reads it at the same path as before.

- **A material says which row it is**, as `tau:material:id`, and gives no density. USD wants a density in the units of the file that uses it, and one library cannot know them: 2700 is right in metres and a billion times too much in millimetres. The core looks up the row and converts.
- **A density written in the project wins** over the row, because its author may know better.
- **The old names still work.** `Aluminium` and `BlackOxide` point at a row, so that no saved project loses its look.
- **A part can look like one thing and be another.** `material:binding:physics` says what a painted case is made of and leaves its colour alone.

Each part of the assembly examples now names its material. An exported assembly with a rigid body gets its weight from the table.

## D322: What the table promises is proved

`core/proofs/src/materials_proofs.rs` includes the shipped table and shows with Kani that a name leads to the one row that has it, or to none, for any name at all. It shows too that no row has a weight or a stiffness of 0 or less, that none grows when it is squeezed or breaks before it gives way, and that each old name in the library for assemblies still stands for a row. The checks of D320 run on every build and stop a bad row at once. The proofs cover the lookup as well, which those checks cannot.

## D323: Heat, electricity, fatigue and fluids stand in the same place

A simulation of heat, flow or wear asks what a part is made of, as weight does, so its values belong to the same row and not to a table of its own.

- **What a row leaves out is unknown.** Each row ends in `..UNKNOWN`. Whoever needs a value that is `None` says so and stops, and does not take that of a similar material.
- **`more_source` says where these values come from and how warm it was.** The compiler refuses a row that has such a value and no source for it. Values do not change with the temperature yet.
- **Wood and prints have a second value** across the grain or the layers, in `across`. Heat is the other way round: `conductivity` is the value across, because that is how it is measured, and `conductivity_along` is there where it is known.
- **Iron and steel have a `saturation`**, the most they add to a magnetic field, because a plate behind a magnet stops helping there. Their `permeability` is the highest they reach, and it is far less certain.
- **Fatigue is a list of points**, each a load and a number of cycles. A strength without its number of cycles is left out.
- **Fluids have a table of their own**, `fluids()`, one row for each temperature. Every value of a fluid is known, because a flow cannot be worked out without them.
