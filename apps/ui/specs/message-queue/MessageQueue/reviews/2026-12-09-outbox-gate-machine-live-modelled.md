Comment only: the header of `outbox-gate.ts` said the gate's `machine-live` hold is not modelled. Since chat reconnect W1c the model holds the page's session machine, and `machine-live`, which reads the machine's `open` tag, refines `Holds(t)` in `Ready` only while the machine holds a turn (README, The page's turn). The tag's other parts, `admitting` and `holding.log` with no turn, are this page's own and are not modelled, as the README lists; the header now says so. No code changed, so the queue's actions, guards, invariants and verdicts are unchanged and TLC was not run for this note. The turn reduction blueprint says `outbox-gate.ts` is not edited by W6b; this comment-only change is the one W1c left owed to W6b.

```sha256
a1f38079e9ee29afb65d64abbc5fcfe1933959e6ccb70ba5748dbec2df57e3e0  apps/ui/app/services/outbox-gate.ts
```
