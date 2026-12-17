---
viewer: minor
---

Measure field frames, and stop an exhausted frame governor from staying exhausted.

- The frame governor times a field frame with timestamp queries when the device has `timestamp-query`: the GPU time of the passes that drew the field, without main-thread delay. On other devices it uses the `onSubmittedWorkDone` envelope, as before. It does not time frames for 500 ms after a presenter starts drawing or the canvas resizes. After 30 frames in a row within budget, an exhausted governor clears and its `RESOURCE_LIMIT` issue goes away. The clock it paused stays paused until a person plays it. The step cap and the picture are unchanged.
- The `renderer.field-governor` span now has `timing`, `traceMilliseconds` and `scale` attributes. The `renderer.field-session` span now has `timing`, `traceMilliseconds`, `slowestTraceMilliseconds`, `scale`, `marchesPerFrame` and `mostMarchesPerFrame` attributes.
- New debug subpaths: `@taucad/viewer/graphics/three/field-bench` exports `runFieldBench` and `fieldBenchReportSchema`. It runs the scripted field scenarios (orbit, slot scrubs, clock playback, hover toggles, soak) at each viewport and forced scale and returns one JSON report. `@taucad/viewer/graphics/three/field-bench-fixtures` builds the bench fields.
