---
workbench: minor
---

`@taucad/workbench` types the ids in its records. It adds `WorkbenchViewId` with `workbenchViewIdSchema` and `generateWorkbenchViewId`, and `WorkbenchLayoutId` with `workbenchLayoutIdSchema`, and a pinned measurement's id is a `MeasurementId` from `@taucad/project-core/measurement-id`. **Breaking:** `workbenchIdSchema` is removed: read a view's id with `workbenchViewIdSchema` and a named layout's with `workbenchLayoutIdSchema`. Both accept exactly what it accepted, so every view and layout already on disk still reads. In the device record, `focusedChatId` is a `ChatId`: text that is not a chat id is now refused there. No released build has written that record.
