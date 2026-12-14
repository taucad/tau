---
viewer: minor
---

Size ambient occlusion to the model: the default radius is 4% of the model's bounding-sphere radius, held on screen between four device pixels and 4% of the viewport diagonal, so occlusion stays on the geometry while the camera dollies or zooms. `PostProcessingSettings.radiusCssPixels` accepts `'model'`, the new default, beside `'viewport'` and a CSS-pixel radius. A perspective camera's zoom now enters the conversion of a screen radius to world units, so a `'viewport'` or CSS-pixel radius is the size on screen it names after fit view. The AO pass publishes the radius it drew on `scene.userData.aoRadius`.
