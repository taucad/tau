Branded ids ID1b. The route, focus and session-mount seam names the key it carries by what it is: a working copy's
route key, `routeKey: WorkingCopyId`, in place of a `projectId: string` that held the same value.
`focus.route-state.ts` selects its target as a `WorkingCopyId`; `project-route.tsx`, `project-live-sessions.tsx` and
`project-route-intent.tsx` pass and retain `routeKey` (the retained route, the focused
session, the live set and the close dialogs); `app-runtime-focus.ts` reports session facts and opens by `routeKey`, and
reads the registry's record keys back as route keys through `routeKeysIn`. Every value passed is the one passed
before; the alphabet, the machine's version and the mapping of events to actions are unchanged.

Two reads the rename would have broken silently, because they go through untyped snapshots, are typed with it:
`project-route-notices.tsx` tests `'routeKey' in state`, and the environment's memory release reads the focused
request's `routeKey` and sends `keepRouteKey`, now typed off `FocusRequest` and `SessionsMachineEvent` (caught by the
one-project-device rows of `sessions.composition.test.tsx`). No action, guard, invariant or verdict of ProjectFocus.tla changes.

```sha256
6535a4deb077514da71fcefbecc6392aac429c9935950243500f814881424df5  apps/ui/app/machines/focus.route-state.ts
1e6f8189ab535000dd777f7ad740ba51c5b94dfe924674068cc817dd61fe8c81  apps/ui/app/routes/w.$workspace.$project/project-live-sessions.tsx
f9b21017d68d7322c48090a587d144c0203ff5b0e848f4277a8beca59550f8a8  apps/ui/app/routes/w.$workspace.$project/project-route-intent.tsx
2d26552807313d9bd3896e2cbc904706689135acb33921e145b28afa996c615e  apps/ui/app/routes/w.$workspace.$project/project-route.tsx
859ea2cdfafba5f1a9d9bc44c3257d5e5fe6bb0ca71fda536aa48adf259fb307  apps/ui/app/runtime/app-runtime-focus.ts
```
