---
viewer: minor
electrical: minor
runtime: minor
---

The viewer reads a board's electrical document from either carrier, keeps it on the component manifest, holds a selected board feature and highlighted nets per file, and resolves a board point to the copper under it.

- `@taucad/electrical` adds `createElectricalHitIndex(payload, { board })`, whose `hitTest(point, { side, visibleLayers, tolerance })` lists the pads, traces, vias and pours under a point in board millimetres, topmost first for the side seen from; pads of shape `unknown` and objects on hidden layers are skipped. `isDurableElectricalId` tells the ids that outlive an evaluation from the ones numbered per evaluation.
- `GeometryComponentManifest` gains `electrical?`, the admitted document, typed by its version and units until `@taucad/electrical` is on npm; the viewer's `electricalDocument(manifest)` reads it whole.
- The GLB manifest carries the `TAU_electrical` document, and a PCB drawing's metadata block is read, admitted and removed before the drawing is injected. A missing, oversized, invalid or newer document, or a block holding markup, is dropped with one warning and the picture is unchanged.
- A PCB drawing offers the file a manifest of its parts (no hide, isolate, opacity or focus), used only while no GLB manifest is loaded, so closing the 3D pane keeps the model tree and the selection.
- The model interaction adds `selectFeature`, `setHighlightedNets`, `loadDrawingManifest`, `clearDrawingManifest` and `clearManifest`'s `releasesSelection`. A new evaluation clears a feature or net id numbered per evaluation (`trace:`, `via:`, `pour:`, `net:~`) and keeps component selections.
- `@taucad/viewer` bundles the private `@taucad/electrical` until its npm name is reserved.
