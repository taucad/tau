---
brep-table-core: minor
---

`intersectRay` skips the runs of a face's trim segments that the point cannot be level with. The answers are the same; a ray at an engine of 120 parts takes a tenth of the time.

`intersectRay` takes an `accept` function that passes hits by, such as those of a hidden instance or behind a clip plane, however many lie in front of the one wanted. `crossSurface` gives every place where a ray crosses the untrimmed surface of one face, for a caller that counts them, or `undefined` where the list may not be whole.

A ray meets a torus at every crossing. Before, two crossings nearer to each other than a four-thousandth of the way could be missed.
