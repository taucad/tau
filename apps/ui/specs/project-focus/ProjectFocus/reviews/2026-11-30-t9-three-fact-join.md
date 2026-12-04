STO-25 E2c, T9: `opening` joins three facts, not four. Focus no longer waits for the session's chat or its first
file check, and `openPatienceMilliseconds` and the `opening.live` timer are deleted: no timer decides when a project
shows. The chat and the first file check are lanes of the admission fold (`machines/admission.logic.ts`) and of the
viewer stage, which shows `filesChecking` while mounted (A15e). This amends I20 for its owner.

The model changes with it. `ChatReady`, `FirstCheckSettled` and `OpenBoundPassed` are removed with the `fact`
variable and the `SessionFacts` and `FactOrder` switches; `TOpenJoined` needs only a fresh ready answer, the import
and the live session; `EditorOnlyWhenReady` no longer reads a session fact; `FirstCheckBeforeEditor`, which only that
fact gate made meaningful, is retired, and with it `today-first-check` (its U13/U20 witness) and `target-open-facts`
and its `-wide` sibling, whose only question was the facts' order. The U13/U20 defect, the editor shown and then
withdrawn for a first check, is now held by `project-open-order.test.tsx` (the viewer mounts once through the check
and no "Preparing model" block renders) and `focus.machine.file-check.test.ts` (the route state stays `editor`
through the check's `pending`, `slow` and `settled`).

`app-runtime-focus.ts` now reports a session's status alone in `sessionFacts`, so a change of the session's chat or
check no longer reaches focus; the registry's channel stays ordered and still reports facts after every live answer.
`sessionFacts` refines `TOpenAsked`: the facts after a live answer are that answer's step in the model.

```sha256
9d1c1ff7d61d1ac63f903bfbccb67a7bccf05f3a91f1cea418dacbc625b0496f  apps/ui/app/runtime/app-runtime-focus.ts
```
