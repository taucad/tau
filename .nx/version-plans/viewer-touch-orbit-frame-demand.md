---
viewer: patch
---

A touch orbit draws each pose once. The controls step, the camera consumers it retargets (post-processing, the grid, the view cube) and the grid's React path no longer ask for a frame from inside the frame that already draws the change, which made R3F's demand loop draw every touch pose twice. A retained `CameraUpdateHandler` now asks for no frame (the presented change owns it), the visible span ignores float noise, and the grid takes its proxy distance from each presented change, so a zoom step re-renders no React.
