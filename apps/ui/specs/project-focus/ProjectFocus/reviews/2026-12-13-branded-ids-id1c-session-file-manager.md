Branded ids ID1c, with no change in behaviour. `project-live-sessions.tsx` passes each live session's route key to
`SessionFileManagerProvider` as `routeKey` (a `WorkingCopyId`), the prop's new name; it passed the same value as
`projectId` before. The session mount, its file manager and its root are keyed by the same copy, the live set, focus
and close paths are untouched, and the alphabet, the machine's version and the mapping of events to actions are
unchanged. No action, guard, invariant or verdict of ProjectFocus.tla changes; TLC was not run for this note.

```sha256
f4ef641ec8f6a5e19f4d883383e711cf8ddbdc10a3ae6dfe12bd3f80ab42ca9e  apps/ui/app/routes/w.$workspace.$project/project-live-sessions.tsx
```
