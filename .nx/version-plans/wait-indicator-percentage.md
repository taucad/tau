---
taucad-ui: minor
---

`WaitIndicator` appears after 300 ms instead of 1,000 ms, its detail line after 1,000 ms instead of 3,000 ms, and it can show a percentage for a wait nobody can measure.

- `progress` also takes a `WaitProgressStep` (`from`, `to`, `startedAt`, `halfway`, from `utils/wait-timing`): the percentage climbs through the step by itself, ever more slowly, and never reaches its end. It is a CSS transform, so it keeps counting while the page is busy, and it needs no timer. `waitPercentAt` and `waitProgressTiming` give the percentage and its animation.
- A running wait shows at most 99%.
- The indicator is as wide as the words it shows: the slow words and "Try again" take no room until they appear (`wait-widen-slow`).
