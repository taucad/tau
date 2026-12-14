---
camera: minor
three: minor
viewer: minor
---

Keep a usable near clip plane when a perspective camera zooms into or right up to the model. Once the camera passed the model's nearest bounds corner the near plane fell to a billionth of the camera distance, and ambient occlusion and other depth effects lost their depth and vanished. The near plane now stays at least 1% of the distance to the view target (never past the nearest bounds corner while the camera is outside the bounds), and `@taucad/camera` exports the fraction as `cameraNearClipDistanceFraction`. The `@taucad/three` rig keeps the same floor while it pulls a perspective near plane in front of the grid's plane.
