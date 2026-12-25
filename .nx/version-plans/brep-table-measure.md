---
viewer: minor
---

The measure tool works on the table view of a BRep model. Lengths, radii, diameters, extents, centres, angles and the distance between faces, edges and bodies are calculated from the table's surface and trim records, not from triangles, and each value has an estimate of how far off it may be. Two bodies are measured without running the CAD kernel, also where one is inside the other. Where no error can be estimated, no value is shown: a face whose weights differ by more than 16 times is not measured, an edge that no trim runs along, or that its two faces do not agree on the shape of, is not offered, and two bodies have no distance when it is not certain whether one holds the other. The features have the ids the mesh view gives them.

While a parameter preview is on screen there is nothing to measure: a point already picked is dropped and earlier values are marked out of date, as they are when another table is presented. The graphics machine takes `brepTablePreviewChanged` for it. An exact distance's answer can name `brep-table` as its source.

A target picked before the model on screen changed can no longer be placed with Use target, in either view.

Where an edge of the CAD model and one derived from the triangles lie at the same place on screen, the tool offers the CAD model's edge first.
