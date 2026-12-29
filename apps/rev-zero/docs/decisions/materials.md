# Decisions: materials

## D320: One table says what things are made of, and says where each value comes from

Rev0 had two lists of materials, and both held only looks. Weight, physics and strength need to know what a thing is made of, and three lists would soon differ. So `core/src/materials/` holds one table: density, stiffness, strength, friction and look, in SI units. The two lists will be made from it.

- **A row is something one can buy**, in a stated condition: "aluminium-6061-t6" and not "aluminium", because a softer temper of the same metal bends at a fifth of the load.
- **Every row names its source**: a maker's data sheet, a trade association or a handbook. A value that the source does not have is `None`. Whoever needs it says that it is not known, and does not put a usual figure in its place.
- **Three values may be ours.** A solver needs friction, bounce and damping, and hardly any data sheet has them. They depend on the surface, the speed and the size as much as on the material. `estimated` names those we chose, so that a result can say what it rests on.
- **An `id` never changes** once it has shipped, because projects will name it. A better value may replace a worse one.
- **Printed plastics have the values of printed pieces**, not of the raw plastic, for a load along the layers.

The compiler checks the table and not a test: `is_sound` runs over every row while the core is built. It catches a density in g/cm³, a strength in the wrong unit, a material that breaks before it yields, a missing source and two rows with one name. A table that breaks one of these rules does not build. It cannot tell whether a number was copied correctly, so the source stands beside it.
