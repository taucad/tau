---
image: patch
---

Field pictures use nanoraster 0.13.2, which casts the ground shadow from the traced surface instead of its bounding box, so a field part's shadow is round and sits under the part, as in the viewer, instead of a square offset by the box. The field transcoder's version is 3.0.0, so cached field pictures render again.
