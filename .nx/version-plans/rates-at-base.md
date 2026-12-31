---
scalar-core: minor
brep-table-core: minor
brep-lift-core: minor
viewer: minor
replicad: minor
---

More parameters of Replicad models have rates of volume, mass and balance: 102 in 19 of our examples, 60 in 9 before.

- New reason `at-base` (`ScalarReason`): the program has every surface that the parameter moves, and nothing says how far it holds. `massRates` then answers for the artifact's own values only, and the reach of such a rate is the value itself. A switch over `ScalarReason` that names every reason needs one more case.
- The lift has rules for tangent arcs to a point, arcs through three points or by their height, polygons, drawings cut, scaled or mirrored in a line, spheres, boxes, turned and mirrored solids, what two solids share, and fuses and cuts of several solids at once.
- `massRates` reads parts with free-form faces, and the lift has rules for Bézier curves and for turning about the X and Y axes.
- A value that stands exactly where a test of the script changes its answer has a rate only on the side where the script goes on as it did.
