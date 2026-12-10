---
taucad-ui: patch
---

A `WaitIndicator` hold now ends when its conceal does: once the `wait-conceal` animation ends on the indicator's own element, the slot returns to `idle` and the hidden body, with its spinner's endless spin, unmounts. A hold no longer stays in `holding` until the next wait, so a host that hides content while an indicator holds (`data-state=holding`) shows it again after the 500 ms minimum. `useWaitClock` returns a new `concealed` callback for that end.
