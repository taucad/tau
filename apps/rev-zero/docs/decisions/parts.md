# Decisions: the parts list

## D211: The parts list has each part once with its number, and it comes from the finished build

An assembly with eight bolts showed eight rows, and one with two hundred would have shown two hundred. The list is now a bill of materials: "Bolt", "× 8". The core works it out (`core/src/listing.rs`) from the placed shapes of a build, so it holds for every kernel and every way to put parts together: references and payloads in OpenUSD, instances, copies by hand, meshes inside the file, and scripts that return several parts. A new kernel gets it for nothing.

Two parts are the same one in either of two ways:

1. **By definition.** The same shapes, by their `ShapeKey`, in the same arrangement, moved and turned. Nothing is measured.
2. **By measure.** A script may bake a part's place into its shape, and two files may describe one bolt. Every shape therefore carries its _bulk_ (`core/src/bulk.rs`): its area and volume and how both are spread, up to the third moment. These do not depend on how a surface is cut into triangles, and they can be moved and added without the mesh. Two parts are compared each in its own principal axes.

Both also have to look the same. A brass screw does not stand in for a black one. Another size is another part, and so is a mirror image, unless nobody could tell it from the part itself, as with a bolt. In doubt two parts stay apart: a row too many is a nuisance, and a wrong number is an order for the wrong parts.

This is a grouping for people. Meshes, stored builds and history go on using `ShapeKey`, which is exact.

What sits several times _inside_ one file of an assembly is one part, and so are steps of a single OpenSCAD model, whose panel is its tree of steps.

## D212: Copies are called what their names share

"Bolt 1" to "Bolt 4" are a bolt, and "Finger" and "Other finger" are a finger. When nothing is shared the first name speaks for all, and opening the row shows every name.

## D213: A tap on a row selects every copy, and a tap in the model selects one

The row stands for all of them, and the finger on the model for the one it touches. That opens the row, so that the list shows which one it is. Only one copy turns in the list, so eight bolts cost as much to draw as one.
