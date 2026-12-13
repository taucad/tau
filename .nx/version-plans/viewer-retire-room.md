---
viewer: minor
image: minor
---

The viewer lights models with the softbox studio only. The neutral room is no longer a viewer environment.

Breaking:

- `StudioLightingSettings['environment']` no longer accepts `'room'`. It now accepts `'softbox'`, `'white'` and `'none'`, and its default is `'softbox'`.

New: `@taucad/viewer/graphics/three/react/calibration-room-environment` exports `CalibrationRoomEnvironment`, which draws Three.js's neutral `RoomEnvironment`. It is for calibration against a neutral-room reference such as Onshape's. Mount it inside the canvas while the stage lights with environment `'none'`.

The image transcoder still accepts nanoraster's `'room'` preset. Its schema description now says that `'studio'` is nanoraster's own studio preset, which is the neutral room in nanoraster 0.11, rather than the viewer's default. Output is unchanged.
