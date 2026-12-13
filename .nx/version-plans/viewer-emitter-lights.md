---
viewer: minor
---

Light sources light the model: each visible light-source material gets a derived point light (closed body, `L·A/4`) or hemispherical spot (flat patch, `L·A`) under the part that owns it, scaled by `viewerRenderProfile.emission.lights.gain` and capped at `maxLights`. The graphics machine gains a session `isLightsOn` flag (`setLightsOn`); `Lights` then uses `viewerRenderProfile.presentations.lightsOn` to dim the studio.
