---
viewer: minor
---

Lit light sources glow: materials whose emission reaches `viewerRenderProfile.emission.sourceThreshold` are drawn to their own target, keep their brightness under ambient occlusion and get a selective bloom composited after the page background. Models without a light source keep the previous graph.
