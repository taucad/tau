---
viewer: patch
---

A divider drag no longer reallocates the viewer canvas or draws a frame inside the resize that starts it. Every resize of a burst, the first included, stretches the last frame over the new layout, and the final size applies once the layout has been still for 150 ms. A canvas with no frame yet, such as one that is mounting, still applies its size at once.
