---
tscircuit: patch
---

The breadboard view now shows its parts, wires and holes in the browser. It drew the holes with `<use>` and its shadows with an SVG filter, both of which the viewer's sanitizer strips, and a part or wire whose filter is stripped is not painted at all, so only the labels showed. The holes are now compound paths and the shadows offset translucent copies. Kernel version 1.24.2.
