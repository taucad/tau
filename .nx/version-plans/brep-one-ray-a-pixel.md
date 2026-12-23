---
viewer: patch
---

The BRep table view no longer shows pinholes along the joints of analytic faces. Every face of a pixel is now traced along one ray, from the pixel's centre and the camera, where each face used a ray interpolated from its own proxy box, about 0.02 pixel off and differently for each. Drawn points are within 0.0002 pixel of their pixel's centre, also far from the origin, in a view offset, a viewport of a larger target and at a fractional device pixel ratio. A few pixels can still be open where a Bézier set meets another face.
