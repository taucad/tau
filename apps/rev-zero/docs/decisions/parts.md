# Decisions: the parts list

## D211: The parts list has each part once with its number, and it comes from the finished build

An assembly with eight bolts showed eight rows, and one with two hundred would have shown two hundred. The list is now a bill of materials: "Bolt", "× 8". The core works it out (`core/src/listing.rs`) from the placed shapes of a build, so it holds for every kernel and every way to put parts together: references and payloads in OpenUSD, instances, copies by hand, meshes inside the file, and scripts that return several parts. A new kernel gets it for nothing.

Two parts are the same one in either of two ways:

1. **By definition.** The same shapes, by their `ShapeKey`, in the same arrangement, moved and turned. Nothing is measured.
2. **By measure.** A script may bake a part's place into its shape, and two files may describe one bolt. Every shape therefore carries its _bulk_ (`core/src/bulk.rs`): its area and volume and how both are spread, up to the third moment. These do not depend on how a surface is cut into triangles, and they can be moved and added without the mesh. Two parts are compared each in its own principal axes.

Both also have to look the same. A brass screw does not stand in for a black one. Another size is another part, and so is a mirror image, unless nobody could tell it from the part itself, as with a bolt. In doubt two parts stay apart: a row too many is a nuisance, and a wrong number is an order for the wrong parts.

This is a grouping for people. Meshes, stored builds and history go on using `ShapeKey`, which is exact.

What sits several times _inside_ one file of an assembly is one part.

## D212: Copies are called what their names share

"Bolt 1" to "Bolt 4" are a bolt, and "Finger" and "Other finger" are a finger. When nothing is shared the first name speaks for all, and opening the row shows every name.

## D213: A tap on a row stands for every copy, and a tap in the model selects one

The row stands for all of them, and the finger on the model for the one it touches. That opens the row, so that the list shows which one it is. Only one copy turns in the list, so eight bolts cost as much to draw as one.

## D221: In a single OpenSCAD model, a module that draws something is a part

The language has no word for a part, but whoever writes a model gives each its own module. A module that draws something itself is a part, with all it holds, and one that only puts others in their places is an assembly of them (`core/src/modules.rs`). So a pawn with its base is one part, and an army of pawns is sixteen. The model as a whole is never a part of itself: if all of it comes from one module, that one is looked into.

A shape of a library is called after the module around it, so a `peg` made of a `cyl` is a peg. What is drawn outside every module has no name and is not in the list, and neither is what OpenSCAD's `%` shows. Those are among the steps, which stay below the parts.

A module from another file is one part, whatever it holds. The evaluator says where a call is only in the file the model starts in.

## D222: A kernel says what a part is a copy of, and its triangles are made once

`Part` keeps the shape (`recipe`) apart from where it is (`transform`), and shapes with one `ShapeKey` are built, stored, sent to the GPU and listed as one. That only helps if a kernel takes the place off the shape, so every kernel does what it can before any triangle is made:

- OpenSCAD: moves, turns, scales and mirrors around a part come off it.
- OpenUSD: a referenced model is planned once for the same values, and a mesh is known by its points.
- Circuit boards are made of OpenSCAD's operations.
- Replicad: in OpenCascade a moved shape is another place for the same topology. `cpp/kernel.cpp` follows the steps behind a part back to where its topology was made, through mirrors too. A compound that a script put together is taken apart if one of its shapes is in the model again. Turning the crank of the V8 engine then makes no triangles at all.

A shape that is modelled again in another place has no such link, and its triangles are made again. It is still counted with its like, by measure (D211).

## D223: A tap on a row shows its parts alone

The rest of the model goes, what was tapped fills the view, and a button leads back (D233). For "Bolt × 8" that is all eight where they stand, and for one of its copies that one. A second tap on the row leads back too. A tap in the model still only selects, since a finger lands there by chance.

It is a scene like any other (`App/Model/Excerpt.swift`): the instances that belong to it with the meshes they already have, and a glide from the scene before. So nothing is built, a slider moves the part while it stands alone, and the room shows the same. If a change leaves none of the parts, the whole model is back. If there are more or fewer copies than before, a row that was shown whole still is.

The list stays open, so that one part after another can be looked at. What is saved, exported, measured and shown to the assistant is always the whole model. The assistant is told what is alone, and `show` takes a part for the same thing.

## D233: The way out of a panel is at its top left, and the way back from a part at its top right

The cross stood at the right in some sheets and at the left in others. It is now at the left in all of them, and two pieces draw it: `.closes` and `PanelHeader` in `App/DesignSystem/Closing.swift`. `scripts/lint.sh` refuses any other, so a new sheet cannot differ.

The right side is then free for what acts on the content. "Show whole model" took a row of its own over the bar, which cost the list a row. In a panel it is now a small button at the top right, always there among the parts and pale while the whole model is shown. Among the parameters it comes only while a part is alone, left of "Reset all", with another symbol: one brings the model back and the other its values.

When the panel closes, the button grows into the one with words over the bar, and it shrinks again when a panel opens. A sheet is a presentation of its own, and SwiftUI matches no shapes from one into another, so a drawn copy goes the way above both (`WayBack`). It starts when the sheet is let go, by the cross or by a finger. With Reduce Motion there is no copy, and the buttons fade.
