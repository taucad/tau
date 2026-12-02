E2a (UI review U2): the route gate selects the route state and the focus target from focus with an equality
function (`sameProjectRouteState`, `sameFocusTarget` in `focus.route-state.ts`) instead of reading the whole focus
snapshot through an identity selector. `selectProjectRouteState` and `selectFocusTarget` are unchanged and still read
the committed route the gate is given, so `TargetView` and the focused target are the same values in every state;
only a value equal to the one published keeps its identity, which the model does not distinguish. No action,
invariant or correspondence changes. The registry's (`sessions.machine`, environment here) report of an unchanged
status entry keeps the entry; the facts it reports are the same.

```sha256
f4fe13acd92b862cd35df907f45d0ff64364e0f20d9e80ee6c2c9470f21e7707  apps/ui/app/machines/focus.route-state.ts
cfd4eb7250c2030326982538f3edb3bb8606b322c65fe4aa710a3996a986791b  apps/ui/app/routes/w.$workspace.$project/project-route.tsx
```
