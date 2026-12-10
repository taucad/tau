Route-key cloud identity W2. `project-live-sessions.tsx` passes the open project's key to `usePublishCloudProjectPreview` and `useTauCloudIntentConnection` under the parameter name `routeKey` in place of `projectId`, so the name says it is the working-copy route key and the hooks resolve the cloud project id themselves. The value passed is unchanged.

The route, focus and session-mount seam is untouched: the same binding mounts for the same route, with the same key. No action, guard, invariant or verdict of ProjectFocus.tla changes.

```sha256
25f640fc2e734dc36ab0fb8e72a5651829601a6507d64d41d20c5cbd2d61ac68  apps/ui/app/routes/w.$workspace.$project/project-live-sessions.tsx
```
