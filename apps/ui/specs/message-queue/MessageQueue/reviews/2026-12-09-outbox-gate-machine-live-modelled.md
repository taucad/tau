Comment only: the header of `outbox-gate.ts` said the gate's `machine-live` hold is not modelled. Since chat reconnect W1c the model holds the page's session machine, and that hold is `Holds(t)` in `Ready` (README, The page's turn); the header now says so. No code changed, so the queue's actions, guards, invariants and verdicts are unchanged and TLC was not run for this note.

```sha256
47a2c1c600232213e88a605ccfd1931fbc65ad56c606aa4ccd7c4242359fdda2  apps/ui/app/services/outbox-gate.ts
```
