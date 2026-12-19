---
viewer: minor
---

The ground shadow's overhead light now also shades the model itself. With Shadows on, a tall part darkens the surface at its foot and around it (a terminal block on a board, a boss on a plate) with a soft penumbra from a 45° sky cone, so depth reads on the part as well as on the floor. The term is baked once per geometry into a height atlas of 25 light directions and never re-bakes while orbiting; it turns off while a kinematic drag or clip moves the pose and while a section view is active, and on a software rasterizer. `RenderTierFeatures` gains `selfShadow: 'full' | 'coarse' | 'off'`. While it shows, ground occlusion no longer dims upward faces, so a thin board is not darkened evenly all over.
