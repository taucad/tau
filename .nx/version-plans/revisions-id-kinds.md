---
revisions: minor
---

`@taucad/revisions` names more of its ids by kind. **Breaking for typed callers:** a version's id (`RevisionTag.id`, `CreateRevisionTagInput.id`, `VersionTagWrite.id`) is a `RevisionVersionId`, 32 lowercase hex digits, which `revisionVersionIdSchema` parses; a record device (`WorkingCopyOpened.recordDevices`, `TurnActors.chatDevice`, `ChatRefContext.deviceId`) is a `RecordDeviceId`; the `deviceId` option of the project root is a `HostDeviceId`; `authorAccountId` is a `UserId`; a publication is a `PublicationId`; and a turn placement's `requestId` is a `PlacementRequestId`. The last five kinds come from `@taucad/project-core`. Every value earlier builds stored still reads: a chat segment named by its host stays that host's own.
