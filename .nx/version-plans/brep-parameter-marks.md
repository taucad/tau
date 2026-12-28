---
viewer: minor
workbench-panes: minor
---

A parameter row can say how the model follows it, and a view can say that it shows a preview.

- **`ParameterCommit.levels`** (`@taucad/viewer/parameters/rjsf-context`, optional): where each row reads its level. A row that rebuilds the model gets a small marker; one that follows a drag at once shows its marker on hover, on focus and on touch. The tooltip, or a phone's page, says why in plain words. A level that cannot be used for now says so (`blocked`): the words change with it, and the marker's place does not. A source without it draws nothing new.
- **`@taucad/viewer/parameters/parameter-preview-mark`** (new): `ParameterPreviewMark` labels a view "Unconfirmed preview" or "Approximate preview" and announces it once. It floats, so it moves nothing.
- **`ParameterInfo`** gains `icon` and `isStatus`.
- **`ParametersSource.useScrub`** (`@taucad/workbench-panes`) may return `levels`.
