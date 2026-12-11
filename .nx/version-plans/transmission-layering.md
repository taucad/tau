---
viewer: patch
---

A transmissive surface now refracts the transmissive surfaces behind it: an LED lens seen through another lens shows both dyes, where three r184's single opaque copy left the rear lens out. Before a transmissive draw that overlaps one drawn since the last copy, the viewport renderer refreshes the shared copy. Scenes without overlapping lenses make no extra copy; a deep stack spends a budget of 12 copies a frame on its frontmost layers.
