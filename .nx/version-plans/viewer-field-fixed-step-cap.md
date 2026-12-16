---
viewer: patch
---

The frame governor no longer lowers a field's march step cap: every frame, governed or at rest, marches with the full cap, so a slow frame draws the same surface as a fast one. The governor's rungs still count frames over budget, and its lowest rung still pauses the clock and reports `RESOURCE_LIMIT`. Its `renderer.field-governor` and `renderer.field-session` spans report the full cap at every rung. `fieldStepShare` is removed. Which lever a rung applies while a drag is slow is chosen after hardware measurements.
