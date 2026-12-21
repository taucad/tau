---
types: minor
viewer: minor
---

Parts now cast soft shadows on each other in the 3D view. With Shadows on, a world-fixed key light shines from above: a chip shades the board beside it, a boss shades its plate, and the shadow on the floor falls the same way. Penumbrae widen with the height of what casts them, and the shadows stay put while orbiting because they are baked once per geometry. The key replaces the camera's headlamp and part of the studio's reflections, so open surfaces keep their brightness. Transparent and transmissive parts, such as LED lenses, cast no shadow on the model. While a kinematic drag or clip moves the pose and while a section view is active, the key shines without its shadow; seen from below the floor, and on a software rasterizer, the studio lights the model as before. `RenderTierFeatures` gains `selfShadow: 'full' | 'coarse' | 'off'`, and `viewerRenderProfile.lighting` gains `key`.
