# Parameter lane: what a drag shows between the kernel's answers

`ParameterLane.tla` models the parameter lane of `cadMachine` (`apps/ui/app/machines/cad.machine.ts`, `parameter-lane.ts`, `parameter-anchors.ts`): what a table view shows while a parameter is dragged and the kernel, the program of a table and the estimates between two answers come and go. It is the lane only. Connection, parking, entry changes, field previews and captures themselves are not in it.

## Parties and abstraction

| Party   | Model                                                                                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Person  | Starts a drag, moves, commits, cancels, or lets go at the record's own value (`Start`, `Move`, `Commit`, `Cancel`, `ReleaseUnchanged`)                                                      |
| Pump    | `useScrubDispatch`. Sends the newest sample when no build runs (`Scrub`) and says where the pointer is meanwhile (`EstimateAhead`). Its waits may end at any time, so every wait is covered |
| Kernel  | Answers its last request or fails it (`KernelAnswers`, `KernelFails`). A new request replaces the one in hand, of which nothing more is heard                                               |
| Program | The second request for the build in hand: it comes at any time, says that the build has none, or never comes (`ProgramAnswers`). Its check against a committed table is `Compared`          |
| Panes   | Each gets the tables in its own time, may skip some, loses its table (`PaneLeaves`) or refuses to draw a step (`Refuse`). None goes back to an earlier build                                |

A parameter is `first` (`first-order`: only the kernel follows it, so it may be estimated) or `exact` (its program draws it inside `Guard`). A value is a small number and a table is the number of its build.

`WithAnchor`, `Between`, `EstimatePatch` and `Uncommitted` are `withAnchor`, `isBetweenAnswers`, `estimatePatch` and `isUncommittedPreview`. `Estimable` is `planEstimate` on small numbers; whether answers may be combined, and how, is proved in `apps/ui/specs/lean/Estimate.lean` and `packages/core/brep-table/specs/lean/Anchors.lean`.

## Properties

| Property                                                     | Kind      | Statement                                                                                                                        |
| ------------------------------------------------------------ | --------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `ProgramNotOverrun`                                          | action    | A pane that draws the program's step of the drag in hand does not get an older sample's table of that drag                       |
| `ReadyProgramDraws`, `ProgramKeepsDrag`                      | action    | A program that is there and can draw the value draws it, and keeps the drag until a value it cannot draw or a refusal            |
| `KernelKeepsDrag`, `WaitsAreBounded`, `KernelOnlyAfterWaits` | both      | What the kernel has it keeps to the end of the drag, and it gets a drag the program could draw only after three waits in vain    |
| `DragSettles`                                                | liveness  | A drag that moves on ends on the program or on the kernel                                                                        |
| `AnchorsAreAnswers`, `EstimateOverAnAnswer`                  | invariant | Estimates are made only from answers that did not fail, at the values they were built at, and are drawn only over such an answer |
| `NewerAnswerEndsEstimate`, `PaneBesideKeepsEstimate`         | both      | A newer answer ends the estimate over the one before it, in each pane when that pane has it                                      |
| `CommittedTableEndsEstimate`, `CommitForgetsEarlierDrag`     | both      | No estimate in a pane that shows the committed table; a commit without a sample leaves nothing wanted from an earlier drag       |
| `RefusalEndsEstimates`, `FailureEndsEstimate`                | invariant | None after a pane has refused one, and none after a failed build                                                                 |
| `CancelledEstimateIsRecord`                                  | invariant | After a cancel an estimate is of the committed values                                                                            |
| `EstimatesAskNothing`, `NoEstimateCaptured`                  | both      | An estimate asks the kernel for nothing, writes no record and is refused by a capture, also once its value is committed          |
| `EstimateEnds`                                               | liveness  | Once the drag is over, the estimate ends                                                                                         |
| `FlagOffHasNoEstimate`                                       | invariant | With `parameterAnchors` off there is no answer kept, no wanted value and no estimate                                             |

An estimate can outlive the commit itself: it stays, marked and refused by captures, until the pane has the committed table. That is the design, so the property is about the table and not about the release.

The bounds of each configuration are in its `.cfg` and in `expected.json`: at most two drags, two panes, three values, three moves after the first (five for the waits) and six builds. Liveness has no bound on moves for `DragSettles`; it assumes weak fairness of the pump, the kernel, the comparison and the panes. In `liveness-no-answer` the program never comes.

## What does not hold

`ProgramNotOverrunByEarlierDrag` (`today-earlier-drag`, `kind: defect`): a table of the drag **before**, still on its way when the next drag is drawn by the program, comes over the program's step until the committed table is on screen. It is in the program lane and does not need the flag.

## Faults

Each configuration named after a rule takes that rule out through `Fault` and must violate the property `expected.json` names. Four are what the code did before this model: `cancel-keeps-wanted`, `failure-keeps-wanted`, `refused-loses-record` and `commit-keeps-wanted`. The `reach-*` configurations show that the states the properties speak of are reachable.

## Tie to the code

- `parameter-lane.conformance.test.ts` replays the three exported graphs on the real machine, with the real arithmetic on a real traced table. It reads the values a preview stands for from the words it draws. `PARAMETER_LANE_ALL=1` replays every state of the graphs instead of the suites and a spread of paths.
- The graphs have one drag, the flag on and no failed comparison. What needs two drags or the flag off is checked in the model and by `cad.machine.parameter-lane.test.ts`.
- `parameter-lane.drift.test.ts` ties the events, the `meta.tla` actions and the version of the machine to the model, and asks for a review when the lane or the pump changes.

## Assumptions

- The document reports nothing of a request that was replaced.
- The source does not change during a drag, no demotion happens, and the document stays open.
- Estimates of text with a unit and of structural parameters are outside the model; the machine tests hold them.
- `setPreviewParameters` is not modelled.
