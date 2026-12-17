Comment pins on for everyone. The composer's image mark up no longer waits for the `commentPins` feature flag, which
is removed: `useComposerMarkUp` always returns the tile strip's mark up props, so every composer offers mark up of its
image tiles.

A send's persistence, delivery, hold and release are computed and ordered as before; only whether the tile strip offers
mark up changed. The model's actions, guards, invariants and verdicts are unchanged. The model is unchanged, and TLC
was not run for this note.

```sha256
875161902ed41a1dc0d00f971f166238de48270cca5efbf894e6f718518927b9  apps/ui/app/components/chat/chat-textarea.tsx
```
