---
viewer: patch
---

A transmissive surface now refracts the transmissive surfaces behind it: an LED lens seen through another lens shows both dyes, where three r184's single opaque copy left the rear lens out. Before each transmissive draw that overlaps one drawn since the last copy, the viewport renderer refreshes the shared copy, at most 12 times a frame; scenes without overlapping lenses make no extra copy.
