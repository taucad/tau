---
viewer: patch
---

A field ray that runs out of march steps is drawn as surface, never as background, so a visible surface no longer goes missing at grazing angles, at any step cap, at rest or while the frame governor has lowered the cap. `tau_trace` returns a fourth kind, unresolved (`fieldTraceKind.unresolved`, 3): it samples the rest of the ray's visible interval, up to its end or the next removed section span, for a sign change and bisects it, and otherwise is drawn at its closest approach. The presenter masks, shades, picks and depth-writes it as surface. The closest-approach gate (half a pixel by first-order distance) is gone. A lowered cap can thicken a silhouette by a few pixels until the frame at rest.
