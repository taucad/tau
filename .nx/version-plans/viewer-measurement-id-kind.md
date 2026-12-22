---
viewer: minor
workbench-panes: minor
---

`@taucad/viewer` mints and holds each measurement under a `MeasurementId`. **Breaking for typed callers:** `MeasurementRecord.id`, the measurements a host adopts, and the `setHoveredMeasurement` event carry a `MeasurementId`; parse an id you hold as text with `measurementIdSchema` from `@taucad/project-core/measurement-id`. A parameter draft's `final.requestId` is a `ParameterRequestId`.

`@taucad/workbench-panes` takes the same kinds: `toViewMeasurements` returns ids of `MeasurementId`, and the parameter controller mints and returns `ParameterRequestId`.
