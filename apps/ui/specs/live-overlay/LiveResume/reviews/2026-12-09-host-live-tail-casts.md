D21 round 1 on #3540 removes the type assertions in `packages/agent-host/src/launchers/live-tail.ts`: `observe` now switches on `event.type`, feeding text and thinking parts to the block tail and every other part to the tool tail, where it narrowed with `as` before. The module comment now states that the 1.6 MB figure is computed, not measured. The tail's behaviour is unchanged, so the review of `2026-12-09-host-live-tail.md` holds as written.

```sha256
f03ec5c71da3f32a82a648998f5350ca0eee5f6e6f354f98f94d6d455e236315  packages/agent-host/src/launchers/live-tail.ts
```
