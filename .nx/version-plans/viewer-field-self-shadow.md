---
viewer: patch
---

WGSL models now cast correct shadows on themselves. The key light's shadow was baked from the coarse stand-in that the blurred floor shadow uses, which filled in every overhang and left saw-toothed dark patches. A field now marches its own surface into the shadow, at the shadow's full resolution. While a parameter drag or the clock changes the shape, the key shines without its shadow until the shape settles. Mesh models above 2 million triangles no longer get a shadow on themselves from a simplified copy, which shaded them falsely in the same way.
