Reference insertion becomes a stack. The composer still registers its context-reference inserter when it mounts, but
`registerContextReferenceInserter` now returns the unregister function that the effect hands back, so a composer that
unmounts removes only its own inserter and the composer registered before it takes inserted references again. This lets
the part gallery's side panel mount a second composer over the chat lane's without clearing the lane's registration.

Which composer receives a chip changes; a send's persistence, delivery, hold and release are computed and ordered as
before. The model's actions, guards, invariants and verdicts are unchanged. The model is unchanged, and TLC was not run
for this note.

```sha256
9804597b6385b35b42299e9e1e605cbfc405e31d3c80103245d19bd3d04cea28  apps/ui/app/components/chat/chat-textarea.tsx
```
