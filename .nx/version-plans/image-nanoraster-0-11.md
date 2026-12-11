---
image: minor
host: patch
---

Renders use nanoraster 0.11, and image exports accept the options it adds to draw the viewer's scene: `emitters` (the light-source threshold and the point and spot lights derived from light sources), `bloom` (the glow of light sources), `ground` (the soft shadow, contact seam, floor light, ground occlusion and "lights on" floor pool under the part) and a linear-gradient `background`. Each is passed to the renderer unchanged, with every value stated or the part switched off with `false`. A light source keeps its emitted light under ambient occlusion, so images of models with one change. The transcoder version is 18.0.0, so cached images are rendered again.

Tau's captures (thumbnails, part previews and the MCP host's viewer thumbnails) now draw the viewer's ground shadow under the part, as the viewer does with its Shadows setting on, and the glow and light of light sources.

Breaking:

- `lighting.environment` takes nanoraster 0.11's forms: `'studio'`, `'room'`, `'none'`, `{ preset, intensity }`, or an analytic studio `{ surround, cards, intensity, space: 'view' }` whose cards are directions with an angular `size` in degrees, `radiance`, `roundness`, `featherDegrees` and `rollDegrees`. `{ intensity }` alone (the room by omission) and positional light cards (`position`, `size` in scene radii, `intensity`, `rotation`) are rejected; write `{ preset: 'room', intensity }`, and rewrite a card at `position` with square side `s` as `direction: position, size: [a, a]` with `a = 2 · atan(s / (2 · |position|))` degrees.
