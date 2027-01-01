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

| Property                                                     | Kind      | Statement                                                                                                                                                                                |
| ------------------------------------------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ProgramNotOverrun`                                          | action    | A pane that draws the program's step of the drag in hand does not get an older sample's table, of that drag or an earlier one                                                            |
| `NewerTableIsNotLate`                                        | invariant | No table newer than the program's step is held back                                                                                                                                      |
| `RefusedStepEnds`                                            | action    | A refused step whose table is on its way (of a cancel or a commit) goes, and asks the kernel for nothing                                                                                 |
| `ReadyProgramDraws`, `ProgramKeepsDrag`                      | action    | A program that is there and can draw the value draws it, and keeps the drag until a value it cannot draw or a refusal                                                                    |
| `KernelKeepsDrag`, `WaitsAreBounded`, `KernelOnlyAfterWaits` | both      | What the kernel has it keeps to the end of the drag, and it gets a drag the program could draw only after three waits in vain                                                            |
| `DragSettles`                                                | liveness  | A drag that moves on ends on the program or on the kernel                                                                                                                                |
| `AnchorsAreAnswers`, `EstimateOverAnAnswer`                  | invariant | Estimates are made only from answers that did not fail, at the values they were built at. They are drawn only over such an answer, and differ from it in the first-order parameter alone |
| `NewerAnswerEndsEstimate`, `PaneBesideKeepsEstimate`         | both      | A newer answer ends the estimate over the one before it, in each pane when that pane has it                                                                                              |
| `CommittedTableEndsEstimate`, `CommitForgetsEarlierDrag`     | both      | No estimate in a pane that shows the committed table; a commit without a sample leaves nothing wanted from an earlier drag                                                               |
| `RefusalEndsEstimates`, `FailureEndsEstimate`                | invariant | None after a pane has refused one, and none after a failed build                                                                                                                         |
| `CancelledEstimateIsRecord`                                  | invariant | After a cancel an estimate is of the committed values                                                                                                                                    |
| `EstimatesAskNothing`, `NoEstimateCaptured`                  | both      | No estimate, first or later, asks the kernel for anything, counts as a wait or writes a record. A capture refuses it, also once its value is committed                                   |
| `EstimateEnds`                                               | liveness  | Once the drag is over, the estimate ends                                                                                                                                                 |
| `ProgramStepEnds`                                            | liveness  | Once the drag is over, the program's step ends, whatever tables were held back for it, unless the next drag begins                                                                       |
| `FlagOffHasNoEstimate`                                       | invariant | With `parameterAnchors` off there is no answer kept, no wanted value and no estimate                                                                                                     |

An estimate can outlive the commit itself: it stays, marked and refused by captures, until the pane has the committed table. That is the design, so the property is about the table and not about the release.

The bounds of each configuration are in its `.cfg` and in `expected.json`: at most two drags, two panes, three values, three moves after the first (five for the waits) and six builds. Liveness has no bound on moves for `DragSettles`; it assumes weak fairness of the pump, the kernel, the comparison and the panes. In `liveness-no-answer` the program never comes.

## The table of an earlier drag

A table of the drag before can still be on its way when the next drag is drawn by the program. `selectCadIsTableLate` keeps it off the screen: `useTableLane` stays with the table under the step, and its program, until a newer table comes or the step ends. This model found the defect; `late-table-shown` takes the rule out.

A table is late only if its sample was sent before the step was made and the unit has a newer answer. The step keeps the builds that were asked for after it (`laterBuilds`), and their tables replace it as they come (`NewerTableIsNotLate`). Otherwise a drag past a guard would stand still where tables load slower than the kernel builds, as each table would be passed over when the next answer comes; `newer-table-late` takes this part of the rule out. Where no step is drawn, no table is late: the last sample's is the best picture until the committed one.

## Faults

Each configuration named after a rule takes that rule out through `Fault` and must violate the property `expected.json` names. Seven are what the code did before this model found them: `cancel-keeps-wanted`, `failure-keeps-wanted`, `refused-loses-record`, `commit-keeps-wanted`, `late-table-shown`, `refused-cancel-stays` and `refused-commit-resent`. The `reach-*` configurations show that the states the properties speak of are reachable.

## Tie to the code

- `parameter-lane.conformance.test.ts` replays the four exported graphs on the real machine, with the real arithmetic on a real traced table. It reads the values a preview stands for from the words it draws. `PARAMETER_LANE_ALL=1` replays every state of the graphs instead of the suites and a spread of paths.
- The graphs have one drag, the flag on and no failed comparison. What needs two drags or the flag off is checked in the model and by `cad.machine.parameter-lane.test.ts`.
- In every state replayed, the builds `selectCadIsTableLate` holds back are those `IsLate` does. That the pane then keeps its table is held by `use-table-lane.test.tsx`.
- `parameter-lane.drift.test.ts` ties the events, the `meta.tla` actions and the version of the machine to the model, and asks for a review when the lane or the pump changes.

## Assumptions

- The document reports nothing of a request that was replaced.
- `Commit` is one step. The app writes the record first and asks for its build once it is written (`chat-parameters.tsx`), so a commit can reach the machine after the next drag has begun. The model has no such order.
- The source does not change during a drag, no demotion happens, and the document stays open.
- Estimates of text with a unit and of structural parameters are outside the model; the machine tests hold them.
- `setPreviewParameters` is not modelled.

## Which gate runs what

The merge queue runs the `pr` configurations (`ui:formal:tla:parameter-lane`). The `nightly` ones run in no gate: `ui:formal:wide` runs only when `formal-nightly.yml` is dispatched by hand, so run it after a change of the model.
